"""学术文献单页流式翻译与 Gemini 多模态视觉公式 OCR 路由。"""

from __future__ import annotations

from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, HTTPException, Path, status
from fastapi.responses import StreamingResponse

from app.auth import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.models import OcrPageRequest, PageRecord, TranslatePageRequest
from app.services.gemini_service import (
    clean_model_markdown,
    decode_data_url_image,
    perform_academic_ocr,
    stream_academic_translation,
)
from app.services.pdf_ingest import render_pdf_page_png
from app.storage import get_blob_store, get_repository
from app.storage.base import BlobStore, LiteratureRepository

router = APIRouter(prefix="/api/papers/{paper_id}/pages", tags=["translate-ocr"])


@router.post("/{page_number}/translate")
async def translate_paper_page(
    body: TranslatePageRequest,
    paper_id: str = Path(...),
    page_number: int = Path(..., ge=1),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    repo: LiteratureRepository = Depends(get_repository),
) -> StreamingResponse:
    paper = await repo.get_paper(user.user_id, paper_id)
    if not paper:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定文献")

    page_rec = await repo.get_page(user.user_id, paper_id, page_number)
    if not body.force and page_rec and page_rec.translationMarkdown.strip():
        cached = page_rec.translationMarkdown

        async def _cached_stream() -> AsyncIterator[str]:
            yield cached

        return StreamingResponse(_cached_stream(), media_type="text/plain; charset=utf-8")

    source_text = (
        body.sourceText.strip()
        or (page_rec.ocrMarkdown.strip() if page_rec else "")
        or (page_rec.sourceText.strip() if page_rec else "")
    )
    if not source_text:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="本页无可用内嵌文本，请先执行视觉公式 OCR 提取原文",
        )

    prev_tail = body.previousPageTail.strip()
    if not prev_tail and page_number > 1:
        prev_page = await repo.get_page(user.user_id, paper_id, page_number - 1)
        if prev_page and prev_page.sourceText:
            prev_tail = prev_page.sourceText[-400:]

    model_id, upstream_gen = await stream_academic_translation(
        settings=settings,
        source_text=source_text,
        previous_page_tail=prev_tail,
        target_language=body.targetLanguage,
        glossary=paper.glossary,
        custom_prompt=body.customPrompt,
        tier=body.modelTier,
    )

    async def _persisting_stream() -> AsyncIterator[str]:
        chunks: list[str] = []
        async for piece in upstream_gen:
            chunks.append(piece)
            yield piece
        final_md = clean_model_markdown("".join(chunks))
        if final_md:
            await repo.update_page_translation(
                user.user_id,
                paper_id,
                page_number,
                final_md,
                model_id,
            )

    return StreamingResponse(
        _persisting_stream(),
        media_type="text/plain; charset=utf-8",
        headers={"X-Model-Used": model_id},
    )


@router.post("/{page_number}/ocr", response_model=PageRecord)
async def ocr_paper_page(
    body: OcrPageRequest,
    paper_id: str = Path(...),
    page_number: int = Path(..., ge=1),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    repo: LiteratureRepository = Depends(get_repository),
    blobs: BlobStore = Depends(get_blob_store),
) -> PageRecord:
    paper = await repo.get_paper(user.user_id, paper_id)
    if not paper:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定文献")

    if body.imageBase64 and body.imageBase64.strip():
        image_bytes, mime_type = decode_data_url_image(body.imageBase64)
    else:
        pdf_bytes = await blobs.get_pdf(paper.gcsObjectPath)
        if not pdf_bytes:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="云端未找到该文献 PDF 原件，无法在服务端渲染页面图像",
            )
        image_bytes = await render_pdf_page_png(pdf_bytes, page_number)
        mime_type = "image/png"

    model_id, ocr_markdown = await perform_academic_ocr(
        settings=settings,
        image_bytes=image_bytes,
        mime_type=mime_type,
        tier=body.modelTier,
    )
    updated_page = await repo.update_page_ocr(
        user.user_id,
        paper_id,
        page_number,
        ocr_markdown,
        model_id,
    )

    if body.translateAfter:
        trans_model, stream = await stream_academic_translation(
            settings=settings,
            source_text=ocr_markdown,
            glossary=paper.glossary,
            tier=body.modelTier,
        )
        pieces = [chunk async for chunk in stream]
        final_md = clean_model_markdown("".join(pieces))
        if final_md:
            updated_page = await repo.update_page_translation(
                user.user_id,
                paper_id,
                page_number,
                final_md,
                trans_model,
            )

    return updated_page
