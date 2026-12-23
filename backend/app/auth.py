"""Cloudflare Zero Trust Access 双重鉴权（支持 HTTP 请求头、Cookie 与 WebSocket 握手）。"""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from dataclasses import dataclass
from typing import Any

import httpx
import jwt
from fastapi import Depends, HTTPException, Request, WebSocket, status
from jwt.algorithms import RSAAlgorithm

from app.config import Settings, get_settings

_JWKS_TTL_SECONDS = 3600.0
_MIN_UNKNOWN_KID_REFRESH_SECONDS = 60.0


@dataclass(frozen=True)
class AuthenticatedUser:
    email: str
    user_id: str
    sub: str


def email_to_user_id(email: str) -> str:
    normalized = email.strip().lower()
    digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:24]
    return f"u_{digest}"


class CloudflareAccessVerifier:
    """缓存 Cloudflare Access 公钥并验证 RS256 JWT（带并发锁与未知 kid 刷新冷却保护）。"""

    def __init__(self) -> None:
        self._keys_by_kid: dict[str, Any] = {}
        self._fetched_at: float = 0.0
        self._last_refresh_attempt: float = 0.0
        self._lock = asyncio.Lock()

    async def _refresh_keys(self, team_domain: str) -> None:
        certs_url = f"{team_domain}/cdn-cgi/access/certs"
        self._last_refresh_attempt = time.monotonic()
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(certs_url)
                resp.raise_for_status()
                payload = resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="无法连接 Cloudflare Access 公钥服务",
            ) from exc

        keys: dict[str, Any] = {}
        for jwk_item in payload.get("keys", []):
            kid = jwk_item.get("kid")
            if kid and jwk_item.get("kty") == "RSA":
                keys[kid] = RSAAlgorithm.from_jwk(json.dumps(jwk_item))
        if not keys:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="未能从 Cloudflare Access 获取有效的公钥集",
            )
        self._keys_by_kid = keys
        self._fetched_at = time.monotonic()

    async def _get_public_key(self, team_domain: str, kid: str) -> Any:
        now = time.monotonic()
        expired = (now - self._fetched_at) > _JWKS_TTL_SECONDS
        if self._keys_by_kid and not expired and kid in self._keys_by_kid:
            return self._keys_by_kid[kid]

        async with self._lock:
            now = time.monotonic()
            expired = (now - self._fetched_at) > _JWKS_TTL_SECONDS
            if not self._keys_by_kid or expired:
                await self._refresh_keys(team_domain)
            elif kid not in self._keys_by_kid:
                if (now - self._last_refresh_attempt) >= _MIN_UNKNOWN_KID_REFRESH_SECONDS:
                    await self._refresh_keys(team_domain)

            key = self._keys_by_kid.get(kid)
            if key is None:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Cloudflare Access 令牌签名密钥不匹配",
                )
            return key

    async def verify_token(self, token: str, settings: Settings) -> AuthenticatedUser:
        team_domain = settings.normalized_team_domain
        aud = settings.cf_access_aud.strip()
        if not team_domain or not aud:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="服务端尚未配置 Cloudflare Access 鉴权参数",
            )

        try:
            unverified_header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="非法的访问令牌头部格式",
            ) from exc

        if unverified_header.get("alg") != "RS256":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="不支持的访问令牌签名算法",
            )

        kid = str(unverified_header.get("kid") or "")
        if not kid:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="访问令牌缺少 kid 声明",
            )

        public_key = await self._get_public_key(team_domain, kid)
        try:
            claims = jwt.decode(
                token,
                key=public_key,
                algorithms=["RS256"],
                audience=aud,
                issuer=team_domain,
                options={"require": ["exp", "iat", "aud", "iss"]},
            )
        except jwt.ExpiredSignatureError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Cloudflare Access 登录会话已过期，请刷新页面重新登录",
            ) from exc
        except jwt.PyJWTError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Cloudflare Access 令牌签名或受众校验未通过",
            ) from exc

        email = str(claims.get("email") or "").strip().lower()
        if not email:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="访问令牌未包含有效的用户邮箱身份",
            )

        allowed = settings.allowed_emails_set
        if not allowed or email not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="当前账号不在私有文献库访问白名单内",
            )

        sub = str(claims.get("sub") or email)
        return AuthenticatedUser(email=email, user_id=email_to_user_id(email), sub=sub)


_verifier = CloudflareAccessVerifier()


def get_access_verifier() -> CloudflareAccessVerifier:
    return _verifier


def _extract_cf_token_from_headers_and_cookies(
    headers: Any,
    cookies: dict[str, str],
) -> str:
    assertion = (headers.get("cf-access-jwt-assertion") or "").strip()
    if assertion:
        return assertion
    cookie_token = (cookies.get("CF_Authorization") or "").strip()
    if cookie_token:
        return cookie_token
    return ""


async def authenticate_request_or_dev(
    token: str,
    settings: Settings,
    verifier: CloudflareAccessVerifier,
) -> AuthenticatedUser:
    if token:
        return await verifier.verify_token(token, settings)

    if settings.env != "production" and settings.dev_auth_email.strip():
        email = settings.dev_auth_email.strip().lower()
        return AuthenticatedUser(email=email, user_id=email_to_user_id(email), sub=f"dev:{email}")

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="缺少 Cloudflare Access 访问凭证，该文献工作台暂不对外开放",
    )


async def get_current_user(
    request: Request,
    settings: Settings = Depends(get_settings),
    verifier: CloudflareAccessVerifier = Depends(get_access_verifier),
) -> AuthenticatedUser:
    token = _extract_cf_token_from_headers_and_cookies(request.headers, request.cookies)
    return await authenticate_request_or_dev(token, settings, verifier)


async def authenticate_websocket(
    websocket: WebSocket,
    settings: Settings | None = None,
    verifier: CloudflareAccessVerifier | None = None,
) -> AuthenticatedUser:
    active_settings = settings or get_settings()
    active_verifier = verifier or get_access_verifier()
    token = _extract_cf_token_from_headers_and_cookies(websocket.headers, websocket.cookies)
    return await authenticate_request_or_dev(token, active_settings, active_verifier)
