"""Google Cloud Storage (GCS) 与 Cloud Firestore Native 生产存储实现。"""

from __future__ import annotations

import asyncio
import time
from typing import Any

from google.cloud import firestore, storage

from app.models import ClipRecord, PageRecord, PaperPatchRequest, PaperRecord, ReadingStatus
from app.storage.local_store import _extract_snippet, _score_match


def _now_ms() -> int:
    return int(time.time() * 1000)


class GcsBlobStore:
    def __init__(self, project_id: str, bucket_name: str) -> None:
        self._client = storage.Client(project=project_id or None)
        self._bucket = self._client.bucket(bucket_name)

    async def put_pdf(self, object_path: str, data: bytes) -> None:
        def _upload() -> None:
            blob = self._bucket.blob(object_path)
            blob.upload_from_string(data, content_type="application/pdf")

        await asyncio.to_thread(_upload)

    async def get_pdf(self, object_path: str) -> bytes | None:
        def _download() -> bytes | None:
            blob = self._bucket.blob(object_path)
            if not blob.exists():
                return None
            return blob.download_as_bytes()

        return await asyncio.to_thread(_download)

    async def delete_pdf(self, object_path: str) -> None:
        def _delete() -> None:
            blob = self._bucket.blob(object_path)
            if blob.exists():
                blob.delete()

        await asyncio.to_thread(_delete)


class FirestoreLiteratureRepository:
    def __init__(self, project_id: str, database: str = "(default)") -> None:
        self._db = firestore.AsyncClient(project=project_id or None, database=database)

    def _user_ref(self, user_id: str) -> firestore.AsyncDocumentReference:
        return self._db.collection("users").document(user_id)

    def _papers_col(self, user_id: str) -> firestore.AsyncCollectionReference:
        return self._user_ref(user_id).collection("papers")

    def _pages_col(self, user_id: str, paper_id: str) -> firestore.AsyncCollectionReference:
        return self._papers_col(user_id).document(paper_id).collection("pages")

    def _clips_col(self, user_id: str, paper_id: str) -> firestore.AsyncCollectionReference:
        return self._papers_col(user_id).document(paper_id).collection("clips")

    def _sessions_col(self, user_id: str) -> firestore.AsyncCollectionReference:
        return self._user_ref(user_id).collection("adk_sessions")

    async def list_papers(
        self,
        user_id: str,
        *,
        status: ReadingStatus | None = None,
        tag: str | None = None,
        query: str | None = None,
        since: int = 0,
    ) -> list[PaperRecord]:
        docs = [doc async for doc in self._papers_col(user_id).stream()]
        q = (query or "").strip().lower()
        results: list[PaperRecord] = []
        for doc in docs:
            data = doc.to_dict() or {}
            rec = PaperRecord.model_validate(data)
            if since > 0 and rec.updatedAt <= since:
                continue
            if status and rec.readingStatus != status:
                continue
            if tag and tag not in rec.tags:
                continue
            if q:
                haystack = " ".join(
                    [rec.title, rec.filename, rec.abstract, " ".join(rec.authors), " ".join(rec.tags)]
                ).lower()
                if q not in haystack:
                    page_hits = await self.search_paper_pages(user_id, rec.id, q, limit=1)
                    if not page_hits:
                        continue
            results.append(rec)
        results.sort(key=lambda r: max(r.lastReadTime, r.updatedAt), reverse=True)
        return results

    async def get_paper(self, user_id: str, paper_id: str) -> PaperRecord | None:
        snap = await self._papers_col(user_id).document(paper_id).get()
        if not snap.exists:
            return None
        return PaperRecord.model_validate(snap.to_dict() or {})

    async def get_paper_by_fingerprint(self, user_id: str, fingerprint: str) -> PaperRecord | None:
        q = self._papers_col(user_id).where(
            filter=firestore.FieldFilter("fingerprint", "==", fingerprint)
        ).limit(1)
        docs = [doc async for doc in q.stream()]
        if not docs:
            return None
        return PaperRecord.model_validate(docs[0].to_dict() or {})

    async def save_paper(self, user_id: str, paper: PaperRecord) -> PaperRecord:
        await self._papers_col(user_id).document(paper.id).set(paper.model_dump())
        return paper

    async def patch_paper(
        self,
        user_id: str,
        paper_id: str,
        patch: PaperPatchRequest,
    ) -> PaperRecord | None:
        doc_ref = self._papers_col(user_id).document(paper_id)
        snap = await doc_ref.get()
        if not snap.exists:
            return None
        raw = snap.to_dict() or {}
        now = _now_ms()
        if patch.title is not None and patch.title.strip():
            raw["title"] = patch.title.strip()
        if patch.filename is not None and patch.filename.strip():
            raw["filename"] = patch.filename.strip()
        if patch.docCategory is not None:
            raw["docCategory"] = patch.docCategory
        if patch.tags is not None:
            raw["tags"] = sorted({t.strip() for t in patch.tags if t.strip()})
        if patch.readingStatus is not None:
            raw["readingStatus"] = patch.readingStatus
        if patch.lastReadPage is not None:
            raw["lastReadPage"] = patch.lastReadPage
            raw["lastReadTime"] = now
            if raw.get("readingStatus") == "unread" and patch.lastReadPage > 1:
                raw["readingStatus"] = "reading"
        if patch.glossary is not None:
            raw["glossary"] = {
                k.strip(): v.strip()
                for k, v in patch.glossary.items()
                if k.strip() and v.strip()
            }
        raw["updatedAt"] = now
        await doc_ref.set(raw)
        return PaperRecord.model_validate(raw)

    async def delete_paper(self, user_id: str, paper_id: str) -> bool:
        doc_ref = self._papers_col(user_id).document(paper_id)
        snap = await doc_ref.get()
        if not snap.exists:
            return False

        for sub_col in (self._pages_col(user_id, paper_id), self._clips_col(user_id, paper_id)):
            sub_docs = [d async for d in sub_col.stream()]
            for i in range(0, len(sub_docs), 400):
                batch = self._db.batch()
                for d in sub_docs[i : i + 400]:
                    batch.delete(d.reference)
                await batch.commit()

        sessions = await self.list_adk_sessions(user_id, paper_id=paper_id)
        for s in sessions:
            sid = str(s.get("id") or "")
            if sid:
                await self.delete_adk_session(user_id, sid)

        await doc_ref.delete()
        return True

    async def upsert_pages_batch(
        self,
        user_id: str,
        paper_id: str,
        pages: list[PageRecord],
    ) -> None:
        pages_col = self._pages_col(user_id, paper_id)
        for i in range(0, len(pages), 400):
            batch = self._db.batch()
            for page in pages[i : i + 400]:
                ref = pages_col.document(f"{page.pageNumber:05d}")
                batch.set(ref, page.model_dump(), merge=True)
            await batch.commit()

    async def get_page(self, user_id: str, paper_id: str, page_number: int) -> PageRecord | None:
        snap = await self._pages_col(user_id, paper_id).document(f"{page_number:05d}").get()
        if not snap.exists:
            return None
        return PageRecord.model_validate(snap.to_dict() or {})

    async def get_pages(
        self,
        user_id: str,
        paper_id: str,
        page_numbers: list[int] | None = None,
        *,
        since: int = 0,
    ) -> list[PageRecord]:
        pages_col = self._pages_col(user_id, paper_id)
        out: list[PageRecord] = []
        if page_numbers is not None:
            snaps = await asyncio.gather(
                *(pages_col.document(f"{p:05d}").get() for p in sorted(set(page_numbers)))
            )
            for snap in snaps:
                if snap.exists:
                    rec = PageRecord.model_validate(snap.to_dict() or {})
                    if since <= 0 or rec.updatedAt > since:
                        out.append(rec)
        else:
            q: Any = pages_col
            if since > 0:
                q = pages_col.where(filter=firestore.FieldFilter("updatedAt", ">", since))
            async for doc in q.stream():
                out.append(PageRecord.model_validate(doc.to_dict() or {}))
        out.sort(key=lambda p: p.pageNumber)
        return out

    async def _recount_translated_pages(self, user_id: str, paper_id: str, now: int) -> None:
        all_pages = await self.get_pages(user_id, paper_id)
        translated_count = sum(1 for p in all_pages if p.translationMarkdown.strip())
        await self._papers_col(user_id).document(paper_id).set(
            {"translatedPageCount": translated_count, "updatedAt": now},
            merge=True,
        )

    async def update_page_translation(
        self,
        user_id: str,
        paper_id: str,
        page_number: int,
        translation_markdown: str,
        model_used: str,
    ) -> PageRecord:
        now = _now_ms()
        ref = self._pages_col(user_id, paper_id).document(f"{page_number:05d}")
        await ref.set(
            {
                "pageNumber": page_number,
                "translationMarkdown": translation_markdown,
                "modelUsed": model_used,
                "updatedAt": now,
            },
            merge=True,
        )
        await self._recount_translated_pages(user_id, paper_id, now)
        snap = await ref.get()
        return PageRecord.model_validate(snap.to_dict() or {"pageNumber": page_number})

    async def update_page_ocr(
        self,
        user_id: str,
        paper_id: str,
        page_number: int,
        ocr_markdown: str,
        model_used: str,
    ) -> PageRecord:
        now = _now_ms()
        ref = self._pages_col(user_id, paper_id).document(f"{page_number:05d}")
        await ref.set(
            {
                "pageNumber": page_number,
                "ocrMarkdown": ocr_markdown,
                "modelUsed": model_used,
                "updatedAt": now,
            },
            merge=True,
        )
        await self._papers_col(user_id).document(paper_id).set({"updatedAt": now}, merge=True)
        snap = await ref.get()
        return PageRecord.model_validate(snap.to_dict() or {"pageNumber": page_number})

    async def search_paper_pages(
        self,
        user_id: str,
        paper_id: str,
        query: str,
        limit: int = 5,
    ) -> list[dict[str, Any]]:
        pages = await self.get_pages(user_id, paper_id)
        scored: list[tuple[int, int, str]] = []
        for p in pages:
            combined = "\n".join(filter(None, [p.translationMarkdown, p.ocrMarkdown, p.sourceText]))
            sc = _score_match(combined, query)
            if sc > 0:
                scored.append((sc, p.pageNumber, combined))
        scored.sort(key=lambda item: (-item[0], item[1]))
        return [
            {
                "pageNumber": pnum,
                "score": sc,
                "snippet": _extract_snippet(txt, query),
            }
            for sc, pnum, txt in scored[: max(1, limit)]
        ]

    async def search_library(
        self,
        user_id: str,
        query: str,
        tag: str | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        papers = await self.list_papers(user_id, tag=tag)
        hits: list[tuple[int, dict[str, Any]]] = []
        for paper in papers:
            meta_score = _score_match(f"{paper.title} {paper.abstract}", query) * 2
            page_hits = await self.search_paper_pages(user_id, paper.id, query, limit=1)
            best_page = page_hits[0]["pageNumber"] if page_hits else 1
            best_score = max(meta_score, page_hits[0]["score"] if page_hits else 0)
            snippet = page_hits[0]["snippet"] if page_hits else paper.abstract[:240]
            if best_score > 0:
                hits.append(
                    (
                        best_score,
                        {
                            "paperId": paper.id,
                            "title": paper.title,
                            "tags": paper.tags,
                            "matchedPage": best_page,
                            "snippet": snippet,
                        },
                    )
                )
        hits.sort(key=lambda item: -item[0])
        return [item[1] for item in hits[: max(1, limit)]]

    async def list_clips(
        self,
        user_id: str,
        paper_id: str,
        *,
        since: int = 0,
        include_deleted: bool = False,
    ) -> list[ClipRecord]:
        clips_col = self._clips_col(user_id, paper_id)
        q: Any = clips_col
        if since > 0:
            q = clips_col.where(filter=firestore.FieldFilter("updatedAt", ">", since))
        out: list[ClipRecord] = []
        async for doc in q.stream():
            rec = ClipRecord.model_validate(doc.to_dict() or {})
            if not include_deleted and rec.deletedAt is not None:
                continue
            out.append(rec)
        out.sort(key=lambda c: c.createdAt, reverse=True)
        return out

    async def _recount_active_clips(self, user_id: str, paper_id: str, now: int) -> None:
        active = await self.list_clips(user_id, paper_id, include_deleted=False)
        await self._papers_col(user_id).document(paper_id).set(
            {"clipCount": len(active), "updatedAt": now},
            merge=True,
        )

    async def upsert_clip(
        self,
        user_id: str,
        paper_id: str,
        clip: ClipRecord,
    ) -> ClipRecord:
        await self._clips_col(user_id, paper_id).document(clip.id).set(clip.model_dump())
        await self._recount_active_clips(user_id, paper_id, clip.updatedAt)
        return clip

    async def soft_delete_clip(
        self,
        user_id: str,
        paper_id: str,
        clip_id: str,
    ) -> ClipRecord | None:
        ref = self._clips_col(user_id, paper_id).document(clip_id)
        snap = await ref.get()
        if not snap.exists:
            return None
        now = _now_ms()
        raw = snap.to_dict() or {}
        raw["deletedAt"] = now
        raw["updatedAt"] = now
        await ref.set(raw)
        await self._recount_active_clips(user_id, paper_id, now)
        return ClipRecord.model_validate(raw)

    async def save_adk_session(
        self,
        user_id: str,
        session_id: str,
        doc: dict[str, Any],
    ) -> None:
        await self._sessions_col(user_id).document(session_id).set(doc)

    async def get_adk_session(
        self,
        user_id: str,
        session_id: str,
    ) -> dict[str, Any] | None:
        snap = await self._sessions_col(user_id).document(session_id).get()
        if not snap.exists:
            return None
        return snap.to_dict() or {}

    async def list_adk_sessions(
        self,
        user_id: str,
        *,
        paper_id: str | None = None,
    ) -> list[dict[str, Any]]:
        col: Any = self._sessions_col(user_id)
        if paper_id is not None:
            col = col.where(filter=firestore.FieldFilter("paperId", "==", paper_id))
        items = [doc.to_dict() or {} async for doc in col.stream()]
        items.sort(key=lambda d: d.get("updatedAt", 0), reverse=True)
        return items

    async def delete_adk_session(
        self,
        user_id: str,
        session_id: str,
    ) -> bool:
        sess_ref = self._sessions_col(user_id).document(session_id)
        snap = await sess_ref.get()
        if not snap.exists:
            return False
        events_docs = [d async for d in sess_ref.collection("events").stream()]
        for i in range(0, len(events_docs), 400):
            batch = self._db.batch()
            for d in events_docs[i : i + 400]:
                batch.delete(d.reference)
            await batch.commit()
        await sess_ref.delete()
        return True

    async def append_adk_event(
        self,
        user_id: str,
        session_id: str,
        event_doc: dict[str, Any],
        session_updates: dict[str, Any],
    ) -> None:
        sess_ref = self._sessions_col(user_id).document(session_id)
        seq = int(event_doc.get("seq", 0))
        event_id = f"{seq:06d}_{event_doc.get('id', 'evt')}"
        batch = self._db.batch()
        batch.set(sess_ref.collection("events").document(event_id), event_doc)
        batch.set(sess_ref, session_updates, merge=True)
        await batch.commit()

    async def list_adk_events(
        self,
        user_id: str,
        session_id: str,
    ) -> list[dict[str, Any]]:
        events_col = self._sessions_col(user_id).document(session_id).collection("events")
        items = [doc.to_dict() or {} async for doc in events_col.order_by("seq").stream()]
        return items

    async def get_user_settings(self, user_id: str) -> dict[str, Any]:
        snap = await self._user_ref(user_id).collection("profile").document("llm_settings").get()
        if not snap.exists:
            return {}
        return snap.to_dict() or {}

    async def save_user_settings(self, user_id: str, settings_doc: dict[str, Any]) -> None:
        await self._user_ref(user_id).collection("profile").document("llm_settings").set(settings_doc)
