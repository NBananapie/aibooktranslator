"use client";

import { useState, useRef, useEffect, useCallback, useEffectEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  CachedPaperRecord,
  getCachedPaper,
  getCachedPdf,
  ReaderLayoutMode,
  saveCachedPaper,
  saveCachedPdf,
  updateCachedPaper,
} from '@/lib/db';
import {
  fetchPaperPdfBuffer,
  mergeDtoIntoCachedPaper,
  patchPaperMeta,
  syncPaperRemote,
} from '@/lib/apiClient';

export interface UsePdfDocumentOptions {
  fileId: string | null;
}

export function usePdfDocument(options: UsePdfDocumentOptions) {
  const { fileId } = options;
  const router = useRouter();

  const [dbRecord, setDbRecord] = useState<CachedPaperRecord | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState<boolean>(true);
  const [prevFileId, setPrevFileId] = useState<string | null>(fileId);
  if (fileId !== prevFileId) {
    setPrevFileId(fileId);
    setIsLoadingPdf(true);
  }
  const [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [pageNumber, setPageNumber] = useState<number>(1);
  const [resumePrompt, setResumePrompt] = useState<{ page: number; totalPages?: number } | null>(null);

  const [isEditingTitle, setIsEditingTitle] = useState<boolean>(false);
  const [editTitleValue, setEditTitleValue] = useState<string>('');

  const [leftPaneWidth, setLeftPaneWidth] = useState<number>(50);
  const [layoutMode, setLayoutModeState] = useState<ReaderLayoutMode>('split');
  const [isResizing, setIsResizing] = useState<boolean>(false);
  const [pdfRenderWidth, setPdfRenderWidth] = useState<number>(600);
  const [zoomScale, setZoomScale] = useState<number>(1.0);

  const containerRef = useRef<HTMLDivElement>(null);
  const leftPaneRef = useRef<HTMLDivElement>(null);
  const pdfWrapperRef = useRef<HTMLDivElement>(null);
  const hasNavigatedRef = useRef(false);

  // 从云端增量拉取最新译文、OCR、书摘与进度并合并进本地缓存
  const refreshFromCloud = useCallback(async (targetId: string, since = 0) => {
    const syncData = await syncPaperRemote(targetId, since);
    const localExisting = await getCachedPaper(targetId);
    const nextTranslations: Record<number, string> = { ...(localExisting?.translations ?? {}) };
    const nextOcr: Record<number, string> = { ...(localExisting?.ocrPages ?? {}) };

    for (const pg of syncData.pages) {
      if (pg.translationMarkdown) {
        nextTranslations[pg.pageNumber] = pg.translationMarkdown;
      }
      if (pg.ocrMarkdown) {
        nextOcr[pg.pageNumber] = pg.ocrMarkdown;
      }
    }

    const clipMap = new Map<string, CachedPaperRecord['clips'][number]>();
    if (since > 0 && localExisting?.clips) {
      for (const c of localExisting.clips) clipMap.set(c.id, c);
    }
    for (const c of syncData.clips) {
      if (c.deletedAt) {
        clipMap.delete(c.id);
      } else {
        clipMap.set(c.id, c);
      }
    }
    const mergedClips = Array.from(clipMap.values()).sort((a, b) => b.createdAt - a.createdAt);

    const mergedRecord: CachedPaperRecord = {
      ...mergeDtoIntoCachedPaper(syncData.paper, localExisting),
      translations: nextTranslations,
      ocrPages: nextOcr,
      clips: mergedClips,
      lastSyncedAt: Math.max(0, syncData.serverTime - 2000),
    };
    await saveCachedPaper(mergedRecord);
    return mergedRecord;
  }, []);

  // 1. 打开阅读器：优先读取本地缓存 PDF 实现秒开，缺失时从 GCS 下载并写入本地缓存
  useEffect(() => {
    if (!fileId) return;
    let cancelled = false;
    hasNavigatedRef.current = false;

    (async () => {
      let [cachedPaper, cachedPdf] = await Promise.all([
        getCachedPaper(fileId),
        getCachedPdf(fileId),
      ]);

      const applyDefaultLayout = (rec: CachedPaperRecord) => {
        const saved = localStorage.getItem(`reader_layout_${rec.id}`) as ReaderLayoutMode | null;
        if (saved === 'source' || saved === 'split' || saved === 'translation') {
          setLayoutModeState(saved);
        } else {
          setLayoutModeState(rec.docCategory === 'chinese_book' ? 'source' : 'split');
        }
      };

      if (cachedPaper && cachedPdf && !cancelled) {
        setDbRecord(cachedPaper);
        applyDefaultLayout(cachedPaper);
        setFile(new File([cachedPdf], cachedPaper.filename, { type: 'application/pdf' }));
        setEditTitleValue(cachedPaper.title || cachedPaper.filename);
        setNumPages(cachedPaper.totalPages || 0);
        setIsLoadingPdf(false);
        if (cachedPaper.lastReadPage && cachedPaper.lastReadPage > 1) {
          setResumePrompt({ page: cachedPaper.lastReadPage, totalPages: cachedPaper.totalPages });
        }
      }

      // 同步云端最新文献状态
      try {
        cachedPaper = await refreshFromCloud(fileId, cachedPaper?.lastSyncedAt ?? 0);
      } catch (err) {
        if (!cachedPaper) {
          console.error('云端文献不存在或无访问权限', err);
          if (!cancelled) router.replace('/');
          return;
        }
      }

      if (cancelled || !cachedPaper) return;
      setDbRecord(cachedPaper);
      applyDefaultLayout(cachedPaper);
      setEditTitleValue(cachedPaper.title || cachedPaper.filename);
      if (cachedPaper.totalPages) setNumPages(cachedPaper.totalPages);

      if (!cachedPdf) {
        try {
          const pdfBuffer = await fetchPaperPdfBuffer(fileId);
          await saveCachedPdf(fileId, pdfBuffer, cachedPaper.fingerprint);
          cachedPdf = pdfBuffer;
        } catch (err) {
          console.error('下载云端 PDF 失败', err);
          if (!cancelled) router.replace('/');
          return;
        }
      }

      if (!cancelled && cachedPdf) {
        setFile(prev => prev ?? new File([cachedPdf!], cachedPaper!.filename, { type: 'application/pdf' }));
        setIsLoadingPdf(false);
        if (cachedPaper.lastReadPage && cachedPaper.lastReadPage > 1) {
          setResumePrompt(prev => prev ?? { page: cachedPaper!.lastReadPage, totalPages: cachedPaper!.totalPages });
        }
      }
    })().catch(err => {
      console.error('加载文献失败', err);
      if (!cancelled) setIsLoadingPdf(false);
    });

    return () => {
      cancelled = true;
    };
  }, [fileId, router, refreshFromCloud]);

  // 页面切回前台时自动增量同步其他设备的新进度、译文与书摘
  const triggerVisibilitySync = useEffectEvent(() => {
    if (!fileId || !dbRecord) return;
    refreshFromCloud(fileId, dbRecord.lastSyncedAt ?? 0)
      .then(updated => {
        setDbRecord(prev => (prev && prev.id === updated.id ? updated : prev));
      })
      .catch(err => console.warn('增量同步失败', err));
  });

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        triggerVisibilitySync();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // 2. 翻页后持久化阅读进度至本地缓存与云端 Firestore
  useEffect(() => {
    if (!fileId || pageNumber < 1) return;
    if (!hasNavigatedRef.current) {
      if (pageNumber === 1) return;
      hasNavigatedRef.current = true;
    }
    const timer = setTimeout(() => {
      const now = Date.now();
      updateCachedPaper(fileId, cur => ({
        ...cur,
        lastReadPage: pageNumber,
        lastReadTime: now,
      })).catch(console.error);

      patchPaperMeta(fileId, { lastReadPage: pageNumber })
        .then(dto => {
          setDbRecord(prev =>
            prev && prev.id === dto.id
              ? {
                  ...prev,
                  lastReadPage: dto.lastReadPage,
                  lastReadTime: dto.lastReadTime,
                  readingStatus: dto.readingStatus,
                  updatedAt: dto.updatedAt,
                }
              : prev
          );
        })
        .catch(err => console.warn('同步阅读进度失败', err));
    }, 350);
    return () => clearTimeout(timer);
  }, [fileId, pageNumber]);

  // 3. 监听左侧容器宽度（移动端收窄边距，避免小屏原文被挤小）
  useEffect(() => {
    const targetEl = leftPaneRef.current || containerRef.current;
    if (!targetEl) return;

    const updateWidth = () => {
      const isCompact = window.innerWidth <= 768 || window.innerHeight <= 560;
      const horizontalPadding = isCompact ? 16 : 48;
      const maxComfort = layoutMode === 'source' ? 960 : 2000;
      const calculatedWidth = Math.min(
        maxComfort,
        Math.max(240, targetEl.clientWidth - horizontalPadding)
      );
      setPdfRenderWidth(prev => (Math.abs(prev - calculatedWidth) > 4 ? calculatedWidth : prev));
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(targetEl);
    window.addEventListener('resize', updateWidth);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateWidth);
    };
  }, [leftPaneWidth, layoutMode]);

  const onDocumentLoadSuccess = (pdf: PDFDocumentProxy) => {
    setPdfDocument(pdf);
    const pages = pdf.numPages || 0;
    setNumPages(pages);
    setDbRecord(prev => (prev ? { ...prev, totalPages: pages } : prev));
  };

  const changePage = useCallback(
    (offset: number) => {
      hasNavigatedRef.current = true;
      setPageNumber(prev => Math.min(Math.max(1, prev + offset), numPages || 1));
    },
    [numPages]
  );

  const goToPage = useCallback(
    (page: number) => {
      hasNavigatedRef.current = true;
      setPageNumber(Math.min(Math.max(1, page), numPages || page));
    },
    [numPages]
  );

  const setZoomScaleClamped = useCallback((next: number | ((prev: number) => number)) => {
    setZoomScale(prev => {
      const raw = typeof next === 'function' ? next(prev) : next;
      const clamped = Math.min(3.0, Math.max(0.5, raw));
      return Math.round(clamped * 100) / 100;
    });
  }, []);

  const zoomIn = useCallback(
    () => setZoomScaleClamped(s => s + (s >= 1.5 ? 0.25 : 0.15)),
    [setZoomScaleClamped]
  );
  const zoomOut = useCallback(
    () => setZoomScaleClamped(s => s - (s > 1.5 ? 0.25 : 0.15)),
    [setZoomScaleClamped]
  );
  const resetZoom = useCallback(() => setZoomScale(1.0), []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
      if (e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === '[') {
        changePage(-1);
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ']') {
        changePage(1);
      } else if (layoutMode !== 'translation' && (e.key === '+' || e.key === '=')) {
        if (e.metaKey || e.ctrlKey) e.preventDefault();
        zoomIn();
      } else if (layoutMode !== 'translation' && e.key === '-') {
        if (e.metaKey || e.ctrlKey) e.preventDefault();
        zoomOut();
      } else if (layoutMode !== 'translation' && e.key === '0' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [changePage, layoutMode, zoomIn, zoomOut, resetZoom]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing || !containerRef.current) return;
      const containerRect = containerRef.current.getBoundingClientRect();
      const newLeftWidth = ((e.clientX - containerRect.left) / containerRect.width) * 100;
      if (newLeftWidth > 20 && newLeftWidth < 80) {
        setLeftPaneWidth(newLeftWidth);
      }
    };
    const handleMouseUp = () => setIsResizing(false);

    if (isResizing) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.body.style.userSelect = 'none';
    } else {
      document.body.style.userSelect = '';
    }
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing]);

  const handleSaveTitle = async () => {
    if (!editTitleValue.trim() || !fileId || !dbRecord) {
      setIsEditingTitle(false);
      return;
    }
    const cleanTitle = editTitleValue.trim().replace(/\.pdf$/i, '');
    try {
      const dto = await patchPaperMeta(fileId, { title: cleanTitle });
      await updateCachedPaper(fileId, cur => ({
        ...cur,
        title: dto.title,
        updatedAt: dto.updatedAt,
      }));
      setDbRecord(prev => (prev ? { ...prev, title: dto.title, updatedAt: dto.updatedAt } : prev));
    } catch (err) {
      console.error('重命名文献失败', err);
    }
    setIsEditingTitle(false);
  };

  const setLayoutMode = useCallback(
    (mode: ReaderLayoutMode) => {
      setLayoutModeState(mode);
      if (fileId) {
        localStorage.setItem(`reader_layout_${fileId}`, mode);
      }
    },
    [fileId]
  );

  return {
    dbRecord,
    setDbRecord,
    file,
    isLoadingPdf,
    pdfDocument,
    numPages,
    pageNumber,
    changePage,
    goToPage,
    refreshFromCloud,
    isEditingTitle,
    setIsEditingTitle,
    editTitleValue,
    setEditTitleValue,
    handleSaveTitle,
    leftPaneWidth,
    setLeftPaneWidth,
    layoutMode,
    setLayoutMode,
    isImmersive: layoutMode === 'translation',
    isResizing,
    setIsResizing,
    pdfRenderWidth,
    zoomScale,
    setZoomScale: setZoomScaleClamped,
    zoomIn,
    zoomOut,
    resetZoom,
    containerRef,
    leftPaneRef,
    pdfWrapperRef,
    onDocumentLoadSuccess,
    resumePrompt,
    setResumePrompt,
  };
}
