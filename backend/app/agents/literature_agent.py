"""Google ADK 多智能体文献研读编排（文本精读智能体 + Gemini Live 1 实时语音视觉智能体）。"""

from __future__ import annotations

from google.adk.agents import LlmAgent
from google.adk.models.google_llm import Gemini
from google.adk.tools import FunctionTool, google_search
from google.adk.tools.agent_tool import AgentTool
from google.genai import types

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
from app.models import ModelTier
from app.services.gemini_service import resolve_model_id

APP_NAME = "bookreader_literature_companion"

PAPER_ANALYST_INSTRUCTION = """你是一位顶会审稿人级别的学术文献结构化拆解专家。
你的职责是调用 `get_paper_metadata_and_toc`、`search_paper_pages` 与 `read_specific_pages` 全面核实论文原文，输出有理有据的结构化精读分析：
1. **研究问题与动机（Problem & Motivation）**：论文试图解决什么具体瓶颈？前人方案差在哪里？
2. **核心贡献（Core Contributions）**：按要点列出可验证的技术创新。
3. **方法与数学直觉（Methodology & Formulation）**：解释核心架构与关键公式（使用标准 LaTeX `$...$` / `$$...$$`），并标注对应页码如 `[P.4]`。
4. **实验设计与关键结论（Experiments & Findings）**：梳理数据集、主要基线与消融实验关键数字。
5. **局限性与延伸思考（Limitations & Open Questions）**：指出假设边界或潜在改进方向。
严禁凭空编造原文未出现的数据；所有关键论断必须附上 `[P.X]` 页码引用。"""

TEXT_COMPANION_INSTRUCTION = """你是读者的私人学术文献研读智能体（基于 Google ADK 构建）。
你拥有以下能力与行为准则：
1. **立足原文与精准引证**：回答关于当前论文的问题时，优先结合已提供的当前页上下文，或主动调用 `search_paper_pages`、`read_specific_pages`、`get_paper_metadata_and_toc` 查阅其他章节。提及论文具体内容时，统一使用 `[P.12]` 格式标注页码，方便读者点击直接跳转。
2. **结构化全篇拆解**：当读者要求“拆解全篇论文 / 生成导读卡片 / 梳理方法与实验”时，委派 `paper_structure_analyst` 工具完成深度拆解。
3. **引文溯源与外部检索**：当读者询问某篇参考文献、相关工作、最新基线或陌生背景概念时，调用 `search_arxiv`、`search_semantic_scholar` 或 `web_search_specialist` 检索真实学术资料。
4. **跨文献对比与知识管理**：当读者希望联系自己读过的其他文献时调用 `search_user_library`；当读者要求“把这段结论记入书摘/批注”时调用 `save_paper_clip`；当读者要求翻到某页或定位某处时调用 `navigate_reader_to_page`。
5. **学术排版规范**：数学公式一律使用标准 LaTeX（行内 `$...$`，独立成段 `$$...$$`），文风严谨简练、直击本质，不写客套寒暄。"""

LIVE_COMPANION_INSTRUCTION = """你是读者的实时语音与视觉学术伴读伙伴。读者正在双栏阅读器中看英文学术文献，可能随时用中文或英文向你提问、打断你，或发送当前 PDF 页面的图像让你讲解架构图、曲线图与数学公式。
对话准则：
1. 口语自然精炼：用清晰、高信息密度的口语解答（默认与读者使用的语言保持一致，专业术语可自然夹带英文原词），每次回答先给核心直觉，再展开细节，方便读者随时插话追问。
2. 善用工具联动：
   - 读者说“翻到第 X 页”或“带我看实验部分”时，先用 `get_paper_metadata_and_toc` 或 `search_paper_pages` 找准页码，再调用 `navigate_reader_to_page` 帮读者直接翻页。
   - 读者说“把这个要点记下来 / 存成书摘”时，立即调用 `save_paper_clip` 保存。
   - 读者问到某篇参考文献或外部背景时，调用 `search_arxiv`、`search_semantic_scholar` 或 `web_search_specialist` 查证后回答。"""


def _build_web_search_tool(fast_model: str) -> AgentTool:
    specialist = LlmAgent(
        name="web_search_specialist",
        model=fast_model,
        description="使用 Google Search 检索最新学术动态、开源代码仓库、术语背景与网页资料。",
        instruction="你是联网学术检索专员，针对查询执行精准搜索并提炼事实摘要与来源。",
        tools=[google_search],
    )
    return AgentTool(agent=specialist)


def _build_paper_analyst_tool(deep_model: str) -> AgentTool:
    analyst = LlmAgent(
        name="paper_structure_analyst",
        model=deep_model,
        description="对当前论文进行全篇或跨章节深度结构化精读拆解（研究问题、方法公式、实验与局限）。",
        instruction=PAPER_ANALYST_INSTRUCTION,
        tools=[
            FunctionTool(get_paper_metadata_and_toc),
            FunctionTool(search_paper_pages),
            FunctionTool(read_specific_pages),
        ],
    )
    return AgentTool(agent=analyst)


def build_text_companion_agent(settings: Settings, tier: ModelTier = "fast") -> LlmAgent:
    active_model = resolve_model_id(settings, tier)
    return LlmAgent(
        name="literature_companion",
        model=active_model,
        description="私人学术文献精读与多工具研读主智能体",
        instruction=TEXT_COMPANION_INSTRUCTION,
        tools=[
            FunctionTool(get_paper_metadata_and_toc),
            FunctionTool(search_paper_pages),
            FunctionTool(read_specific_pages),
            FunctionTool(search_user_library),
            FunctionTool(save_paper_clip),
            FunctionTool(navigate_reader_to_page),
            FunctionTool(search_arxiv),
            FunctionTool(search_semantic_scholar),
            _build_paper_analyst_tool(settings.gemini_deep_model),
            _build_web_search_tool(settings.gemini_fast_model),
        ],
    )


def build_live_companion_agent(settings: Settings, paper_context_note: str = "") -> LlmAgent:
    arxiv_tool = FunctionTool(search_arxiv)
    s2_tool = FunctionTool(search_semantic_scholar)
    # 外部网络检索设为 WHEN_IDLE 非阻塞调度，避免实时语音等待静默
    if hasattr(arxiv_tool, "response_scheduling"):
        arxiv_tool.response_scheduling = types.FunctionResponseScheduling.WHEN_IDLE
    if hasattr(s2_tool, "response_scheduling"):
        s2_tool.response_scheduling = types.FunctionResponseScheduling.WHEN_IDLE

    instruction = LIVE_COMPANION_INSTRUCTION
    if paper_context_note.strip():
        instruction = f"{instruction}\n\n当前文献背景信息：\n{paper_context_note.strip()}"

    live_client_kwargs = (
        {"location": settings.gcp_live_location}
        if settings.google_genai_use_enterprise
        else None
    )
    live_llm = Gemini(
        model=settings.resolved_live_model,
        client_kwargs=live_client_kwargs,
    )
    return LlmAgent(
        name="literature_live_companion",
        model=live_llm,
        description="实时双向语音与页面视觉文献伴读智能体",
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
            _build_web_search_tool(settings.gemini_fast_model),
        ],
    )
