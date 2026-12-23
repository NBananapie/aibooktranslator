"""基于 ADK Runner.run_live() 与 gemini-live-1 的实时双向语音 + 页面视觉伴读 WebSocket 服务。"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import re
from typing import Any

from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect
from google.adk.agents.live_request_queue import LiveRequestQueue
from google.adk.agents.run_config import RunConfig
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
from starlette.websockets import WebSocketState

from app.agents.literature_agent import APP_NAME, build_live_companion_agent
from app.agents.session_service import RepositorySessionService
from app.agents.tools import drain_ui_actions, init_ui_action_buffer
from app.auth import authenticate_websocket
from app.config import get_settings
from app.routers.settings import load_user_llm_settings
from app.services.gemini_service import decode_data_url_image
from app.storage import get_repository

router = APIRouter(tags=["gemini-live"])

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")


def is_leading_empty_pcm(pcm_bytes: bytes) -> bool:
    """过滤 <= 4 字节的首部全零空 PCM 块，防止前端重采样或首帧播放爆音。"""
    return len(pcm_bytes) == 0 or (len(pcm_bytes) <= 4 and all(b == 0 for b in pcm_bytes))


def accumulate_live_transcript(current: str, chunk: str, is_final: bool) -> str:
    """处理 ADK Live 转录分片：增量帧（is_final=False）累加，汇总帧（is_final=True）覆盖去重。"""
    if is_final:
        return chunk.strip() or current.strip()
    return f"{current}{chunk}"


async def _safe_send_json(ws: WebSocket, payload: dict[str, Any]) -> None:
    if ws.client_state == WebSocketState.CONNECTED:
        await ws.send_text(json.dumps(payload, ensure_ascii=False))


@router.websocket("/api/live/ws")
async def gemini_live_companion_ws(
    websocket: WebSocket,
    paper_id: str = Query(..., alias="paperId"),
    session_id: str = Query(default="", alias="sessionId"),
    voice: str = Query(default="", alias="voice"),
) -> None:
    settings = get_settings()
    try:
        user = await authenticate_websocket(websocket, settings=settings)
    except HTTPException as exc:
        await websocket.close(code=4401 if exc.status_code == 401 else 4403, reason=exc.detail)
        return

    if not _SAFE_ID_RE.match(paper_id) or (session_id.strip() and not _SAFE_ID_RE.match(session_id.strip())):
        await websocket.close(code=4400, reason="非法的文献或会话标识符")
        return

    repo = get_repository()
    paper = await repo.get_paper(user.user_id, paper_id)
    if not paper:
        await websocket.close(code=4404, reason="未找到指定文献")
        return

    persist_session_service = RepositorySessionService(repo)
    active_sid = session_id.strip()
    existing = (
        await persist_session_service.get_session(
            app_name=APP_NAME,
            user_id=user.user_id,
            session_id=active_sid,
        )
        if active_sid
        else None
    )
    if existing and existing.state.get("paper_id") != paper_id:
        await websocket.close(code=4404, reason="指定会话不属于当前文献")
        return

    if not existing:
        created = await persist_session_service.create_session(
            app_name=APP_NAME,
            user_id=user.user_id,
            session_id=active_sid or None,
            state={
                "user_id": user.user_id,
                "paper_id": paper_id,
                "paper_title": paper.title,
                "session_title": f"语音伴读 · {paper.title[:22]}",
            },
        )
        active_sid = created.id

    await websocket.accept()
    init_ui_action_buffer()

    # 使用独立的空事件内存会话驱动 run_live()，避免向不支持 history_config 的 gemini-live-1 回放旧文本事件，
    # 同时由 persist_session_service 将真实语音转录干净写入云端会话记录。
    runtime_session_service = InMemorySessionService()
    await runtime_session_service.create_session(
        app_name=APP_NAME,
        user_id=user.user_id,
        session_id=active_sid,
        state={
            "user_id": user.user_id,
            "paper_id": paper_id,
            "paper_title": paper.title,
        },
    )

    stored_llm = await load_user_llm_settings(repo, user.user_id, settings)
    voice_name = (voice or stored_llm.liveVoice or settings.gemini_live_voice or "Fola").strip()
    run_config = RunConfig(
        response_modalities=[types.Modality.AUDIO],
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice_name)
            )
        ),
        session_resumption=types.SessionResumptionConfig(),
        context_window_compression=types.ContextWindowCompressionConfig(
            sliding_window=types.SlidingWindow()
        ),
    )

    paper_note = (
        f"书名：《{paper.title}》（体裁：{paper.docCategory}），共 {paper.totalPages} 页，读者起始位于第 {paper.lastReadPage} 页。"
    )
    live_agent, active_live_model = build_live_companion_agent(
        settings,
        stored=stored_llm,
        paper_context_note=paper_note,
    )
    runner = Runner(
        app_name=APP_NAME,
        agent=live_agent,
        session_service=runtime_session_service,
    )
    live_request_queue = LiveRequestQueue()

    async def upstream_task() -> None:
        try:
            while True:
                raw_msg = await websocket.receive_text()
                try:
                    msg = json.loads(raw_msg)
                except json.JSONDecodeError:
                    await _safe_send_json(websocket, {"type": "error", "message": "非法的 JSON 控制帧"})
                    continue

                msg_type = msg.get("type")
                if msg_type == "audio_chunk":
                    b64_pcm = msg.get("data") or ""
                    if b64_pcm:
                        try:
                            pcm_bytes = base64.b64decode(b64_pcm)
                        except (binascii.Error, ValueError):
                            continue
                        live_request_queue.send_realtime(
                            types.Blob(data=pcm_bytes, mime_type="audio/pcm;rate=16000")
                        )

                elif msg_type == "page_snapshot":
                    raw_img = msg.get("imageBase64") or ""
                    if raw_img:
                        try:
                            img_bytes, mime_type = decode_data_url_image(raw_img)
                        except HTTPException as exc:
                            await _safe_send_json(websocket, {"type": "error", "message": exc.detail})
                            continue
                        live_request_queue.send_realtime(
                            types.Blob(data=img_bytes, mime_type=mime_type)
                        )

                elif msg_type == "text_turn":
                    text = str(msg.get("text") or "").strip()
                    if text:
                        live_request_queue.send_content(
                            types.Content(role="user", parts=[types.Part.from_text(text=text)])
                        )
                        await persist_session_service.append_voice_transcript_turn(
                            user_id=user.user_id,
                            session_id=active_sid,
                            role="user",
                            text=text,
                        )

                elif msg_type == "stop":
                    break
        except WebSocketDisconnect:
            pass
        finally:
            live_request_queue.close()

    async def downstream_task() -> None:
        seen_first_audio_in_turn = False
        user_turn_text = ""
        model_turn_text = ""
        turn_tools: list[str] = []

        async for event in runner.run_live(
            user_id=user.user_id,
            session_id=active_sid,
            live_request_queue=live_request_queue,
            run_config=run_config,
        ):
            for fc in event.get_function_calls() or []:
                if fc.name:
                    turn_tools.append(fc.name)
                    await _safe_send_json(websocket, {"type": "tool_call", "name": fc.name})

            for fr in event.get_function_responses() or []:
                if fr.name:
                    await _safe_send_json(websocket, {"type": "tool_result", "name": fr.name})

            for action in drain_ui_actions():
                await _safe_send_json(websocket, {"type": "ui_action", "action": action})

            if event.content and event.content.parts:
                for part in event.content.parts:
                    inline = getattr(part, "inline_data", None)
                    if inline and inline.data:
                        audio_bytes = (
                            inline.data
                            if isinstance(inline.data, (bytes, bytearray))
                            else base64.b64decode(inline.data)
                        )
                        if not seen_first_audio_in_turn and is_leading_empty_pcm(bytes(audio_bytes)):
                            continue
                        seen_first_audio_in_turn = True
                        await _safe_send_json(
                            websocket,
                            {
                                "type": "audio_output",
                                "data": base64.b64encode(bytes(audio_bytes)).decode("ascii"),
                                "mimeType": inline.mime_type or "audio/pcm;rate=24000",
                            },
                        )

            in_tr = getattr(event, "input_transcription", None)
            if in_tr and getattr(in_tr, "text", None):
                txt = str(in_tr.text)
                is_final = bool(getattr(in_tr, "finished", False))
                user_turn_text = accumulate_live_transcript(user_turn_text, txt, is_final)
                await _safe_send_json(
                    websocket,
                    {"type": "transcript", "source": "user", "text": txt, "final": is_final},
                )

            out_tr = getattr(event, "output_transcription", None)
            if out_tr and getattr(out_tr, "text", None):
                txt = str(out_tr.text)
                is_final = bool(getattr(out_tr, "finished", False))
                model_turn_text = accumulate_live_transcript(model_turn_text, txt, is_final)
                await _safe_send_json(
                    websocket,
                    {"type": "transcript", "source": "model", "text": txt, "final": is_final},
                )

            if getattr(event, "interrupted", False):
                seen_first_audio_in_turn = False
                await _safe_send_json(websocket, {"type": "interrupted"})

            if getattr(event, "turn_complete", False):
                seen_first_audio_in_turn = False
                if user_turn_text.strip():
                    await persist_session_service.append_voice_transcript_turn(
                        user_id=user.user_id,
                        session_id=active_sid,
                        role="user",
                        text=user_turn_text,
                    )
                    user_turn_text = ""
                if model_turn_text.strip():
                    await persist_session_service.append_voice_transcript_turn(
                        user_id=user.user_id,
                        session_id=active_sid,
                        role="assistant",
                        text=model_turn_text,
                        tool_calls=list(dict.fromkeys(turn_tools)),
                    )
                    model_turn_text = ""
                turn_tools.clear()
                await _safe_send_json(websocket, {"type": "turn_complete"})

    try:
        await _safe_send_json(
            websocket,
            {
                "type": "session_ready",
                "sessionId": active_sid,
                "model": active_live_model,
                "voice": voice_name,
            },
        )
        up_task = asyncio.create_task(upstream_task())
        down_task = asyncio.create_task(downstream_task())
        done, pending = await asyncio.wait(
            {up_task, down_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

        for task in done:
            task_err = task.exception()
            if task_err and not isinstance(task_err, (WebSocketDisconnect, asyncio.CancelledError)):
                await _safe_send_json(websocket, {"type": "error", "message": str(task_err)})
    finally:
        live_request_queue.close()
        if websocket.client_state == WebSocketState.CONNECTED:
            await websocket.close()
