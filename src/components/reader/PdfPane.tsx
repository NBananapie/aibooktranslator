"use client";

import React from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';
import styles from '@/app/page.module.css';
import { Minus, Plus } from 'lucide-react';
import { useSwipePageTurn } from '@/hooks/useSwipePageTurn';

import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { SourceBlock } from '@/services/layoutAnalysisEngine';
import { findContiguousItemsForSentence, textItemToRect } from '@/services/alignmentEngine';
import { ClipItem, ReaderLayoutMode } from '@/lib/db';

// Initialize PDF.js worker
if (!pdfjs.GlobalWorkerOptions.workerSrc) {
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString();
}

export interface PdfPaneProps {
  file: File | null;
  leftPaneRef: React.RefObject<HTMLDivElement | null>;
  pdfWrapperRef: React.RefObject<HTMLDivElement | null>;
  leftPaneWidth: number;
  layoutMode: ReaderLayoutMode;
  pdfRenderWidth: number;
  zoomScale: number;
  onSetZoomScale?: (scale: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  dimPdfInDark?: boolean;
  pageNumber: number;
  numPages: number;
  onChangePage: (offset: number) => void;
  exactHighlightSpans: Array<{ left: number; top: number; width: number; height: number }>;
  onDocumentLoadSuccess: (pdf: PDFDocumentProxy) => void;
  onPdfSelection: () => void;
  sourceBlocks?: SourceBlock[];
  hoveredBlockId?: string | null;
  onHoverBlock?: (id: string | null) => void;
  pdfOriginalView?: number[];
  clips?: ClipItem[];
  onClippedSpanClick?: (e: React.MouseEvent, clip: ClipItem) => void;
  pdfTextItems?: TextItem[];
}

export function PdfPane({
  file,
  leftPaneRef,
  pdfWrapperRef,
  leftPaneWidth,
  layoutMode,
  pdfRenderWidth,
  zoomScale,
  onSetZoomScale,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  dimPdfInDark = true,
  pageNumber,
  numPages,
  onChangePage,
  exactHighlightSpans,
  onDocumentLoadSuccess,
  onPdfSelection,
  sourceBlocks = [],
  hoveredBlockId = null,
  onHoverBlock,
  pdfOriginalView = [0, 0, 600, 800],
  clips = [],
  onClippedSpanClick,
  pdfTextItems = [],
}: PdfPaneProps) {
  const [pinchPreviewScale, setPinchPreviewScale] = React.useState<number>(1);
  const pdfViewportRef = React.useRef<HTMLDivElement>(null);
  const pinchStateRef = React.useRef<{
    active: boolean;
    startDist: number;
    startScale: number;
    ratio: number;
  }>({ active: false, startDist: 0, startScale: 1, ratio: 1 });
  const lastTapRef = React.useRef<{ time: number; x: number; y: number }>({
    time: 0,
    x: 0,
    y: 0,
  });

  const shouldIgnorePdfSwipe = React.useCallback(
    (deltaX: number) => {
      if (pinchStateRef.current.active) return true;
      const scroller = pdfWrapperRef.current;
      if (!scroller) return false;
      // 放大状态下仅在横向滚到边缘时允许继续滑动翻页，避免干扰平移查看
      if (scroller.scrollWidth > scroller.clientWidth + 4) {
        const atLeft = scroller.scrollLeft <= 2;
        const atRight = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 2;
        if (deltaX > 0 && !atLeft) return true;
        if (deltaX < 0 && !atRight) return true;
      }
      return false;
    },
    [pdfWrapperRef]
  );

  const resetActiveScroll = React.useCallback(() => {
    const scroller = pdfWrapperRef.current;
    if (scroller) scroller.scrollTop = 0;
  }, [pdfWrapperRef]);

  const { swipe, isHorizontalSwipeLocked, swipeHandlers } = useSwipePageTurn({
    pageNumber,
    numPages,
    onChangePage,
    onAfterTurn: resetActiveScroll,
    shouldIgnoreSwipe: shouldIgnorePdfSwipe,
  });

  const origWidth = pdfOriginalView[2] || 600;
  const currentRenderW = pdfRenderWidth * zoomScale;
  const scale = origWidth > 0 ? currentRenderW / origWidth : 1;

  // 桌面端 Ctrl/Meta + 滚轮缩放 + 移动端非 passive 双指捏合与横向翻页拦截
  React.useEffect(() => {
    const viewport = pdfViewportRef.current;
    if (!viewport) return;

    const handleWheel = (e: WheelEvent) => {
      if (!onSetZoomScale || (!e.ctrlKey && !e.metaKey)) return;
      e.preventDefault();
      const delta = -e.deltaY * 0.004;
      const next = Math.min(3.0, Math.max(0.5, zoomScale * (1 + delta)));
      onSetZoomScale(next);
    };

    const handleNativeTouchMove = (e: TouchEvent) => {
      if ((e.touches.length === 2 && pinchStateRef.current.active) || isHorizontalSwipeLocked()) {
        e.preventDefault();
      }
    };

    viewport.addEventListener('wheel', handleWheel, { passive: false });
    viewport.addEventListener('touchmove', handleNativeTouchMove, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', handleWheel);
      viewport.removeEventListener('touchmove', handleNativeTouchMove);
    };
  }, [onSetZoomScale, zoomScale, isHorizontalSwipeLocked]);

  const getTouchDistance = (t1: React.Touch, t2: React.Touch) => {
    const dx = t1.clientX - t2.clientX;
    const dy = t1.clientY - t2.clientY;
    return Math.hypot(dx, dy);
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && onSetZoomScale) {
      lastTapRef.current = { time: 0, x: 0, y: 0 };
      swipeHandlers.onTouchCancel();
      const dist = getTouchDistance(e.touches[0], e.touches[1]);
      if (dist > 10) {
        pinchStateRef.current = {
          active: true,
          startDist: dist,
          startScale: zoomScale,
          ratio: 1,
        };
      }
      return;
    }

    if (e.touches.length === 1) {
      if (onSetZoomScale) {
        const target = e.target instanceof Element ? e.target : null;
        if (!target?.closest('[data-clip-interactive="true"], [data-interactive-protected="true"], button')) {
          const touch = e.touches[0];
          const now = Date.now();
          const dt = now - lastTapRef.current.time;
          const moved = Math.hypot(
            touch.clientX - lastTapRef.current.x,
            touch.clientY - lastTapRef.current.y
          );
          if (dt > 40 && dt < 280 && moved < 26) {
            const nextScale = zoomScale > 1.2 ? 1.0 : 1.65;
            onSetZoomScale(nextScale);
            lastTapRef.current = { time: 0, x: 0, y: 0 };
            swipeHandlers.onTouchCancel();
            return;
          }
          lastTapRef.current = { time: now, x: touch.clientX, y: touch.clientY };
        }
      }
      swipeHandlers.onTouchStart(e);
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (pinchStateRef.current.active && e.touches.length === 2) {
      const dist = getTouchDistance(e.touches[0], e.touches[1]);
      if (dist <= 10 || pinchStateRef.current.startDist <= 0) return;

      const rawRatio = dist / pinchStateRef.current.startDist;
      const targetTotal = Math.min(3.0, Math.max(0.5, pinchStateRef.current.startScale * rawRatio));
      const clampedRatio = targetTotal / pinchStateRef.current.startScale;
      pinchStateRef.current.ratio = clampedRatio;
      setPinchPreviewScale(clampedRatio);
      return;
    }
    swipeHandlers.onTouchMove(e);
  };

  const handleTouchEnd = () => {
    if (pinchStateRef.current.active) {
      const finalScale = Math.min(
        3.0,
        Math.max(0.5, pinchStateRef.current.startScale * pinchStateRef.current.ratio)
      );
      pinchStateRef.current.active = false;
      pinchStateRef.current.ratio = 1;
      setPinchPreviewScale(1);
      if (onSetZoomScale && Math.abs(finalScale - zoomScale) >= 0.03) {
        onSetZoomScale(finalScale);
      }
      return;
    }
    swipeHandlers.onTouchEnd();
  };

  const handleTouchCancel = () => {
    pinchStateRef.current.active = false;
    pinchStateRef.current.ratio = 1;
    setPinchPreviewScale(1);
    swipeHandlers.onTouchCancel();
  };

  const handlePdfMouseMove = (e: React.MouseEvent) => {
    if (e.buttons > 0) return;
    if (exactHighlightSpans.length > 0) return;
    if (!sourceBlocks || sourceBlocks.length === 0 || !pdfWrapperRef.current) return;
    const wrapper = pdfWrapperRef.current;
    const rect = wrapper.getBoundingClientRect();
    const relX = (e.clientX - rect.left + wrapper.scrollLeft) / scale;
    const relY = (e.clientY - rect.top + wrapper.scrollTop) / scale;

    const found = sourceBlocks.find(
      b =>
        relX >= b.box.x &&
        relX <= b.box.x + b.box.width &&
        relY >= b.box.y &&
        relY <= b.box.y + b.box.height
    );
    if (found) {
      if (hoveredBlockId !== found.id) {
        onHoverBlock?.(found.id);
      }
    } else if (hoveredBlockId) {
      onHoverBlock?.(null);
    }
  };

  // 计算原文页面中的已书摘虚线下划线高亮矩形
  const clippedSpans = React.useMemo(() => {
    if (!clips || clips.length === 0 || !pdfTextItems || pdfTextItems.length === 0) return [];
    const validItems = pdfTextItems.filter(item => item.str && item.str.trim() && item.transform);
    if (validItems.length === 0) return [];

    // 原文左侧 PDF 只对英文/原文书摘卡片绘制下划线，含有中文字符的译文书摘绝不跨屏误绘
    const pageClips = clips.filter(
      c => c.pageNumber === pageNumber && c.text && c.text.trim() && !/[\u4e00-\u9fa5]/.test(c.text)
    );
    if (pageClips.length === 0) return [];

    const origHeight = pdfOriginalView[3] || 800;
    const result: Array<{
      clip: ClipItem;
      rect: { left: number; top: number; width: number; height: number };
      key: string;
    }> = [];

    for (const clip of pageClips) {
      const matchedItems = findContiguousItemsForSentence(clip.text.trim(), validItems);
      if (matchedItems && matchedItems.length > 0) {
        matchedItems.forEach((item, idx) => {
          result.push({
            clip,
            rect: textItemToRect(item, origHeight, scale),
            key: `pdf-clip-${clip.id}-${idx}`,
          });
        });
      }
    }
    return result;
  }, [clips, pdfTextItems, pageNumber, pdfOriginalView, scale]);

  const zoomPercent = Math.round(zoomScale * pinchPreviewScale * 100);
  const isHidden = layoutMode === 'translation';
  const isFullSource = layoutMode === 'source';

  const trackStyle: React.CSSProperties = {
    transform: `translate3d(${swipe.offsetX}px, 0, 0)`,
    transition:
      swipe.transitionMs > 0
        ? `transform ${swipe.transitionMs}ms cubic-bezier(0.22, 1, 0.36, 1)`
        : 'none',
    willChange: swipe.active || swipe.transitionMs > 0 ? 'transform' : 'auto',
  };

  const pinchStageStyle: React.CSSProperties | undefined =
    pinchPreviewScale !== 1
      ? {
          transform: `scale(${pinchPreviewScale})`,
          transformOrigin: 'top center',
          willChange: 'transform',
        }
      : undefined;

  // 预渲染相邻页：使用 page number 作为 React key，翻页瞬间直接复用已绘制好的 canvas，零闪烁
  const slotPages = React.useMemo(() => {
    const pages: number[] = [];
    if (pageNumber > 1) pages.push(pageNumber - 1);
    pages.push(pageNumber);
    if (numPages <= 0 || pageNumber < numPages) pages.push(pageNumber + 1);
    return pages;
  }, [pageNumber, numPages]);

  return (
    <div
      ref={leftPaneRef}
      className={`${styles.leftPane} ${isHidden ? styles.hiddenPane : ''} ${
        isFullSource ? styles.leftPaneFullSource : styles.leftPaneSplit
      } ${dimPdfInDark ? 'pdf-night-dim' : ''}`}
      style={{
        ['--split-left-basis' as string]: `calc(${leftPaneWidth}% - 3px)`,
      }}
    >
      <div
        ref={pdfViewportRef}
        className={styles.pdfSlideViewport}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
      >
        <div className={styles.pdfSlideTrack} style={trackStyle}>
          {file && (
            <Document
              file={file}
              onLoadSuccess={onDocumentLoadSuccess}
              className={styles.pdfDocHost}
              loading={
                <div className={styles.loadingOverlay}>
                  <div className={styles.spinner} />
                </div>
              }
            >
              {slotPages.map(p => {
                const isActive = p === pageNumber;
                const slotClass = isActive
                  ? styles.pdfSlideSlotActive
                  : p < pageNumber
                    ? styles.pdfSlideSlotPrev
                    : styles.pdfSlideSlotNext;

                return (
                  <div
                    key={`pdf-slot-${p}`}
                    className={`${styles.pdfSlideSlot} ${slotClass}`}
                    aria-hidden={!isActive}
                  >
                    <div
                      className={isActive ? styles.pdfWrapper : styles.pdfNeighborWrapper}
                      ref={isActive ? pdfWrapperRef : undefined}
                      data-reader-selectable={isActive ? 'true' : undefined}
                      onMouseUp={isActive ? onPdfSelection : undefined}
                      onMouseMove={isActive ? handlePdfMouseMove : undefined}
                      onMouseLeave={
                        isActive
                          ? () => {
                              if (exactHighlightSpans.length === 0) {
                                onHoverBlock?.(null);
                              }
                            }
                          : undefined
                      }
                    >
                      <div
                        className={styles.pdfCanvasStage}
                        style={isActive ? pinchStageStyle : undefined}
                      >
                        <div style={{ position: 'relative' }}>
                          <Page
                            pageNumber={p}
                            width={isActive ? pdfRenderWidth * zoomScale : pdfRenderWidth}
                            renderTextLayer={isActive}
                            renderAnnotationLayer={false}
                            loading={null}
                            noData={null}
                          />
                          {isActive && (
                            <>
                              {/* 段落级几何包围框与 Hover 聚焦 */}
                              {sourceBlocks.map(block => {
                                const left = block.box.x * scale;
                                const top = block.box.y * scale;
                                const width = block.box.width * scale;
                                const height = block.box.height * scale;
                                const isHovered = hoveredBlockId === block.id;

                                return (
                                  <div
                                    key={block.id}
                                    className={`${styles.pdfBlockOverlay} ${
                                      isHovered ? styles.pdfBlockHovered : ''
                                    }`}
                                    style={{
                                      left: `${left}px`,
                                      top: `${top}px`,
                                      width: `${width}px`,
                                      height: `${height}px`,
                                    }}
                                  />
                                );
                              })}
                              {/* 书摘跳转精准定位高亮 */}
                              {exactHighlightSpans.map((rect, idx) => (
                                <span
                                  key={idx}
                                  className={styles.pdfExactHighlightSpan}
                                  style={{
                                    left: `${rect.left}px`,
                                    top: `${rect.top}px`,
                                    width: `${rect.width}px`,
                                    height: `${rect.height}px`,
                                  }}
                                />
                              ))}
                              {/* 原文已书摘虚线下划线标记 */}
                              {clippedSpans.map(({ clip, rect, key }) => (
                                <span
                                  key={key}
                                  data-clip-interactive="true"
                                  className={styles.pdfClippedDashedSpan}
                                  style={{
                                    left: `${rect.left}px`,
                                    top: `${rect.top}px`,
                                    width: `${rect.width}px`,
                                    height: `${rect.height}px`,
                                  }}
                                  onClick={e => {
                                    e.stopPropagation();
                                    onClippedSpanClick?.(e, clip);
                                  }}
                                  title={`已存书摘: ${clip.text}`}
                                />
                              ))}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </Document>
          )}
        </div>
      </div>

      {/* 悬浮缩放胶囊（默认原文与双栏均始终可见，移动端放大触控热区） */}
      <div className={styles.pdfZoomBar} data-interactive-protected="true" aria-label="原文缩放控制">
        <button
          type="button"
          className={styles.pdfZoomBtn}
          onClick={onZoomOut}
          disabled={zoomScale <= 0.51}
          aria-label="缩小原文"
          title="缩小原文 (−)"
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          className={styles.pdfZoomReset}
          onClick={onResetZoom}
          title="点击复位 100% 适配页宽"
          aria-label={`当前缩放 ${zoomPercent}%，点击复位`}
        >
          {zoomPercent}%
        </button>
        <button
          type="button"
          className={styles.pdfZoomBtn}
          onClick={onZoomIn}
          disabled={zoomScale >= 2.99}
          aria-label="放大原文"
          title="放大原文 (+)"
        >
          <Plus size={14} />
        </button>
      </div>
    </div>
  );
}
