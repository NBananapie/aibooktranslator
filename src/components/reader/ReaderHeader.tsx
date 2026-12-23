"use client";

import React, { useState, useRef, useEffect } from 'react';
import styles from '@/app/page.module.css';
import {
  PreloadCountOption,
  PROVIDER_LABELS,
  ReaderFontFamily,
  THINKING_LEVEL_OPTIONS,
} from '@/context/AppContext';
import {
  LlmProviderType,
  ReaderLayoutMode,
  ThinkingLevelType,
  TocItem,
} from '@/lib/db';
import { ModelOptionItem, UserLlmSettings, UserLlmSettingsPatch } from '@/lib/apiClient';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Pencil,
  Check,
  X,
  RefreshCw,
  Type,
  MoreHorizontal,
  PanelRight,
  ScanText,
  Download,
  Sun,
  Moon,
  Settings,
  Eye,
  ListTree,
  Sparkles,
  FastForward,
  Square,
} from 'lucide-react';

export interface ReaderHeaderProps {
  title?: string;
  toc?: TocItem[];
  isEditingTitle: boolean;
  editTitleValue: string;
  onStartEditTitle: () => void;
  onTitleChange: (val: string) => void;
  onSaveTitle: () => void;
  onCancelEditTitle: () => void;
  onBackHome: () => void;

  pageNumber: number;
  numPages: number;
  onChangePage: (offset: number) => void;
  onSeekPage: (page: number) => void;

  layoutMode: ReaderLayoutMode;
  onChangeLayoutMode: (mode: ReaderLayoutMode) => void;

  viewMode: 'translation' | 'ocr_source';
  hasOcrCache: boolean;
  onSetViewMode: (mode: 'translation' | 'ocr_source') => void;

  // Quick Model & Thinking Selector
  llmSettings: UserLlmSettings;
  activeModelId: string;
  activeModelShortLabel: string;
  modelCatalogs: Record<LlmProviderType, ModelOptionItem[]>;
  catalogLoading: Record<LlmProviderType, boolean>;
  onRefreshCatalog: (provider: LlmProviderType, force?: boolean) => void;
  onQuickSaveLlm: (patch: UserLlmSettingsPatch) => void;
  onOpenSettings: (providerTab?: LlmProviderType) => void;

  // Translation & Preload Strategy
  isTranslating: boolean;
  hasCachedTranslation: boolean;
  cachedPagesCount: number;
  autoTranslate: boolean;
  onToggleAutoTranslate: () => void;
  preloadCount: PreloadCountOption;
  onChangePreloadCount: (count: PreloadCountOption) => void;
  isPreTranslating: boolean;
  preloadProgress: { done: number; total: number } | null;
  isLookaheadCached: boolean;
  onTranslateCurrentPage: () => void;
  onPreTranslateBatch: (count?: number) => void;
  onCancelPreload: () => void;

  // Typography & Source Zoom
  fontSize: number;
  onChangeFontSize: (size: number) => void;
  readerFont: ReaderFontFamily;
  onChangeReaderFont: (font: ReaderFontFamily) => void;
  fullWidthReading: boolean;
  onToggleFullWidthReading: () => void;
  zoomScale: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;

  // Overflow tools
  isOcrLoading: boolean;
  onRunOcrAndTranslate: () => void;
  onRunOcrOnly: () => void;
  onDownloadMarkdown: () => void;
  hasAnyTranslationCache: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  dimPdfInDark: boolean;
  onToggleDimPdfInDark: () => void;

  // Companion & Clips Drawer Edge Toggle
  isCompanionOpen: boolean;
  onToggleCompanion: () => void;
  clipsCount: number;
  toggleBtnRef: React.RefObject<HTMLButtonElement | null>;
}

type ActivePopover = 'toc' | 'model' | 'strategy' | 'typography' | 'more' | null;

const PRELOAD_OPTIONS: { value: PreloadCountOption; label: string }[] = [
  { value: 0, label: '关' },
  { value: 1, label: '+1' },
  { value: 2, label: '+2' },
  { value: 3, label: '+3' },
  { value: 4, label: '+4' },
];

export function ReaderHeader({
  title,
  toc = [],
  isEditingTitle,
  editTitleValue,
  onStartEditTitle,
  onTitleChange,
  onSaveTitle,
  onCancelEditTitle,
  onBackHome,
  pageNumber,
  numPages,
  onChangePage,
  onSeekPage,
  layoutMode,
  onChangeLayoutMode,
  viewMode,
  hasOcrCache,
  onSetViewMode,
  llmSettings,
  activeModelId,
  activeModelShortLabel,
  modelCatalogs,
  catalogLoading,
  onRefreshCatalog,
  onQuickSaveLlm,
  onOpenSettings,
  isTranslating,
  hasCachedTranslation,
  cachedPagesCount,
  autoTranslate,
  onToggleAutoTranslate,
  preloadCount,
  onChangePreloadCount,
  isPreTranslating,
  preloadProgress,
  isLookaheadCached,
  onTranslateCurrentPage,
  onPreTranslateBatch,
  onCancelPreload,
  fontSize,
  onChangeFontSize,
  readerFont,
  onChangeReaderFont,
  fullWidthReading,
  onToggleFullWidthReading,
  zoomScale,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  isOcrLoading,
  onRunOcrAndTranslate,
  onRunOcrOnly,
  onDownloadMarkdown,
  hasAnyTranslationCache,
  theme,
  onToggleTheme,
  dimPdfInDark,
  onToggleDimPdfInDark,
  isCompanionOpen,
  onToggleCompanion,
  clipsCount,
  toggleBtnRef,
}: ReaderHeaderProps) {
  const [openPopover, setOpenPopover] = useState<ActivePopover>(null);
  const [isJumpingPage, setIsJumpingPage] = useState(false);
  const [jumpInputVal, setJumpInputVal] = useState('');
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!openPopover) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target?.closest('[data-popover-root="true"]')) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover(null);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPopover]);

  const commitPageJump = () => {
    const parsed = parseInt(jumpInputVal.trim(), 10);
    if (!Number.isNaN(parsed) && parsed >= 1) {
      onSeekPage(Math.min(parsed, numPages || parsed));
    }
    setIsJumpingPage(false);
  };

  const displayTitle = title ? title.replace(/\.pdf$/i, '') : '正在载入...';
  const progressPercent =
    numPages > 0 ? Math.min(100, Math.max(0, (pageNumber / numPages) * 100)) : 0;

  const strategySummary =
    isPreTranslating && preloadProgress
      ? `预读 ${preloadProgress.done}/${preloadProgress.total}`
      : autoTranslate
        ? preloadCount > 0
          ? isLookaheadCached
            ? '自动连译'
            : `连译 +${preloadCount}`
          : '自动连译'
        : '手动翻译';

  const currentProvider = llmSettings.provider;
  const activeCatalog = modelCatalogs[currentProvider] || [];

  const handleQuickProviderClick = (target: LlmProviderType) => {
    if (target === 'aistudio' && !llmSettings.hasAistudioKey) {
      setOpenPopover(null);
      onOpenSettings('aistudio');
      return;
    }
    if (target === 'agnes' && !llmSettings.hasAgnesKey) {
      setOpenPopover(null);
      onOpenSettings('agnes');
      return;
    }
    onQuickSaveLlm({ provider: target });
    if ((modelCatalogs[target] || []).length === 0) {
      onRefreshCatalog(target, false);
    }
  };

  const handleQuickModelPick = (modelId: string) => {
    if (currentProvider === 'agnes') onQuickSaveLlm({ agnesModel: modelId });
    else if (currentProvider === 'aistudio') onQuickSaveLlm({ aistudioModel: modelId });
    else onQuickSaveLlm({ gcpModel: modelId });
  };

  return (
    <header ref={headerRef} className={styles.readerHeader} data-interactive-protected="true">
      <div className={styles.readerProgressHairline} style={{ width: `${progressPercent}%` }} />

      {/* 左侧：返回书架 + 目录 + 标题 */}
      <div className={styles.headerLeft}>
        <button
          type="button"
          className={styles.backShelfBtn}
          onClick={onBackHome}
          data-tooltip="返回书架"
          data-tooltip-align="start"
        >
          <ArrowLeft size={15} />
          <span className={styles.backShelfLabel}>书架</span>
        </button>

        {toc.length > 0 && (
          <div className={styles.popoverAnchor} data-popover-root="true">
            <button
              type="button"
              className={`${styles.headerIconBtn} ${
                openPopover === 'toc' ? styles.headerIconBtnActive : ''
              }`}
              onClick={() => setOpenPopover(prev => (prev === 'toc' ? null : 'toc'))}
              title="目录"
              aria-label="目录"
            >
              <ListTree size={15} />
            </button>
            {openPopover === 'toc' && (
              <div className={styles.tocPopoverPanel}>
                <div className={styles.tocPopoverTitle}>目录</div>
                <div className={styles.tocList}>
                  {toc.map((item, idx) => (
                    <button
                      key={`${item.page}-${idx}`}
                      type="button"
                      className={`${styles.tocItemBtn} ${
                        item.page === pageNumber ? styles.tocItemBtnActive : ''
                      }`}
                      style={{ paddingLeft: `${8 + (item.level - 1) * 12}px` }}
                      onClick={() => {
                        onSeekPage(item.page);
                        setOpenPopover(null);
                      }}
                    >
                      <span className={styles.tocItemLabel}>{item.title}</span>
                      <span className={styles.tocItemPage}>P.{item.page}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <span className={styles.headerDivider} />

        {isEditingTitle ? (
          <div className={styles.titleEditRow}>
            <input
              name="bookTitle"
              aria-label="修改书名"
              type="text"
              value={editTitleValue}
              onChange={e => onTitleChange(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') onSaveTitle();
                if (e.key === 'Escape') onCancelEditTitle();
              }}
              className={styles.titleEditInput}
              autoFocus
            />
            <button
              type="button"
              className={styles.headerIconBtn}
              onClick={onSaveTitle}
              aria-label="保存书名"
            >
              <Check size={13} />
            </button>
            <button
              type="button"
              className={styles.headerIconBtn}
              onClick={onCancelEditTitle}
              aria-label="取消修改"
            >
              <X size={13} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={styles.bookTitleBtn}
            onClick={onStartEditTitle}
            title={displayTitle}
          >
            <span className={styles.bookTitleText}>{displayTitle}</span>
            <Pencil size={11} className={styles.bookTitleEditIcon} />
          </button>
        )}
      </div>

      {/* 中央：页码步进 + [原文 | 双栏 | 译文] 三态视图切换（桌面与横屏手机显示，竖屏手机移至底部导航栏） */}
      <div className={`${styles.headerCenter} ${styles.headerCenterResponsive}`}>
        <div className={styles.pageStepper}>
          <button
            type="button"
            className={styles.stepperNavBtn}
            onClick={() => onChangePage(-1)}
            disabled={pageNumber <= 1}
            aria-label="上一页"
          >
            <ChevronLeft size={14} />
          </button>

          {isJumpingPage ? (
            <input
              name="jumpPage"
              aria-label="输入跳转页码"
              type="text"
              inputMode="numeric"
              value={jumpInputVal}
              onChange={e => setJumpInputVal(e.target.value)}
              onBlur={commitPageJump}
              onKeyDown={e => {
                if (e.key === 'Enter') commitPageJump();
                if (e.key === 'Escape') setIsJumpingPage(false);
              }}
              className={styles.pageJumpInput}
              autoFocus
            />
          ) : (
            <button
              type="button"
              className={styles.pageJumpDisplay}
              onClick={() => {
                setJumpInputVal(String(pageNumber));
                setIsJumpingPage(true);
              }}
              data-tooltip="跳转页码"
            >
              <strong>{pageNumber}</strong>
              <span className={styles.pageJumpSlash}>/</span>
              <span>{numPages || '–'}</span>
            </button>
          )}

          <button
            type="button"
            className={styles.stepperNavBtn}
            onClick={() => onChangePage(1)}
            disabled={numPages > 0 && pageNumber >= numPages}
            aria-label="下一页"
          >
            <ChevronRight size={14} />
          </button>
        </div>

        <div className={styles.segmentedControl} role="tablist" aria-label="阅读视图">
          <button
            type="button"
            role="tab"
            aria-selected={layoutMode === 'source'}
            className={`${styles.segmentedItem} ${
              layoutMode === 'source' ? styles.segmentedItemActive : ''
            }`}
            onClick={() => onChangeLayoutMode('source')}
          >
            原文
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={layoutMode === 'split'}
            className={`${styles.segmentedItem} ${
              layoutMode === 'split' ? styles.segmentedItemActive : ''
            }`}
            onClick={() => onChangeLayoutMode('split')}
          >
            双栏
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={layoutMode === 'translation'}
            className={`${styles.segmentedItem} ${
              layoutMode === 'translation' ? styles.segmentedItemActive : ''
            }`}
            onClick={() => onChangeLayoutMode('translation')}
          >
            译文
          </button>
        </div>

        {layoutMode !== 'source' && hasOcrCache && (
          <div className={styles.segmentedControl} role="tablist" aria-label="右栏内容">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'translation'}
              className={`${styles.segmentedItem} ${
                viewMode === 'translation' ? styles.segmentedItemActive : ''
              }`}
              onClick={() => onSetViewMode('translation')}
            >
              译文
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'ocr_source'}
              className={`${styles.segmentedItem} ${
                viewMode === 'ocr_source' ? styles.segmentedItemActive : ''
              }`}
              onClick={() => onSetViewMode('ocr_source')}
            >
              识别稿
            </button>
          </div>
        )}
      </div>

      {/* 右侧：模型与思考深度快捷浮层 + 翻译策略 + 排版 + 更多 + 侧栏 */}
      <div className={styles.headerRight}>
        {/* 1. 模型与思考深度快捷选择器（桌面端显示，移动端收进「更多」菜单） */}
        <div className={`${styles.popoverAnchor} ${styles.desktopOnly}`} data-popover-root="true">
          <button
            type="button"
            className={`${styles.modelTierPill} ${
              openPopover === 'model' ? styles.strategyPillOpen : ''
            }`}
            onClick={() => {
              const next = openPopover === 'model' ? null : 'model';
              setOpenPopover(next);
              if (next === 'model' && activeCatalog.length === 0) {
                onRefreshCatalog(currentProvider, false);
              }
            }}
            title="切换模型与思考深度"
          >
            <Sparkles size={12} style={{ color: 'var(--primary)' }} />
            <span>{activeModelShortLabel}</span>
            <ChevronDown size={11} className={styles.strategyChevron} />
          </button>

          {openPopover === 'model' && (
            <div
              className={`${styles.popoverPanel} ${styles.popoverRight}`}
              style={{ width: '312px' }}
            >
              <div className={styles.popoverSection}>
                <div className={styles.quickProviderRow}>
                  {(['gcp', 'aistudio', 'agnes'] as LlmProviderType[]).map(p => (
                    <button
                      key={p}
                      type="button"
                      className={`${styles.quickProviderTab} ${
                        currentProvider === p ? styles.quickProviderTabActive : ''
                      }`}
                      onClick={() => handleQuickProviderClick(p)}
                    >
                      {PROVIDER_LABELS[p]}
                    </button>
                  ))}
                </div>

                <div className={styles.popoverHeaderBetween}>
                  <span className={styles.popoverLabel}>模型</span>
                  <button
                    type="button"
                    className={styles.ctxTextActionBtn}
                    onClick={() => onRefreshCatalog(currentProvider, true)}
                    disabled={catalogLoading[currentProvider]}
                  >
                    <RefreshCw
                      size={11}
                      className={catalogLoading[currentProvider] ? styles.spinAnim : ''}
                    />
                    <span>刷新</span>
                  </button>
                </div>

                <div className={styles.quickModelList}>
                  {activeCatalog.map(m => {
                    const selected = m.id === activeModelId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={`${styles.quickModelOption} ${
                          selected ? styles.quickModelOptionActive : ''
                        }`}
                        onClick={() => handleQuickModelPick(m.id)}
                      >
                        <div className={styles.quickModelTextCol}>
                          <span className={styles.quickModelName}>{m.label}</span>
                          {m.badge && <span className={styles.quickModelBadge}>{m.badge}</span>}
                        </div>
                        {selected && <Check size={13} style={{ color: 'var(--primary)' }} />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className={styles.popoverSection}>
                <div className={styles.popoverLabel} style={{ marginBottom: '6px' }}>
                  思考深度
                </div>
                <div className={styles.thinkingSegmentBar}>
                  {THINKING_LEVEL_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`${styles.thinkingSegmentBtn} ${
                        (llmSettings.thinkingLevel as ThinkingLevelType) === opt.value
                          ? styles.thinkingSegmentBtnActive
                          : ''
                      }`}
                      onClick={() => onQuickSaveLlm({ thinkingLevel: opt.value })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className={styles.popoverBottomLink}
                onClick={() => {
                  setOpenPopover(null);
                  onOpenSettings(currentProvider);
                }}
              >
                <Settings size={12} />
                <span>管理密钥与自定义模型...</span>
              </button>
            </div>
          )}
        </div>

        {/* 2. 翻译与预读策略（桌面端双栏或译文模式下显示，移动端收进「更多」菜单） */}
        {layoutMode !== 'source' && (
          <div className={`${styles.popoverAnchor} ${styles.desktopOnly}`} data-popover-root="true">
            <button
              type="button"
              className={`${styles.strategyPill} ${
                openPopover === 'strategy' ? styles.strategyPillOpen : ''
              }`}
              onClick={() => setOpenPopover(prev => (prev === 'strategy' ? null : 'strategy'))}
            >
              <span
                className={`${styles.strategyDot} ${autoTranslate ? styles.strategyDotActive : ''} ${
                  isTranslating || isPreTranslating ? styles.strategyDotPulse : ''
                }`}
              />
              <span>{strategySummary}</span>
              <ChevronDown size={12} className={styles.strategyChevron} />
            </button>

            {openPopover === 'strategy' && (
              <div
                className={`${styles.popoverPanel} ${styles.popoverRight}`}
                style={{ width: '268px' }}
              >
                <div className={styles.popoverSection}>
                  <div className={styles.popoverActionStack}>
                    <button
                      type="button"
                      className={styles.popoverActionBtn}
                      onClick={() => {
                        onTranslateCurrentPage();
                        setOpenPopover(null);
                      }}
                      disabled={isTranslating}
                    >
                      <RefreshCw size={13} className={isTranslating ? styles.spinAnim : ''} />
                      <span>
                        {isTranslating
                          ? '正在翻译本页...'
                          : hasCachedTranslation
                            ? `重译第 ${pageNumber} 页`
                            : `翻译第 ${pageNumber} 页`}
                      </span>
                    </button>

                    {isPreTranslating ? (
                      <button
                        type="button"
                        className={styles.popoverActionBtn}
                        onClick={onCancelPreload}
                      >
                        <Square size={11} />
                        <span>
                          停止预译
                          {preloadProgress ? `（${preloadProgress.done}/${preloadProgress.total}）` : ''}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={styles.popoverActionBtn}
                        onClick={() => {
                          onPreTranslateBatch(preloadCount > 0 ? preloadCount : 2);
                          setOpenPopover(null);
                        }}
                      >
                        <FastForward size={13} />
                        <span>
                          {`立即连译 ${preloadCount > 0 ? preloadCount : 2} 页`}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                <div className={styles.popoverSection}>
                  <div className={styles.popoverRow}>
                    <div className={styles.popoverLabel}>翻页自动翻译</div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoTranslate}
                      aria-label="翻页自动翻译"
                      className={`${styles.switchBtn} ${autoTranslate ? styles.switchBtnOn : ''}`}
                      onClick={onToggleAutoTranslate}
                    >
                      <span className={styles.switchThumb} />
                    </button>
                  </div>
                </div>

                <div className={styles.popoverSection}>
                  <div className={styles.popoverLabel} style={{ marginBottom: '6px' }}>
                    提前预译页数
                  </div>
                  <div className={styles.preloadGrid}>
                    {PRELOAD_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`${styles.preloadOption} ${
                          preloadCount === opt.value ? styles.preloadOptionActive : ''
                        }`}
                        onClick={() => onChangePreloadCount(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={styles.popoverFooterStat}>
                  <span>已译页数</span>
                  <strong>
                    {cachedPagesCount} {numPages > 0 ? `/ ${numPages}` : ''}
                  </strong>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. 排版与缩放设置（默认原文模式下也可见，直接提供原文缩放） */}
        <div className={styles.popoverAnchor} data-popover-root="true">
          <button
            type="button"
            className={`${styles.headerIconBtn} ${
              openPopover === 'typography' ? styles.headerIconBtnActive : ''
            }`}
            onClick={() =>
              setOpenPopover(prev => (prev === 'typography' ? null : 'typography'))
            }
            aria-label={layoutMode === 'source' ? '原文缩放与显示' : '字体、字号与缩放'}
            title={layoutMode === 'source' ? '原文缩放' : '字体与字号'}
          >
            <Type size={15} />
          </button>

          {openPopover === 'typography' && (
            <div
              className={`${styles.popoverPanel} ${styles.popoverRight}`}
              style={{ width: '248px' }}
            >
              {layoutMode !== 'translation' && (
                <div className={styles.popoverSection}>
                  <div className={styles.popoverLabel} style={{ marginBottom: '6px' }}>
                    原文缩放
                  </div>
                  <div className={styles.fontStepperRow}>
                    <button
                      type="button"
                      className={styles.fontStepperBtn}
                      onClick={onZoomOut}
                      disabled={zoomScale <= 0.51}
                      aria-label="缩小原文"
                    >
                      −
                    </button>
                    <button
                      type="button"
                      className={styles.fontSizeValue}
                      onClick={onResetZoom}
                      title="复位 100% 适应页宽"
                    >
                      {Math.round(zoomScale * 100)}%
                    </button>
                    <button
                      type="button"
                      className={styles.fontStepperBtn}
                      onClick={onZoomIn}
                      disabled={zoomScale >= 2.99}
                      aria-label="放大原文"
                    >
                      +
                    </button>
                  </div>
                  <div className={styles.popoverHint} style={{ marginTop: '6px' }}>
                    支持双指捏合、双击放大，或点击百分比复位
                  </div>
                </div>
              )}

              {layoutMode !== 'source' && (
                <>
                  <div className={styles.popoverSection}>
                    <div className={styles.popoverLabel} style={{ marginBottom: '6px' }}>
                      译文字体
                    </div>
                    <div className={styles.fontFamilyGrid}>
                      <button
                        type="button"
                        className={`${styles.fontFamilyOption} ${
                          readerFont === 'serif' ? styles.fontFamilyOptionActive : ''
                        }`}
                        style={{ fontFamily: 'var(--font-serif)' }}
                        onClick={() => onChangeReaderFont('serif')}
                      >
                        衬线书宋
                      </button>
                      <button
                        type="button"
                        className={`${styles.fontFamilyOption} ${
                          readerFont === 'sans' ? styles.fontFamilyOptionActive : ''
                        }`}
                        style={{ fontFamily: 'var(--font-sans)' }}
                        onClick={() => onChangeReaderFont('sans')}
                      >
                        现代黑体
                      </button>
                    </div>
                  </div>

                  <div className={styles.popoverSection}>
                    <div className={styles.popoverLabel} style={{ marginBottom: '6px' }}>
                      译文字号
                    </div>
                    <div className={styles.fontStepperRow}>
                      <button
                        type="button"
                        className={styles.fontStepperBtn}
                        onClick={() => onChangeFontSize(Math.max(13, fontSize - 1))}
                        disabled={fontSize <= 13}
                      >
                        A−
                      </button>
                      <button
                        type="button"
                        className={styles.fontSizeValue}
                        onClick={() => onChangeFontSize(17)}
                      >
                        {fontSize} px
                      </button>
                      <button
                        type="button"
                        className={styles.fontStepperBtn}
                        onClick={() => onChangeFontSize(Math.min(28, fontSize + 1))}
                        disabled={fontSize >= 28}
                      >
                        A+
                      </button>
                    </div>
                  </div>
                </>
              )}

              {layoutMode === 'translation' && (
                <div className={styles.popoverSection}>
                  <div className={styles.popoverRow}>
                    <div className={styles.popoverLabel}>版心宽度</div>
                    <button
                      type="button"
                      className={styles.preloadOption}
                      onClick={onToggleFullWidthReading}
                    >
                      {fullWidthReading ? '标准行宽' : '宽屏铺满'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 4. 更多菜单 */}
        <div className={styles.popoverAnchor} data-popover-root="true">
          <button
            type="button"
            className={`${styles.headerIconBtn} ${
              openPopover === 'more' ? styles.headerIconBtnActive : ''
            }`}
            onClick={() => setOpenPopover(prev => (prev === 'more' ? null : 'more'))}
            aria-label="更多操作"
            title="更多操作"
          >
            <MoreHorizontal size={16} />
            {(isPreTranslating || isTranslating) && (
              <span className={styles.headerActivityDot} aria-hidden="true" />
            )}
          </button>

          {openPopover === 'more' && (
            <div
              className={`${styles.popoverPanel} ${styles.popoverRight}`}
              style={{ width: '264px', padding: '8px' }}
            >
              {/* 移动端与横屏手机快捷入口：翻译 / 连译 / 自动翻译 / 预译页数 / 模型 */}
              <div className={styles.mobileOnlyBlock}>
                {layoutMode !== 'source' && (
                  <>
                    <button
                      type="button"
                      className={styles.menuItem}
                      disabled={isTranslating}
                      onClick={() => {
                        setOpenPopover(null);
                        onTranslateCurrentPage();
                      }}
                    >
                      <RefreshCw
                        size={14}
                        className={`${styles.menuItemIcon} ${isTranslating ? styles.spinAnim : ''}`}
                      />
                      <span>
                        {isTranslating
                          ? '正在翻译本页...'
                          : hasCachedTranslation
                            ? `重译第 ${pageNumber} 页`
                            : `翻译第 ${pageNumber} 页`}
                      </span>
                    </button>

                    {isPreTranslating ? (
                      <button
                        type="button"
                        className={styles.menuItem}
                        onClick={() => {
                          onCancelPreload();
                          setOpenPopover(null);
                        }}
                      >
                        <Square size={13} className={styles.menuItemIcon} />
                        <span>
                          停止预译
                          {preloadProgress ? `（${preloadProgress.done}/${preloadProgress.total}）` : ''}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={styles.menuItem}
                        onClick={() => {
                          onPreTranslateBatch(preloadCount > 0 ? preloadCount : 2);
                          setOpenPopover(null);
                        }}
                      >
                        <FastForward size={14} className={styles.menuItemIcon} />
                        <span>{`立即连译 ${preloadCount > 0 ? preloadCount : 2} 页`}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className={styles.menuItem}
                      onClick={onToggleAutoTranslate}
                    >
                      <Sparkles size={14} className={styles.menuItemIcon} />
                      <span>翻页自动翻译</span>
                      <span className={styles.menuItemMeta}>{autoTranslate ? '开' : '关'}</span>
                    </button>

                    <div className={styles.mobilePreloadSection}>
                      <div className={styles.mobilePreloadLabel}>
                        <span>提前预译页数</span>
                        {isPreTranslating && preloadProgress && (
                          <span className={styles.mobilePreloadStatus}>
                            {preloadProgress.done}/{preloadProgress.total}
                          </span>
                        )}
                      </div>
                      <div className={styles.preloadGrid}>
                        {PRELOAD_OPTIONS.map(opt => (
                          <button
                            key={opt.value}
                            type="button"
                            className={`${styles.preloadOption} ${
                              preloadCount === opt.value ? styles.preloadOptionActive : ''
                            }`}
                            onClick={() => onChangePreloadCount(opt.value)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
                {layoutMode !== 'source' && hasOcrCache && (
                  <button
                    type="button"
                    className={styles.menuItem}
                    onClick={() => {
                      onSetViewMode(viewMode === 'translation' ? 'ocr_source' : 'translation');
                      setOpenPopover(null);
                    }}
                  >
                    <ScanText size={14} className={styles.menuItemIcon} />
                    <span>{viewMode === 'translation' ? '查看识别稿' : '切回译文'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={styles.menuItem}
                  onClick={() => {
                    setOpenPopover(null);
                    onOpenSettings(currentProvider);
                  }}
                >
                  <Sparkles size={14} className={styles.menuItemIcon} />
                  <span>模型：{activeModelShortLabel}</span>
                </button>
                <div className={styles.menuDivider} />
              </div>

              <button
                type="button"
                className={styles.menuItem}
                disabled={isOcrLoading}
                onClick={() => {
                  setOpenPopover(null);
                  if (layoutMode === 'source') onChangeLayoutMode('split');
                  onRunOcrAndTranslate();
                }}
              >
                <ScanText size={14} className={styles.menuItemIcon} />
                <span>识别扫描页并翻译</span>
              </button>

              <button
                type="button"
                className={styles.menuItem}
                disabled={isOcrLoading}
                onClick={() => {
                  setOpenPopover(null);
                  if (layoutMode === 'source') onChangeLayoutMode('split');
                  onRunOcrOnly();
                }}
              >
                <ScanText size={14} className={styles.menuItemIcon} />
                <span>仅提取本页版面文字</span>
              </button>

              <button
                type="button"
                className={styles.menuItem}
                disabled={!hasAnyTranslationCache}
                onClick={() => {
                  setOpenPopover(null);
                  onDownloadMarkdown();
                }}
              >
                <Download size={14} className={styles.menuItemIcon} />
                <span>导出已译内容 (.md)</span>
              </button>

              <div className={styles.menuDivider} />

              <button type="button" className={styles.menuItem} onClick={onToggleTheme}>
                {theme === 'dark' ? (
                  <Sun size={14} className={styles.menuItemIcon} />
                ) : (
                  <Moon size={14} className={styles.menuItemIcon} />
                )}
                <span>{theme === 'dark' ? '浅色纸感模式' : '深色夜间模式'}</span>
              </button>

              {theme === 'dark' && (
                <button type="button" className={styles.menuItem} onClick={onToggleDimPdfInDark}>
                  <Eye size={14} className={styles.menuItemIcon} />
                  <span>柔化 PDF 亮度</span>
                  <span className={styles.menuItemMeta}>{dimPdfInDark ? '开' : '关'}</span>
                </button>
              )}

              <div className={styles.menuDivider} />

              <button
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  setOpenPopover(null);
                  onOpenSettings();
                }}
              >
                <Settings size={14} className={styles.menuItemIcon} />
                <span>模型与密钥设置...</span>
              </button>
            </div>
          )}
        </div>

        <span className={styles.headerDivider} />

        {/* 5. 伴读与书摘侧栏开关 */}
        <button
          ref={toggleBtnRef}
          type="button"
          className={`${styles.headerIconBtn} ${styles.companionEdgeBtn} ${
            isCompanionOpen ? styles.headerIconBtnActive : ''
          }`}
          onClick={onToggleCompanion}
          aria-label={isCompanionOpen ? '收起伴读侧栏' : '展开伴读侧栏'}
          title={isCompanionOpen ? '收起侧栏' : '伴读与书摘'}
        >
          <PanelRight size={16} />
          {!isCompanionOpen && clipsCount > 0 && (
            <span className={styles.companionEdgeBadge}>
              {clipsCount > 99 ? '99+' : clipsCount}
            </span>
          )}
        </button>
      </div>
    </header>
  );
}
