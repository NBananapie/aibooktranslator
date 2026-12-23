"""存储抽象接口定义（文献库、页面、书摘批注、ADK 会话与 PDF 对象存储）。"""

from __future__ import annotations

from typing import Any, Protocol

from app.models import ClipRecord, PageRecord, PaperPatchRequest, PaperRecord, ReadingStatus


class BlobStore(Protocol):
    async def put_pdf(self, object_path: str, data: bytes) -> None: ...

    async def get_pdf(self, object_path: str) -> bytes | None: ...

    async def delete_pdf(self, object_path: str) -> None: ...


class LiteratureRepository(Protocol):
    # ---- Papers ----
    async def list_papers(
        self,
        user_id: str,
        *,
        status: ReadingStatus | None = None,
        tag: str | None = None,
        query: str | None = None,
        since: int = 0,
    ) -> list[PaperRecord]: ...

    async def get_paper(self, user_id: str, paper_id: str) -> PaperRecord | None: ...

    async def get_paper_by_fingerprint(self, user_id: str, fingerprint: str) -> PaperRecord | None: ...

    async def save_paper(self, user_id: str, paper: PaperRecord) -> PaperRecord: ...

    async def patch_paper(
        self,
        user_id: str,
        paper_id: str,
        patch: PaperPatchRequest,
    ) -> PaperRecord | None: ...

    async def delete_paper(self, user_id: str, paper_id: str) -> bool: ...

    # ---- Pages ----
    async def upsert_pages_batch(
        self,
        user_id: str,
        paper_id: str,
        pages: list[PageRecord],
    ) -> None: ...

    async def get_page(self, user_id: str, paper_id: str, page_number: int) -> PageRecord | None: ...

    async def get_pages(
        self,
        user_id: str,
        paper_id: str,
        page_numbers: list[int] | None = None,
        *,
        since: int = 0,
    ) -> list[PageRecord]: ...

    async def update_page_translation(
        self,
        user_id: str,
        paper_id: str,
        page_number: int,
        translation_markdown: str,
        model_used: str,
    ) -> PageRecord: ...

    async def update_page_ocr(
        self,
        user_id: str,
        paper_id: str,
        page_number: int,
        ocr_markdown: str,
        model_used: str,
    ) -> PageRecord: ...

    async def search_paper_pages(
        self,
        user_id: str,
        paper_id: str,
        query: str,
        limit: int = 5,
    ) -> list[dict[str, Any]]: ...

    async def search_library(
        self,
        user_id: str,
        query: str,
        tag: str | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]: ...

    # ---- Clips ----
    async def list_clips(
        self,
        user_id: str,
        paper_id: str,
        *,
        since: int = 0,
        include_deleted: bool = False,
    ) -> list[ClipRecord]: ...

    async def upsert_clip(
        self,
        user_id: str,
        paper_id: str,
        clip: ClipRecord,
    ) -> ClipRecord: ...

    async def soft_delete_clip(
        self,
        user_id: str,
        paper_id: str,
        clip_id: str,
    ) -> ClipRecord | None: ...

    # ---- ADK Sessions ----
    async def save_adk_session(
        self,
        user_id: str,
        session_id: str,
        doc: dict[str, Any],
    ) -> None: ...

    async def get_adk_session(
        self,
        user_id: str,
        session_id: str,
    ) -> dict[str, Any] | None: ...

    async def list_adk_sessions(
        self,
        user_id: str,
        *,
        paper_id: str | None = None,
    ) -> list[dict[str, Any]]: ...

    async def delete_adk_session(
        self,
        user_id: str,
        session_id: str,
    ) -> bool: ...

    async def append_adk_event(
        self,
        user_id: str,
        session_id: str,
        event_doc: dict[str, Any],
        session_updates: dict[str, Any],
    ) -> None: ...

    async def list_adk_events(
        self,
        user_id: str,
        session_id: str,
    ) -> list[dict[str, Any]]: ...

    # ---- User Settings ----
    async def get_user_settings(self, user_id: str) -> dict[str, Any]: ...

    async def save_user_settings(self, user_id: str, settings_doc: dict[str, Any]) -> None: ...
