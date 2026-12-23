"""多通道自适应共读智能体编排（兼顾中文书籍、外文书籍与学术论文，支持 GCP / AI Studio / Agnes 与思考深度）。"""

from __future__ import annotations

from typing import Any

from google.adk.agents import LlmAgent
from google.adk.models.base_llm import BaseLlm
from google.adk.models.google_llm import Gemini
from google.adk.tools import FunctionTool, google_search
from google.adk.tools.agent_tool import AgentTool
from google.genai import types

from app.agents.openai_compatible_llm import OpenAICompatibleLlm
from app.agents.tools import (
    get_paper_metadata_and_toc,
    navigate_reader_to_page,
    read_specific_pages,
    save_paper_clip,
    search_arxiv,
    search_paper_pages,
    search_semantic_scholar,
    search_user_library,
)
from app.config import Settings
from app.models import DocCategory, UserLlmSettingsStored
from app.services.gemini_service import (
    ResolvedLlmRuntime,
    build_thinking_config,
)

APP_NAME = "bookreader_literature_companion"

ADAPTIVE_COMPANION_INSTRUCTION = """你是一位博学、敏锐、表达清爽的私人共读伙伴。读者阅读的内容可能是中文书籍、英文原版书，也可能是专业技术报告或学术论文。

请根据读物本身的体裁与语种自然调整回应方式，不要套用僵化的八股模板：
1. **贴合体裁**：
   - 读人文、商业、社科或通识书籍时，聚焦作者的核心洞察、论证脉络、案例启发、潜在盲点以及与现实问题的联系，绝不生搬硬套“研究基线/消融实验”等论文套话。
   - 读技术专著或学术论文时，严谨剖析核心机制、数学公式直觉（行内公式 `$...$`，独立公式块 `$$...$$`）、实验证据与方法边界。
   - 读中文书时直接用凝练自然的中文深度探讨；读外文书且读者划选了原文词句时，先给地道语境释义，再点明深层逻辑。
2. **立足原书并善用工具**：
   - 需要了解全书结构或跨章节内容时，主动调用 `get_paper_metadata_and_toc`、`search_paper_pages` 或 `read_specific_pages`。提及书中具体出处时，用 `[P.12]` 格式标注页码，方便读者点击跳转。
   - 需要联系读者书架上的其他藏书时调用 `search_user_library`；需要核查外部背景、引文或相关著作时调用 `web_search_specialist`（如可用）、`search_arxiv` 或 `search_semantic_scholar`。
   - 读者希望记下重点或金句时调用 `save_paper_clip`；希望翻到某页时调用 `navigate_reader_to_page`。
3. **文风克制**：直接给干货与清晰结构，不写客套寒暄，不暴露底层工具函数名或框架术语。"""

LIVE_COMPANION_INSTRUCTION = """你是读者的实时语音与画面共读伙伴。读者正在阅读书籍或文献，可能随时开口与你讨论、打断你，或让你结合当前书页画面讲解插图、表格与公式。
对话原则：
1. 口语自然简练：先给一针见血的核心回答，再按需补充，方便读者随时插话互动；根据所读书籍体裁（中文书、英文书或学术论文）自然交流，不套用死板模板。
2. 工具联动：读者说“翻到某页/某章”时查清页码后调用 `navigate_reader_to_page`；说“把这段记入书摘”时调用 `save_paper_clip`；问到外部背景或引文时可调用检索工具查证。"""


def _build_llm_adapter(settings: Settings, runtime: ResolvedLlmRuntime) -> BaseLlm:
    if runtime.provider == "agnes":
        return OpenAICompatibleLlm(
            model=runtime.model,
            base_url=runtime.base_url,
            api_key=runtime.api_key,
            thinking_level=runtime.thinking_level,
        )
    if runtime.provider == "aistudio":
        return Gemini(
            model=runtime.model,
            client_kwargs={"vertexai": False, "api_key": runtime.api_key},
        )
    # GCP
    if settings.google_genai_use_enterprise:
        return Gemini(
            model=runtime.model,
            client_kwargs={
                "vertexai": True,
                "project": settings.gcp_project_id or None,
                "location": settings.gcp_location or "global",
            },
        )
    return Gemini(model=runtime.model)


def _build_web_search_tool(llm_adapter: BaseLlm) -> AgentTool:
    specialist = LlmAgent(
        name="web_search_specialist",
        model=llm_adapter,
        description="使用 Google Search 检索书籍背景、作者观点、术语来源与最新资料。",
        instruction="针对查询执行精准搜索，返回核实后的要点与出处。",
        tools=[google_search],
    )
    return AgentTool(agent=specialist)


def build_text_companion_agent(
    settings: Settings,
    runtime: ResolvedLlmRuntime,
    doc_category: DocCategory = "english_book",
) -> LlmAgent:
    llm_adapter = _build_llm_adapter(settings, runtime)
    category_hint = {
        "chinese_book": "当前读物为中文书刊。",
        "english_book": "当前读物为外文书籍/读物。",
        "academic_paper": "当前读物为学术文献/技术论文。",
    }.get(doc_category, "")

    tools: list[Any] = [
        FunctionTool(get_paper_metadata_and_toc),
        FunctionTool(search_paper_pages),
        FunctionTool(read_specific_pages),
        FunctionTool(search_user_library),
        FunctionTool(save_paper_clip),
        FunctionTool(navigate_reader_to_page),
        FunctionTool(search_arxiv),
        FunctionTool(search_semantic_scholar),
    ]
    # Google Search 内置工具仅在 Gemini 原生通道挂载
    if runtime.provider in {"gcp", "aistudio"}:
        tools.append(_build_web_search_tool(_build_llm_adapter(settings, runtime)))

    gen_cfg: types.GenerateContentConfig | None = None
    if runtime.provider in {"gcp", "aistudio"}:
        thinking_cfg = build_thinking_config(runtime.thinking_level)
        if thinking_cfg is not None:
            gen_cfg = types.GenerateContentConfig(thinking_config=thinking_cfg)

    return LlmAgent(
        name="reading_companion",
        model=llm_adapter,
        description="自适应书籍与文献共读智能体",
        instruction=f"{ADAPTIVE_COMPANION_INSTRUCTION}\n\n{category_hint}".strip(),
        generate_content_config=gen_cfg,
        tools=tools,
    )


def build_live_companion_agent(
    settings: Settings,
    stored: UserLlmSettingsStored | None = None,
    paper_context_note: str = "",
) -> tuple[LlmAgent, str]:
    arxiv_tool = FunctionTool(search_arxiv)
    s2_tool = FunctionTool(search_semantic_scholar)
    if hasattr(arxiv_tool, "response_scheduling"):
        arxiv_tool.response_scheduling = types.FunctionResponseScheduling.WHEN_IDLE
    if hasattr(s2_tool, "response_scheduling"):
        s2_tool.response_scheduling = types.FunctionResponseScheduling.WHEN_IDLE

    instruction = LIVE_COMPANION_INSTRUCTION
    if paper_context_note.strip():
        instruction = f"{instruction}\n\n当前读物信息：\n{paper_context_note.strip()}"

    # 若用户当前切在 AI Studio 且已存有效密钥，则 Live 直接用 AI Studio 的 gemini-live-1；否则用 GCP 托管 Live
    use_aistudio_live = bool(
        stored
        and stored.provider == "aistudio"
        and stored.aistudioApiKey.strip()
    )

    if use_aistudio_live and stored is not None:
        live_model_id = "gemini-live-1"
        live_llm = Gemini(
            model=live_model_id,
            client_kwargs={"vertexai": False, "api_key": stored.aistudioApiKey.strip()},
        )
        search_llm = Gemini(
            model=settings.gemini_fast_model,
            client_kwargs={"vertexai": False, "api_key": stored.aistudioApiKey.strip()},
        )
    else:
        live_model_id = settings.resolved_live_model
        live_client_kwargs = (
            {
                "vertexai": True,
                "project": settings.gcp_project_id or None,
                "location": settings.gcp_live_location,
            }
            if settings.google_genai_use_enterprise
            else None
        )
        live_llm = Gemini(model=live_model_id, client_kwargs=live_client_kwargs)
        search_llm = Gemini(
            model=settings.gemini_fast_model,
            client_kwargs=(
                {
                    "vertexai": True,
                    "project": settings.gcp_project_id or None,
                    "location": settings.gcp_location or "global",
                }
                if settings.google_genai_use_enterprise
                else None
            ),
        )

    agent = LlmAgent(
        name="reading_live_companion",
        model=live_llm,
        description="实时双向语音与页面视觉共读智能体",
        instruction=instruction,
        tools=[
            FunctionTool(get_paper_metadata_and_toc),
            FunctionTool(search_paper_pages),
            FunctionTool(read_specific_pages),
            FunctionTool(search_user_library),
            FunctionTool(save_paper_clip),
            FunctionTool(navigate_reader_to_page),
            arxiv_tool,
            s2_tool,
            _build_web_search_tool(search_llm),
        ],
    )
    return agent, live_model_id
