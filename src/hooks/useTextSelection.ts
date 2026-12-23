"use client";

import { useState, useRef, useEffect, useCallback } from 'react';
import { ClipItem } from '@/lib/db';

export interface FloatingToolbarState {
  visible: boolean;
  top: number;
  left: number;
  text: string;
  placement?: 'top' | 'bottom';
  isClipped?: boolean;
  clipId?: string;
}

export function isValidClippedText(text: string | null | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  return /[\u4e00-\u9fa5a-zA-Z0-9]/.test(trimmed);
}

export interface PageTurnBannerState {
  page: number;
  mode: 'auto_added' | 'prompt_add';
}

export interface UseTextSelectionOptions {
  clips: ClipItem[];
  pageNumber: number;
  isCompanionOpen?: boolean;
  activeCompanionTab?: 'explain' | 'clips';
  onActivateExplainTab?: () => void;
  autoAppendCompanionPage?: boolean;
  onExplainSelectedQuote?: (params: {
    selectedText: string;
    selectedPage: number;
    contextPages: number[];
  }) => void;
}

function calculateToolbarPlacement(rect: DOMRect): {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
} {
  const screenW = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const screenH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const isMobile = screenW <= 768;
  const topBound = isMobile ? 64 : 65;
  const bottomBound = isMobile ? screenH - 110 : screenH - 24;

  let placement: 'top' | 'bottom' = rect.top < topBound + 42 ? 'bottom' : 'top';
  let top = placement === 'bottom' ? rect.bottom + 8 : rect.top - 8;
  if (placement === 'bottom' && top > bottomBound) {
    placement = 'top';
    top = Math.max(topBound, rect.top - 8);
  }
  top = Math.max(topBound, Math.min(bottomBound, top));

  const toolbarHalfWidth = 112;
  const rawCenter = rect.left + rect.width / 2;
  const left = Math.max(
    toolbarHalfWidth + 10,
    Math.min(screenW - toolbarHalfWidth - 10, rawCenter)
  );
  return { top, left, placement };
}

export function useTextSelection(options: UseTextSelectionOptions) {
  const {
    clips,
    pageNumber,
    isCompanionOpen = false,
    activeCompanionTab = 'explain',
    onActivateExplainTab,
    autoAppendCompanionPage = true,
    onExplainSelectedQuote,
  } = options;

  const [floatingToolbar, setFloatingToolbar] = useState<FloatingToolbarState | null>(null);
  const [contextPages, setContextPagesState] = useState<number[]>(() => [pageNumber]);
  const [pageTurnBanner, setPageTurnBanner] = useState<PageTurnBannerState | null>(null);
  const [explainTargetText, setExplainTargetText] = useState<string>('');
  const [explainTargetPage, setExplainTargetPage] = useState<number>(pageNumber);

  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchSelectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isExplainPanelVisible = isCompanionOpen && activeCompanionTab === 'explain';
  const [wasExplainVisible, setWasExplainVisible] = useState<boolean>(isExplainPanelVisible);
  if (isExplainPanelVisible !== wasExplainVisible) {
    setWasExplainVisible(isExplainPanelVisible);
    if (isExplainPanelVisible && !contextPages.includes(pageNumber)) {
      setContextPagesState([pageNumber]);
      setPageTurnBanner(null);
    }
  }

  const [prevPage, setPrevPage] = useState<number>(pageNumber);
  if (pageNumber !== prevPage) {
    setPrevPage(pageNumber);
    if (isExplainPanelVisible) {
      if (!contextPages.includes(pageNumber)) {
        if (autoAppendCompanionPage) {
          setContextPagesState(prev =>
            Array.from(new Set([...prev, pageNumber])).sort((a, b) => a - b)
          );
          setPageTurnBanner({ page: pageNumber, mode: 'auto_added' });
        } else {
          setPageTurnBanner({ page: pageNumber, mode: 'prompt_add' });
        }
      } else {
        setPageTurnBanner(null);
      }
    }
  }

  const setContextPages = useCallback((pages: number[]) => {
    const normalized = Array.from(
      new Set(pages.filter(p => Number.isInteger(p) && p >= 1))
    ).sort((a, b) => a - b);
    if (normalized.length > 0) setContextPagesState(normalized);
  }, []);

  const toggleContextPage = useCallback((targetPage: number) => {
    setContextPagesState(prev => {
      if (prev.includes(targetPage)) {
        if (prev.length <= 1) return prev;
        return prev.filter(p => p !== targetPage);
      }
      return [...prev, targetPage].sort((a, b) => a - b);
    });
  }, []);

  const removeContextPage = useCallback((targetPage: number) => {
    setContextPagesState(prev => {
      if (prev.length <= 1) return prev;
      return prev.filter(p => p !== targetPage);
    });
    setPageTurnBanner(prev => (prev?.page === targetPage ? null : prev));
  }, []);

  const resetContextToCurrentPage = useCallback(() => {
    setContextPagesState([pageNumber]);
    setPageTurnBanner(null);
  }, [pageNumber]);

  const includeCurrentPageInContext = useCallback(() => {
    setContextPagesState(prev =>
      Array.from(new Set([...prev, pageNumber])).sort((a, b) => a - b)
    );
    setPageTurnBanner(null);
  }, [pageNumber]);

  const dismissPageTurnBanner = useCallback(() => {
    setPageTurnBanner(null);
  }, []);

  const clearExplainSelection = useCallback(() => {
    setExplainTargetText('');
  }, []);

  const captureWindowSelection = useCallback(() => {
    requestAnimationFrame(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return;
      const text = selection.toString().trim();
      if (!isValidClippedText(text)) return;

      const range = selection.getRangeAt(0);
      let rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        const rects = range.getClientRects();
        if (rects.length > 0) rect = rects[0];
      }
      if (rect.width === 0 && rect.height === 0) return;

      const { top, left, placement } = calculateToolbarPlacement(rect);
      const existingClip = clips.find(
        c => c.pageNumber === pageNumber && c.text.trim() === text
      );

      setFloatingToolbar({
        visible: true,
        top,
        left,
        text,
        placement,
        isClipped: !!existingClip,
        clipId: existingClip?.id,
      });
    });
  }, [clips, pageNumber]);

  useEffect(() => {
    const PROTECTED_SELECTOR =
      '[data-interactive-protected="true"], [data-clip-interactive="true"], button, input, textarea, select';

    const handleGlobalMouseUp = (e: MouseEvent) => {
      const target =
        e.target instanceof Element
          ? e.target
          : e.target instanceof Node
            ? e.target.parentElement
            : null;
      if (target?.closest(PROTECTED_SELECTOR)) return;

      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = setTimeout(() => {
        const selection = window.getSelection();
        setFloatingToolbar(prev => {
          if (prev?.isClipped) return prev;
          if (!selection || selection.isCollapsed || !selection.toString().trim()) {
            return null;
          }
          return prev;
        });
      }, 80);
    };

    const handleSelectionChange = () => {
      if (touchSelectTimerRef.current) clearTimeout(touchSelectTimerRef.current);
      touchSelectTimerRef.current = setTimeout(() => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || !selection.rangeCount) {
          setFloatingToolbar(prev => (prev?.isClipped ? prev : null));
          return;
        }
        const anchorEl =
          selection.anchorNode instanceof Element
            ? selection.anchorNode
            : selection.anchorNode?.parentElement;
        if (!anchorEl?.closest('[data-reader-selectable="true"]')) return;
        captureWindowSelection();
      }, 220);
    };

    const handleScroll = (e: Event) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[data-interactive-protected="true"]')) return;
      setFloatingToolbar(null);
    };

    window.addEventListener('mouseup', handleGlobalMouseUp);
    document.addEventListener('selectionchange', handleSelectionChange);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
      if (touchSelectTimerRef.current) clearTimeout(touchSelectTimerRef.current);
      window.removeEventListener('mouseup', handleGlobalMouseUp);
      document.removeEventListener('selectionchange', handleSelectionChange);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [captureWindowSelection]);

  const handleOpenExplain = useCallback(() => {
    if (!floatingToolbar || !floatingToolbar.text) return;
    const selectedText = floatingToolbar.text;
    setFloatingToolbar(null);
    window.getSelection()?.removeAllRanges();

    const nextPages = isExplainPanelVisible
      ? Array.from(new Set([...contextPages, pageNumber])).sort((a, b) => a - b)
      : [pageNumber];

    setContextPagesState(nextPages);
    setExplainTargetText(selectedText);
    setExplainTargetPage(pageNumber);
    onActivateExplainTab?.();
    onExplainSelectedQuote?.({
      selectedText,
      selectedPage: pageNumber,
      contextPages: nextPages,
    });
  }, [
    floatingToolbar,
    isExplainPanelVisible,
    contextPages,
    pageNumber,
    onActivateExplainTab,
    onExplainSelectedQuote,
  ]);

  return {
    floatingToolbar,
    setFloatingToolbar,
    handleMarkdownSelection: captureWindowSelection,
    handlePdfSelection: captureWindowSelection,
    contextPages,
    setContextPages,
    toggleContextPage,
    removeContextPage,
    resetContextToCurrentPage,
    includeCurrentPageInContext,
    pageTurnBanner,
    dismissPageTurnBanner,
    explainTargetText,
    explainTargetPage,
    clearExplainSelection,
    handleOpenExplain,
  };
}
