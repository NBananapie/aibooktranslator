"use client";

import React, { useMemo, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import styles from '@/app/page.module.css';
import { ClipItem, ReaderLayoutMode } from '@/lib/db';
import { ReaderFontFamily } from '@/context/AppContext';
import {
  ScanText,
  Sparkles,
  RefreshCw,
  Settings,
  AlertCircle,
  FastForward,
} from 'lucide-react';
import { isValidClippedText } from '@/hooks/useTextSelection';
import { useSwipePageTurn } from '@/hooks/useSwipePageTurn';
import { parseTranslationOutput } from '@/services/alignmentEngine';

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];

type MdProps<T extends keyof React.JSX.IntrinsicElements> = React.ComponentPropsWithoutRef<T> & {
  node?: unknown;
};
type HighlightTag = 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'li' | 'blockquote';

interface BlockContentRendererProps {
  text: string;
  currentPageClips: ClipItem[];
  onClippedSpanClick?: (e: React.MouseEvent, clip: ClipItem) => void;
}

function isKatexElement(node: React.ReactNode): boolean {
  if (!React.isValidElement<{ className?: string }>(node)) return false;
  const cls = node.props?.className || '';
  return typeof cls === 'string' && (cls.includes('katex') || cls.includes('math'));
}

export function extractPlainTextSkippingMath(node: React.ReactNode): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (!node) return '';
  if (Array.isArray(node)) {
    return node.map(extractPlainTextSkippingMath).join('');
  }
  if (isKatexElement(node)) {
    return '';
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node) && node.props.children) {
    return extractPlainTextSkippingMath(node.props.children);
  }
  return '';
}

interface MatchRange {
  start: number;
  end: number;
  clip: ClipItem;
}

function wrapNodesWithRanges(
  nodes: React.ReactNode,
  ranges: MatchRange[],
  tracker: { offset: number },
  onClippedSpanClick?: (e: React.MouseEvent, clip: ClipItem) => void,
  keyPrefix = 'clip-node'
): React.ReactNode {
  if (nodes === null || nodes === undefined) return nodes;

  if (typeof nodes === 'string' || typeof nodes === 'number') {
    const textStr = String(nodes);
    const nodeStart = tracker.offset;
    const nodeEnd = nodeStart + textStr.length;
    tracker.offset = nodeEnd;

    const overlapping = ranges.filter(r => r.start < nodeEnd && r.end > nodeStart);
    if (overlapping.length === 0) {
      return textStr;
    }

    const segments: React.ReactNode[] = [];
    let localCursor = 0;

    for (const r of overlapping) {
      const sliceStart = Math.max(0, r.start - nodeStart);
      const sliceEnd = Math.min(textStr.length, r.end - nodeStart);

      if (sliceStart > localCursor) {
        segments.push(textStr.slice(localCursor, sliceStart));
      }

      if (sliceEnd > sliceStart) {
        const clippedSlice = textStr.slice(sliceStart, sliceEnd);
        segments.push(
          <span
            key={`${keyPrefix}-${r.clip.id}-${nodeStart + sliceStart}`}
            data-clip-interactive="true"
            className={styles.clippedTextSpan}
            onClick={e => {
              e.stopPropagation();
              onClippedSpanClick?.(e, r.clip);
            }}
            title={`已存书摘（点击操作）: ${r.clip.text.slice(0, 36)}`}
          >
            {clippedSlice}
          </span>
        );
        localCursor = sliceEnd;
      }
    }

    if (localCursor < textStr.length) {
      segments.push(textStr.slice(localCursor));
    }

    return segments;
  }

  if (Array.isArray(nodes)) {
    return nodes.map((child, idx) =>
      wrapNodesWithRanges(child, ranges, tracker, onClippedSpanClick, `${keyPrefix}-${idx}`)
    );
  }

  // 保护 KaTeX 公式节点不被文本切片破坏
  if (isKatexElement(nodes)) {
    return nodes;
  }

  if (React.isValidElement<{ children?: React.ReactNode }>(nodes)) {
    const elementProps = nodes.props;
    if (elementProps.children) {
      const newChildren = wrapNodesWithRanges(
        elementProps.children,
        ranges,
        tracker,
        onClippedSpanClick,
        `${keyPrefix}-elem`
      );
      return React.cloneElement(nodes, { ...elementProps }, newChildren);
    }
    return nodes;
  }

  return nodes;
}

const BlockContentRenderer = React.memo(
  function BlockContentRenderer({
    text,
    currentPageClips,
    onClippedSpanClick,
  }: BlockContentRendererProps) {
    const highlightBlockChildren = useCallback(
      (children: React.ReactNode) => {
        if (!currentPageClips || currentPageClips.length === 0) return children;

        const fullText = extractPlainTextSkippingMath(children);
        if (!fullText || !fullText.trim()) return children;

        const ranges: MatchRange[] = [];
        const fullTrimmed = fullText.trim();

        for (const clip of currentPageClips) {
          if (!clip.text) continue;
          const clipRaw = clip.text;
          const clipTrimmed = clipRaw.trim();
          if (!clipTrimmed) continue;

          let idx = fullText.indexOf(clipRaw);
          let matchLen = clipRaw.length;
          if (idx === -1) {
            idx = fullText.indexOf(clipTrimmed);
            matchLen = clipTrimmed.length;
          }

          if (idx === -1 && fullTrimmed) {
            if (clipTrimmed === fullTrimmed || clipTrimmed.includes(fullTrimmed)) {
              const startInFull = fullText.indexOf(fullTrimmed);
              if (startInFull !== -1) {
                idx = startInFull;
                matchLen = fullTrimmed.length;
              }
            }
          }

          if (idx === -1 && fullTrimmed) {
            const normFull = fullText.replace(/\s+/g, ' ');
            const normClip = clipTrimmed.replace(/\s+/g, ' ');
            const normIdx = normFull.indexOf(normClip);
            if (normIdx !== -1) {
              let oStart = 0;
              let nCount = 0;
              while (oStart < fullText.length && nCount < normIdx) {
                if (/\s/.test(fullText[oStart])) {
                  while (oStart + 1 < fullText.length && /\s/.test(fullText[oStart + 1])) oStart++;
                }
                nCount++;
                oStart++;
              }
              let oEnd = oStart;
              let nLen = 0;
              while (oEnd < fullText.length && nLen < normClip.length) {
                if (/\s/.test(fullText[oEnd])) {
                  while (oEnd + 1 < fullText.length && /\s/.test(fullText[oEnd + 1])) oEnd++;
                }
                nLen++;
                oEnd++;
              }
              ranges.push({ start: oStart, end: oEnd, clip });
              continue;
            }
          }

          if (idx !== -1) {
            ranges.push({
              start: idx,
              end: idx + matchLen,
              clip,
            });
          }
        }

        if (ranges.length === 0) return children;
        ranges.sort((a, b) => a.start - b.start);

        const tracker = { offset: 0 };
        return wrapNodesWithRanges(children, ranges, tracker, onClippedSpanClick);
      },
      [currentPageClips, onClippedSpanClick]
    );

    const customComponents = useMemo(() => {
      const withClipHighlight = <T extends HighlightTag>(Tag: T) => {
        function Highlighted(props: MdProps<T>) {
          const rest: Record<string, unknown> = { ...props };
          delete rest.node;
          delete rest.children;
          return React.createElement(Tag, rest, highlightBlockChildren(props.children));
        }
        return Highlighted;
      };
      return {
        p: withClipHighlight('p'),
        h1: withClipHighlight('h1'),
        h2: withClipHighlight('h2'),
        h3: withClipHighlight('h3'),
        h4: withClipHighlight('h4'),
        li: withClipHighlight('li'),
        blockquote: withClipHighlight('blockquote'),
      };
    }, [highlightBlockChildren]);

    return (
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={customComponents}
      >
        {text}
      </ReactMarkdown>
    );
  },
  (prevProps, nextProps) => {
    if (prevProps.text !== nextProps.text) return false;
    if (prevProps.currentPageClips.length !== nextProps.currentPageClips.length) return false;
    return prevProps.currentPageClips.every((c, i) => c.id === nextProps.currentPageClips[i]?.id);
  }
);

export interface MarkdownPaneProps {
  leftPaneWidth: number;
  layoutMode: ReaderLayoutMode;
  viewMode: 'translation' | 'ocr_source';
  isTranslating: boolean;
  isOcrLoading: boolean;
  isNoTextPage: boolean;
  displayedText: string;
  fullTextThinking: boolean;
  error: string;
  ocrText?: string;
  translationCache?: Record<number, string>;
  pageNumber: number;
  numPages: number;
  onChangePage: (offset: number) => void;
  fontSize: number;
  readerFont: ReaderFontFamily;
  fullWidthReading: boolean;
  autoTranslate: boolean;
  preloadCount: number;
  isPreTranslating: boolean;
  onPreTranslateBatch: (count?: number) => void;
  clips: ClipItem[];
  onTranslateCurrentPage: () => void;
  onEnableAutoTranslateAndRun: () => void;
  onRunOcrAndTranslate: () => void;
  onRunOcrOnly: () => void;
  onExecuteTranslateText: (text: string, page: number) => void;
  onOpenSettings: () => void;
  onMarkdownSelection: () => void;
  onClippedSpanClick: (e: React.MouseEvent, clip: ClipItem) => void;
}

export function MarkdownPane({
  leftPaneWidth,
  layoutMode,
  viewMode,
  isTranslating,
  isOcrLoading,
  isNoTextPage,
  displayedText,
  fullTextThinking,
  error,
  ocrText,
  translationCache = {},
  pageNumber,
  numPages,
  onChangePage,
  fontSize,
  readerFont,
  fullWidthReading,
  autoTranslate,
  preloadCount,
  isPreTranslating,
  onPreTranslateBatch,
  clips,
  onTranslateCurrentPage,
  onEnableAutoTranslateAndRun,
  onRunOcrAndTranslate,
  onRunOcrOnly,
  onExecuteTranslateText,
  onOpenSettings,
  onMarkdownSelection,
  onClippedSpanClick,
}: MarkdownPaneProps) {
  const viewportRef = React.useRef<HTMLDivElement>(null);
  const activeScrollRef = React.useRef<HTMLDivElement>(null);

  const resetActiveScroll = React.useCallback(() => {
    if (activeScrollRef.current) activeScrollRef.current.scrollTop = 0;
  }, []);

  const { swipe, isHorizontalSwipeLocked, swipeHandlers } = useSwipePageTurn({
    pageNumber,
    numPages,
    onChangePage,
    onAfterTurn: resetActiveScroll,
  });

  // 原生 non-passive 拦截横向滑页时的纵向抖动
  React.useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const handleNativeTouchMove = (e: TouchEvent) => {
      if (isHorizontalSwipeLocked()) {
        e.preventDefault();
      }
    };
    viewport.addEventListener('touchmove', handleNativeTouchMove, { passive: false });
    return () => viewport.removeEventListener('touchmove', handleNativeTouchMove);
  }, [isHorizontalSwipeLocked]);

  const currentPageClips = useMemo(
    () => clips.filter(c => c.pageNumber === pageNumber && isValidClippedText(c.text)),
    [clips, pageNumber]
  );

  const isImmersive = layoutMode === 'translation';
  const isHidden = layoutMode === 'source';

  const articleClasses = [
    styles.markdownArticle,
    readerFont === 'serif' ? styles.markdownSerif : styles.markdownSans,
    isImmersive ? styles.markdownImmersive : '',
    fullWidthReading ? styles.markdownFullWidth : '',
  ]
    .filter(Boolean)
    .join(' ');

  const trackStyle: React.CSSProperties = {
    transform: `translate3d(${swipe.offsetX}px, 0, 0)`,
    transition:
      swipe.transitionMs > 0
        ? `transform ${swipe.transitionMs}ms cubic-bezier(0.22, 1, 0.36, 1)`
        : 'none',
    willChange: swipe.active || swipe.transitionMs > 0 ? 'transform' : 'auto',
  };

  const quickBatchSize = preloadCount > 0 ? preloadCount : 2;
  const prevPage = pageNumber > 1 ? pageNumber - 1 : null;
  const nextPage = numPages <= 0 || pageNumber < numPages ? pageNumber + 1 : null;

  const renderNeighborSlot = (targetPage: number, position: 'prev' | 'next') => {
    const raw = translationCache[targetPage];
    const clean = raw ? parseTranslationOutput(raw).cleanMarkdown : '';
    const slotClass = position === 'prev' ? styles.slideSlotPrev : styles.slideSlotNext;

    return (
      <div
        key={`md-neighbor-${targetPage}`}
        className={`${styles.slideSlot} ${slotClass}`}
        aria-hidden="true"
      >
        <div
          className={styles.markdownNeighborScroll}
          style={{ '--reader-font-size': `${fontSize}px` } as React.CSSProperties}
        >
          {clean ? (
            <article className={articleClasses} style={{ fontSize: `${fontSize}px` }}>
              <BlockContentRenderer text={clean} currentPageClips={[]} />
            </article>
          ) : (
            <div className={styles.stateCard}>
              <div className={styles.stateCardIcon}>
                <Sparkles size={20} />
              </div>
              <h3 className={styles.stateCardTitle}>第 {targetPage} 页待翻译</h3>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className={`${styles.rightPane} ${isHidden ? styles.hiddenPane : ''} ${
        isImmersive ? styles.rightPaneImmersive : styles.rightPaneSplit
      }`}
      style={{
        ['--split-right-basis' as string]: `calc(${100 - leftPaneWidth}% - 2px)`,
      }}
    >
      <div
        ref={viewportRef}
        className={styles.markdownSlideViewport}
        {...swipeHandlers}
      >
        <div className={styles.markdownSlideTrack} style={trackStyle}>
          {prevPage !== null && renderNeighborSlot(prevPage, 'prev')}

          <div className={`${styles.slideSlot} ${styles.slideSlotActive}`}>
            <div
              ref={activeScrollRef}
              className={styles.markdownScroll}
              data-reader-selectable="true"
              onMouseUp={onMarkdownSelection}
              onKeyUp={onMarkdownSelection}
              style={{ '--reader-font-size': `${fontSize}px` } as React.CSSProperties}
            >
              {isTranslating && !displayedText ? (
                <div className={styles.loadingOverlay}>
                  <div className={styles.spinner} />
                  <p>{fullTextThinking ? '正在深度思考与推敲译文...' : '正在生成译文...'}</p>
                </div>
              ) : isOcrLoading ? (
                <div className={styles.loadingOverlay}>
                  <div className={styles.spinner} />
                  <p>正在识别页面文字、表格与公式...</p>
                </div>
              ) : error ? (
                <div className={styles.errorCard}>
                  <div className={styles.errorCardHeader}>
                    <AlertCircle size={16} />
                    <span>第 {pageNumber} 页处理未完成</span>
                  </div>
                  <p className={styles.errorCardMsg}>{error}</p>
                  <div className={styles.stateCardActions}>
                    <button type="button" className={styles.btn} onClick={onTranslateCurrentPage}>
                      <RefreshCw size={13} />
                      <span>重试</span>
                    </button>
                    <button type="button" className={styles.btnSecondary} onClick={onOpenSettings}>
                      <Settings size={13} />
                      <span>模型设置</span>
                    </button>
                  </div>
                </div>
              ) : viewMode === 'ocr_source' && ocrText ? (
                <article className={articleClasses} style={{ fontSize: `${fontSize}px` }}>
                  <div className={styles.ocrBannerBar}>
                    <div className={styles.ocrBannerTitle}>
                      <ScanText size={15} />
                      <span>第 {pageNumber} 页识别原文</span>
                    </div>
                    <button
                      type="button"
                      className={styles.btn}
                      onClick={() => onExecuteTranslateText(ocrText, pageNumber)}
                    >
                      <Sparkles size={13} />
                      <span>翻译本页</span>
                    </button>
                  </div>
                  <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS}>
                    {ocrText}
                  </ReactMarkdown>
                </article>
              ) : isNoTextPage && !displayedText ? (
                <div className={styles.stateCard}>
                  <div className={styles.stateCardIcon}>
                    <ScanText size={20} />
                  </div>
                  <h3 className={styles.stateCardTitle}>本页为扫描图或插图页</h3>
                  <div className={styles.stateCardActions}>
                    <button type="button" className={styles.btn} onClick={onRunOcrAndTranslate}>
                      <ScanText size={14} />
                      <span>识别并翻译</span>
                    </button>
                    <button type="button" className={styles.btnSecondary} onClick={onRunOcrOnly}>
                      <span>仅提取文字</span>
                    </button>
                  </div>
                </div>
              ) : !displayedText ? (
                <div className={styles.stateCard}>
                  <div className={styles.stateCardIcon}>
                    <Sparkles size={20} />
                  </div>
                  <h3 className={styles.stateCardTitle}>第 {pageNumber} 页待翻译</h3>
                  <div className={styles.stateCardActions}>
                    <button type="button" className={styles.btn} onClick={onTranslateCurrentPage}>
                      <Sparkles size={14} />
                      <span>翻译本页</span>
                    </button>
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      disabled={isPreTranslating}
                      onClick={() => onPreTranslateBatch(quickBatchSize)}
                    >
                      <FastForward size={13} />
                      <span>{isPreTranslating ? '预译中...' : `连译 ${quickBatchSize} 页`}</span>
                    </button>
                    {!autoTranslate && (
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        onClick={onEnableAutoTranslateAndRun}
                      >
                        <span>开启自动连译</span>
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className={styles.stateCardSubtleLink}
                    onClick={onRunOcrAndTranslate}
                  >
                    扫描版或乱码页？点此识别并翻译
                  </button>
                </div>
              ) : (
                <article className={articleClasses} style={{ fontSize: `${fontSize}px` }}>
                  <BlockContentRenderer
                    text={displayedText}
                    currentPageClips={currentPageClips}
                    onClippedSpanClick={onClippedSpanClick}
                  />
                  {isTranslating && <span className={styles.cursorPulse}> ▍</span>}
                </article>
              )}
            </div>
          </div>

          {nextPage !== null && renderNeighborSlot(nextPage, 'next')}
        </div>
      </div>
    </div>
  );
}
