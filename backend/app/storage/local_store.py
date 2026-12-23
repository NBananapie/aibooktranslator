"""本地文件与内存存储实现（供本地免云开发、CI 单测与端到端渲染核验使用）。"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

from app.models import ClipRecord, PageRecord, PaperPatchRequest, PaperRecord, ReadingStatus


def _now_ms() -> int:
    return int(time.time() * 1000)


def _extract_snippet(text: str, query: str, radius: int = 140) -> str:
    lower = text.lower()
    terms = [t for t in query.lower().split() if t]
    pos = -1
    for term in terms:
        pos = lower.find(term)
        if pos >= 0:
            break
    if pos < 0:
        return text[: radius * 2].strip()
    start = max(0, pos - radius)
    end = min(len(text), pos + radius)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(text) else ""
    return f"{prefix}{text[start:end].strip()}{suffix}"


def _score_match(text: str, query: str) -> int:
    if not text or not query.strip():
        return 0
    lower = text.lower()
    q_lower = query.strip().lower()
    score = 0
    if q_lower in lower:
        score += 5 * lower.count(q_lower)
    for token in q_lower.split():
        if len(token) >= 2 and token in lower:
            score += lower.count(token)
    return score


class LocalBlobStore:
    def __init__(self, root_dir: Path) -> None:
        self._root = root_dir / "blobs"
        self._root.mkdir(parents=True, exist_ok=True)

    def _resolve(self, object_path: str) -> Path:
        safe = Path(object_path.lstrip("/\\"))
        full = (self._root / safe).resolve()
        if not full.is_relative_to(self._root.resolve()):
            raise ValueError("非法对象路径")
        return full

    async def put_pdf(self, object_path: str, data: bytes) -> None:
        target = self._resolve(object_path)
        target.parent.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(target.write_bytes, data)

    async def get_pdf(self, object_path: str) -> bytes | None:
        target = self._resolve(object_path)
        if not target.exists():
            return None
        return await asyncio.to_thread(target.read_bytes)

    async def delete_pdf(self, object_path: str) -> None:
        target = self._resolve(object_path)
        if target.exists():
            await asyncio.to_thread(target.unlink, missing_ok=True)


class LocalLiteratureRepository:
    def __init__(self, root_dir: Path) -> None:
        self._root = root_dir / "db"
        self._root.mkdir(parents=True, exist_ok=True)
        self._lock = asyncio.Lock()
        self._state_file = self._root / "state.json"
        self._data: dict[str, Any] = self._load_initial()

    def _load_initial(self) -> dict[str, Any]:
        if self._state_file.exists():
            try:
                return json.loads(self._state_file.read_text(encoding="utf-8"))
            except Exception:
                pass
        return {"users": {}}

    async def _flush(self) -> None:
        raw = json.dumps(self._data, ensure_ascii=False, indent=2)
        await asyncio.to_thread(self._state_file.write_text, raw, "utf-8")

    def _user_bucket(self, user_id: str) -> dict[str, Any]:
        users = self._data.setdefault("users", {})
        return users.setdefault(
            user_id,
            {"papers": {}, "pages": {}, "clips": {}, "sessions": {}, "events": {}, "settings": {}},
        )

    def _refresh_counts(self, bucket: dict[str, Any], paper_id: str) -> None:
        paper_dict = bucket["papers"].get(paper_id)
        if not paper_dict:
            return
        pages_map: dict[str, dict[str, Any]] = bucket["pages"].get(paper_id, {})
        clips_map: dict[str, dict[str, Any]] = bucket["clips"].get(paper_id, {})
        paper_dict["translatedPageCount"] = sum(
            1 for p in pages_map.values() if (p.get("translationMarkdown") or "").strip()
        )
        paper_dict["clipCount"] = sum(
            1 for c in clips_map.values() if not c.get("deletedAt")
        )

    async def list_papers(
        self,
        user_id: str,
        *,
        status: ReadingStatus | None = None,
        tag: str | None = None,
        query: str | None = None,
        since: int = 0,
    ) -> list[PaperRecord]:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            results: list[PaperRecord] = []
            q = (query or "").strip().lower()
            for pid, raw in bucket["papers"].items():
                self._refresh_counts(bucket, pid)
                rec = PaperRecord.model_validate(raw)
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
                        pages_map = bucket["pages"].get(pid, {})
                        page_hit = any(
                            q in (p.get("sourceText", "") + " " + p.get("translationMarkdown", "")).lower()
                            for p in pages_map.values()
                        )
                        if not page_hit:
                            continue
                results.append(rec)
            results.sort(key=lambda r: max(r.lastReadTime, r.updatedAt), reverse=True)
            return results

    async def get_paper(self, user_id: str, paper_id: str) -> PaperRecord | None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            raw = bucket["papers"].get(paper_id)
            if not raw:
                return None
            self._refresh_counts(bucket, paper_id)
            return PaperRecord.model_validate(raw)

    async def get_paper_by_fingerprint(self, user_id: str, fingerprint: str) -> PaperRecord | None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            for pid, raw in bucket["papers"].items():
                if raw.get("fingerprint") == fingerprint:
                    self._refresh_counts(bucket, pid)
                    return PaperRecord.model_validate(raw)
            return None

    async def save_paper(self, user_id: str, paper: PaperRecord) -> PaperRecord:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            bucket["papers"][paper.id] = paper.model_dump()
            self._refresh_counts(bucket, paper.id)
            await self._flush()
            return PaperRecord.model_validate(bucket["papers"][paper.id])

    async def patch_paper(
        self,
        user_id: str,
        paper_id: str,
        patch: PaperPatchRequest,
    ) -> PaperRecord | None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            raw = bucket["papers"].get(paper_id)
            if not raw:
                return None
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
            self._refresh_counts(bucket, paper_id)
            await self._flush()
            return PaperRecord.model_validate(raw)

    async def delete_paper(self, user_id: str, paper_id: str) -> bool:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            if paper_id not in bucket["papers"]:
                return False
            bucket["papers"].pop(paper_id, None)
            bucket["pages"].pop(paper_id, None)
            bucket["clips"].pop(paper_id, None)
            stale_sids = [
                sid for sid, s in bucket["sessions"].items() if s.get("paperId") == paper_id
            ]
            for sid in stale_sids:
                bucket["sessions"].pop(sid, None)
                bucket["events"].pop(sid, None)
            await self._flush()
            return True

    async def upsert_pages_batch(
        self,
        user_id: str,
        paper_id: str,
        pages: list[PageRecord],
    ) -> None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            paper_pages = bucket["pages"].setdefault(paper_id, {})
            for page in pages:
                key = str(page.pageNumber)
                existing = paper_pages.get(key)
                if existing:
                    merged = PageRecord.model_validate(existing)
                    if page.sourceText:
                        merged.sourceText = page.sourceText
                    if page.translationMarkdown:
                        merged.translationMarkdown = page.translationMarkdown
                    if page.ocrMarkdown:
                        merged.ocrMarkdown = page.ocrMarkdown
                    merged.hasFigures = page.hasFigures or merged.hasFigures
                    merged.updatedAt = max(merged.updatedAt, page.updatedAt or _now_ms())
                    paper_pages[key] = merged.model_dump()
                else:
                    paper_pages[key] = page.model_dump()
            self._refresh_counts(bucket, paper_id)
            await self._flush()

    async def get_page(self, user_id: str, paper_id: str, page_number: int) -> PageRecord | None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            raw = bucket["pages"].get(paper_id, {}).get(str(page_number))
            return PageRecord.model_validate(raw) if raw else None

    async def get_pages(
        self,
        user_id: str,
        paper_id: str,
        page_numbers: list[int] | None = None,
        *,
        since: int = 0,
    ) -> list[PageRecord]:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            paper_pages = bucket["pages"].get(paper_id, {})
            target_set = set(page_numbers) if page_numbers is not None else None
            out: list[PageRecord] = []
            for raw in paper_pages.values():
                rec = PageRecord.model_validate(raw)
                if target_set is not None and rec.pageNumber not in target_set:
                    continue
                if since > 0 and rec.updatedAt <= since:
                    continue
                out.append(rec)
            out.sort(key=lambda p: p.pageNumber)
            return out

    async def update_page_translation(
        self,
        user_id: str,
        paper_id: str,
        page_number: int,
        translation_markdown: str,
        model_used: str,
    ) -> PageRecord:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            paper_pages = bucket["pages"].setdefault(paper_id, {})
            key = str(page_number)
            now = _now_ms()
            raw = paper_pages.get(key) or {"pageNumber": page_number}
            raw["translationMarkdown"] = translation_markdown
            raw["modelUsed"] = model_used
            raw["updatedAt"] = now
            paper_pages[key] = raw
            if paper_id in bucket["papers"]:
                bucket["papers"][paper_id]["updatedAt"] = now
                self._refresh_counts(bucket, paper_id)
            await self._flush()
            return PageRecord.model_validate(raw)

    async def update_page_ocr(
        self,
        user_id: str,
        paper_id: str,
        page_number: int,
        ocr_markdown: str,
        model_used: str,
    ) -> PageRecord:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            paper_pages = bucket["pages"].setdefault(paper_id, {})
            key = str(page_number)
            now = _now_ms()
            raw = paper_pages.get(key) or {"pageNumber": page_number}
            raw["ocrMarkdown"] = ocr_markdown
            raw["modelUsed"] = model_used
            raw["updatedAt"] = now
            paper_pages[key] = raw
            if paper_id in bucket["papers"]:
                bucket["papers"][paper_id]["updatedAt"] = now
            await self._flush()
            return PageRecord.model_validate(raw)

    async def search_paper_pages(
        self,
        user_id: str,
        paper_id: str,
        query: str,
        limit: int = 5,
    ) -> list[dict[str, Any]]:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            paper_pages = bucket["pages"].get(paper_id, {})
            scored: list[tuple[int, int, str]] = []
            for raw in paper_pages.values():
                combined = "\n".join(
                    filter(
                        None,
                        [
                            raw.get("translationMarkdown", ""),
                            raw.get("ocrMarkdown", ""),
                            raw.get("sourceText", ""),
                        ],
                    )
                )
                score = _score_match(combined, query)
                if score > 0:
                    scored.append((score, int(raw["pageNumber"]), combined))
            scored.sort(key=lambda item: (-item[0], item[1]))
            return [
                {
                    "pageNumber": page_num,
                    "score": score,
                    "snippet": _extract_snippet(text, query),
                }
                for score, page_num, text in scored[: max(1, limit)]
            ]

    async def search_library(
        self,
        user_id: str,
        query: str,
        tag: str | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            hits: list[tuple[int, dict[str, Any]]] = []
            for pid, p_raw in bucket["papers"].items():
                if tag and tag not in p_raw.get("tags", []):
                    continue
                meta_text = f"{p_raw.get('title', '')} {p_raw.get('abstract', '')}"
                best_score = _score_match(meta_text, query) * 2
                best_page = 1
                best_snippet = p_raw.get("abstract", "")[:240]
                for pg_raw in bucket["pages"].get(pid, {}).values():
                    combined = f"{pg_raw.get('translationMarkdown', '')}\n{pg_raw.get('sourceText', '')}"
                    sc = _score_match(combined, query)
                    if sc > best_score:
                        best_score = sc
                        best_page = int(pg_raw["pageNumber"])
                        best_snippet = _extract_snippet(combined, query)
                for cl_raw in bucket["clips"].get(pid, {}).values():
                    if cl_raw.get("deletedAt"):
                        continue
                    clip_text = f"{cl_raw.get('text', '')} {cl_raw.get('note', '')}"
                    sc = _score_match(clip_text, query) * 2
                    if sc > best_score:
                        best_score = sc
                        best_page = int(cl_raw["pageNumber"])
                        best_snippet = _extract_snippet(clip_text, query)
                if best_score > 0:
                    hits.append(
                        (
                            best_score,
                            {
                                "paperId": pid,
                                "title": p_raw.get("title", ""),
                                "tags": p_raw.get("tags", []),
                                "matchedPage": best_page,
                                "snippet": best_snippet,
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
        async with self._lock:
            bucket = self._user_bucket(user_id)
            clips_map = bucket["clips"].get(paper_id, {})
            out: list[ClipRecord] = []
            for raw in clips_map.values():
                rec = ClipRecord.model_validate(raw)
                if not include_deleted and rec.deletedAt is not None:
                    continue
                if since > 0 and rec.updatedAt <= since:
                    continue
                out.append(rec)
            out.sort(key=lambda c: c.createdAt, reverse=True)
            return out

    async def upsert_clip(
        self,
        user_id: str,
        paper_id: str,
        clip: ClipRecord,
    ) -> ClipRecord:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            clips_map = bucket["clips"].setdefault(paper_id, {})
            clips_map[clip.id] = clip.model_dump()
            if paper_id in bucket["papers"]:
                bucket["papers"][paper_id]["updatedAt"] = clip.updatedAt
                self._refresh_counts(bucket, paper_id)
            await self._flush()
            return clip

    async def soft_delete_clip(
        self,
        user_id: str,
        paper_id: str,
        clip_id: str,
    ) -> ClipRecord | None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            clips_map = bucket["clips"].get(paper_id, {})
            raw = clips_map.get(clip_id)
            if not raw:
                return None
            now = _now_ms()
            raw["deletedAt"] = now
            raw["updatedAt"] = now
            if paper_id in bucket["papers"]:
                bucket["papers"][paper_id]["updatedAt"] = now
                self._refresh_counts(bucket, paper_id)
            await self._flush()
            return ClipRecord.model_validate(raw)

    async def save_adk_session(
        self,
        user_id: str,
        session_id: str,
        doc: dict[str, Any],
    ) -> None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            bucket["sessions"][session_id] = dict(doc)
            bucket["events"].setdefault(session_id, [])
            await self._flush()

    async def get_adk_session(
        self,
        user_id: str,
        session_id: str,
    ) -> dict[str, Any] | None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            doc = bucket["sessions"].get(session_id)
            return dict(doc) if doc else None

    async def list_adk_sessions(
        self,
        user_id: str,
        *,
        paper_id: str | None = None,
    ) -> list[dict[str, Any]]:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            items = [
                dict(doc)
                for doc in bucket["sessions"].values()
                if paper_id is None or doc.get("paperId") == paper_id
            ]
            items.sort(key=lambda d: d.get("updatedAt", 0), reverse=True)
            return items

    async def delete_adk_session(
        self,
        user_id: str,
        session_id: str,
    ) -> bool:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            existed = session_id in bucket["sessions"]
            bucket["sessions"].pop(session_id, None)
            bucket["events"].pop(session_id, None)
            if existed:
                await self._flush()
            return existed

    async def append_adk_event(
        self,
        user_id: str,
        session_id: str,
        event_doc: dict[str, Any],
        session_updates: dict[str, Any],
    ) -> None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            events_list = bucket["events"].setdefault(session_id, [])
            events_list.append(dict(event_doc))
            if session_id in bucket["sessions"]:
                bucket["sessions"][session_id].update(session_updates)
            await self._flush()

    async def list_adk_events(
        self,
        user_id: str,
        session_id: str,
    ) -> list[dict[str, Any]]:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            return [dict(e) for e in bucket["events"].get(session_id, [])]

    async def get_user_settings(self, user_id: str) -> dict[str, Any]:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            return dict(bucket.get("settings") or {})

    async def save_user_settings(self, user_id: str, settings_doc: dict[str, Any]) -> None:
        async with self._lock:
            bucket = self._user_bucket(user_id)
            bucket["settings"] = dict(settings_doc)
            await self._flush()
