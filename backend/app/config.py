"""全局环境变量与运行时配置（必须在导入任何 ADK Agent 前加载）。"""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# 优先在导入阶段加载项目根目录与 backend 目录下的 .env 文件，确保 ADK 模块读取到最新环境变量
_BACKEND_DIR = Path(__file__).resolve().parent.parent
_REPO_ROOT = _BACKEND_DIR.parent
for _candidate in (_REPO_ROOT / ".env.local", _REPO_ROOT / ".env", _BACKEND_DIR / ".env"):
    if _candidate.exists():
        load_dotenv(_candidate, override=False)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env", "../.env.local"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    env: Literal["development", "test", "production"] = Field(default="development", alias="ENV")
    storage_backend: Literal["gcp", "local"] = Field(default="gcp", alias="STORAGE_BACKEND")
    local_data_dir: str = Field(default=".local_data", alias="LOCAL_DATA_DIR")
    static_dir: str = Field(default="static", alias="STATIC_DIR")

    # GCP 基础配置（Vertex AI 文本/视觉模型使用 global，Live 双向语音模型使用区域端点 us-central1）
    gcp_project_id: str = Field(default="", alias="GCP_PROJECT_ID")
    gcp_location: str = Field(default="global", alias="GCP_LOCATION")
    gcp_live_location: str = Field(default="us-central1", alias="GCP_LIVE_LOCATION")
    gcs_bucket_name: str = Field(default="", alias="GCS_BUCKET_NAME")
    firestore_database: str = Field(default="(default)", alias="FIRESTORE_DATABASE")

    # Gemini 与 ADK 模型配置
    google_genai_use_enterprise: bool = Field(default=False, alias="GOOGLE_GENAI_USE_ENTERPRISE")
    gemini_api_key: str = Field(default="", alias="GEMINI_API_KEY")
    google_api_key: str = Field(default="", alias="GOOGLE_API_KEY")
    gemini_fast_model: str = Field(default="gemini-helium", alias="GEMINI_FAST_MODEL")
    gemini_deep_model: str = Field(default="gemini-4-carbon", alias="GEMINI_DEEP_MODEL")
    gemini_live_model: str = Field(default="gemini-live-1", alias="GEMINI_LIVE_MODEL")
    gemini_live_voice: str = Field(default="Fola", alias="GEMINI_LIVE_VOICE")

    # Cloudflare Zero Trust Access 鉴权配置
    cf_access_team_domain: str = Field(default="", alias="CF_ACCESS_TEAM_DOMAIN")
    cf_access_aud: str = Field(default="", alias="CF_ACCESS_AUD")
    allowed_user_emails: str = Field(default="", alias="ALLOWED_USER_EMAILS")
    dev_auth_email: str = Field(default="", alias="DEV_AUTH_EMAIL")

    # 导入限制
    max_pdf_bytes: int = Field(default=80 * 1024 * 1024, alias="MAX_PDF_BYTES")

    @property
    def resolved_api_key(self) -> str:
        raw = (self.gemini_api_key or self.google_api_key).strip()
        if raw in {"", "UNSET_PLACEHOLDER"}:
            return ""
        return raw

    @property
    def resolved_live_model(self) -> str:
        # Vertex AI 区域端点尚未发布 gemini-live-1 ID，开启 Enterprise 模式时自动映射至 GA 的 gemini-3.8-live
        if self.google_genai_use_enterprise and self.gemini_live_model == "gemini-live-1":
            return "gemini-3.8-live"
        return self.gemini_live_model

    @property
    def allowed_emails_set(self) -> set[str]:
        return {
            item.strip().lower()
            for item in self.allowed_user_emails.split(",")
            if item.strip()
        }

    @property
    def normalized_team_domain(self) -> str:
        raw = self.cf_access_team_domain.strip().rstrip("/")
        if not raw:
            return ""
        if raw.startswith("https://"):
            return raw
        if raw.startswith("http://"):
            raise ValueError("CF_ACCESS_TEAM_DOMAIN 必须使用 https")
        if "." not in raw:
            return f"https://{raw}.cloudflareaccess.com"
        return f"https://{raw}"

    @model_validator(mode="after")
    def validate_production_security(self) -> Settings:
        # 同步环境变量给 google-genai / google-adk 底层客户端（兼容 AQ. 开头的 Vertex AI Express 密钥）
        is_vertex_api_key = self.resolved_api_key.startswith("AQ.")
        # 仅在非 Enterprise 模式下同步 API Key 给底层 SDK
        if is_vertex_api_key or not self.google_genai_use_enterprise:
            if self.resolved_api_key:
                os.environ["GOOGLE_API_KEY"] = self.resolved_api_key
                os.environ["GEMINI_API_KEY"] = self.resolved_api_key
        if is_vertex_api_key:
            os.environ["GOOGLE_GENAI_USE_ENTERPRISE"] = "TRUE"
            os.environ["GOOGLE_GENAI_USE_VERTEXAI"] = "TRUE"
            # Vertex AI API Key 模式下 google-genai 禁止同时注入 GOOGLE_CLOUD_PROJECT/LOCATION
            os.environ.pop("GOOGLE_CLOUD_PROJECT", None)
            os.environ.pop("GOOGLE_CLOUD_LOCATION", None)
        elif self.google_genai_use_enterprise:
            os.environ["GOOGLE_GENAI_USE_ENTERPRISE"] = "TRUE"
            os.environ["GOOGLE_GENAI_USE_VERTEXAI"] = "TRUE"
            # 原生 GCP 服务账号模式下，移除可能干扰 google-genai 选择器的 API_KEY 环境变量
            os.environ.pop("GOOGLE_API_KEY", None)
            os.environ.pop("GEMINI_API_KEY", None)
            if self.gcp_project_id:
                os.environ["GOOGLE_CLOUD_PROJECT"] = self.gcp_project_id
            if self.gcp_location:
                os.environ["GOOGLE_CLOUD_LOCATION"] = self.gcp_location
        else:
            os.environ["GOOGLE_GENAI_USE_ENTERPRISE"] = "FALSE"
            os.environ["GOOGLE_GENAI_USE_VERTEXAI"] = "FALSE"

        if self.env == "production":
            if self.dev_auth_email.strip():
                raise ValueError("生产环境禁止启用 DEV_AUTH_EMAIL 免鉴权模式")
            if not self.cf_access_team_domain.strip() or not self.cf_access_aud.strip():
                raise ValueError("生产环境必须配置 CF_ACCESS_TEAM_DOMAIN 与 CF_ACCESS_AUD")
            if not self.allowed_emails_set:
                raise ValueError("生产环境必须配置 ALLOWED_USER_EMAILS 邮箱白名单")
            if self.storage_backend == "gcp" and (
                not self.gcp_project_id.strip() or not self.gcs_bucket_name.strip()
            ):
                raise ValueError("生产环境使用 GCP 存储时必须配置 GCP_PROJECT_ID 与 GCS_BUCKET_NAME")
        return self


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
