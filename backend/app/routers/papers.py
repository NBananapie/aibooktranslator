"""文献库管理、PDF 上传/ArXiv 导入、PDF 流式读取、书摘批注与增量同步接口。"""

from __future__ import annotations

import json
import time
import uuid

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)

from app.auth import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.models import (
    ClipPatchRequest,
    ClipRecord,
    ClipUpsertRequest,
    ImportUrlRequest,
    PaperPatchRequest,
    PaperRecord,
    PaperSyncResponse,
    ReadingStatus,
    SessionSummary,
)
from app.services.pdf_ingest import (
    detect_document_category,
    fetch_paper_from_url_or_arxiv,
    parse_pdf_bytes,
)
from app.storage import get_blob_store, get_repository
from app.storage.base import BlobStore, LiteratureRepository

router = APIRouter(prefix="/api/papers", tags=["papers"])


def _now_ms() -> int:
    return int(time.time() * 1000)


async def _require_paper(
    repo: LiteratureRepository,
    user_id: str,
    paper_id: str,
) -> PaperRecord:
    paper = await repo.get_paper(user_id, paper_id)
    if not paper:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定文献")
    return paper


@router.get("", response_model=list[PaperRecord])
async def list_papers(
    status_filter: ReadingStatus | None = Query(default=None, alias="status"),
    tag: str | None = Query(default=None),
    q: str | None = Query(default=None),
    since: int = Query(default=0, ge=0),
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
) -> list[PaperRecord]:
    return await repo.list_papers(
        user.user_id,
        status=status_filter,
        tag=tag,
        query=q,
        since=since,
    )


@router.post("/upload", response_model=PaperRecord)
async def upload_paper(
    file: UploadFile = File(...),
    tags_json: str = Form(default="[]"),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    repo: LiteratureRepository = Depends(get_repository),
    blobs: BlobStore = Depends(get_blob_store),
) -> PaperRecord:
    filename = (file.filename or "paper.pdf").strip()
    if not filename.lower().endswith(".pdf"):
        filename = f"{filename}.pdf"

    pdf_bytes = await file.read(settings.max_pdf_bytes + 1)
    if not pdf_bytes:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="上传文件为空")
    if len(pdf_bytes) > settings.max_pdf_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="PDF 体积超过系统允许上限",
        )

    parsed = await parse_pdf_bytes(pdf_bytes, filename)
    existing = await repo.get_paper_by_fingerprint(user.user_id, parsed.fingerprint)
    if existing:
        return existing

    try:
        raw_tags = json.loads(tags_json)
        tags = sorted({str(t).strip() for t in raw_tags if str(t).strip()}) if isinstance(raw_tags, list) else []
    except Exception:
        tags = []

    now = _now_ms()
    paper_id = str(uuid.uuid4())
    object_path = f"users/{user.user_id}/papers/{paper_id}.pdf"
    await blobs.put_pdf(object_path, pdf_bytes)

    paper = PaperRecord(
        id=paper_id,
        fingerprint=parsed.fingerprint,
        title=parsed.title,
        filename=filename,
        docCategory=parsed.doc_category,
        authors=parsed.authors,
        tags=tags,
        readingStatus="unread",
        totalPages=parsed.total_pages,
        lastReadPage=1,
        lastReadTime=now,
        toc=parsed.toc,
        gcsObjectPath=object_path,
        createdAt=now,
        updatedAt=now,
    )
    await repo.save_paper(user.user_id, paper)
    await repo.upsert_pages_batch(user.user_id, paper_id, parsed.pages)
    return paper


@router.post("/import-url", response_model=PaperRecord)
async def import_paper_from_url(
    body: ImportUrlRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    repo: LiteratureRepository = Depends(get_repository),
    blobs: BlobStore = Depends(get_blob_store),
) -> PaperRecord:
    remote = await fetch_paper_from_url_or_arxiv(body.urlOrArxiv, settings.max_pdf_bytes)
    parsed = await parse_pdf_bytes(remote.pdf_bytes, remote.filename)

    existing = await repo.get_paper_by_fingerprint(user.user_id, parsed.fingerprint)
    if existing:
        return existing

    now = _now_ms()
    paper_id = str(uuid.uuid4())
    object_path = f"users/{user.user_id}/papers/{paper_id}.pdf"
    await blobs.put_pdf(object_path, remote.pdf_bytes)

    merged_tags = sorted({*(remote.tags or []), *(t.strip() for t in body.tags if t.strip())})
    doc_cat = detect_document_category(parsed.pages, remote.source_url)
    paper = PaperRecord(
        id=paper_id,
        fingerprint=parsed.fingerprint,
        title=remote.title or parsed.title,
        filename=remote.filename,
        docCategory=doc_cat,
        authors=remote.authors or parsed.authors,
        abstract=remote.abstract,
        sourceUrl=remote.source_url,
        tags=merged_tags,
        readingStatus="unread",
        totalPages=parsed.total_pages,
        lastReadPage=1,
        lastReadTime=now,
        toc=parsed.toc,
        gcsObjectPath=object_path,
        createdAt=now,
        updatedAt=now,
    )
    await repo.save_paper(user.user_id, paper)
    await repo.upsert_pages_batch(user.user_id, paper_id, parsed.pages)
    return paper


@router.get("/{paper_id}", response_model=PaperRecord)
async def get_paper(
    paper_id: str,
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
) -> PaperRecord:
    return await _require_paper(repo, user.user_id, paper_id)


@router.patch("/{paper_id}", response_model=PaperRecord)
async def update_paper(
    paper_id: str,
    patch: PaperPatchRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
) -> PaperRecord:
    updated = await repo.patch_paper(user.user_id, paper_id, patch)
    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定文献")
    return updated


@router.delete("/{paper_id}")
async def delete_paper(
    paper_id: str,
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
    blobs: BlobStore = Depends(get_blob_store),
) -> dict[str, bool]:
    paper = await _require_paper(repo, user.user_id, paper_id)
    if paper.gcsObjectPath:
        await blobs.delete_pdf(paper.gcsObjectPath)
    await repo.delete_paper(user.user_id, paper_id)
    return {"deleted": True}


@router.get("/{paper_id}/pdf")
async def download_paper_pdf(
    paper_id: str,
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
    blobs: BlobStore = Depends(get_blob_store),
) -> Response:
    paper = await _require_paper(repo, user.user_id, paper_id)
    pdf_bytes = await blobs.get_pdf(paper.gcsObjectPath)
    if pdf_bytes is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="云端未找到该文献的 PDF 原件")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "ETag": f'"{paper.fingerprint}"',
            "Cache-Control": "private, max-age=31536000, immutable",
        },
    )


@router.get("/{paper_id}/sync", response_model=PaperSyncResponse)
async def sync_paper_state(
    paper_id: str,
    since: int = Query(default=0, ge=0),
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
) -> PaperSyncResponse:
    server_time = _now_ms()
    paper = await _require_paper(repo, user.user_id, paper_id)
    pages = await repo.get_pages(user.user_id, paper_id, since=since)
    clips = await repo.list_clips(
        user.user_id,
        paper_id,
        since=since,
        include_deleted=since > 0,
    )
    raw_sessions = await repo.list_adk_sessions(user.user_id, paper_id=paper_id)
    sessions = [
        SessionSummary(
            id=str(s.get("id", "")),
            paperId=paper_id,
            title=str(s.get("title") or "文献研读会话"),
            createdAt=int(s.get("createdAt") or server_time),
            updatedAt=int(s.get("updatedAt") or server_time),
            messageCount=int(s.get("messageCount") or 0),
        )
        for s in raw_sessions
        if s.get("id")
    ]
    return PaperSyncResponse(
        paper=paper,
        pages=pages,
        clips=clips,
        sessions=sessions,
        serverTime=server_time,
    )


@router.post("/{paper_id}/clips", response_model=ClipRecord)
async def create_or_upsert_clip(
    paper_id: str,
    body: ClipUpsertRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
) -> ClipRecord:
    await _require_paper(repo, user.user_id, paper_id)
    now = _now_ms()
    clip = ClipRecord(
        id=body.id or str(uuid.uuid4()),
        pageNumber=body.pageNumber,
        text=body.text.strip(),
        sourceText=body.sourceText.strip(),
        note=body.note.strip(),
        createdAt=now,
        updatedAt=now,
    )
    return await repo.upsert_clip(user.user_id, paper_id, clip)


@router.patch("/{paper_id}/clips/{clip_id}", response_model=ClipRecord)
async def update_clip_note(
    paper_id: str,
    clip_id: str,
    body: ClipPatchRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
) -> ClipRecord:
    await _require_paper(repo, user.user_id, paper_id)
    existing_list = await repo.list_clips(user.user_id, paper_id, include_deleted=False)
    target = next((c for c in existing_list if c.id == clip_id), None)
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定书摘")
    now = _now_ms()
    updated = target.model_copy(
        update={
            "note": body.note.strip() if body.note is not None else target.note,
            "text": body.text.strip() if body.text is not None else target.text,
            "updatedAt": now,
        }
    )
    return await repo.upsert_clip(user.user_id, paper_id, updated)


@router.delete("/{paper_id}/clips/{clip_id}")
async def remove_clip(
    paper_id: str,
    clip_id: str,
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
) -> dict[str, bool]:
    deleted = await repo.soft_delete_clip(user.user_id, paper_id, clip_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定书摘")
    return {"deleted": True}
