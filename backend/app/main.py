"""FastAPI 单容器全栈入口：统一托管 /api/*、/api/live/ws 与 Next.js 16 静态前端资源。"""

from __future__ import annotations

from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.responses import FileResponse

from app.auth import AuthenticatedUser, get_current_user
from app.config import Settings, get_settings
from app.routers import agent, live, papers, translate
from app.routers import settings as settings_router


def create_app() -> FastAPI:
    settings = get_settings()
    is_prod = settings.env == "production"
    app = FastAPI(
        title="Bookreader Private Literature Workbench",
        version="1.0.0",
        docs_url=None if is_prod else "/api/docs",
        openapi_url=None if is_prod else "/api/openapi.json",
        redoc_url=None,
    )

    @app.get("/api/health")
    async def health_check() -> dict[str, str]:
        return {"status": "ok", "service": "bookreader"}

    @app.get("/api/me")
    async def current_profile(
        user: AuthenticatedUser = Depends(get_current_user),
        cfg: Settings = Depends(get_settings),
    ) -> dict[str, object]:
        quota_ready = bool(cfg.google_genai_use_enterprise or cfg.resolved_api_key)
        return {
            "email": user.email,
            "userId": user.user_id,
            "quotaReady": quota_ready,
            "quotaMode": "gcp-enterprise" if cfg.google_genai_use_enterprise else "ai-studio-key",
            "models": {
                "fast": cfg.gemini_fast_model,
                "deep": cfg.gemini_deep_model,
                "live": cfg.resolved_live_model,
            },
            "defaultVoice": cfg.gemini_live_voice,
        }

    app.include_router(settings_router.router)
    app.include_router(papers.router)
    app.include_router(translate.router)
    app.include_router(agent.router)
    app.include_router(live.router)

    # 生产容器内挂载 Next.js output: 'export' 生成的静态站点（同样绑定 Depends(get_current_user) 强鉴权）
    static_root = _resolve_static_dir(settings.static_dir)
    if static_root.exists():
        _mount_spa_routes(app, static_root)

    return app


def _resolve_static_dir(configured: str) -> Path:
    p = Path(configured)
    if p.is_absolute():
        return p
    backend_dir = Path(__file__).resolve().parent.parent
    candidate = backend_dir / configured
    if candidate.exists():
        return candidate
    return backend_dir.parent / "out"


def _mount_spa_routes(app: FastAPI, static_root: Path) -> None:
    resolved_root = static_root.resolve()

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def serve_static_or_spa(
        full_path: str,
        _user: AuthenticatedUser = Depends(get_current_user),
    ) -> FileResponse:
        clean = full_path.strip("/")
        if clean == "api" or clean.startswith("api/"):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="接口不存在")

        candidates: list[Path] = []
        if not clean:
            candidates.append(resolved_root / "index.html")
        else:
            candidates.extend(
                [
                    resolved_root / clean,
                    resolved_root / clean / "index.html",
                    resolved_root / f"{clean}.html",
                ]
            )

        for cand in candidates:
            try:
                target = cand.resolve()
            except OSError:
                continue
            if target.is_relative_to(resolved_root) and target.is_file():
                return FileResponse(target)

        not_found = resolved_root / "404.html"
        if not_found.is_file():
            return FileResponse(not_found, status_code=status.HTTP_404_NOT_FOUND)
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="资源不存在")


app = create_app()
