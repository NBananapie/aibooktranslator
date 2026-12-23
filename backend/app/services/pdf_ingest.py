"""PDF 全文/目录解析、页面渲染及 ArXiv / 公网 URL 安全导入服务。"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import re
import socket
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from urllib.parse import urljoin, urlparse

import httpcore
import httpx
import pymupdf
from fastapi import HTTPException, status

from app.models import DocCategory, PageRecord, TocItem

_ARXIV_ID_RE = re.compile(
    r"(?:arxiv\.org/(?:abs|pdf)/|^arxiv:|^)(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?$",
    re.IGNORECASE,
)


@dataclass
class ParsedPdfBundle:
    fingerprint: str
    title: str
    doc_category: DocCategory
    authors: list[str]
    total_pages: int
    toc: list[TocItem]
    pages: list[PageRecord]


@dataclass
class RemotePaperPayload:
    pdf_bytes: bytes
    filename: str
    title: str
    authors: list[str]
    abstract: str
    tags: list[str]
    source_url: str


def compute_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def extract_arxiv_id(raw: str) -> str | None:
    cleaned = raw.strip().split("?")[0].rstrip("/")
    match = _ARXIV_ID_RE.search(cleaned)
    return match.group(1) if match else None


def _extract_ordered_page_text(page: pymupdf.Page) -> str:
    """提取适合学术双栏排版的页面纯文本。"""
    blocks = page.get_text("blocks")
    text_blocks = [
        (float(b[0]), float(b[1]), float(b[2]), float(b[3]), str(b[4]).strip())
        for b in blocks
        if len(b) >= 7 and b[6] == 0 and str(b[4]).strip()
    ]
    if not text_blocks:
        return ""

    page_width = float(page.rect.width or 600.0)
    mid_x = page_width * 0.5
    left_col: list[tuple[float, float, str]] = []
    right_col: list[tuple[float, float, str]] = []
    spanning: list[tuple[float, float, str]] = []

    for x0, y0, x1, _y1, txt in text_blocks:
        width = x1 - x0
        if width > page_width * 0.58 or (x0 < mid_x - 24 and x1 > mid_x + 24):
            spanning.append((y0, x0, txt))
        elif (x0 + x1) * 0.5 <= mid_x:
            left_col.append((y0, x0, txt))
        else:
            right_col.append((y0, x0, txt))

    # 若明显存在左右双栏，则按“顶部通栏 -> 左栏 -> 右栏 -> 底部通栏”顺序重排，避免双栏串行
    if len(left_col) >= 2 and len(right_col) >= 2:
        col_top = min(left_col[0][0], right_col[0][0])
        col_bottom = max(b[0] for b in left_col + right_col)
        top_span = sorted([b for b in spanning if b[0] <= col_top + 12], key=lambda b: (b[0], b[1]))
        bottom_span = sorted([b for b in spanning if b[0] > col_top + 12], key=lambda b: (b[0], b[1]))
        ordered = (
            [b[2] for b in top_span]
            + [b[2] for b in sorted(left_col, key=lambda b: (b[0], b[1]))]
            + [b[2] for b in sorted(right_col, key=lambda b: (b[0], b[1]))]
            + [b[2] for b in bottom_span and [x for x in bottom_span if x[0] >= col_bottom - 24] or bottom_span]
        )
        return "\n\n".join(ordered)

    all_sorted = sorted(text_blocks, key=lambda b: (round(b[1] / 6.0), b[0]))
    return "\n\n".join(b[4] for b in all_sorted)


def detect_document_category(pages: list[PageRecord], source_url: str = "") -> DocCategory:
    """根据前几页文本特征轻量识别读物类型（中文书 / 外文书 / 学术文献）。"""
    if "arxiv.org" in source_url.lower():
        return "academic_paper"

    sample = "\n".join(p.sourceText for p in pages[:5] if p.sourceText)[:8000]
    if not sample.strip():
        return "english_book"

    cjk_chars = len(re.findall(r"[\u4e00-\u9fff]", sample))
    latin_letters = len(re.findall(r"[A-Za-z]", sample))
    if cjk_chars >= 40 and cjk_chars >= latin_letters * 0.28:
        # 中文学术论文若同时出现摘要/参考文献特征也可识别，但默认作为中文读物直接开启原文模式体验更佳
        return "chinese_book"

    lower = sample.lower()
    academic_signals = sum(
        1
        for kw in (
            "abstract",
            "introduction",
            "references",
            "arxiv:",
            "doi:",
            "et al.",
            "proceedings",
            "university",
            "theorem",
        )
        if kw in lower
    )
    if academic_signals >= 3:
        return "academic_paper"
    return "english_book"


def _parse_pdf_sync(pdf_bytes: bytes, fallback_filename: str) -> ParsedPdfBundle:
    if not pdf_bytes.startswith(b"%PDF-"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="上传的文件不是合法的 PDF 文档",
        )

    fingerprint = compute_sha256(pdf_bytes)
    now = int(time.time() * 1000)

    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"PDF 解析失败: {exc}",
        ) from exc

    with doc:
        total_pages = doc.page_count
        if total_pages <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="PDF 页数为空",
            )

        meta = doc.metadata or {}
        raw_title = (meta.get("title") or "").strip()
        fallback_stem = re.sub(r"\.pdf$", "", fallback_filename, flags=re.IGNORECASE).strip()
        title = raw_title if len(raw_title) >= 4 and not raw_title.lower().startswith("untitled") else fallback_stem
        raw_author = (meta.get("author") or "").strip()
        authors = [a.strip() for a in re.split(r"[;,]", raw_author) if a.strip()] if raw_author else []

        toc_items: list[TocItem] = []
        for entry in doc.get_toc(simple=True) or []:
            if len(entry) >= 3:
                lvl, heading, pg = int(entry[0]), str(entry[1]).strip(), int(entry[2])
                if heading and 1 <= pg <= total_pages:
                    toc_items.append(TocItem(level=min(max(lvl, 1), 6), title=heading, page=pg))

        pages: list[PageRecord] = []
        for idx in range(total_pages):
            page = doc.load_page(idx)
            page_text = _extract_ordered_page_text(page)
            has_figures = bool(page.get_images(full=False))
            pages.append(
                PageRecord(
                    pageNumber=idx + 1,
                    sourceText=page_text,
                    hasFigures=has_figures,
                    updatedAt=now,
                )
            )

    return ParsedPdfBundle(
        fingerprint=fingerprint,
        title=title or "未命名读物",
        doc_category=detect_document_category(pages),
        authors=authors,
        total_pages=total_pages,
        toc=toc_items,
        pages=pages,
    )


async def parse_pdf_bytes(pdf_bytes: bytes, fallback_filename: str) -> ParsedPdfBundle:
    return await asyncio.to_thread(_parse_pdf_sync, pdf_bytes, fallback_filename)


def _render_page_png_sync(pdf_bytes: bytes, page_number: int, dpi: int = 160) -> bytes:
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
        if page_number < 1 or page_number > doc.page_count:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"页码 {page_number} 超出文献范围 (1-{doc.page_count})",
            )
        page = doc.load_page(page_number - 1)
        pix = page.get_pixmap(dpi=dpi, alpha=False)
        return pix.tobytes("png")


async def render_pdf_page_png(pdf_bytes: bytes, page_number: int, dpi: int = 160) -> bytes:
    return await asyncio.to_thread(_render_page_png_sync, pdf_bytes, page_number, dpi)


def is_strictly_public_ip(ip_str: str) -> bool:
    ip_obj = ipaddress.ip_address(ip_str)
    return bool(
        ip_obj.is_global
        and not ip_obj.is_private
        and not ip_obj.is_loopback
        and not ip_obj.is_link_local
        and not ip_obj.is_multicast
        and not ip_obj.is_reserved
        and not ip_obj.is_unspecified
    )


def validate_public_https_url(url: str) -> str:
    """严格校验仅允许访问公网 HTTPS 地址，阻止内网 / RFC 6598 / Metadata SSRF。"""
    parsed = urlparse(url.strip())
    if parsed.scheme != "https" or not parsed.hostname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="仅支持通过 https:// 公网地址导入文献",
        )
    if parsed.username or parsed.password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="URL 不允许包含认证凭据",
        )
    host = parsed.hostname.lower()
    if host in {"localhost", "metadata.google.internal"} or host.endswith((".local", ".internal")):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="禁止访问本地或内网保留域名",
        )

    try:
        addr_infos = socket.getaddrinfo(host, parsed.port or 443, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"无法解析目标域名: {host}",
        ) from exc

    for info in addr_infos:
        ip_str = str(info[4][0])
        if not is_strictly_public_ip(ip_str):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="目标地址解析至非公网网段，已被安全策略拦截",
            )
    return parsed.geturl()


class _PinnedPublicNetworkBackend(httpcore.AsyncNetworkBackend):
    """在 TCP 建连瞬间执行异步 DNS 解析、校验公网 IP 并直接固定连接到已校验 IP（消除 DNS Rebinding TOCTOU）。"""

    def __init__(self) -> None:
        self._inner = httpcore.AnyIOBackend()

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: object = None,
    ) -> httpcore.AsyncNetworkStream:
        loop = asyncio.get_running_loop()
        try:
            infos = await loop.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
        except socket.gaierror as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"无法解析目标域名: {host}",
            ) from exc

        verified_ip = ""
        for info in infos:
            candidate = str(info[4][0])
            if not is_strictly_public_ip(candidate):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="建连阶段检测到非公网 IP，已阻断 DNS Rebinding 请求",
                )
            if not verified_ip:
                verified_ip = candidate

        if not verified_ip:
            raise HTTPException(status_code=400, detail=f"目标域名无可用公网地址: {host}")

        kwargs: dict[str, object] = {
            "host": verified_ip,
            "port": port,
            "timeout": timeout,
            "local_address": local_address,
        }
        if socket_options is not None:
            kwargs["socket_options"] = socket_options
        return await self._inner.connect_tcp(**kwargs)  # type: ignore[arg-type]

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: object = None,
    ) -> httpcore.AsyncNetworkStream:
        raise HTTPException(status_code=400, detail="禁止连接本地 Unix Socket")

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


def _validate_https_syntax_only(url: str) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme != "https" or not parsed.hostname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="仅支持通过 https:// 公网地址导入文献",
        )
    if parsed.username or parsed.password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="URL 不允许包含认证凭据",
        )
    host = parsed.hostname.lower()
    if host in {"localhost", "metadata.google.internal"} or host.endswith((".local", ".internal")):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="禁止访问本地或内网保留域名",
        )
    return parsed.geturl()


async def _download_pdf_safely(url: str, max_bytes: int) -> bytes:
    current_url = _validate_https_syntax_only(url)
    headers = {"User-Agent": "BookreaderLiteratureWorkbench/1.0 (Academic Personal Reader)"}
    pool = httpcore.AsyncConnectionPool(network_backend=_PinnedPublicNetworkBackend())
    transport = httpx.AsyncHTTPTransport()
    transport._pool = pool  # noqa: SLF001
    async with httpx.AsyncClient(
        timeout=45.0,
        follow_redirects=False,
        headers=headers,
        transport=transport,
    ) as client:
        for _ in range(5):
            async with client.stream("GET", current_url) as resp:
                if resp.status_code in {301, 302, 303, 307, 308}:
                    location = resp.headers.get("location")
                    if not location:
                        raise HTTPException(status_code=400, detail="目标重定向缺少 Location")
                    current_url = _validate_https_syntax_only(urljoin(current_url, location))
                    continue

                if resp.status_code >= 400:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail=f"下载远程 PDF 失败 (HTTP {resp.status_code})",
                    )

                chunks: list[bytes] = []
                total = 0
                async for chunk in resp.aiter_bytes():
                    total += len(chunk)
                    if total > max_bytes:
                        raise HTTPException(
                            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                            detail="远程 PDF 体积超出限制",
                        )
                    chunks.append(chunk)
                data = b"".join(chunks)
                if not data.startswith(b"%PDF-"):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="目标链接返回的不是有效的 PDF 文件流",
                    )
                return data

    raise HTTPException(status_code=400, detail="远程链接重定向次数过多")


async def _fetch_arxiv_metadata(arxiv_id: str) -> tuple[str, list[str], str, list[str]]:
    api_url = f"https://export.arxiv.org/api/query?id_list={arxiv_id}"
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(api_url)
            resp.raise_for_status()
            root = ET.fromstring(resp.text)
    except Exception:
        return ("", [], "", ["arXiv"])

    ns = {"atom": "http://www.w3.org/2005/Atom", "arxiv": "http://arxiv.org/schemas/atom"}
    entry = root.find("atom:entry", ns)
    if entry is None:
        return ("", [], "", ["arXiv"])

    title_raw = entry.findtext("atom:title", default="", namespaces=ns)
    title = re.sub(r"\s+", " ", title_raw).strip()
    summary_raw = entry.findtext("atom:summary", default="", namespaces=ns)
    abstract = re.sub(r"\s+", " ", summary_raw).strip()
    authors = [
        (a.findtext("atom:name", default="", namespaces=ns) or "").strip()
        for a in entry.findall("atom:author", ns)
        if (a.findtext("atom:name", default="", namespaces=ns) or "").strip()
    ]
    tags = ["arXiv"]
    primary_cat = entry.find("arxiv:primary_category", ns)
    if primary_cat is not None and primary_cat.attrib.get("term"):
        tags.append(primary_cat.attrib["term"])
    return (title, authors, abstract, tags)


async def fetch_paper_from_url_or_arxiv(raw_input: str, max_bytes: int) -> RemotePaperPayload:
    arxiv_id = extract_arxiv_id(raw_input)
    if arxiv_id:
        pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
        canonical_url = f"https://arxiv.org/abs/{arxiv_id}"
        (title, authors, abstract, tags), pdf_bytes = await asyncio.gather(
            _fetch_arxiv_metadata(arxiv_id),
            _download_pdf_safely(pdf_url, max_bytes),
        )
        safe_title = re.sub(r'[\\/:*?"<>|]+', " ", title).strip() if title else arxiv_id
        filename = f"{safe_title[:120]}.pdf"
        return RemotePaperPayload(
            pdf_bytes=pdf_bytes,
            filename=filename,
            title=title or arxiv_id,
            authors=authors,
            abstract=abstract,
            tags=tags,
            source_url=canonical_url,
        )

    clean_url = _validate_https_syntax_only(raw_input)
    pdf_bytes = await _download_pdf_safely(clean_url, max_bytes)
    path_name = PathNameFromUrl(clean_url)
    return RemotePaperPayload(
        pdf_bytes=pdf_bytes,
        filename=path_name,
        title="",
        authors=[],
        abstract="",
        tags=[],
        source_url=clean_url,
    )


def PathNameFromUrl(url: str) -> str:
    tail = urlparse(url).path.rstrip("/").split("/")[-1] or "imported-paper.pdf"
    if not tail.lower().endswith(".pdf"):
        tail = f"{tail}.pdf"
    return tail
