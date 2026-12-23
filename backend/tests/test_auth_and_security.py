"""Cloudflare Zero Trust Access 双重鉴权、生产配置门禁与 SSRF 防护单元测试。"""

from __future__ import annotations

import json
import time
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException
from jwt.algorithms import RSAAlgorithm

from app.auth import CloudflareAccessVerifier, authenticate_request_or_dev, get_access_verifier
from app.config import Settings, get_settings
from app.main import create_app
from app.services.pdf_ingest import (
    extract_arxiv_id,
    is_strictly_public_ip,
    validate_public_https_url,
)


def _generate_rsa_pair() -> tuple[Any, dict[str, Any]]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk_str = RSAAlgorithm.to_jwk(private_key.public_key())
    jwk_dict = json.loads(jwk_str)
    jwk_dict["kid"] = "test-kid-1"
    jwk_dict["kty"] = "RSA"
    return private_key, jwk_dict


@pytest.mark.asyncio
async def test_cloudflare_access_jwt_verification_and_whitelist(monkeypatch: pytest.MonkeyPatch) -> None:
    priv_key, pub_jwk = _generate_rsa_pair()
    verifier = CloudflareAccessVerifier()

    async def fake_refresh(team_domain: str) -> None:
        verifier._keys_by_kid = {"test-kid-1": RSAAlgorithm.from_jwk(json.dumps(pub_jwk))}
        verifier._fetched_at = time.monotonic()

    monkeypatch.setattr(verifier, "_refresh_keys", fake_refresh)

    settings = Settings(
        ENV="test",
        STORAGE_BACKEND="local",
        CF_ACCESS_TEAM_DOMAIN="myteam.cloudflareaccess.com",
        CF_ACCESS_AUD="aud-12345",
        ALLOWED_USER_EMAILS="owner@example.com",
        DEV_AUTH_EMAIL="",
    )

    now = int(time.time())
    valid_token = jwt.encode(
        {
            "iss": "https://myteam.cloudflareaccess.com",
            "aud": "aud-12345",
            "email": "Owner@Example.com",
            "sub": "cf-sub-1",
            "iat": now - 10,
            "exp": now + 600,
        },
        priv_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    user = await authenticate_request_or_dev(valid_token, settings, verifier)
    assert user.email == "owner@example.com"
    assert user.user_id.startswith("u_")

    # 非白名单邮箱返回 403
    outsider_token = jwt.encode(
        {
            "iss": "https://myteam.cloudflareaccess.com",
            "aud": "aud-12345",
            "email": "intruder@example.com",
            "sub": "cf-sub-2",
            "iat": now - 10,
            "exp": now + 600,
        },
        priv_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    with pytest.raises(HTTPException) as exc_info:
        await authenticate_request_or_dev(outsider_token, settings, verifier)
    assert exc_info.value.status_code == 403

    # 受众 aud 不匹配返回 401
    wrong_aud_token = jwt.encode(
        {
            "iss": "https://myteam.cloudflareaccess.com",
            "aud": "other-app-aud",
            "email": "owner@example.com",
            "iat": now - 10,
            "exp": now + 600,
        },
        priv_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    with pytest.raises(HTTPException) as exc_aud:
        await authenticate_request_or_dev(wrong_aud_token, settings, verifier)
    assert exc_aud.value.status_code == 401

    # 无令牌且未启用开发绕过返回 401
    with pytest.raises(HTTPException) as exc_missing:
        await authenticate_request_or_dev("", settings, verifier)
    assert exc_missing.value.status_code == 401


def test_production_forbids_dev_bypass_or_missing_cf_access() -> None:
    with pytest.raises(ValueError, match="DEV_AUTH_EMAIL"):
        Settings(
            ENV="production",
            STORAGE_BACKEND="local",
            CF_ACCESS_TEAM_DOMAIN="myteam.cloudflareaccess.com",
            CF_ACCESS_AUD="aud-123",
            ALLOWED_USER_EMAILS="owner@example.com",
            DEV_AUTH_EMAIL="dev@localhost",
        )

    with pytest.raises(ValueError, match="CF_ACCESS"):
        Settings(
            ENV="production",
            STORAGE_BACKEND="local",
            CF_ACCESS_TEAM_DOMAIN="",
            CF_ACCESS_AUD="",
            ALLOWED_USER_EMAILS="owner@example.com",
            DEV_AUTH_EMAIL="",
        )


def test_ssrf_url_validation_and_arxiv_extraction() -> None:
    assert extract_arxiv_id("1706.03762") == "1706.03762"
    assert extract_arxiv_id("https://arxiv.org/abs/2401.12345v2") == "2401.12345v2"
    assert extract_arxiv_id("https://arxiv.org/pdf/2310.06825.pdf") == "2310.06825"

    for blocked in [
        "http://arxiv.org/pdf/1706.03762.pdf",
        "https://localhost/test.pdf",
        "https://127.0.0.1/secret.pdf",
        "https://169.254.169.254/computeMetadata/v1/",
        "https://metadata.google.internal/computeMetadata/v1/",
    ]:
        with pytest.raises(HTTPException):
            validate_public_https_url(blocked)



@pytest.mark.asyncio
async def test_static_and_dot_segment_routes_require_auth_and_kid_cooldown(
    tmp_path: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from httpx import ASGITransport, AsyncClient

    static_dir = tmp_path / "static"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<html>Private</html>", encoding="utf-8")

    priv_key, pub_jwk = _generate_rsa_pair()
    verifier = CloudflareAccessVerifier()
    refresh_calls = 0

    async def counting_refresh(team_domain: str) -> None:
        nonlocal refresh_calls
        refresh_calls += 1
        verifier._last_refresh_attempt = time.monotonic()
        verifier._keys_by_kid = {"test-kid-1": RSAAlgorithm.from_jwk(json.dumps(pub_jwk))}
        verifier._fetched_at = time.monotonic()

    monkeypatch.setattr(verifier, "_refresh_keys", counting_refresh)

    locked_settings = Settings(
        ENV="test",
        STORAGE_BACKEND="local",
        LOCAL_DATA_DIR=str(tmp_path / "db"),
        STATIC_DIR=str(static_dir),
        CF_ACCESS_TEAM_DOMAIN="myteam.cloudflareaccess.com",
        CF_ACCESS_AUD="aud-locked",
        ALLOWED_USER_EMAILS="owner@example.com",
        DEV_AUTH_EMAIL="",
        GEMINI_API_KEY="UNSET_PLACEHOLDER",
    )
    assert locked_settings.resolved_api_key == ""

    monkeypatch.setattr("app.main.get_settings", lambda: locked_settings)
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: locked_settings
    app.dependency_overrides[get_access_verifier] = lambda: verifier

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        # 仅 /api/health 免鉴权
        assert (await client.get("/api/health")).status_code == 200
        # 静态首页、点段路径与未知 API 均必须被拦截为 401
        assert (await client.get("/")).status_code == 401
        assert (await client.get("/api/../index.html")).status_code == 401
        assert (await client.get("/api/nonexistent")).status_code == 401

        # 连续携带不同未知 kid 的伪造令牌不会在冷却期内重复打爆 JWKS 端点
        now = int(time.time())
        for fake_kid in ("bad-kid-a", "bad-kid-b", "bad-kid-c"):
            bad_tok = jwt.encode(
                {
                    "iss": "https://myteam.cloudflareaccess.com",
                    "aud": "aud-locked",
                    "email": "owner@example.com",
                    "iat": now - 5,
                    "exp": now + 300,
                },
                priv_key,
                algorithm="RS256",
                headers={"kid": fake_kid},
            )
            r = await client.get("/api/me", headers={"Cf-Access-Jwt-Assertion": bad_tok})
            assert r.status_code == 401
        assert refresh_calls == 1


def test_rfc6598_and_private_ip_rejection() -> None:
    assert is_strictly_public_ip("8.8.8.8") is True
    assert is_strictly_public_ip("100.64.0.1") is False
    assert is_strictly_public_ip("10.0.0.1") is False
    assert is_strictly_public_ip("127.0.0.1") is False
    assert is_strictly_public_ip("169.254.169.254") is False
