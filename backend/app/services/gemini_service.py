"""Gemini 模型调用封装（学术文献流式翻译与扫描页/数学公式多模态视觉 OCR）。"""

from __future__ import annotations

import base64
import re
from collections.abc import AsyncIterator

from fastapi import HTTPException, status
from google import genai
from google.genai import types

from app.config import Settings
from app.models import ModelTier

ACADEMIC_OCR_PROMPT = """你是一位学术文献版面与数学公式数字化专家。请将这页论文图像完整、准确地转录为结构化 Markdown：
1. 若为双栏排版，按先通栏标题/摘要、再左栏自上而下、后右栏自上而下的阅读顺序输出，将跨行断词合并为连贯自然段。
2. 所有行内数学符号与公式必须使用标准 LaTeX `$...$` 包裹，独立成行的公式块（含编号如 `(1)`）必须使用 `$$...$$` 独立段落输出，严禁使用残缺的纯文本近似符号替代上下标、积分、矩阵或希腊字母。
3. 表格使用标准 GitHub Flavored Markdown 表格还原；图像与架构图保留其原始题注（例如 `> **Figure 2**: ...`），并简明用 `[图表结构说明: ...]` 概括图中模块流向。
4. 只输出还原后的学术 Markdown 正文，不要附加开场白或解释。"""


def build_academic_translate_prompt(
    target_language: str = "中文",
    glossary: dict[str, str] | None = None,
    custom_prompt: str = "",
) -> str:
    if custom_prompt.strip():
        base = custom_prompt.strip()
    else:
        base = f"""你是一位计算机与自然科学领域的资深双语学术编辑。请将输入的英文学术文献页面精准翻译为专业、流畅、可直接用于学术研读的{target_language} Markdown。

核心准则：
1. 学术准确性与可读性：忠实原文论证逻辑与定量表述，句式符合高水平中文学术综述与专著习惯，首次出现的核心缩略语或专有名词可保留英文原词对照（如：**检索增强生成（RAG）**）。
2. 数学公式与符号零损保护：
   - 所有行内公式统一使用 `$...$`，独立公式块统一使用 `$$...$$`（独占段落，前后空行），严禁翻译或篡改公式内部的变量名、算子与编号。
   - 若原文 PDF 提取文本中存在断裂的上下标或希腊字母数学表达式，请根据上下文修复为合法 LaTeX `$...$`。
3. 结构、引文与题注保留：
   - 保留章节层级编号（使用 `## 3. 方法`、`### 3.1 问题定义` 等 Markdown 标题）。
   - 完整保留所有参考文献引用标记（如 `[12]`、`[4, 9]`、`(Smith et al., 2024)`）以及图表算法编号（如 `Figure 1` / `图 1`、`Table 2` / `表 2`、`Algorithm 1`）。
   - 表格按标准 GFM Markdown 表格排版。
4. 输出规范：仅输出翻译后的 Markdown 正文，不附加寒暄、说明或代码块外框。"""

    if glossary:
        pairs = "\n".join(f"- {src} -> {dst}" for src, dst in glossary.items())
        base += f"\n\n本文献锁定术语对照表（翻译时请严格保持一致）：\n{pairs}"
    return base


def build_translate_user_payload(source_text: str, previous_page_tail: str = "") -> str:
    tail = previous_page_tail.strip()
    if not tail:
        return source_text
    return (
        "[上一页末尾参考语境 —— 仅用于衔接跨页断句，请勿重复翻译此框内文字]\n"
        f"{tail}\n"
        "[参考语境结束]\n\n"
        f"{source_text}"
    )


def resolve_model_id(settings: Settings, tier: ModelTier) -> str:
    return settings.gemini_deep_model if tier == "deep" else settings.gemini_fast_model


def create_genai_client(settings: Settings, *, api_version: str | None = None) -> genai.Client:
    http_opts = types.HttpOptions(api_version=api_version) if api_version else None
    api_key = settings.resolved_api_key
    if api_key.startswith("AQ.") and not settings.google_genai_use_enterprise:
        return genai.Client(
            vertexai=True,
            api_key=api_key,
            http_options=http_opts,
        )
    if settings.google_genai_use_enterprise:
        return genai.Client(
            vertexai=True,
            project=settings.gcp_project_id or None,
            location=settings.gcp_location or "global",
            http_options=http_opts,
        )
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="服务端尚未配置 GEMINI_API_KEY（或开启 GOOGLE_GENAI_USE_ENTERPRISE）",
        )
    return genai.Client(api_key=api_key, http_options=http_opts)


def clean_model_markdown(raw: str) -> str:
    cleaned = re.sub(r"<think>[\s\S]*?(?:</think>|$)", "", raw)
    return cleaned.strip()


def decode_data_url_image(raw_base64: str) -> tuple[bytes, str]:
    trimmed = raw_base64.strip()
    mime_type = "image/png"
    if trimmed.startswith("data:"):
        header, _, payload = trimmed.partition(",")
        if ";base64" in header:
            detected = header[5:].split(";")[0].strip()
            if detected.startswith("image/"):
                mime_type = detected
        trimmed = payload
    try:
        return base64.b64decode(trimmed), mime_type
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="非法的 Base64 图像数据",
        ) from exc


async def stream_academic_translation(
    *,
    settings: Settings,
    source_text: str,
    previous_page_tail: str = "",
    target_language: str = "中文",
    glossary: dict[str, str] | None = None,
    custom_prompt: str = "",
    tier: ModelTier = "fast",
) -> tuple[str, AsyncIterator[str]]:
    model_id = resolve_model_id(settings, tier)
    client = create_genai_client(settings)
    system_prompt = build_academic_translate_prompt(
        target_language=target_language,
        glossary=glossary,
        custom_prompt=custom_prompt,
    )
    user_content = build_translate_user_payload(source_text, previous_page_tail)

    async def _generator() -> AsyncIterator[str]:
        stream = await client.aio.models.generate_content_stream(
            model=model_id,
            contents=user_content,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                temperature=0.25,
            ),
        )
        async for chunk in stream:
            if chunk.text:
                yield chunk.text

    return model_id, _generator()


async def perform_academic_ocr(
    *,
    settings: Settings,
    image_bytes: bytes,
    mime_type: str = "image/png",
    tier: ModelTier = "fast",
) -> tuple[str, str]:
    model_id = resolve_model_id(settings, tier)
    client = create_genai_client(settings)
    response = await client.aio.models.generate_content(
        model=model_id,
        contents=[
            types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
            types.Part.from_text(text=ACADEMIC_OCR_PROMPT),
        ],
        config=types.GenerateContentConfig(temperature=0.1),
    )
    text = clean_model_markdown(response.text or "")
    if not text:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="模型未能从该页面图像中识别出有效文本或公式",
        )
    return model_id, text
