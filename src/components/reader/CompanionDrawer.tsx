"use client";

import React, { useState, useRef, useEffect, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import styles from '@/app/page.module.css';
import { ClipItem, DocCategory } from '@/lib/db';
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
} from 'lucide-react';

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];

function linkifyPageCitations(markdown: string): string {
  return markdown.replace(/\[P\.(\d{1,4})\]/g, '[P.$1](#jump-page-$1)');
}

interface QuickPromptAction {
  label: string;
  prompt: string;
  withVision?: boolean;
}

function getQuickActions(docCategory: DocCategory, pageNumber: number): QuickPromptAction[] {
  if (docCategory === 'academic_paper') {
    return [
      {
        label: '提炼本页核心论点',
        prompt: `请提炼第 ${pageNumber} 页的核心论点、关键概念与论证逻辑。`,
      },
      {
        label: '梳理全文研究脉络',
        prompt: '请查阅目录与关键章节，梳理本文要解决的核心问题、主要方法路径、关键发现与适用边界，并标注页码。',
      },
      {
        label: '结合画面讲图表公式',
        prompt: `请结合第 ${pageNumber} 页的书页画面，清晰讲解其中的图表结构或核心公式直觉。`,
        withVision: true,
      },
      {
        label: '追查相关背景与引文',
        prompt: '请检索当前页涉及的重要前置概念或关键引文背景，帮助我建立上下文理解。',
      },
    ];
  }

  return [
    {
      label: '提炼本页核心观点',
      prompt: `请提炼第 ${pageNumber} 页的核心观点、论证脉络与值得注意的细节。`,
    },
    {
      label: '梳理全书框架与主线',
      prompt: '请结合目录与相关章节，帮我梳理这本书的核心主线、章节结构与作者的核心主张，并附页码线索。',
    },
    {
      label: '结合画面解读本页内容',
      prompt: `请结合第 ${pageNumber} 页画面与正文，解读本页的插图、表格或重点排版内容。`,
      withVision: true,
    },
    {
      label: '摘录本页重点存入书摘',
      prompt: `请从第 ${pageNumber} 页提炼最值得留存的核心洞见或金句，直接帮我保存为一条带简明批注的书摘。`,
    },
  ];
}

export interface CompanionDrawerProps {
  isOpen: boolean;
  activeTab: 'explain' | 'clips';
  onChangeTab: (tab: 'explain' | 'clips') => void;
  onClose: () => void;
  docCategory?: DocCategory;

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

  // Multi-Session Assistant Props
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

  // Live Voice Props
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
  docCategory = 'english_book',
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
              title={`跳至第 ${targetPage} 页`}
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
      showToast('请输入有效页码，如 3-7, 12', 'warning');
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
  const quickActions = getQuickActions(docCategory, pageNumber);

  return (
    <>
      <div
        className={styles.drawerBackdrop}
        aria-hidden="true"
        onClick={onClose}
      />
      <aside className={styles.companionDrawer} data-interactive-protected="true">
      {/* 顶部简洁标签栏 */}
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
            <span>伴读</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'clips'}
            className={`${styles.drawerTab} ${activeTab === 'clips' ? styles.drawerTabActive : ''}`}
            onClick={() => onChangeTab('clips')}
          >
            <Bookmark size={13} />
            <span>书摘</span>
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
          {/* 对话切换与语音开关 */}
          <div className={styles.sessionToolbar}>
            <select
              name="sessionThread"
              aria-label="切换对话记录"
              value={activeSessionId}
              onChange={e => onSelectSession(e.target.value)}
              className={styles.sessionSelect}
            >
              {sessions.length === 0 ? (
                <option value="">新对话</option>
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
              aria-label="新建对话"
              title="新建对话"
            >
              <Plus size={13} />
            </button>

            {activeSessionId && (
              <button
                type="button"
                className={styles.sessionIconBtn}
                onClick={() => onDeleteSession(activeSessionId)}
                aria-label="删除此对话"
                title="删除此对话"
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
              title="语音共读"
            >
              <Radio size={12} />
              <span>语音</span>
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

          {/* 书页上下文栏 */}
          <div className={styles.ctxSection} ref={pickerAnchorRef}>
            <div className={styles.ctxTopRow}>
              <div className={styles.ctxLeftInline}>
                <span className={styles.ctxLabel}>页码</span>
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
                    <span className={styles.ctxSummaryCount}>· {contextPages.length}页</span>
                    <span className={styles.ctxSummaryChevron}>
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
                    仅本页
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
                        aria-label={`移除第 ${p} 页`}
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
                      已并入 <strong>P.{pageTurnBanner.page}</strong>
                    </span>
                    <div className={styles.pageTurnActions}>
                      <button
                        type="button"
                        className={styles.pageTurnActionBtn}
                        onClick={onResetContextToCurrentPage}
                      >
                        仅看 P.{pageTurnBanner.page}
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
                        aria-label="关闭翻页提示"
                      >
                        ×
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className={styles.pageTurnText}>
                      已翻至 <strong>P.{pageTurnBanner.page}</strong>
                    </span>
                    <div className={styles.pageTurnActions}>
                      <button
                        type="button"
                        className={styles.pageTurnActionBtn}
                        onClick={onIncludeCurrentPageInContext}
                      >
                        并入 P.{pageTurnBanner.page}
                      </button>
                      <button
                        type="button"
                        className={styles.pageTurnActionBtn}
                        onClick={onResetContextToCurrentPage}
                      >
                        仅看 P.{pageTurnBanner.page}
                      </button>
                      <button
                        type="button"
                        className={styles.pageTurnClose}
                        onClick={onDismissPageTurnBanner}
                        aria-label="关闭翻页提示"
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
                    仅当前页
                  </button>
                  <button
                    type="button"
                    className={styles.ctxPresetBtn}
                    onClick={applyAdjacentThree}
                  >
                    相邻 3 页
                  </button>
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
                    name="pageRange"
                    aria-label="输入页码范围"
                    type="text"
                    value={rangeInput}
                    onChange={e => setRangeInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') applyRangeInput();
                    }}
                    placeholder="页码范围，如 3-8, 12"
                    className={styles.ctxRangeInput}
                  />
                  <button
                    type="button"
                    className={styles.ctxPresetBtn}
                    onClick={applyRangeInput}
                  >
                    确定
                  </button>
                </div>

                <label className={styles.ctxAutoAppendLabel}>
                  <input
                    name="autoAppendPage"
                    type="checkbox"
                    checked={autoAppendCompanionPage}
                    onChange={e => onChangeAutoAppendCompanionPage(e.target.checked)}
                  />
                  <span>翻页时自动并入新页码</span>
                </label>
              </div>
            )}
          </div>

          {/* 划词引用条 */}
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

          {/* 对话流：零说明废话，空态直接呈现体裁自适应快捷动作 */}
          <div className={styles.explainStream}>
            {!hasConversation ? (
              <div className={styles.explainQuickStartBox}>
                <div className={styles.starterChips}>
                  {quickActions.map(act => (
                    <button
                      key={act.label}
                      type="button"
                      className={styles.starterChip}
                      onClick={() => onSendQuestion(act.prompt, Boolean(act.withVision))}
                    >
                      {act.label}
                    </button>
                  ))}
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
                            <span className={styles.voiceModalityBadge}>语音</span>
                          )}
                          {msg.toolCalls?.map(tool => (
                            <span key={tool} className={styles.toolUsedChip}>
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
                        <div className={styles.thinkingDots}>思考中...</div>
                      )}
                    </div>
                  )
                )}

                {runningTools.length > 0 && (
                  <div className={styles.thinkingDots}>
                    {runningTools.map(t => TOOL_DISPLAY_LABELS[t] || t).join(' · ')}...
                  </div>
                )}
                <div ref={streamEndRef} />
              </>
            )}
          </div>

          {/* 底部输入栏 */}
          <div className={styles.explainFooter}>
            <div className={styles.explainInputRow}>
              <button
                type="button"
                className={`${styles.attachVisionBtn} ${
                  attachSnapshotOnSend ? styles.attachVisionBtnActive : ''
                }`}
                onClick={() => setAttachSnapshotOnSend(prev => !prev)}
                aria-label="附带本页画面"
                title={attachSnapshotOnSend ? '已附带本页画面' : '附带本页画面提问'}
              >
                <ImageIcon size={14} />
              </button>

              <input
                name="chatInput"
                aria-label="输入问题"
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
                placeholder={attachSnapshotOnSend ? '结合本页画面提问...' : '输入问题...'}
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
                aria-label="发送"
              >
                <Send size={13} />
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* 书摘列表 */
        <div className={styles.companionTabBody}>
          {clips.length > 0 && (
            <div className={styles.clipsToolbar}>
              <span className={styles.clipsToolbarHint}>共 {clips.length} 条</span>
              <div className={styles.clipsToolbarActions}>
                <button
                  type="button"
                  className={styles.ctxTextActionBtn}
                  onClick={() => {
                    onCopyAllClips();
                    showToast(`已复制 ${clips.length} 条书摘`, 'success');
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
                    showToast('已导出书摘 Markdown', 'success');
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
                <div className={styles.explainEmptyDesc}>
                  在正文中划选句子点击「书摘」，即可留存至此并跨设备同步。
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
                      title="跳至原文位置"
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
                            showToast('已删除书摘');
                          }}
                        >
                          删除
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
                          aria-label="编辑批注"
                          title="批注"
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
                            showToast('已复制', 'success');
                          }}
                          aria-label="复制书摘"
                          title="复制"
                        >
                          <Copy size={12} />
                        </button>
                        <button
                          type="button"
                          className={styles.clipActionIconBtn}
                          onClick={() => setConfirmDeleteClipId(clip.id)}
                          aria-label="删除书摘"
                          title="删除"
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
                        name="clipNote"
                        aria-label="书摘批注"
                        rows={2}
                        value={noteDraft}
                        onChange={e => setNoteDraft(e.target.value)}
                        placeholder="添加批注..."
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
                            showToast('批注已保存', 'success');
                          }}
                        >
                          <Check size={11} />
                          <span>保存</span>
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
    </>
  );
}
