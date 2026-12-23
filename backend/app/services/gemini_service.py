"""多通道大模型运行时（GCP Vertex AI / Google AI Studio / Agnes OpenAI 兼容）、动态模型列表与思考深度调度。"""

from __future__ import annotations

import asyncio
import base64
import json
import re
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass

import httpcore
import httpx
from fastapi import HTTPException, status
from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.config import Settings
from app.models import (
    DocCategory,
    LlmProviderType,
    ModelCatalogResponse,
    ModelOptionItem,
    ModelTier,
    ThinkingLevelType,
    UserLlmSettingsPublic,
    UserLlmSettingsStored,
)
from app.services.pdf_ingest import _PinnedPublicNetworkBackend, _validate_https_syntax_only

VISION_OCR_PROMPT = """请将这页读物图像完整、准确地还原为结构化 Markdown：
1. 若为双栏或多栏版面，按正常阅读顺序连接跨行断句，合并为自然段落。
2. 若包含数学公式或符号，行内公式用 `$...$`、独立公式块用 `$$...$$` 标准 LaTeX 还原；若包含表格，用标准 Markdown 表格还原；若包含插图或架构图，保留原题注并用简短括号说明图中要点。
3. 只输出还原后的正文 Markdown，不附加任何开场白或额外解释。"""

# 模型展示友好命名与排序权重（数字越小越靠前）
_FRONTIER_MODEL_META: dict[str, tuple[int, str, str]] = {
    "gemini-helium": (10, "Gemini Helium", "日常主力 · 快且稳"),
    "gemini-4-carbon": (12, "Gemini 4 Carbon", "旗舰深度推理"),
    "gemini-4-neon": (14, "Gemini 4 Neon", "高智速答"),
    "gemini-4-hydrogen": (16, "Gemini 4 Hydrogen", "均衡全能"),
    "gemini-3.7-flash": (20, "Gemini 3.7 Flash", "高速生成"),
    "gemini-3.6-flash": (22, "Gemini 3.6 Flash", "轻量均衡"),
    "gemini-3.5-flash": (24, "Gemini 3.5 Flash", "通用稳定"),
    "gemini-3.5-flash-lite": (26, "Gemini 3.5 Flash-Lite", "极速低耗"),
    "gemini-3.1-pro-preview": (28, "Gemini 3.1 Pro", "长文分析"),
    "gemini-3.1-flash-lite": (30, "Gemini 3.1 Flash-Lite", "高频轻快"),
}

_EXCLUDED_SUBSTRINGS = (
    "gemini-1.0",
    "gemini-1.5",
    "gemini-2.0",
    "gemini-2.5",
    "argon",
    "embedding",
    "-tts",
    "-image",
    "imagen",
    "veo",
    "lyria",
    "chirp",
    "transcribe",
    "-live",
    "live-",
    "omni-",
    "decision",
    "aqa",
    "learnlm",
    "robotics",
    "computer-use",
)

_AGNES_PRESETS: list[ModelOptionItem] = [
    ModelOptionItem(id="agnes-3.0-flash", label="Agnes 3.0 Flash", supportsThinking=True, badge="高速默认"),
    ModelOptionItem(id="agnes-3.0-pro", label="Agnes 3.0 Pro", supportsThinking=True, badge="深度精读"),
]

_model_list_cache: dict[str, tuple[float, list[ModelOptionItem]]] = {}
_MODEL_CACHE_TTL = 600.0


@dataclass(frozen=True)
class ResolvedLlmRuntime:
    provider: LlmProviderType
    model: str
    thinking_level: ThinkingLevelType
    api_key: str
    base_url: str


def mask_api_key(raw: str) -> str:
    cleaned = raw.strip()
    if not cleaned:
        return ""
    if len(cleaned) <= 8:
        return "****"
    return f"{cleaned[:4]}...{cleaned[-4:]}"


def to_public_llm_settings(stored: UserLlmSettingsStored) -> UserLlmSettingsPublic:
    return UserLlmSettingsPublic(
        provider=stored.provider,
        gcpModel=stored.gcpModel,
        hasAistudioKey=bool(stored.aistudioApiKey.strip()),
        aistudioKeyHint=mask_api_key(stored.aistudioApiKey),
        aistudioModel=stored.aistudioModel,
        hasAgnesKey=bool(stored.agnesApiKey.strip()),
        agnesKeyHint=mask_api_key(stored.agnesApiKey),
        agnesBaseUrl=stored.agnesBaseUrl or "https://apihub.agnes-ai.com/v1",
        agnesModel=stored.agnesModel or "agnes-3.0-flash",
        thinkingLevel=stored.thinkingLevel,
        liveVoice=stored.liveVoice or "Fola",
        customPrompt=stored.customPrompt,
    )


def resolve_llm_runtime(
    settings: Settings,
    stored: UserLlmSettingsStored,
    *,
    provider_override: LlmProviderType | None = None,
    model_override: str | None = None,
    thinking_override: ThinkingLevelType | None = None,
    tier_fallback: ModelTier = "fast",
) -> ResolvedLlmRuntime:
    provider: LlmProviderType = provider_override or stored.provider or "gcp"
    thinking: ThinkingLevelType = thinking_override or stored.thinkingLevel or "auto"
    explicit_model = (model_override or "").strip()

    if provider == "agnes":
        key = stored.agnesApiKey.strip()
        if not key:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="尚未填写 Agnes 密钥，请先在模型设置中填入后再切换",
            )
        raw_base = (stored.agnesBaseUrl or "https://apihub.agnes-ai.com/v1").strip().rstrip("/")
        safe_base = _validate_https_syntax_only(raw_base).rstrip("/")
        return ResolvedLlmRuntime(
            provider="agnes",
            model=explicit_model or stored.agnesModel.strip() or "agnes-3.0-flash",
            thinking_level=thinking,
            api_key=key,
            base_url=safe_base,
        )

    if provider == "aistudio":
        key = stored.aistudioApiKey.strip() or (
            settings.resolved_api_key if not settings.google_genai_use_enterprise else ""
        )
        if not key:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="尚未填写 Google AI Studio 密钥，请先在模型设置中保存密钥",
            )
        return ResolvedLlmRuntime(
            provider="aistudio",
            model=explicit_model or stored.aistudioModel.strip() or settings.gemini_fast_model,
            thinking_level=thinking,
            api_key=key,
            base_url="",
        )

    # 默认 GCP 托管通道（若本地开发未开 enterprise 则平滑退回环境变量 GEMINI_API_KEY）
    default_gcp_model = (
        settings.gemini_deep_model
        if (not explicit_model and not stored.gcpModel and tier_fallback == "deep")
        else (stored.gcpModel.strip() or settings.gemini_fast_model)
    )
    return ResolvedLlmRuntime(
        provider="gcp",
        model=explicit_model or default_gcp_model,
        thinking_level=thinking,
        api_key=settings.resolved_api_key,
        base_url="",
    )


def create_genai_client_for_runtime(
    settings: Settings,
    runtime: ResolvedLlmRuntime,
    *,
    api_version: str | None = None,
) -> genai.Client:
    http_opts = types.HttpOptions(api_version=api_version) if api_version else None
    if runtime.provider == "aistudio":
        return genai.Client(
            vertexai=False,
            api_key=runtime.api_key,
            http_options=http_opts,
        )
    if settings.google_genai_use_enterprise:
        return genai.Client(
            vertexai=True,
            project=settings.gcp_project_id or None,
            location=settings.gcp_location or "global",
            http_options=http_opts,
        )
    if runtime.api_key.startswith("AQ."):
        return genai.Client(vertexai=True, api_key=runtime.api_key, http_options=http_opts)
    if not runtime.api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="服务端尚未就绪 GCP 额度或 Gemini 密钥",
        )
    return genai.Client(vertexai=False, api_key=runtime.api_key, http_options=http_opts)


def build_thinking_config(thinking_level: ThinkingLevelType) -> types.ThinkingConfig | None:
    if thinking_level == "auto":
        return None
    mapping = {
        "minimal": types.ThinkingLevel.MINIMAL,
        "low": types.ThinkingLevel.LOW,
        "medium": types.ThinkingLevel.MEDIUM,
        "high": types.ThinkingLevel.HIGH,
    }
    lvl = mapping.get(thinking_level)
    return types.ThinkingConfig(thinking_level=lvl) if lvl else None


def _normalize_gemini_model_items(raw_names: list[str]) -> list[ModelOptionItem]:
    discovered: set[str] = set()
    for name in raw_names:
        short = name.strip()
        for prefix in ("publishers/google/models/", "models/"):
            if short.startswith(prefix):
                short = short[len(prefix) :]
        lower = short.lower()
        if not (lower.startswith("gemini-") or lower.startswith("gemma-4")):
            continue
        if any(bad in lower for bad in _EXCLUDED_SUBSTRINGS):
            continue
        discovered.add(short)

    # 始终合并最新主力模型，防止区域列举接口分页遗漏
    for preset_id in ("gemini-helium", "gemini-4-carbon", "gemini-4-neon", "gemini-4-hydrogen", "gemini-3.5-flash-lite"):
        discovered.add(preset_id)

    ranked: list[tuple[int, str, ModelOptionItem]] = []
    for mid in discovered:
        meta = _FRONTIER_MODEL_META.get(mid)
        if meta:
            rank, label, badge = meta
        else:
            rank = 50
            label = mid
            badge = ""
        ranked.append(
            (
                rank,
                mid,
                ModelOptionItem(id=mid, label=label, supportsThinking=True, badge=badge),
            )
        )
    ranked.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in ranked]


def _default_gemini_presets() -> list[ModelOptionItem]:
    return _normalize_gemini_model_items(list(_FRONTIER_MODEL_META.keys()))


def make_pinned_httpx_client(timeout: float = 45.0) -> httpx.AsyncClient:
    pool = httpcore.AsyncConnectionPool(network_backend=_PinnedPublicNetworkBackend())
    transport = httpx.AsyncHTTPTransport()
    transport._pool = pool  # noqa: SLF001
    return httpx.AsyncClient(timeout=timeout, follow_redirects=False, transport=transport)


async def fetch_provider_model_catalog(
    settings: Settings,
    stored: UserLlmSettingsStored,
    provider: LlmProviderType,
    *,
    force_refresh: bool = False,
) -> ModelCatalogResponse:
    cache_key = f"{provider}:{hash(stored.aistudioApiKey if provider == 'aistudio' else stored.agnesApiKey + stored.agnesBaseUrl)}"
    now = time.monotonic()
    if not force_refresh and cache_key in _model_list_cache:
        ts, cached_items = _model_list_cache[cache_key]
        if (now - ts) < _MODEL_CACHE_TTL and cached_items:
            return ModelCatalogResponse(provider=provider, models=cached_items, source="live")

    if provider == "agnes":
        key = stored.agnesApiKey.strip()
        if not key:
            return ModelCatalogResponse(provider="agnes", models=_AGNES_PRESETS, source="preset")
        base_url = _validate_https_syntax_only(
            (stored.agnesBaseUrl or "https://apihub.agnes-ai.com/v1").strip()
        ).rstrip("/")
        try:
            async with make_pinned_httpx_client(timeout=12.0) as client:
                resp = await client.get(
                    f"{base_url}/models",
                    headers={"Authorization": f"Bearer {key}"},
                )
                resp.raise_for_status()
                payload = resp.json()
            items: list[ModelOptionItem] = []
            seen: set[str] = set()
            for entry in payload.get("data") or []:
                mid = str(entry.get("id") or "").strip()
                if not mid or mid in seen:
                    continue
                seen.add(mid)
                badge = "默认推荐" if "agnes-3" in mid and "flash" in mid else ""
                items.append(ModelOptionItem(id=mid, label=mid, supportsThinking=True, badge=badge))
            if not items:
                items = list(_AGNES_PRESETS)
            _model_list_cache[cache_key] = (now, items)
            return ModelCatalogResponse(provider="agnes", models=items, source="live")
        except Exception as exc:
            return ModelCatalogResponse(
                provider="agnes",
                models=_AGNES_PRESETS,
                source="preset",
                error=f"未能拉取远程模型列表，已展示常用预置 ({exc})",
            )

    if provider == "aistudio":
        key = stored.aistudioApiKey.strip()
        if not key:
            return ModelCatalogResponse(
                provider="aistudio",
                models=_default_gemini_presets(),
                source="preset",
            )
        try:
            def _list_aistudio() -> list[str]:
                c = genai.Client(vertexai=False, api_key=key)
                return [m.name or "" for m in c.models.list()]

            names = await asyncio.to_thread(_list_aistudio)
            items = _normalize_gemini_model_items(names)
            _model_list_cache[cache_key] = (now, items)
            return ModelCatalogResponse(provider="aistudio", models=items, source="live")
        except Exception as exc:
            return ModelCatalogResponse(
                provider="aistudio",
                models=_default_gemini_presets(),
                source="preset",
                error=f"AI Studio 密钥验证或拉取列表失败 ({exc})",
            )

    # provider == "gcp"
    try:
        def _list_gcp() -> list[str]:
            if settings.google_genai_use_enterprise:
                c = genai.Client(
                    vertexai=True,
                    project=settings.gcp_project_id or None,
                    location=settings.gcp_location or "global",
                )
            elif settings.resolved_api_key:
                c = genai.Client(api_key=settings.resolved_api_key)
            else:
                return []
            return [m.name or "" for m in c.models.list()]

        names = await asyncio.to_thread(_list_gcp)
        items = _normalize_gemini_model_items(names) if names else _default_gemini_presets()
        _model_list_cache[cache_key] = (now, items)
        return ModelCatalogResponse(
            provider="gcp",
            models=items,
            source="live" if names else "preset",
        )
    except Exception:
        return ModelCatalogResponse(
            provider="gcp",
            models=_default_gemini_presets(),
            source="preset",
        )


def build_adaptive_translate_prompt(
    target_language: str = "中文",
    doc_category: DocCategory = "english_book",
    glossary: dict[str, str] | None = None,
    custom_prompt: str = "",
) -> str:
    if custom_prompt.strip():
        base = custom_prompt.strip()
    elif doc_category == "academic_paper":
        base = f"""你是一位兼具深厚学科素养与出版级文笔的译者。请将输入内容精准翻译为自然、严谨的{target_language} Markdown。

翻译准则：
1. 准确流畅：忠实还原原文论证逻辑与技术细节，行文符合母语专业阅读习惯，避免生硬机翻腔。
2. 公式与结构无损：行内数学公式保持 `$...$`，独立公式块保持 `$$...$$`（独占段落），保留章节标题层级、表格、引用角标（如 `[12]`）及图表编号。
3. 仅输出译文 Markdown 正文，不附加解释或多余前后缀。"""
    else:
        base = f"""你是一位出版级资深书籍译者。请将输入的书页内容翻译为自然、优雅、极具可读性的{target_language} Markdown。

翻译准则：
1. 信达雅：根据原文气质（商业社科、人文随笔、科普或技术专著）自然匹配文风，将跨行断句顺滑重组为地道段落，拒绝生硬翻译腔。
2. 排版与公式保留：保留原有的标题层级（`##` / `###`）、列表、金句引述（`>`）与重点加粗；若文中出现数学公式或代码片段，无损保持 `$...$` / `$$...$$` 或代码块格式。
3. 仅输出译文 Markdown 正文，不附加寒暄、批注或代码块外框。"""

    if glossary:
        pairs = "\n".join(f"- {src} -> {dst}" for src, dst in glossary.items())
        base += f"\n\n术语对照约定：\n{pairs}"
    return base


def build_translate_user_payload(source_text: str, previous_page_tail: str = "") -> str:
    tail = previous_page_tail.strip()
    if not tail:
        return source_text
    return (
        "[上一页末尾衔接参考 —— 仅供理解跨页断句，请勿重复翻译此段]\n"
        f"{tail}\n"
        "[衔接参考结束]\n\n"
        f"{source_text}"
    )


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


async def _stream_openai_chat(
    *,
    base_url: str,
    api_key: str,
    model: str,
    system_prompt: str,
    user_content: str,
    thinking_level: ThinkingLevelType,
) -> AsyncIterator[str]:
    payload: dict[str, object] = {
        "model": model,
        "stream": True,
        "temperature": 0.3,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ],
    }
    if thinking_level in {"low", "medium", "high"}:
        payload["reasoning_effort"] = thinking_level

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    async with make_pinned_httpx_client(timeout=90.0) as client:
        for attempt in range(2):
            async with client.stream(
                "POST",
                f"{base_url}/chat/completions",
                headers=headers,
                json=payload,
            ) as resp:
                if resp.status_code == 400 and attempt == 0 and "reasoning_effort" in payload:
                    payload.pop("reasoning_effort", None)
                    continue
                if resp.status_code >= 400:
                    err_body = (await resp.aread()).decode("utf-8", errors="ignore")[:240]
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail=f"Agnes 模型服务返回错误 ({resp.status_code}): {err_body}",
                    )
                async for line in resp.aiter_lines():
                    stripped = line.strip()
                    if not stripped.startswith("data:"):
                        continue
                    data_str = stripped[5:].strip()
                    if not data_str or data_str == "[DONE]":
                        continue
                    try:
                        chunk = json.loads(data_str)
                        choices = chunk.get("choices") or []
                        if choices:
                            delta_txt = (choices[0].get("delta") or {}).get("content")
                            if isinstance(delta_txt, str) and delta_txt:
                                yield delta_txt
                    except json.JSONDecodeError:
                        continue
                return


async def stream_page_translation(
    *,
    settings: Settings,
    runtime: ResolvedLlmRuntime,
    source_text: str,
    doc_category: DocCategory = "english_book",
    previous_page_tail: str = "",
    target_language: str = "中文",
    glossary: dict[str, str] | None = None,
    custom_prompt: str = "",
) -> tuple[str, AsyncIterator[str]]:
    system_prompt = build_adaptive_translate_prompt(
        target_language=target_language,
        doc_category=doc_category,
        glossary=glossary,
        custom_prompt=custom_prompt,
    )
    user_content = build_translate_user_payload(source_text, previous_page_tail)

    if runtime.provider == "agnes":
        return (
            runtime.model,
            _stream_openai_chat(
                base_url=runtime.base_url,
                api_key=runtime.api_key,
                model=runtime.model,
                system_prompt=system_prompt,
                user_content=user_content,
                thinking_level=runtime.thinking_level,
            ),
        )

    client = create_genai_client_for_runtime(settings, runtime)
    thinking_cfg = build_thinking_config(runtime.thinking_level)

    async def _gemini_generator() -> AsyncIterator[str]:
        try:
            stream = await client.aio.models.generate_content_stream(
                model=runtime.model,
                contents=user_content,
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    temperature=0.28,
                    thinking_config=thinking_cfg,
                ),
            )
            async for chunk in stream:
                if chunk.text:
                    yield chunk.text
        except genai_errors.ClientError as exc:
            # 部分轻量模型不支持显式 thinking_level 参数，自动降级无 thinking_config 重试一次
            if thinking_cfg is not None and exc.code == 400:
                stream = await client.aio.models.generate_content_stream(
                    model=runtime.model,
                    contents=user_content,
                    config=types.GenerateContentConfig(
                        system_instruction=system_prompt,
                        temperature=0.28,
                    ),
                )
                async for chunk in stream:
                    if chunk.text:
                        yield chunk.text
            else:
                raise

    return runtime.model, _gemini_generator()


async def perform_vision_ocr(
    *,
    settings: Settings,
    runtime: ResolvedLlmRuntime,
    image_bytes: bytes,
    mime_type: str = "image/png",
) -> tuple[str, str]:
    if runtime.provider == "agnes":
        b64 = base64.b64encode(image_bytes).decode("ascii")
        payload = {
            "model": runtime.model,
            "temperature": 0.1,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": VISION_OCR_PROMPT},
                        {"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{b64}"}},
                    ],
                }
            ],
        }
        async with make_pinned_httpx_client(timeout=60.0) as client:
            resp = await client.post(
                f"{runtime.base_url}/chat/completions",
                headers={"Authorization": f"Bearer {runtime.api_key}"},
                json=payload,
            )
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="当前 Agnes 模型不支持图像识别或请求失败，请切回 Gemini 通道执行版面识别",
                )
            data = resp.json()
            raw_txt = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            text = clean_model_markdown(str(raw_txt))
            if not text:
                raise HTTPException(status_code=422, detail="未能从页面图像中识别出文本")
            return runtime.model, text

    genai_client = create_genai_client_for_runtime(settings, runtime)
    response = await genai_client.aio.models.generate_content(
        model=runtime.model,
        contents=[
            types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
            types.Part.from_text(text=VISION_OCR_PROMPT),
        ],
        config=types.GenerateContentConfig(temperature=0.1),
    )
    text = clean_model_markdown(response.text or "")
    if not text:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="未能从该页面图像中识别出有效文本或公式",
        )
    return runtime.model, text
