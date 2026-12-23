"""单页流式翻译与多模态视觉版面/公式 OCR 路由（支持 GCP / AI Studio / Agnes 与思考深度）。"""

from __future__ import annotations

from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, HTTPException, Path, status
from fastapi.responses import StreamingResponse

from app.auth import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.models import OcrPageRequest, PageRecord, TranslatePageRequest
from app.routers.settings import load_user_llm_settings
from app.services.gemini_service import (
    clean_model_markdown,
    decode_data_url_image,
    perform_vision_ocr,
    resolve_llm_runtime,
    stream_page_translation,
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
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定读物")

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
            detail="本页无可用文字层，请先执行版面文字识别",
        )

    prev_tail = body.previousPageTail.strip()
    if not prev_tail and page_number > 1:
        prev_page = await repo.get_page(user.user_id, paper_id, page_number - 1)
        if prev_page and prev_page.sourceText:
            prev_tail = prev_page.sourceText[-400:]

    stored_llm = await load_user_llm_settings(repo, user.user_id, settings)
    runtime = resolve_llm_runtime(
        settings,
        stored_llm,
        provider_override=body.provider,
        model_override=body.model,
        thinking_override=body.thinkingLevel,
        tier_fallback=body.modelTier,
    )
    effective_prompt = body.customPrompt.strip() or stored_llm.customPrompt.strip()

    model_id, upstream_gen = await stream_page_translation(
        settings=settings,
        runtime=runtime,
        source_text=source_text,
        doc_category=paper.docCategory,
        previous_page_tail=prev_tail,
        target_language=body.targetLanguage,
        glossary=paper.glossary,
        custom_prompt=effective_prompt,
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
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定读物")

    if body.imageBase64 and body.imageBase64.strip():
        image_bytes, mime_type = decode_data_url_image(body.imageBase64)
    else:
        pdf_bytes = await blobs.get_pdf(paper.gcsObjectPath)
        if not pdf_bytes:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="云端未找到该读物 PDF 原件",
            )
        image_bytes = await render_pdf_page_png(pdf_bytes, page_number)
        mime_type = "image/png"

    stored_llm = await load_user_llm_settings(repo, user.user_id, settings)
    runtime = resolve_llm_runtime(
        settings,
        stored_llm,
        provider_override=body.provider,
        model_override=body.model,
        thinking_override=body.thinkingLevel,
        tier_fallback=body.modelTier,
    )

    model_id, ocr_markdown = await perform_vision_ocr(
        settings=settings,
        runtime=runtime,
        image_bytes=image_bytes,
        mime_type=mime_type,
    )
    updated_page = await repo.update_page_ocr(
        user.user_id,
        paper_id,
        page_number,
        ocr_markdown,
        model_id,
    )

    if body.translateAfter:
        trans_model, stream = await stream_page_translation(
            settings=settings,
            runtime=runtime,
            source_text=ocr_markdown,
            doc_category=paper.docCategory,
            glossary=paper.glossary,
            custom_prompt=stored_llm.customPrompt,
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
