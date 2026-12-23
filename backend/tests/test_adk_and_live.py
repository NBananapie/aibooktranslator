"""ADK 会话持久化服务、文献自定义工具与 Gemini Live PCM 过滤契约单元测试。"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from google.adk.events import Event, EventActions
from google.genai import types

from app.agents.literature_agent import (
    APP_NAME,
    build_live_companion_agent,
    build_text_companion_agent,
)
from app.agents.session_service import RepositorySessionService
from app.agents.tools import (
    drain_ui_actions,
    get_paper_metadata_and_toc,
    init_ui_action_buffer,
    navigate_reader_to_page,
    read_specific_pages,
    save_paper_clip,
    search_paper_pages,
)
from app.config import Settings
from app.models import PageRecord, PaperRecord, TocItem, UserLlmSettingsStored
from app.routers.live import accumulate_live_transcript, is_leading_empty_pcm
from app.services.gemini_service import resolve_llm_runtime
from app.storage import get_repository
from app.storage.local_store import LocalLiteratureRepository


@pytest.mark.asyncio
async def test_adk_session_persistence_and_voice_transcript(tmp_path: Path) -> None:
    repo = LocalLiteratureRepository(tmp_path)
    svc = RepositorySessionService(repo)

    session = await svc.create_session(
        app_name=APP_NAME,
        user_id="u_test",
        state={"user_id": "u_test", "paper_id": "paper_1", "session_title": "文献研读对话"},
    )
    assert session.id

    user_ev = Event(
        author="user",
        content=types.Content(
            role="user",
            parts=[types.Part.from_text(text="【读者提问】：请解释自注意力缩放因子\n\n【当前聚焦书页上下文】：...")],
        ),
        actions=EventActions(state_delta={"last_topic": "scaling"}),
    )
    await svc.append_event(session, user_ev)

    model_ev = Event(
        author="literature_companion",
        content=types.Content(
            role="model",
            parts=[types.Part.from_text(text="缩放因子 $\\frac{1}{\\sqrt{d_k}}$ 用于避免点积过大 [P.4]。")],
        ),
    )
    await svc.append_event(session, model_ev)

    # 追加一条 Gemini Live 语音伴读转录
    await svc.append_voice_transcript_turn(
        user_id="u_test",
        session_id=session.id,
        role="assistant",
        text="在语音讨论中我们补充确认了多头拼接维度。",
        tool_calls=["read_specific_pages"],
    )

    reloaded = await svc.get_session(app_name=APP_NAME, user_id="u_test", session_id=session.id)
    assert reloaded is not None
    assert reloaded.state.get("last_topic") == "scaling"
    assert len(reloaded.events) == 2

    detail = await svc.get_paper_session_detail("u_test", "paper_1", session.id)
    assert detail is not None
    assert detail.title == "请解释自注意力缩放因子"
    assert len(detail.messages) == 3
    assert detail.messages[0].content == "请解释自注意力缩放因子"
    assert "[P.4]" in detail.messages[1].content
    assert detail.messages[2].modality == "voice"


@pytest.mark.asyncio
async def test_adk_tools_and_agent_construction(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    repo = LocalLiteratureRepository(tmp_path)
    monkeypatch.setattr("app.agents.tools.get_repository", lambda: repo)
    get_repository.cache_clear()

    paper = PaperRecord(
        id="p_100",
        fingerprint="fp_100",
        title="Diffusion Models Beat GANs",
        filename="adm.pdf",
        authors=["Prafulla Dhariwal"],
        totalPages=12,
        lastReadPage=3,
        toc=[TocItem(level=1, title="Classifier Guidance", page=5)],
        glossary={"Classifier Guidance": "分类器引导"},
        createdAt=1000,
        updatedAt=1000,
    )
    await repo.save_paper("u_1", paper)
    await repo.upsert_pages_batch(
        "u_1",
        "p_100",
        [
            PageRecord(
                pageNumber=5,
                sourceText="Classifier guidance scales the gradient of log p(y|x_t).",
                translationMarkdown="分类器引导通过缩放对数似然梯度 $\\nabla_{x_t} \\log p(y|x_t)$ 提升采样保真度。",
                updatedAt=1000,
            )
        ],
    )

    fake_ctx = SimpleNamespace(state={"user_id": "u_1", "paper_id": "p_100"})
    init_ui_action_buffer()

    overview = await get_paper_metadata_and_toc(fake_ctx)  # type: ignore[arg-type]
    assert overview["title"] == "Diffusion Models Beat GANs"
    assert overview["glossary"]["Classifier Guidance"] == "分类器引导"

    hits = await search_paper_pages("分类器引导", fake_ctx)  # type: ignore[arg-type]
    assert hits["count"] == 1
    assert hits["matches"][0]["pageNumber"] == 5

    pages = await read_specific_pages([5], fake_ctx)  # type: ignore[arg-type]
    assert len(pages["pages"]) == 1

    clip_res = await save_paper_clip(5, "分类器引导缩放梯度", "核心采样公式", fake_ctx)  # type: ignore[arg-type]
    assert clip_res["status"] == "saved"

    nav_res = await navigate_reader_to_page(5, fake_ctx, highlight_text="Classifier guidance")  # type: ignore[arg-type]
    assert nav_res["pageNumber"] == 5

    actions = drain_ui_actions()
    assert [a["type"] for a in actions] == ["clip_saved", "navigate_page"]

    # 验证 GCP、AI Studio 与 Agnes 三通道智能体及思考深度构建无冲突
    settings = Settings(
        ENV="test",
        STORAGE_BACKEND="local",
        GOOGLE_GENAI_USE_ENTERPRISE=False,
        GEMINI_API_KEY="dummy-key",
    )
    stored_gcp = UserLlmSettingsStored(provider="gcp", gcpModel="gemini-4-carbon", thinkingLevel="high")
    rt_gcp = resolve_llm_runtime(settings, stored_gcp)
    text_agent = build_text_companion_agent(settings, runtime=rt_gcp, doc_category="academic_paper")

    stored_agnes = UserLlmSettingsStored(
        provider="agnes",
        agnesApiKey="sk-agnes-12345678",
        agnesModel="agnes-3.0-flash",
        thinkingLevel="medium",
    )
    rt_agnes = resolve_llm_runtime(settings, stored_agnes)
    agnes_agent = build_text_companion_agent(settings, runtime=rt_agnes, doc_category="chinese_book")

    live_agent, live_model_id = build_live_companion_agent(settings, stored=stored_gcp)
    assert text_agent.name == "reading_companion"
    assert agnes_agent.name == "reading_companion"
    assert live_agent.name == "reading_live_companion"
    assert live_model_id in {"gemini-live-1", "gemini-3.8-live"}


def test_leading_empty_pcm_filter() -> None:
    assert is_leading_empty_pcm(b"") is True
    assert is_leading_empty_pcm(b"\x00\x00\x00\x00") is True
    assert is_leading_empty_pcm(b"\x00\x01") is False
    assert is_leading_empty_pcm(b"\x00" * 8) is False



def test_live_transcript_deduplication() -> None:
    cur = ""
    cur = accumulate_live_transcript(cur, "缩放点积", False)
    cur = accumulate_live_transcript(cur, "用于稳定方差。", False)
    assert cur == "缩放点积用于稳定方差。"
    # ADK finished=True 汇总帧应覆盖而非重复拼接
    cur = accumulate_live_transcript(cur, "缩放点积用于稳定方差。", True)
    assert cur == "缩放点积用于稳定方差。"
