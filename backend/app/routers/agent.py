"""ADK 多会话管理与文本多模态流式对话 (SSE) 路由。"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Path, status
from fastapi.responses import StreamingResponse
from google.adk.agents.run_config import RunConfig, StreamingMode
from google.adk.runners import Runner
from google.genai import types

from app.agents.literature_agent import APP_NAME, build_text_companion_agent
from app.agents.session_service import RepositorySessionService
from app.agents.tools import drain_ui_actions, init_ui_action_buffer
from app.auth import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.models import (
    AgentChatRequest,
    CreateSessionRequest,
    SessionDetail,
    SessionSummary,
)
from app.routers.settings import load_user_llm_settings
from app.services.gemini_service import decode_data_url_image, resolve_llm_runtime
from app.storage import get_repository
from app.storage.base import LiteratureRepository

router = APIRouter(prefix="/api/papers/{paper_id}/sessions", tags=["adk-agent"])


def get_session_service(
    repo: LiteratureRepository = Depends(get_repository),
) -> RepositorySessionService:
    return RepositorySessionService(repo)


def _sse_frame(event_type: str, data: dict[str, Any]) -> str:
    payload = json.dumps({"type": event_type, **data}, ensure_ascii=False)
    return f"data: {payload}\n\n"


@router.get("", response_model=list[SessionSummary])
async def list_sessions_for_paper(
    paper_id: str = Path(...),
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
    session_service: RepositorySessionService = Depends(get_session_service),
) -> list[SessionSummary]:
    if not await repo.get_paper(user.user_id, paper_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定文献")
    return await session_service.list_paper_sessions(user.user_id, paper_id)


@router.post("", response_model=SessionSummary)
async def create_session_for_paper(
    body: CreateSessionRequest,
    paper_id: str = Path(...),
    user: AuthenticatedUser = Depends(get_current_user),
    repo: LiteratureRepository = Depends(get_repository),
    session_service: RepositorySessionService = Depends(get_session_service),
) -> SessionSummary:
    paper = await repo.get_paper(user.user_id, paper_id)
    if not paper:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定文献")
    session = await session_service.create_session(
        app_name=APP_NAME,
        user_id=user.user_id,
        state={
            "user_id": user.user_id,
            "paper_id": paper_id,
            "paper_title": paper.title,
            "session_title": body.title.strip() or "文献研读对话",
        },
    )
    now_ms = int(session.last_update_time * 1000)
    return SessionSummary(
        id=session.id,
        paperId=paper_id,
        title=body.title.strip() or "文献研读对话",
        createdAt=now_ms,
        updatedAt=now_ms,
        messageCount=0,
    )


@router.get("/{session_id}", response_model=SessionDetail)
async def get_session_history(
    paper_id: str = Path(...),
    session_id: str = Path(...),
    user: AuthenticatedUser = Depends(get_current_user),
    session_service: RepositorySessionService = Depends(get_session_service),
) -> SessionDetail:
    detail = await session_service.get_paper_session_detail(user.user_id, paper_id, session_id)
    if not detail:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定研读会话")
    return detail


@router.delete("/{session_id}")
async def delete_paper_session(
    paper_id: str = Path(...),
    session_id: str = Path(...),
    user: AuthenticatedUser = Depends(get_current_user),
    session_service: RepositorySessionService = Depends(get_session_service),
) -> dict[str, bool]:
    detail = await session_service.get_paper_session_detail(user.user_id, paper_id, session_id)
    if not detail:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定研读会话")
    await session_service.delete_session(
        app_name=APP_NAME,
        user_id=user.user_id,
        session_id=session_id,
    )
    return {"deleted": True}


async def _build_user_turn_content(
    repo: LiteratureRepository,
    user_id: str,
    paper_id: str,
    paper_title: str,
    body: AgentChatRequest,
) -> types.Content:
    sections: list[str] = [f"【读者提问】：{body.message.strip()}"]
    if body.selectedText.strip():
        page_hint = f" (P.{body.selectedPage})" if body.selectedPage else ""
        sections.append(f'【读者划词选段{page_hint}】：\n"{body.selectedText.strip()}"')

    pages_sorted = sorted({p for p in body.contextPages if p >= 1})[:8]
    if pages_sorted:
        page_records = await repo.get_pages(user_id, paper_id, page_numbers=pages_sorted)
        per_page_budget = max(900, 14000 // max(1, len(page_records)))
        ctx_blocks: list[str] = []
        for rec in page_records:
            content = (rec.translationMarkdown or rec.ocrMarkdown or rec.sourceText).strip()
            if content:
                ctx_blocks.append(f"=== [P.{rec.pageNumber}] ===\n{content[:per_page_budget]}")
        if ctx_blocks:
            sections.append(
                f"【当前聚焦书页上下文（文献：{paper_title}）】：\n" + "\n\n".join(ctx_blocks)
            )

    parts: list[types.Part] = [types.Part.from_text(text="\n\n".join(sections))]
    if body.pageImageBase64 and body.pageImageBase64.strip():
        img_bytes, mime_type = decode_data_url_image(body.pageImageBase64)
        parts.append(types.Part.from_bytes(data=img_bytes, mime_type=mime_type))

    return types.Content(role="user", parts=parts)


@router.post("/{session_id}/chat")
async def stream_agent_chat(
    body: AgentChatRequest,
    paper_id: str = Path(..., pattern=r"^[A-Za-z0-9_-]{1,80}$"),
    session_id: str = Path(..., pattern=r"^[A-Za-z0-9_-]{1,80}$"),
    user: AuthenticatedUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    repo: LiteratureRepository = Depends(get_repository),
    session_service: RepositorySessionService = Depends(get_session_service),
) -> StreamingResponse:
    paper = await repo.get_paper(user.user_id, paper_id)
    if not paper:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到指定文献")

    existing = await session_service.get_session(
        app_name=APP_NAME,
        user_id=user.user_id,
        session_id=session_id,
    )
    if existing and existing.state.get("paper_id") != paper_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="指定会话不属于当前文献",
        )
    if not existing:
        existing = await session_service.create_session(
            app_name=APP_NAME,
            user_id=user.user_id,
            session_id=session_id,
            state={
                "user_id": user.user_id,
                "paper_id": paper_id,
                "paper_title": paper.title,
                "session_title": body.message.strip()[:38],
            },
        )

    user_content = await _build_user_turn_content(
        repo=repo,
        user_id=user.user_id,
        paper_id=paper_id,
        paper_title=paper.title,
        body=body,
    )
    stored_llm = await load_user_llm_settings(repo, user.user_id, settings)
    runtime = resolve_llm_runtime(
        settings,
        stored_llm,
        provider_override=body.provider,
        model_override=body.model,
        thinking_override=body.thinkingLevel,
        tier_fallback=body.modelTier,
    )
    agent = build_text_companion_agent(settings, runtime=runtime, doc_category=paper.docCategory)
    runner = Runner(
        app_name=APP_NAME,
        agent=agent,
        session_service=session_service,
    )
    run_config = RunConfig(streaming_mode=StreamingMode.SSE)

    async def _event_generator() -> AsyncIterator[str]:
        init_ui_action_buffer()
        yield _sse_frame("session", {"sessionId": session_id})
        emitted_partial_in_step = False
        try:
            async for event in runner.run_async(
                user_id=user.user_id,
                session_id=session_id,
                new_message=user_content,
                state_delta={"user_id": user.user_id, "paper_id": paper_id},
                run_config=run_config,
            ):
                calls = event.get_function_calls() or []
                if calls:
                    emitted_partial_in_step = False
                for fc in calls:
                    if fc.name:
                        yield _sse_frame("tool_call", {"name": fc.name})

                responses = event.get_function_responses() or []
                if responses:
                    emitted_partial_in_step = False
                for fr in responses:
                    if fr.name:
                        yield _sse_frame("tool_result", {"name": fr.name})

                for action in drain_ui_actions():
                    yield _sse_frame("ui_action", {"action": action})

                if event.content and event.content.parts:
                    for part in event.content.parts:
                        if getattr(part, "thought", False):
                            continue
                        if part.text:
                            if event.partial:
                                emitted_partial_in_step = True
                                yield _sse_frame("text_delta", {"delta": part.text})
                            elif not emitted_partial_in_step:
                                yield _sse_frame("text_delta", {"delta": part.text})
        except Exception as exc:
            yield _sse_frame("error", {"message": str(exc)})
        finally:
            for action in drain_ui_actions():
                yield _sse_frame("ui_action", {"action": action})
            yield _sse_frame("done", {"sessionId": session_id})

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
