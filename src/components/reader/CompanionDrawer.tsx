"use client";

import React, { useState, useRef, useEffect, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import styles from '@/app/page.module.css';
import { ClipItem } from '@/lib/db';
import { ChatMessageView, SessionSummary } from '@/lib/apiClient';
import { PageTurnBannerState } from '@/hooks/useTextSelection';
import { TOOL_DISPLAY_LABELS } from '@/hooks/useAdkAssistant';
import { LiveCaptionItem, LiveConnectionState } from '@/hooks/useLiveCompanion';
import { LiveVoiceBar } from './LiveVoiceBar';
import { formatPageRanges, parsePageRangeInput } from '@/lib/pageRanges';
import { useToast } from '@/components/Toast';
import {
  X,
  ChevronDown,
  ChevronUp,
  Send,
  Copy,
  Download,
  Trash2,
  ArrowUpRight,
  Sparkles,
  Bookmark,
  Plus,
  Radio,
  Image as ImageIcon,
  Pencil,
  Check,
  Wrench,
} from 'lucide-react';

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];

/** 将回答中的 [P.12] 转换为安全内部跳转链接，交由 ReactMarkdown 自定义链接拦截 */
function linkifyPageCitations(markdown: string): string {
  return markdown.replace(/\[P\.(\d{1,4})\]/g, '[P.$1](#jump-page-$1)');
}

export interface CompanionDrawerProps {
  isOpen: boolean;
  activeTab: 'explain' | 'clips';
  onChangeTab: (tab: 'explain' | 'clips') => void;
  onClose: () => void;

  // Multi-page Context Props
  pageNumber: number;
  numPages: number;
  contextPages: number[];
  onSetContextPages: (pages: number[]) => void;
  onToggleContextPage: (page: number) => void;
  onRemoveContextPage: (page: number) => void;
  onResetContextToCurrentPage: () => void;
  onIncludeCurrentPageInContext: () => void;
  pageTurnBanner: PageTurnBannerState | null;
  onDismissPageTurnBanner: () => void;
  autoAppendCompanionPage: boolean;
  onChangeAutoAppendCompanionPage: (enabled: boolean) => void;
  translationCache: Record<number, string>;

  // Quote Selection Props
  explainTargetText: string;
  explainTargetPage: number;
  onClearExplainSelection: () => void;

  // ADK Multi-Session Assistant Props
  sessions: SessionSummary[];
  activeSessionId: string;
  messages: ChatMessageView[];
  inputValue: string;
  isStreaming: boolean;
  runningTools: string[];
  onInputChange: (val: string) => void;
  onSelectSession: (sessionId: string) => void;
  onNewSession: () => void;
  onDeleteSession: (sessionId: string) => void;
  onSendQuestion: (overrideQuestion?: string, attachPageImage?: boolean) => void;

  // Gemini Live 1 Props
  liveStatus: LiveConnectionState;
  liveError: string;
  liveMuted: boolean;
  onToggleLiveMute: () => void;
  autoSyncPageVision: boolean;
  onChangeAutoSyncVision: (enabled: boolean) => void;
  liveCaptions: LiveCaptionItem[];
  activeLiveTool: string;
  lastSyncedVisionPage: number | null;
  onStartLive: () => void;
  onStopLive: () => void;
  onSendLivePageSnapshot: () => void;

  // Clips Props
  clips: ClipItem[];
  onJumpToPage: (page: number, text: string) => void;
  onUpdateClipNote: (clipId: string, note: string) => void;
  onCopyClip: (text: string) => void;
  onDeleteClip: (id: string) => void;
  onCopyAllClips: () => void;
  onExportClipsMarkdown: () => void;
}

export function CompanionDrawer({
  isOpen,
  activeTab,
  onChangeTab,
  onClose,
  pageNumber,
  numPages,
  contextPages,
  onSetContextPages,
  onToggleContextPage,
  onRemoveContextPage,
  onResetContextToCurrentPage,
  onIncludeCurrentPageInContext,
  pageTurnBanner,
  onDismissPageTurnBanner,
  autoAppendCompanionPage,
  onChangeAutoAppendCompanionPage,
  translationCache,
  explainTargetText,
  explainTargetPage,
  onClearExplainSelection,
  sessions,
  activeSessionId,
  messages,
  inputValue,
  isStreaming,
  runningTools,
  onInputChange,
  onSelectSession,
  onNewSession,
  onDeleteSession,
  onSendQuestion,
  liveStatus,
  liveError,
  liveMuted,
  onToggleLiveMute,
  autoSyncPageVision,
  onChangeAutoSyncVision,
  liveCaptions,
  activeLiveTool,
  lastSyncedVisionPage,
  onStartLive,
  onStopLive,
  onSendLivePageSnapshot,
  clips,
  onJumpToPage,
  onUpdateClipNote,
  onCopyClip,
  onDeleteClip,
  onCopyAllClips,
  onExportClipsMarkdown,
}: CompanionDrawerProps) {
  const { showToast } = useToast();
  const [isCtxExpanded, setIsCtxExpanded] = useState(false);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [rangeInput, setRangeInput] = useState('');
  const [isQuoteExpanded, setIsQuoteExpanded] = useState(false);
  const [showLivePanel, setShowLivePanel] = useState(false);
  const [attachSnapshotOnSend, setAttachSnapshotOnSend] = useState(false);
  const [confirmDeleteClipId, setConfirmDeleteClipId] = useState<string | null>(null);
  const [editingNoteClipId, setEditingNoteClipId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState<string>('');

  const pickerAnchorRef = useRef<HTMLDivElement>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);

  const [prevQuote, setPrevQuote] = useState(explainTargetText);
  if (explainTargetText !== prevQuote) {
    setPrevQuote(explainTargetText);
    setIsQuoteExpanded(false);
  }

  if (contextPages.length <= 3 && isCtxExpanded) {
    setIsCtxExpanded(false);
  }

  if ((liveStatus === 'connected' || liveStatus === 'connecting') && !showLivePanel) {
    setShowLivePanel(true);
  }

  useEffect(() => {
    if (!isPickerOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (pickerAnchorRef.current && !pickerAnchorRef.current.contains(e.target as Node)) {
        setIsPickerOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsPickerOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPickerOpen]);

  useEffect(() => {
    if (activeTab !== 'explain') return;
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeTab, messages, isStreaming, runningTools.length]);

  const markdownComponents = useMemo(
    () => ({
      a: ({ href, children }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
        if (href && href.startsWith('#jump-page-')) {
          const targetPage = parseInt(href.replace('#jump-page-', ''), 10);
          return (
            <button
              type="button"
              className={styles.inlinePageRefChip}
              onClick={() => {
                if (!Number.isNaN(targetPage)) onJumpToPage(targetPage, '');
              }}
              title={`点击跳转到第 ${targetPage} 页`}
            >
              {children}
            </button>
          );
        }
        return (
          <a href={href} target="_blank" rel="noopener noreferrer">
            {children}
          </a>
        );
      },
    }),
    [onJumpToPage]
  );

  if (!isOpen) return null;

  const maxBookPage = numPages > 0 ? numPages : Math.max(pageNumber + 10, ...contextPages);
  const rangeSummary = formatPageRanges(contextPages, pageNumber);
  const isManyPages = contextPages.length > 3;

  const gridStart = Math.max(1, Math.min(pageNumber - 4, Math.max(1, maxBookPage - 9)));
  const gridEnd = Math.min(maxBookPage, gridStart + 9);
  const nearbyPages: number[] = [];
  for (let p = gridStart; p <= gridEnd; p++) {
    nearbyPages.push(p);
  }

  const applyRangeInput = () => {
    const parsed = parsePageRangeInput(rangeInput, maxBookPage);
    if (parsed.length === 0) {
      showToast('请输入有效页码，例如 3-7, 12', 'warning');
      return;
    }
    onSetContextPages(parsed);
    onDismissPageTurnBanner();
    setRangeInput('');
    setIsPickerOpen(false);
  };

  const applyAdjacentThree = () => {
    const candidates = [pageNumber - 1, pageNumber, pageNumber + 1].filter(
      p => p >= 1 && p <= maxBookPage
    );
    onSetContextPages(candidates);
    onDismissPageTurnBanner();
  };

  const hasConversation = messages.length > 0 || isStreaming;
  const isLongQuote = explainTargetText.trim().length > 26;

  return (
    <aside className={styles.companionDrawer} data-interactive-protected="true">
      {/* 顶部标签栏 */}
      <div className={styles.drawerHeader}>
        <div className={styles.drawerTabGroup} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'explain'}
            className={`${styles.drawerTab} ${activeTab === 'explain' ? styles.drawerTabActive : ''}`}
            onClick={() => onChangeTab('explain')}
          >
            <Sparkles size={13} />
            <span>ADK 研读助手</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'clips'}
            className={`${styles.drawerTab} ${activeTab === 'clips' ? styles.drawerTabActive : ''}`}
            onClick={() => onChangeTab('clips')}
          >
            <Bookmark size={13} />
            <span>书摘批注</span>
            {clips.length > 0 && <span className={styles.drawerTabCount}>{clips.length}</span>}
          </button>
        </div>

        <button
          type="button"
          className={styles.headerIconBtn}
          onClick={onClose}
          aria-label="关闭侧栏"
          title="关闭侧栏"
        >
          <X size={14} />
        </button>
      </div>

      {activeTab === 'explain' ? (
        <div className={styles.companionTabBody}>
          {/* 0. 多会话线程切换栏 + Gemini Live 1 实时语音开关 */}
          <div className={styles.sessionToolbar}>
            <select
              value={activeSessionId}
              onChange={e => onSelectSession(e.target.value)}
              className={styles.sessionSelect}
              aria-label="选择文献研读对话线程"
            >
              {sessions.length === 0 ? (
                <option value="">当前对话（提问后自动创建云端记录）</option>
              ) : (
                sessions.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))
              )}
            </select>

            <button
              type="button"
              className={styles.sessionIconBtn}
              onClick={onNewSession}
              title="新建独立研读对话线程"
            >
              <Plus size={13} />
            </button>

            {activeSessionId && (
              <button
                type="button"
                className={styles.sessionIconBtn}
                onClick={() => onDeleteSession(activeSessionId)}
                title="删除当前对话线程"
              >
                <Trash2 size={12} />
              </button>
            )}

            <button
              type="button"
              className={`${styles.liveTogglePill} ${
                liveStatus === 'connected'
                  ? styles.liveTogglePillActive
                  : showLivePanel
                    ? styles.liveTogglePillOpen
                    : ''
              }`}
              onClick={() => setShowLivePanel(prev => !prev)}
              title="展开或收起 Gemini Live 1 实时语音与视觉伴读舱"
            >
              <Radio size={12} />
              <span>Live</span>
            </button>
          </div>

          {showLivePanel && (
            <LiveVoiceBar
              status={liveStatus}
              errorMessage={liveError}
              isMuted={liveMuted}
              onToggleMute={onToggleLiveMute}
              autoSyncPageVision={autoSyncPageVision}
              onChangeAutoSyncVision={onChangeAutoSyncVision}
              captions={liveCaptions}
              activeLiveTool={activeLiveTool}
              lastSyncedVisionPage={lastSyncedVisionPage}
              pageNumber={pageNumber}
              onStartLive={onStartLive}
              onStopLive={onStopLive}
              onSendPageSnapshot={onSendLivePageSnapshot}
            />
          )}

          {/* 1. 单行紧凑多页上下文栏 */}
          <div className={styles.ctxSection} ref={pickerAnchorRef}>
            <div className={styles.ctxTopRow}>
              <div className={styles.ctxLeftInline}>
                <span className={styles.ctxLabel}>上下文</span>
                {!isManyPages ? (
                  <div className={styles.ctxInlineChips}>
                    {contextPages.map(p => (
                      <span
                        key={p}
                        className={`${styles.ctxMicroChip} ${
                          p === pageNumber ? styles.ctxMicroChipCurrent : ''
                        }`}
                      >
                        <span>P.{p}</span>
                        {contextPages.length > 1 && (
                          <button
                            type="button"
                            className={styles.ctxMicroChipRemove}
                            onClick={() => onRemoveContextPage(p)}
                            aria-label={`移除第 ${p} 页`}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                ) : (
                  <button
                    type="button"
                    className={styles.ctxSummaryPill}
                    onClick={() => setIsCtxExpanded(prev => !prev)}
                  >
                    <span className={styles.ctxSummaryRange}>{rangeSummary}</span>
                    <span className={styles.ctxSummaryCount}>· 共{contextPages.length}页</span>
                    <span className={styles.ctxSummaryChevron}>
                      {isCtxExpanded ? '收起' : '展开'}
                      {isCtxExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                    </span>
                  </button>
                )}
              </div>

              <div className={styles.ctxRightActions}>
                {contextPages.length > 1 && !pageTurnBanner && (
                  <button
                    type="button"
                    className={styles.ctxResetBtn}
                    onClick={onResetContextToCurrentPage}
                  >
                    重置单页
                  </button>
                )}
                <button
                  type="button"
                  className={`${styles.ctxPickerTrigger} ${
                    isPickerOpen ? styles.ctxPickerTriggerOpen : ''
                  }`}
                  onClick={() => setIsPickerOpen(prev => !prev)}
                >
                  <span>选页</span>
                  <ChevronDown size={11} />
                </button>
              </div>
            </div>

            {isManyPages && isCtxExpanded && (
              <div className={styles.ctxExpandedTray}>
                {contextPages.map(p => (
                  <span
                    key={p}
                    className={`${styles.ctxMicroChip} ${
                      p === pageNumber ? styles.ctxMicroChipCurrent : ''
                    }`}
                  >
                    <span>P.{p}</span>
                    {contextPages.length > 1 && (
                      <button
                        type="button"
                        className={styles.ctxMicroChipRemove}
                        onClick={() => onRemoveContextPage(p)}
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}

            {pageTurnBanner && (
              <div className={styles.pageTurnStrip}>
                {pageTurnBanner.mode === 'auto_added' ? (
                  <>
                    <span className={styles.pageTurnText}>
                      翻页已加入 <strong>P.{pageTurnBanner.page}</strong>
                    </span>
                    <div className={styles.pageTurnActions}>
                      <button
                        type="button"
                        className={styles.pageTurnActionBtn}
                        onClick={onResetContextToCurrentPage}
                      >
                        仅保留 P.{pageTurnBanner.page}
                      </button>
                      <button
                        type="button"
                        className={styles.pageTurnActionBtn}
                        onClick={() => onRemoveContextPage(pageTurnBanner.page)}
                      >
                        撤回
                      </button>
                      <button
                        type="button"
                        className={styles.pageTurnClose}
                        onClick={onDismissPageTurnBanner}
                      >
                        ×
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className={styles.pageTurnText}>
                      已翻至 <strong>P.{pageTurnBanner.page}</strong>（未加入）
                    </span>
                    <div className={styles.pageTurnActions}>
                      <button
                        type="button"
                        className={styles.pageTurnActionBtn}
                        onClick={onIncludeCurrentPageInContext}
                      >
                        加入 P.{pageTurnBanner.page}
                      </button>
                      <button
                        type="button"
                        className={styles.pageTurnActionBtn}
                        onClick={onResetContextToCurrentPage}
                      >
                        仅保留 P.{pageTurnBanner.page}
                      </button>
                      <button
                        type="button"
                        className={styles.pageTurnClose}
                        onClick={onDismissPageTurnBanner}
                      >
                        ×
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {isPickerOpen && (
              <div className={styles.ctxPickerPopover}>
                <div className={styles.ctxPresetRow}>
                  <button
                    type="button"
                    className={styles.ctxPresetBtn}
                    onClick={onResetContextToCurrentPage}
                  >
                    仅当前页 (P.{pageNumber})
                  </button>
                  <button
                    type="button"
                    className={styles.ctxPresetBtn}
                    onClick={applyAdjacentThree}
                  >
                    相邻 3 页
                  </button>
                </div>

                <div className={styles.popoverHint} style={{ marginBottom: '5px' }}>
                  点击增减邻近页（绿点表示已有译文缓存）
                </div>
                <div className={styles.ctxPageGrid}>
                  {nearbyPages.map(p => {
                    const selected = contextPages.includes(p);
                    const cached = Boolean(translationCache[p]);
                    return (
                      <button
                        key={p}
                        type="button"
                        className={`${styles.ctxPageCell} ${
                          selected ? styles.ctxPageCellActive : ''
                        }`}
                        onClick={() => {
                          onToggleContextPage(p);
                          onDismissPageTurnBanner();
                        }}
                      >
                        <span>{p}</span>
                        {cached && <span className={styles.ctxPageCachedDot} />}
                      </button>
                    );
                  })}
                </div>

                <div className={styles.ctxRangeRow}>
                  <input
                    type="text"
                    value={rangeInput}
                    onChange={e => setRangeInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') applyRangeInput();
                    }}
                    placeholder="输入范围，如 3-8, 12"
                    className={styles.ctxRangeInput}
                  />
                  <button
                    type="button"
                    className={styles.ctxPresetBtn}
                    onClick={applyRangeInput}
                  >
                    应用
                  </button>
                </div>

                <label className={styles.ctxAutoAppendLabel}>
                  <input
                    type="checkbox"
                    checked={autoAppendCompanionPage}
                    onChange={e => onChangeAutoAppendCompanionPage(e.target.checked)}
                  />
                  <span>伴读开启时，翻页自动将新页并入上下文</span>
                </label>
              </div>
            )}
          </div>

          {/* 2. 划词引用条 */}
          {explainTargetText && (
            <div className={styles.quoteStrip}>
              <div className={styles.quoteStripRow}>
                <span
                  className={
                    isQuoteExpanded ? styles.quoteStripTextExpanded : styles.quoteStripText
                  }
                >
                  “{explainTargetText}”
                </span>
                <div className={styles.quoteStripMeta}>
                  <span className={styles.quotePageTag}>P.{explainTargetPage}</span>
                  {isLongQuote && (
                    <button
                      type="button"
                      className={styles.quoteToggleBtn}
                      onClick={() => setIsQuoteExpanded(prev => !prev)}
                    >
                      {isQuoteExpanded ? '收起' : '展开'}
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.quoteClearBtn}
                    onClick={onClearExplainSelection}
                    aria-label="清除划词引用"
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 3. 多智能体对话流 */}
          <div className={styles.explainStream}>
            {!hasConversation ? (
              <div className={styles.explainEmptyState}>
                <div className={styles.explainEmptyTitle}>ADK 多智能体文献深读</div>
                <div className={styles.explainEmptyDesc}>
                  可自动检索本文全部页面、联网核查 ArXiv / Semantic Scholar 引文、拆解公式架构或点击右上角「Live」开启实时语音看图研讨。
                </div>
                <div className={styles.starterChips}>
                  <button
                    type="button"
                    className={styles.starterChip}
                    onClick={() =>
                      onSendQuestion(
                        '请调用论文结构拆解智能体，系统梳理本文的研究问题、核心贡献、方法与公式直觉、关键实验结论及局限性，并标注对应页码引用。'
                      )
                    }
                  >
                    结构化拆解全篇论文（问题 / 方法 / 实验 / 局限）
                  </button>
                  <button
                    type="button"
                    className={styles.starterChip}
                    onClick={() =>
                      onSendQuestion(
                        `请结合第 ${pageNumber} 页画面与上下文，详细讲解本页中的核心公式推导或架构图表含义。`,
                        true
                      )
                    }
                  >
                    结合本页画面讲解图表与数学公式
                  </button>
                  <button
                    type="button"
                    className={styles.starterChip}
                    onClick={() =>
                      onSendQuestion(
                        '请检索当前页提到的重要参考文献或前置方法（可通过 ArXiv / Semantic Scholar 查询），说明它们与本文的演进关系。'
                      )
                    }
                  >
                    追查当前页核心引文与相关工作脉络
                  </button>
                  <button
                    type="button"
                    className={styles.starterChip}
                    onClick={() =>
                      onSendQuestion(
                        `请提炼当前第 ${pageNumber} 页最关键的学术结论，并直接调用工具保存为一条带批注的云端书摘。`
                      )
                    }
                  >
                    提炼本页关键结论并自动写入云端书摘
                  </button>
                </div>
              </div>
            ) : (
              <>
                {messages.map(msg =>
                  msg.role === 'user' ? (
                    <div key={msg.id} className={styles.userBubble}>
                      {msg.modality === 'voice' && (
                        <span className={styles.voiceModalityBadge}>语音</span>
                      )}
                      {msg.content}
                    </div>
                  ) : (
                    <div key={msg.id} className={styles.assistantBubble}>
                      {(msg.toolCalls?.length > 0 || msg.modality === 'voice') && (
                        <div className={styles.toolChipsRow}>
                          {msg.modality === 'voice' && (
                            <span className={styles.voiceModalityBadge}>Live 语音回复</span>
                          )}
                          {msg.toolCalls?.map(tool => (
                            <span key={tool} className={styles.toolUsedChip}>
                              <Wrench size={10} />
                              <span>{TOOL_DISPLAY_LABELS[tool] || tool}</span>
                            </span>
                          ))}
                        </div>
                      )}
                      {msg.content ? (
                        <div className={styles.assistantProse}>
                          <ReactMarkdown
                            remarkPlugins={REMARK_PLUGINS}
                            rehypePlugins={REHYPE_PLUGINS}
                            components={markdownComponents}
                          >
                            {linkifyPageCitations(msg.content)}
                          </ReactMarkdown>
                        </div>
                      ) : (
                        <div className={styles.thinkingDots}>正在调阅文献上下文与推理...</div>
                      )}
                    </div>
                  )
                )}

                {runningTools.length > 0 && (
                  <div className={styles.thinkingDots}>
                    正在执行：{runningTools.map(t => TOOL_DISPLAY_LABELS[t] || t).join('、')}...
                  </div>
                )}
                <div ref={streamEndRef} />
              </>
            )}
          </div>

          {/* 4. 底部提问输入框（支持附带当前页图像） */}
          <div className={styles.explainFooter}>
            <div className={styles.explainInputRow}>
              <button
                type="button"
                className={`${styles.attachVisionBtn} ${
                  attachSnapshotOnSend ? styles.attachVisionBtnActive : ''
                }`}
                onClick={() => setAttachSnapshotOnSend(prev => !prev)}
                title={
                  attachSnapshotOnSend
                    ? `已开启：发送时附带第 ${pageNumber} 页画面截图`
                    : `点击附带第 ${pageNumber} 页画面截图提问`
                }
              >
                <ImageIcon size={14} />
              </button>

              <input
                type="text"
                value={inputValue}
                onChange={e => onInputChange(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    onSendQuestion(undefined, attachSnapshotOnSend);
                    setAttachSnapshotOnSend(false);
                  }
                }}
                placeholder={
                  attachSnapshotOnSend
                    ? `附带 P.${pageNumber} 画面提问...`
                    : `基于 ${rangeSummary} 或整篇文献提问...`
                }
                className={styles.explainInput}
                disabled={isStreaming}
              />

              <button
                type="button"
                className={styles.explainSendBtn}
                onClick={() => {
                  onSendQuestion(undefined, attachSnapshotOnSend);
                  setAttachSnapshotOnSend(false);
                }}
                disabled={isStreaming || !inputValue.trim()}
                aria-label="发送提问"
              >
                <Send size={13} />
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Tab 2: 书摘与研读批注列表 */
        <div className={styles.companionTabBody}>
          {clips.length > 0 && (
            <div className={styles.clipsToolbar}>
              <span className={styles.clipsToolbarHint}>点击页码定位原文，可补充批注</span>
              <div className={styles.clipsToolbarActions}>
                <button
                  type="button"
                  className={styles.ctxTextActionBtn}
                  onClick={() => {
                    onCopyAllClips();
                    showToast(`已复制全部 ${clips.length} 条书摘与批注`, 'success');
                  }}
                >
                  <Copy size={11} />
                  <span>复制全部</span>
                </button>
                <button
                  type="button"
                  className={styles.ctxTextActionBtn}
                  onClick={() => {
                    onExportClipsMarkdown();
                    showToast('已导出书摘与批注 Markdown', 'success');
                  }}
                >
                  <Download size={11} />
                  <span>导出 .md</span>
                </button>
              </div>
            </div>
          )}

          <div className={styles.clipsList}>
            {clips.length === 0 ? (
              <div className={styles.explainEmptyState}>
                <div className={styles.explainEmptyTitle}>尚无书摘与批注</div>
                <div className={styles.explainEmptyDesc}>
                  在左右两栏划选句子点击「书摘」，或在对话/语音中直接让 ADK 助手帮你提炼结论写入此处，多端实时同步。
                </div>
              </div>
            ) : (
              clips.map(clip => (
                <div key={clip.id} className={styles.clipCard}>
                  <div className={styles.clipCardHeader}>
                    <button
                      type="button"
                      className={styles.clipPageJumpBtn}
                      onClick={() => onJumpToPage(clip.pageNumber, clip.text)}
                      title="跳转到该页并高亮定位"
                    >
                      <span>P.{clip.pageNumber}</span>
                      <ArrowUpRight size={11} />
                    </button>

                    {confirmDeleteClipId === clip.id ? (
                      <div className={styles.clipConfirmRow}>
                        <button
                          type="button"
                          className={styles.clipConfirmDangerBtn}
                          onClick={() => {
                            onDeleteClip(clip.id);
                            setConfirmDeleteClipId(null);
                            showToast('已移除该条书摘');
                          }}
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          className={styles.clipConfirmCancelBtn}
                          onClick={() => setConfirmDeleteClipId(null)}
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <div className={styles.clipCardActions}>
                        <button
                          type="button"
                          className={styles.clipActionIconBtn}
                          onClick={() => {
                            setEditingNoteClipId(clip.id);
                            setNoteDraft(clip.note || '');
                          }}
                          title="编辑研读批注"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          className={styles.clipActionIconBtn}
                          onClick={() => {
                            onCopyClip(
                              clip.note ? `${clip.text}\n批注: ${clip.note}` : clip.text
                            );
                            showToast('书摘已复制', 'success');
                          }}
                          title="复制此条书摘"
                        >
                          <Copy size={12} />
                        </button>
                        <button
                          type="button"
                          className={styles.clipActionIconBtn}
                          onClick={() => setConfirmDeleteClipId(clip.id)}
                          title="删除此条书摘"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    )}
                  </div>

                  <blockquote className={styles.clipCardQuote}>{clip.text}</blockquote>

                  {editingNoteClipId === clip.id ? (
                    <div className={styles.clipNoteEditor}>
                      <textarea
                        rows={2}
                        value={noteDraft}
                        onChange={e => setNoteDraft(e.target.value)}
                        placeholder="输入你的研读批注或推导备注..."
                        className={styles.clipNoteTextarea}
                      />
                      <div className={styles.clipNoteEditorActions}>
                        <button
                          type="button"
                          className={styles.ctxPresetBtn}
                          onClick={() => setEditingNoteClipId(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className={styles.pageTurnActionBtn}
                          onClick={() => {
                            onUpdateClipNote(clip.id, noteDraft);
                            setEditingNoteClipId(null);
                            showToast('批注已同步至云端', 'success');
                          }}
                        >
                          <Check size={11} />
                          <span>保存批注</span>
                        </button>
                      </div>
                    </div>
                  ) : clip.note ? (
                    <div
                      className={styles.clipNoteDisplay}
                      onClick={() => {
                        setEditingNoteClipId(clip.id);
                        setNoteDraft(clip.note || '');
                      }}
                      title="点击修改批注"
                    >
                      {clip.note}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
