"""ADK 文献研读自定义 Function Tools（全文检索、跨库检索、书摘回写、跳页联动及学术外部检索）。"""

from __future__ import annotations

import contextvars
import re
import time
import uuid
import xml.etree.ElementTree as ET
from typing import Any

import httpx
from google.adk.tools.tool_context import ToolContext

from app.models import ClipRecord
from app.storage import get_repository

# 每次智能体调用期间缓存待下发给前端阅读器的 UI 联动动作（如翻页高亮、新增书摘）
_ui_actions_var: contextvars.ContextVar[list[dict[str, Any]] | None] = contextvars.ContextVar(
    "adk_ui_actions",
    default=None,
)


def init_ui_action_buffer() -> list[dict[str, Any]]:
    buf: list[dict[str, Any]] = []
    _ui_actions_var.set(buf)
    return buf


def drain_ui_actions() -> list[dict[str, Any]]:
    buf = _ui_actions_var.get()
    if not buf:
        return []
    copied = list(buf)
    buf.clear()
    return copied


def _push_ui_action(action: dict[str, Any]) -> None:
    buf = _ui_actions_var.get()
    if buf is not None:
        buf.append(action)


def _get_identity_from_context(tool_context: ToolContext) -> tuple[str, str]:
    user_id = str(tool_context.state.get("user_id") or "")
    paper_id = str(tool_context.state.get("paper_id") or "")
    if not user_id or not paper_id:
        raise ValueError("当前会话缺少绑定的 user_id 或 paper_id")
    return user_id, paper_id


async def get_paper_metadata_and_toc(tool_context: ToolContext) -> dict[str, Any]:
    """获取当前正在阅读文献的元数据、作者、摘要、章节目录大纲与锁定术语表。"""
    user_id, paper_id = _get_identity_from_context(tool_context)
    repo = get_repository()
    paper = await repo.get_paper(user_id, paper_id)
    if not paper:
        return {"error": "未找到当前文献"}
    return {
        "paperId": paper.id,
        "title": paper.title,
        "authors": paper.authors,
        "abstract": paper.abstract,
        "sourceUrl": paper.sourceUrl,
        "totalPages": paper.totalPages,
        "currentReadPage": paper.lastReadPage,
        "tags": paper.tags,
        "toc": [item.model_dump() for item in paper.toc[:60]],
        "glossary": paper.glossary,
    }


async def search_paper_pages(
    query: str,
    tool_context: ToolContext,
    limit: int = 5,
) -> dict[str, Any]:
    """在当前文献的全部页面原文与译文中搜索关键词、术语、公式编号或图表引用，返回匹配页码与上下文片段。

    Args:
        query: 要搜索的英文或中文关键词、公式/图表编号（如 "Figure 2"、"ablation"、"注意力机制"）。
        limit: 返回的最大命中页数（1 到 10）。
    """
    user_id, paper_id = _get_identity_from_context(tool_context)
    repo = get_repository()
    capped = min(max(1, limit), 10)
    hits = await repo.search_paper_pages(user_id, paper_id, query, limit=capped)
    return {"query": query, "count": len(hits), "matches": hits}


async def read_specific_pages(
    page_numbers: list[int],
    tool_context: ToolContext,
) -> dict[str, Any]:
    """读取当前文献指定页码列表（单次最多 6 页）的完整原文与中文译文，用于精读推导或跨章节对比。

    Args:
        page_numbers: 需要读取的页码列表，例如 [1, 3, 7]。
    """
    user_id, paper_id = _get_identity_from_context(tool_context)
    repo = get_repository()
    target_pages = sorted({int(p) for p in page_numbers if int(p) >= 1})[:6]
    records = await repo.get_pages(user_id, paper_id, page_numbers=target_pages)
    pages_payload = []
    for rec in records:
        pages_payload.append(
            {
                "pageNumber": rec.pageNumber,
                "hasFigures": rec.hasFigures,
                "sourceText": (rec.ocrMarkdown or rec.sourceText)[:4500],
                "translationMarkdown": rec.translationMarkdown[:4500],
            }
        )
    return {"pages": pages_payload}


async def search_user_library(
    query: str,
    tool_context: ToolContext,
    tag: str = "",
) -> dict[str, Any]:
    """跨用户整个私有云端文献库检索其他已收藏论文与历史书摘批注，用于多文献横向对比。

    Args:
        query: 检索关键词或主题。
        tag: 可选标签过滤（为空时检索全部文献）。
    """
    user_id, _ = _get_identity_from_context(tool_context)
    repo = get_repository()
    hits = await repo.search_library(
        user_id,
        query=query,
        tag=tag.strip() or None,
        limit=6,
    )
    return {"query": query, "matches": hits}


async def save_paper_clip(
    page_number: int,
    quote_text: str,
    note: str,
    tool_context: ToolContext,
) -> dict[str, Any]:
    """在当前文献指定页码保存一条精选书摘与研读批注到云端数据库，并实时同步到阅读器书摘栏。

    Args:
        page_number: 书摘所在的文献页码（>=1）。
        quote_text: 摘录的核心原句、结论或公式说明。
        note: 研读批注、方法总结或思考备注。
    """
    user_id, paper_id = _get_identity_from_context(tool_context)
    repo = get_repository()
    now = int(time.time() * 1000)
    clip = ClipRecord(
        id=str(uuid.uuid4()),
        pageNumber=max(1, int(page_number)),
        text=quote_text.strip()[:4000],
        sourceText=f"AI 伴读提炼 · P.{page_number}",
        note=note.strip()[:4000],
        createdAt=now,
        updatedAt=now,
    )
    saved = await repo.upsert_clip(user_id, paper_id, clip)
    _push_ui_action({"type": "clip_saved", "clip": saved.model_dump()})
    return {"status": "saved", "clipId": saved.id, "pageNumber": saved.pageNumber}


async def navigate_reader_to_page(
    page_number: int,
    tool_context: ToolContext,
    highlight_text: str = "",
) -> dict[str, Any]:
    """控制前端 PDF 阅读器立即跳转到指定页码，并可选高亮目标英文原句。

    Args:
        page_number: 要跳转的目标页码（>=1）。
        highlight_text: 可选需要在 PDF 原文上高亮定位的英文原句片段。
    """
    user_id, paper_id = _get_identity_from_context(tool_context)
    repo = get_repository()
    paper = await repo.get_paper(user_id, paper_id)
    max_page = paper.totalPages if paper and paper.totalPages > 0 else page_number
    clamped = min(max(1, int(page_number)), max_page)
    _push_ui_action(
        {
            "type": "navigate_page",
            "pageNumber": clamped,
            "highlightText": highlight_text.strip(),
        }
    )
    return {"status": "navigated", "pageNumber": clamped}


async def search_arxiv(query: str, max_results: int = 5) -> dict[str, Any]:
    """检索 ArXiv 学术预印本库，用于追查参考文献、作者近期相关工作或寻找对比论文。

    Args:
        query: 论文标题、作者或主题检索词（英文检索效果最佳）。
        max_results: 返回条数（1 到 8）。
    """
    capped = min(max(1, int(max_results)), 8)
    params: dict[str, str | int] = {
        "search_query": f"all:{query.strip()}",
        "start": 0,
        "max_results": capped,
        "sortBy": "relevance",
    }
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.get("https://export.arxiv.org/api/query", params=params)
            resp.raise_for_status()
            root = ET.fromstring(resp.text)
    except Exception as exc:
        return {"error": f"ArXiv 检索暂时不可用: {exc}", "papers": []}

    ns = {"atom": "http://www.w3.org/2005/Atom"}
    papers: list[dict[str, Any]] = []
    for entry in root.findall("atom:entry", ns):
        entry_id = (entry.findtext("atom:id", default="", namespaces=ns) or "").strip()
        title = re.sub(
            r"\s+",
            " ",
            entry.findtext("atom:title", default="", namespaces=ns) or "",
        ).strip()
        summary = re.sub(
            r"\s+",
            " ",
            entry.findtext("atom:summary", default="", namespaces=ns) or "",
        ).strip()
        published = (entry.findtext("atom:published", default="", namespaces=ns) or "")[:10]
        authors = [
            (a.findtext("atom:name", default="", namespaces=ns) or "").strip()
            for a in entry.findall("atom:author", ns)
        ]
        papers.append(
            {
                "title": title,
                "authors": authors[:6],
                "published": published,
                "url": entry_id,
                "abstract": summary[:450],
            }
        )
    return {"query": query, "papers": papers}


async def search_semantic_scholar(query: str, max_results: int = 5) -> dict[str, Any]:
    """通过 Semantic Scholar 学术图谱检索论文、发表年份、引用次数（citationCount）与开放获取链接。

    Args:
        query: 论文标题或学术主题检索词。
        max_results: 返回条数（1 到 8）。
    """
    capped = min(max(1, int(max_results)), 8)
    params: dict[str, str | int] = {
        "query": query.strip(),
        "limit": capped,
        "fields": "title,year,citationCount,authors,venue,url,openAccessPdf,abstract",
    }
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.get(
                "https://api.semanticscholar.org/graph/v1/paper/search",
                params=params,
            )
            resp.raise_for_status()
            payload = resp.json()
    except Exception as exc:
        return {"error": f"Semantic Scholar 检索暂时不可用: {exc}", "papers": []}

    results: list[dict[str, Any]] = []
    for item in payload.get("data") or []:
        authors = [a.get("name", "") for a in (item.get("authors") or [])[:6] if a.get("name")]
        oa_pdf = (item.get("openAccessPdf") or {}).get("url") or ""
        results.append(
            {
                "title": item.get("title", ""),
                "year": item.get("year"),
                "venue": item.get("venue", ""),
                "citationCount": item.get("citationCount", 0),
                "authors": authors,
                "url": item.get("url", ""),
                "openAccessPdf": oa_pdf,
                "abstract": (item.get("abstract") or "")[:400],
            }
        )
    return {"query": query, "papers": results}
