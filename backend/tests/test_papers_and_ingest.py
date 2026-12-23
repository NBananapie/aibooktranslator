"""PDF 全文/目录提取、文献库 CRUD、书摘批注与多端增量同步集成测试。"""

from __future__ import annotations

from pathlib import Path

import pymupdf
import pytest
from httpx import ASGITransport, AsyncClient

from app.config import Settings, get_settings
from app.main import create_app
from app.storage import get_blob_store, get_repository
from app.storage.local_store import LocalBlobStore, LocalLiteratureRepository


def _build_sample_academic_pdf() -> bytes:
    doc = pymupdf.open()
    page1 = doc.new_page(width=595, height=842)
    page1.insert_text(
        (72, 80),
        "Attention Is All You Need: Scaled Dot-Product Formulation",
        fontsize=15,
    )
    page1.insert_text(
        (72, 130),
        "1. Introduction\nWe compute attention weights over keys and values with matrix scaling.",
        fontsize=11,
    )
    page2 = doc.new_page(width=595, height=842)
    page2.insert_text(
        (72, 80),
        "2. Ablation Experiments\nTable 3 reports BLEU 28.4 on WMT 2014 English-to-German.",
        fontsize=11,
    )
    doc.set_toc([[1, "1. Introduction", 1], [1, "2. Ablation Experiments", 2]])
    doc.set_metadata({"title": "Scaled Dot-Product Paper", "author": "Ashish Vaswani; Noam Shazeer"})
    data = doc.tobytes()
    doc.close()
    return data


@pytest.mark.asyncio
async def test_paper_lifecycle_clips_search_and_sync(tmp_path: Path) -> None:
    test_settings = Settings(
        ENV="test",
        STORAGE_BACKEND="local",
        LOCAL_DATA_DIR=str(tmp_path),
        DEV_AUTH_EMAIL="researcher@example.com",
        GOOGLE_GENAI_USE_ENTERPRISE=False,
        GEMINI_API_KEY="test-dummy-key",
    )
    enterprise_settings = Settings(
        ENV="test",
        STORAGE_BACKEND="local",
        GCP_PROJECT_ID="enjoy-read-agent",
        GOOGLE_GENAI_USE_ENTERPRISE=True,
    )
    assert enterprise_settings.resolved_live_model == "gemini-3.8-live"
    repo = LocalLiteratureRepository(tmp_path)
    blobs = LocalBlobStore(tmp_path)

    app = create_app()
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_repository] = lambda: repo
    app.dependency_overrides[get_blob_store] = lambda: blobs

    pdf_bytes = _build_sample_academic_pdf()

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        # 1. 健康检查与账号状态
        health = await client.get("/api/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"

        me = await client.get("/api/me")
        assert me.status_code == 200
        assert me.json()["email"] == "researcher@example.com"
        assert me.json()["models"]["fast"] == "gemini-helium"
        assert me.json()["models"]["live"] == "gemini-live-1"

        # 2. 上传学术 PDF 并校验自动目录提取与去重
        resp = await client.post(
            "/api/papers/upload",
            files={"file": ("transformer.pdf", pdf_bytes, "application/pdf")},
            data={"tags_json": '["NLP", "Transformer"]'},
        )
        assert resp.status_code == 200
        paper = resp.json()
        paper_id = paper["id"]
        assert paper["title"] == "Scaled Dot-Product Paper"
        assert paper["totalPages"] == 2
        assert len(paper["toc"]) == 2
        assert paper["tags"] == ["NLP", "Transformer"]

        # 重复上传相同内容指纹自动幂等去重
        dup = await client.post(
            "/api/papers/upload",
            files={"file": ("copy.pdf", pdf_bytes, "application/pdf")},
        )
        assert dup.status_code == 200
        assert dup.json()["id"] == paper_id

        # 3. 跨文献全文搜索（命中第 2 页 BLEU 28.4）
        search_res = await client.get("/api/papers", params={"q": "BLEU 28.4"})
        assert search_res.status_code == 200
        assert len(search_res.json()) == 1

        # 4. 下载 PDF 原件
        dl = await client.get(f"/api/papers/{paper_id}/pdf")
        assert dl.status_code == 200
        assert dl.content.startswith(b"%PDF-")

        # 5. 新增书摘、补充批注与增量同步
        clip_res = await client.post(
            f"/api/papers/{paper_id}/clips",
            json={
                "pageNumber": 2,
                "text": "BLEU 28.4 on WMT 2014 English-to-German",
                "note": "关键基线对比结果",
            },
        )
        assert clip_res.status_code == 200
        clip_id = clip_res.json()["id"]

        patch_clip = await client.patch(
            f"/api/papers/{paper_id}/clips/{clip_id}",
            json={"note": "更新后的消融实验批注"},
        )
        assert patch_clip.status_code == 200
        assert patch_clip.json()["note"] == "更新后的消融实验批注"

        # 更新阅读进度至第 2 页，状态自动由 unread 变为 reading
        patch_meta = await client.patch(
            f"/api/papers/{paper_id}",
            json={"lastReadPage": 2},
        )
        assert patch_meta.status_code == 200
        assert patch_meta.json()["readingStatus"] == "reading"

        sync_res = await client.get(f"/api/papers/{paper_id}/sync", params={"since": 0})
        assert sync_res.status_code == 200
        sync_payload = sync_res.json()
        assert len(sync_payload["pages"]) == 2
        assert len(sync_payload["clips"]) == 1
        assert sync_payload["paper"]["lastReadPage"] == 2

        # 6. 校验多通道密钥托管（脱敏回显）与动态模型目录
        put_cfg = await client.put(
            "/api/settings",
            json={
                "provider": "agnes",
                "agnesApiKey": "sk-secret-agnes-token-9988",
                "agnesModel": "agnes-3.0-flash",
                "aistudioApiKey": "test-studio-dummy-key-12345",
                "thinkingLevel": "high",
            },
        )
        assert put_cfg.status_code == 200
        cfg_json = put_cfg.json()
        assert cfg_json["provider"] == "agnes"
        assert cfg_json["hasAgnesKey"] is True
        assert "9988" in cfg_json["agnesKeyHint"]
        assert "sk-secret-agnes-token-9988" not in str(cfg_json)
        assert cfg_json["hasAistudioKey"] is True
        assert cfg_json["thinkingLevel"] == "high"

        models_gcp = await client.get("/api/models", params={"provider": "gcp"})
        assert models_gcp.status_code == 200
        assert any(m["id"] == "gemini-helium" for m in models_gcp.json()["models"])
