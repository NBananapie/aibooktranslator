"""用户多通道模型密钥配置同步与实时最新模型目录接口。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from app.auth import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.models import (
    LlmProviderType,
    ModelCatalogResponse,
    UserLlmSettingsPublic,
    UserLlmSettingsStored,
    UserLlmSettingsUpdate,
)
from app.services.gemini_service import (
    fetch_provider_model_catalog,
    to_public_llm_settings,
)
from app.services.pdf_ingest import _validate_https_syntax_only
from app.storage import get_repository
from app.storage.base import LiteratureRepository

router = APIRouter(prefix="/api", tags=["settings-models"])


async def load_user_llm_settings(
    repo: LiteratureRepository,
    user_id: str,
    settings: Settings,
) -> UserLlmSettingsStored:
    raw = await repo.get_user_settings(user_id)
    if not raw:
        return UserLlmSettingsStored(
            gcpModel=settings.gemini_fast_model,
            aistudioModel=settings.gemini_fast_model,
            liveVoice=settings.gemini_live_voice,
        )
    return UserLlmSettingsStored.model_validate(raw)


@router.get("/settings", response_model=UserLlmSettingsPublic)
async def get_llm_settings(
    user: AuthenticatedUser = Depends(get_current_user),
    cfg: Settings = Depends(get_settings),
    repo: LiteratureRepository = Depends(get_repository),
) -> UserLlmSettingsPublic:
    stored = await load_user_llm_settings(repo, user.user_id, cfg)
    return to_public_llm_settings(stored)


@router.put("/settings", response_model=UserLlmSettingsPublic)
async def update_llm_settings(
    body: UserLlmSettingsUpdate,
    user: AuthenticatedUser = Depends(get_current_user),
    cfg: Settings = Depends(get_settings),
    repo: LiteratureRepository = Depends(get_repository),
) -> UserLlmSettingsPublic:
    stored = await load_user_llm_settings(repo, user.user_id, cfg)

    if body.provider is not None:
        stored.provider = body.provider
    if body.gcpModel is not None and body.gcpModel.strip():
        stored.gcpModel = body.gcpModel.strip()
    if body.clearAistudioKey:
        stored.aistudioApiKey = ""
    elif body.aistudioApiKey is not None and body.aistudioApiKey.strip():
        stored.aistudioApiKey = body.aistudioApiKey.strip()
    if body.aistudioModel is not None and body.aistudioModel.strip():
        stored.aistudioModel = body.aistudioModel.strip()

    if body.clearAgnesKey:
        stored.agnesApiKey = ""
    elif body.agnesApiKey is not None and body.agnesApiKey.strip():
        stored.agnesApiKey = body.agnesApiKey.strip()
    if body.agnesBaseUrl is not None and body.agnesBaseUrl.strip():
        stored.agnesBaseUrl = _validate_https_syntax_only(body.agnesBaseUrl.strip()).rstrip("/")
    if body.agnesModel is not None and body.agnesModel.strip():
        stored.agnesModel = body.agnesModel.strip()

    if body.thinkingLevel is not None:
        stored.thinkingLevel = body.thinkingLevel
    if body.liveVoice is not None and body.liveVoice.strip():
        stored.liveVoice = body.liveVoice.strip()
    if body.customPrompt is not None:
        stored.customPrompt = body.customPrompt

    await repo.save_user_settings(user.user_id, stored.model_dump())
    return to_public_llm_settings(stored)


@router.get("/models", response_model=ModelCatalogResponse)
async def list_available_models(
    provider: LlmProviderType = Query(default="gcp"),
    refresh: bool = Query(default=False),
    user: AuthenticatedUser = Depends(get_current_user),
    cfg: Settings = Depends(get_settings),
    repo: LiteratureRepository = Depends(get_repository),
) -> ModelCatalogResponse:
    stored = await load_user_llm_settings(repo, user.user_id, cfg)
    return await fetch_provider_model_catalog(
        cfg,
        stored,
        provider,
        force_refresh=refresh,
    )
