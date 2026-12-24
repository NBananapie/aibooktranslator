"use client";

import { useState, useRef, useEffect, useCallback, useMemo, useEffectEvent } from 'react';
import { pdfjs } from 'react-pdf';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { CachedPaperRecord, LlmProviderType, ReaderLayoutMode, ThinkingLevelType, updateCachedPaper } from '@/lib/db';
import { streamPageTranslation, UserLlmSettings } from '@/lib/apiClient';
import { getActiveModelId } from '@/context/AppContext';
import { extractPdfTextWithHierarchy, parseTranslationOutput } from '@/services/alignmentEngine';
import { analyzePageLayout } from '@/services/layoutAnalysisEngine';
import { getLookaheadPagesToPreload } from '@/lib/pageRanges';

export interface UseTranslatorOptions {
  file: File | null;
  pdfDocument?: PDFDocumentProxy | null;
  pageNumber: number;
  numPages: number;
  llmSettings: UserLlmSettings;
  layoutMode: ReaderLayoutMode;
  preloadCount?: number;
  dbRecord: CachedPaperRecord | null;
  setDbRecord: React.Dispatch<React.SetStateAction<CachedPaperRecord | null>>;
}

interface StreamState {
  page: number;
  text: string;
  thinking: boolean;
}

interface PageMessage {
  page: number;
  text: string;
}

const PREVIOUS_TAIL_CHARS = 400;

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

function isTextItem(item: unknown): item is TextItem {
  return typeof item === 'object' && item !== null && 'str' in item;
}

export async function extractPageText(doc: PDFDocumentProxy, page: number): Promise<string> {
  const pdfPage = await doc.getPage(page);
  const textContent = await pdfPage.getTextContent();
  const items = textContent.items.filter(isTextItem);
  const blocks = analyzePageLayout(items, pdfPage.view, page);
  return blocks.length > 0 ? blocks.map(b => b.text).join('\n\n') : extractPdfTextWithHierarchy(items);
}

async function getPreviousPageTail(doc: PDFDocumentProxy, page: number): Promise<string> {
  if (page <= 1) return '';
  const text = (await extractPageText(doc, page - 1)).trim();
  if (text.length <= PREVIOUS_TAIL_CHARS) return text;
  const tail = text.slice(-PREVIOUS_TAIL_CHARS);
  const firstSpace = tail.indexOf(' ');
  return firstSpace > 0 ? tail.slice(firstSpace + 1) : tail;
}

export function useTranslator(options: UseTranslatorOptions) {
  const {
    file,
    pdfDocument,
    pageNumber,
    numPages,
    llmSettings,
    layoutMode,
    preloadCount = 2,
    dbRecord,
    setDbRecord,
  } = options;
  const activeProvider: LlmProviderType = llmSettings.provider;
  const activeModel = getActiveModelId(llmSettings);
  const activeThinking: ThinkingLevelType = llmSettings.thinkingLevel;
  const customPrompt = llmSettings.customPrompt;

  const [stream, setStream] = useState<StreamState | null>(null);
  const [translatingPage, setTranslatingPage] = useState<number | null>(null);
  const [noTextPage, setNoTextPage] = useState<number | null>(null);
  const [pageError, setPageError] = useState<PageMessage | null>(null);
  const [autoTranslate, setAutoTranslate] = useState<boolean>(false);
  const [preloadingPages, setPreloadingPages] = useState<number[] | null>(null);
  const [isManualPreload, setIsManualPreload] = useState<boolean>(false);
  const [preloadProgress, setPreloadProgress] = useState<{ total: number; done: number }>({
    total: 0,
    done: 0,
  });

  const translationCache = useMemo(() => dbRecord?.translations ?? {}, [dbRecord?.translations]);
  const ocrPages = dbRecord?.ocrPages;
  const translationCacheRef = useRef<Record<number, string>>(translationCache);
  const currentPageRef = useRef<number>(pageNumber);
  const abortControllerRef = useRef<AbortController | null>(null);
  const preloadAbortRef = useRef<AbortController | null>(null);
  const preloadTargetPagesRef = useRef<number[]>([]);
  const isManualPreloadRef = useRef<boolean>(false);
  const recordId = dbRecord?.id;

  useEffect(() => {
    translationCacheRef.current = translationCache;
  }, [translationCache]);

  useEffect(() => {
    currentPageRef.current = pageNumber;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    if (!pdfDocument || pageNumber < 1) return;
    let cancelled = false;
    extractPageText(pdfDocument, pageNumber)
      .then(txt => {
        if (!cancelled) {
          const hasOcr = Boolean(ocrPages?.[pageNumber]?.trim());
          setNoTextPage(txt.trim() || hasOcr ? null : pageNumber);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pageNumber, pdfDocument, ocrPages]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      preloadAbortRef.current?.abort();
    };
  }, [recordId]);

  const getPdfDoc = useCallback(async (): Promise<PDFDocumentProxy | null> => {
    if (pdfDocument) return pdfDocument;
    if (!file) return null;
    return pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  }, [pdfDocument, file]);

  const extractPagePlainText = useCallback(
    async (targetPage: number): Promise<string> => {
      try {
        const doc = await getPdfDoc();
        if (!doc || targetPage < 1 || (doc.numPages && targetPage > doc.numPages)) return '';
        return await extractPageText(doc, targetPage);
      } catch {
        return '';
      }
    },
    [getPdfDoc]
  );

  const persistLocalTranslationCache = useCallback(
    async (page: number, text: string) => {
      if (!recordId) return;
      const updated = await updateCachedPaper(recordId, cur => {
        const nextTranslations = { ...cur.translations, [page]: text };
        return {
          ...cur,
          translations: nextTranslations,
          translatedPageCount: Object.keys(nextTranslations).length,
          updatedAt: Date.now(),
        };
      });
      if (updated) {
        setDbRecord(prev =>
          prev && prev.id === updated.id
            ? {
                ...prev,
                translations: updated.translations,
                translatedPageCount: updated.translatedPageCount,
              }
            : prev
        );
      }
    },
    [recordId, setDbRecord]
  );

  const requestTranslation = useCallback(
    async (
      sourceText: string,
      targetPage: number,
      previousPageTail: string,
      force: boolean,
      signal: AbortSignal,
      onStream?: (raw: string) => void
    ): Promise<string> => {
      if (!recordId) throw new Error('读物尚未就绪');
      const raw = await streamPageTranslation({
        paperId: recordId,
        pageNumber: targetPage,
        sourceText,
        previousPageTail,
        customPrompt,
        provider: activeProvider,
        model: activeModel,
        thinkingLevel: activeThinking,
        force,
        signal,
        onProgress: onStream,
      });
      return parseTranslationOutput(raw).cleanMarkdown;
    },
    [recordId, customPrompt, activeProvider, activeModel, activeThinking]
  );

  const executeTranslateText = useCallback(
    async (sourceText: string, targetPage: number, previousPageTail = '', force = true) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setTranslatingPage(targetPage);
      setPageError(null);
      setStream({ page: targetPage, text: '', thinking: false });

      try {
        const clean = await requestTranslation(
          sourceText,
          targetPage,
          previousPageTail,
          force,
          controller.signal,
          raw => {
            if (currentPageRef.current !== targetPage) return;
            setStream({
              page: targetPage,
              text: parseTranslationOutput(raw).cleanMarkdown,
              thinking: raw.includes('<think>'),
            });
          }
        );
        if (clean) await persistLocalTranslationCache(targetPage, clean);
      } catch (err) {
        if (isAbortError(err)) return;
        console.error(err);
        setPageError({
          page: targetPage,
          text: err instanceof Error ? err.message : '翻译请求异常',
        });
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setStream(prev => (prev?.page === targetPage ? null : prev));
        setTranslatingPage(prev => (prev === targetPage ? null : prev));
      }
    },
    [requestTranslation, persistLocalTranslationCache]
  );

  const translateCurrentPage = useCallback(
    async (force = false) => {
      if (!file && !pdfDocument) return;
      const targetPage = pageNumber;
      if (!force && translationCacheRef.current[targetPage]) return;

      setTranslatingPage(targetPage);
      setPageError(null);
      try {
        const doc = await getPdfDoc();
        const ocrExisting = ocrPages?.[targetPage]?.trim() || '';
        const text = ocrExisting || (doc ? await extractPageText(doc, targetPage) : '');
        if (!text.trim()) {
          setNoTextPage(targetPage);
          return;
        }
        setNoTextPage(prev => (prev === targetPage ? null : prev));
        const previousTail = doc ? await getPreviousPageTail(doc, targetPage) : '';
        await executeTranslateText(text, targetPage, previousTail, force);
      } catch (err) {
        if (isAbortError(err)) return;
        setPageError({
          page: targetPage,
          text: err instanceof Error ? err.message : '翻译请求异常',
        });
      } finally {
        setTranslatingPage(prev =>
          prev === targetPage && !abortControllerRef.current ? null : prev
        );
      }
    },
    [file, pdfDocument, pageNumber, getPdfDoc, ocrPages, executeTranslateText]
  );

  const preTranslatePipeline = useCallback(
    async (
      startPage: number,
      maxCount = preloadCount,
      options?: { manual?: boolean; includeStartPage?: boolean }
    ): Promise<number> => {
      const isManual = Boolean(options?.manual);
      const includeStart = Boolean(options?.includeStartPage);
      if (maxCount <= 0 || (!file && !pdfDocument) || !recordId) {
        return 0;
      }
      if (preloadAbortRef.current && !preloadAbortRef.current.signal.aborted) {
        if (!isManual) return 0;
        preloadAbortRef.current.abort();
      }

      const baseStart = includeStart ? startPage - 1 : startPage;
      const pagesToPreload = getLookaheadPagesToPreload(
        baseStart,
        numPages,
        maxCount,
        translationCacheRef.current
      );
      if (pagesToPreload.length === 0) return 0;

      const controller = new AbortController();
      preloadAbortRef.current = controller;
      preloadTargetPagesRef.current = pagesToPreload;
      isManualPreloadRef.current = isManual;
      setIsManualPreload(isManual);
      setPreloadingPages(pagesToPreload);
      setPreloadProgress({ total: pagesToPreload.length, done: 0 });

      try {
        const doc = await getPdfDoc();
        if (!doc) return 0;
        let doneCount = 0;
        for (const targetPage of pagesToPreload) {
          if (controller.signal.aborted) break;
          try {
            if (!translationCacheRef.current[targetPage]) {
              const ocrExisting = ocrPages?.[targetPage]?.trim() || '';
              const text = ocrExisting || (await extractPageText(doc, targetPage));
              if (text.trim()) {
                const previousTail = await getPreviousPageTail(doc, targetPage);
                const clean = await requestTranslation(
                  text,
                  targetPage,
                  previousTail,
                  false,
                  controller.signal
                );
                if (clean) await persistLocalTranslationCache(targetPage, clean);
              }
            }
          } catch (err) {
            if (isAbortError(err)) break;
            console.warn(`预翻译第 ${targetPage} 页失败:`, err);
          }
          doneCount++;
          setPreloadProgress({ total: pagesToPreload.length, done: doneCount });
        }
        return doneCount;
      } finally {
        if (preloadAbortRef.current === controller) {
          preloadAbortRef.current = null;
          preloadTargetPagesRef.current = [];
          isManualPreloadRef.current = false;
          setIsManualPreload(false);
          setPreloadingPages(null);
        }
      }
    },
    [
      preloadCount,
      file,
      pdfDocument,
      recordId,
      numPages,
      ocrPages,
      getPdfDoc,
      requestTranslation,
      persistLocalTranslationCache,
    ]
  );

  const cancelPreload = useCallback(() => {
    preloadAbortRef.current?.abort();
  }, []);

  const preTranslateBatchNow = useCallback(
    async (count?: number): Promise<number> => {
      const targetCount = count && count > 0 ? count : preloadCount > 0 ? preloadCount : 2;
      const includeCurrent = !translationCacheRef.current[pageNumber];
      return preTranslatePipeline(pageNumber, targetCount, {
        manual: true,
        includeStartPage: includeCurrent,
      });
    },
    [pageNumber, preloadCount, preTranslatePipeline]
  );

  const onAutoTranslatePage = useEffectEvent((page: number, count: number) => {
    const isCurrentCached = Boolean(translationCacheRef.current[page]);
    if (isCurrentCached && count <= 0) return undefined;
    const delayMs = isCurrentCached ? 120 : 300;
    const timer = setTimeout(() => {
      if (!isCurrentCached) translateCurrentPage();
      if (count > 0) preTranslatePipeline(page, count);
    }, delayMs);
    return () => clearTimeout(timer);
  });

  useEffect(() => {
    if (!file || layoutMode === 'source') {
      if (!isManualPreloadRef.current) {
        preloadAbortRef.current?.abort();
      }
      return;
    }
    if (!autoTranslate || preloadCount <= 0) {
      if (!isManualPreloadRef.current) {
        preloadAbortRef.current?.abort();
      }
    } else if (
      preloadAbortRef.current &&
      !preloadAbortRef.current.signal.aborted &&
      !isManualPreloadRef.current
    ) {
      const windowStart = pageNumber + 1;
      const windowEnd = Math.min(numPages, pageNumber + preloadCount);
      const hasOverlap = preloadTargetPagesRef.current.some(
        p => p >= windowStart && p <= windowEnd
      );
      if (!hasOverlap) preloadAbortRef.current.abort();
    }
    if (!autoTranslate) return;
    return onAutoTranslatePage(pageNumber, preloadCount);
  }, [file, pageNumber, numPages, autoTranslate, preloadCount, layoutMode]);

  const isPreTranslating = useMemo(() => {
    if (!file || !preloadingPages || preloadingPages.length === 0) return false;
    if (isManualPreload) return true;
    if (!autoTranslate || preloadCount <= 0) return false;
    const windowStart = pageNumber + 1;
    const windowEnd = Math.min(numPages, pageNumber + preloadCount);
    return preloadingPages.some(p => p >= windowStart && p <= windowEnd);
  }, [file, autoTranslate, preloadCount, preloadingPages, isManualPreload, pageNumber, numPages]);

  const cachedText = translationCache[pageNumber];
  const displayedText = useMemo(() => {
    if (stream?.page === pageNumber) return stream.text;
    if (cachedText) return parseTranslationOutput(cachedText).cleanMarkdown;
    return '';
  }, [stream, cachedText, pageNumber]);

  const isNoTextPage = noTextPage === pageNumber && !cachedText && !(stream?.page === pageNumber);

  const setError = useCallback(
    (message: string) =>
      setPageError(message ? { page: currentPageRef.current, text: message } : null),
    []
  );

  return {
    displayedText,
    isNoTextPage,
    isTranslating: translatingPage === pageNumber,
    isThinking: stream?.page === pageNumber && stream.thinking,
    error: pageError?.page === pageNumber ? pageError.text : '',
    setError,
    autoTranslate,
    setAutoTranslate,
    isPreTranslating,
    preloadProgress,
    translationCache,
    extractPagePlainText,
    executeTranslateText,
    translateCurrentPage,
    preTranslatePipeline,
    preTranslateBatchNow,
    cancelPreload,
    persistLocalTranslationCache,
  };
}
