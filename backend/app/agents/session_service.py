"""基于 LiteratureRepository (Firestore / Local) 的 ADK BaseSessionService 持久化实现。"""

from __future__ import annotations

import copy
import time
import uuid
from typing import Any

from google.adk.events import Event
from google.adk.sessions import BaseSessionService, Session
from google.adk.sessions.base_session_service import GetSessionConfig, ListSessionsResponse

from app.models import ChatMessageView, SessionDetail, SessionSummary
from app.storage.base import LiteratureRepository


def _now_sec() -> float:
    return time.time()


def _now_ms() -> int:
    return int(time.time() * 1000)


class RepositorySessionService(BaseSessionService):
    """将 ADK Session、State 与 Event 序列持久化至统一存储层，同时支持语音伴读转录归档。"""

    def __init__(self, repo: LiteratureRepository) -> None:
        self._repo = repo

    async def create_session(
        self,
        *,
        app_name: str,
        user_id: str,
        state: dict[str, Any] | None = None,
        session_id: str | None = None,
    ) -> Session:
        sid = (session_id or "").strip() or str(uuid.uuid4())
        now_s = _now_sec()
        now_m = int(now_s * 1000)
        clean_state = copy.deepcopy(state) if state else {}
        paper_id = str(clean_state.get("paper_id") or "")
        title = str(clean_state.get("session_title") or "新对话")

        doc = {
            "id": sid,
            "appName": app_name,
            "userId": user_id,
            "paperId": paper_id,
            "title": title,
            "state": clean_state,
            "createdAt": now_m,
            "updatedAt": now_m,
            "lastUpdateTime": now_s,
            "eventSeq": 0,
            "messageCount": 0,
            "voiceMessages": [],
        }
        await self._repo.save_adk_session(user_id, sid, doc)
        return Session(
            id=sid,
            app_name=app_name,
            user_id=user_id,
            state=clean_state,
            events=[],
            last_update_time=now_s,
        )

    async def get_session(
        self,
        *,
        app_name: str,
        user_id: str,
        session_id: str,
        config: GetSessionConfig | None = None,
    ) -> Session | None:
        doc = await self._repo.get_adk_session(user_id, session_id)
        if not doc or doc.get("appName") != app_name:
            return None

        raw_events = await self._repo.list_adk_events(user_id, session_id)
        events: list[Event] = []
        for item in raw_events:
            payload = item.get("event")
            if payload:
                try:
                    events.append(Event.model_validate(payload))
                except Exception:
                    continue

        if config and config.num_recent_events:
            events = events[-config.num_recent_events :]

        return Session(
            id=session_id,
            app_name=app_name,
            user_id=user_id,
            state=copy.deepcopy(doc.get("state") or {}),
            events=events,
            last_update_time=float(doc.get("lastUpdateTime") or _now_sec()),
        )

    async def list_sessions(
        self,
        *,
        app_name: str,
        user_id: str | None = None,
    ) -> ListSessionsResponse:
        if not user_id:
            return ListSessionsResponse(sessions=[])
        docs = await self._repo.list_adk_sessions(user_id)
        sessions = [
            Session(
                id=str(d["id"]),
                app_name=str(d.get("appName") or app_name),
                user_id=user_id,
                state=copy.deepcopy(d.get("state") or {}),
                events=[],
                last_update_time=float(d.get("lastUpdateTime") or 0.0),
            )
            for d in docs
            if d.get("appName") == app_name and d.get("id")
        ]
        return ListSessionsResponse(sessions=sessions)

    async def delete_session(
        self,
        *,
        app_name: str,
        user_id: str,
        session_id: str,
    ) -> None:
        doc = await self._repo.get_adk_session(user_id, session_id)
        if doc and doc.get("appName") == app_name:
            await self._repo.delete_adk_session(user_id, session_id)

    async def append_event(self, session: Session, event: Event) -> Event:
        if event.partial:
            return event

        updated_event = await super().append_event(session=session, event=event)
        doc = await self._repo.get_adk_session(session.user_id, session.id)
        if not doc:
            return updated_event

        next_seq = int(doc.get("eventSeq") or 0) + 1
        now_s = _now_sec()
        now_m = int(now_s * 1000)

        # 过滤掉临时二进制图像帧，避免撑爆数据库单文档上限
        dumped = updated_event.model_dump(mode="json", exclude_none=True, by_alias=True)
        content = dumped.get("content")
        if isinstance(content, dict) and isinstance(content.get("parts"), list):
            sanitized_parts = []
            for part in content["parts"]:
                if isinstance(part, dict) and "inlineData" in part:
                    mime = part["inlineData"].get("mimeType", "application/octet-stream")
                    sanitized_parts.append({"text": f"[已附带多模态输入: {mime}]"})
                elif isinstance(part, dict) and "inline_data" in part:
                    mime = part["inline_data"].get("mime_type", "application/octet-stream")
                    sanitized_parts.append({"text": f"[已附带多模态输入: {mime}]"})
                else:
                    sanitized_parts.append(part)
            content["parts"] = sanitized_parts

        is_visible_msg = self._extract_visible_text(dumped) != ""
        msg_count = int(doc.get("messageCount") or 0) + (1 if is_visible_msg else 0)

        title = str(doc.get("title") or "新对话")
        if title in {"新对话", "文献研读对话", "新建文献研读对话"} and dumped.get("author") == "user":
            first_txt = self._extract_visible_text(dumped)
            first_line = self._clean_user_display_prompt(first_txt)
            if first_line:
                title = first_line[:38]

        persisted_state = {
            k: v for k, v in session.state.items() if not str(k).startswith("temp:")
        }

        event_doc = {
            "id": updated_event.id or str(uuid.uuid4()),
            "seq": next_seq,
            "createdAt": now_m,
            "event": dumped,
        }
        session_updates = {
            "state": persisted_state,
            "eventSeq": next_seq,
            "messageCount": msg_count,
            "title": title,
            "updatedAt": now_m,
            "lastUpdateTime": now_s,
        }
        await self._repo.append_adk_event(
            session.user_id,
            session.id,
            event_doc,
            session_updates,
        )
        return updated_event

    async def append_voice_transcript_turn(
        self,
        *,
        user_id: str,
        session_id: str,
        role: str,
        text: str,
        tool_calls: list[str] | None = None,
    ) -> None:
        cleaned = text.strip()
        if not cleaned:
            return
        doc = await self._repo.get_adk_session(user_id, session_id)
        if not doc:
            return
        now_m = _now_ms()
        voice_msgs = list(doc.get("voiceMessages") or [])
        voice_msgs.append(
            {
                "id": str(uuid.uuid4()),
                "role": "user" if role == "user" else "assistant",
                "content": cleaned,
                "toolCalls": tool_calls or [],
                "modality": "voice",
                "createdAt": now_m,
            }
        )
        title = str(doc.get("title") or "新对话")
        if title in {"新对话", "文献研读对话", "新建文献研读对话"} and role == "user":
            title = cleaned[:38]
        doc["voiceMessages"] = voice_msgs
        doc["title"] = title
        doc["messageCount"] = int(doc.get("messageCount") or 0) + 1
        doc["updatedAt"] = now_m
        doc["lastUpdateTime"] = now_m / 1000.0
        await self._repo.save_adk_session(user_id, session_id, doc)

    async def list_paper_sessions(
        self,
        user_id: str,
        paper_id: str,
    ) -> list[SessionSummary]:
        docs = await self._repo.list_adk_sessions(user_id, paper_id=paper_id)
        return [
            SessionSummary(
                id=str(d["id"]),
                paperId=paper_id,
                title=str(d.get("title") or "文献研读对话"),
                createdAt=int(d.get("createdAt") or 0),
                updatedAt=int(d.get("updatedAt") or 0),
                messageCount=int(d.get("messageCount") or 0),
            )
            for d in docs
            if d.get("id")
        ]

    async def get_paper_session_detail(
        self,
        user_id: str,
        paper_id: str,
        session_id: str,
    ) -> SessionDetail | None:
        doc = await self._repo.get_adk_session(user_id, session_id)
        if not doc or doc.get("paperId") != paper_id:
            return None

        raw_events = await self._repo.list_adk_events(user_id, session_id)
        messages: list[ChatMessageView] = []
        pending_tools: list[str] = []

        for item in raw_events:
            ev = item.get("event") or {}
            created_at = int(item.get("createdAt") or doc.get("createdAt") or 0)
            author = str(ev.get("author") or "")
            parts = (ev.get("content") or {}).get("parts") or []
            for p in parts:
                if not isinstance(p, dict):
                    continue
                fc = p.get("functionCall") or p.get("function_call")
                if isinstance(fc, dict) and fc.get("name"):
                    pending_tools.append(str(fc["name"]))

            txt = self._extract_visible_text(ev)
            if not txt:
                continue
            if author == "user":
                display_txt = self._clean_user_display_prompt(txt)
                if display_txt:
                    messages.append(
                        ChatMessageView(
                            id=str(item.get("id") or uuid.uuid4()),
                            role="user",
                            content=display_txt,
                            modality="text",
                            createdAt=created_at,
                        )
                    )
                    pending_tools = []
            else:
                messages.append(
                    ChatMessageView(
                        id=str(item.get("id") or uuid.uuid4()),
                        role="assistant",
                        content=txt,
                        toolCalls=list(dict.fromkeys(pending_tools)),
                        modality="text",
                        createdAt=created_at,
                    )
                )
                pending_tools = []

        for vmsg in doc.get("voiceMessages") or []:
            try:
                messages.append(ChatMessageView.model_validate(vmsg))
            except Exception:
                continue

        messages.sort(key=lambda m: m.createdAt)
        return SessionDetail(
            id=session_id,
            paperId=paper_id,
            title=str(doc.get("title") or "文献研读对话"),
            createdAt=int(doc.get("createdAt") or 0),
            updatedAt=int(doc.get("updatedAt") or 0),
            messageCount=len(messages),
            messages=messages,
        )

    @staticmethod
    def _extract_visible_text(event_dict: dict[str, Any]) -> str:
        content = event_dict.get("content")
        if not isinstance(content, dict):
            return ""
        parts = content.get("parts")
        if not isinstance(parts, list):
            return ""
        texts: list[str] = []
        for part in parts:
            if not isinstance(part, dict):
                continue
            if part.get("thought"):
                continue
            txt = part.get("text")
            if isinstance(txt, str) and txt.strip() and not txt.startswith("[已附带多模态输入:"):
                texts.append(txt.strip())
        return "\n".join(texts).strip()

    @staticmethod
    def _clean_user_display_prompt(raw: str) -> str:
        marker = "【读者提问】："
        if marker in raw:
            after = raw.split(marker, 1)[1]
            return after.split("\n\n【", 1)[0].strip()
        return raw.strip()
