"use client";

import React, { useState, useCallback, useMemo } from 'react';
import { pdfjs } from 'react-pdf';
import styles from '@/app/page.module.css';
import { useAppContext } from '@/context/AppContext';
import { useToast } from '@/components/Toast';
import { useRouter } from 'next/navigation';
import { ClipItem, activeClips, LlmProviderType, updateCachedPaper } from '@/lib/db';
import { isLookaheadWindowCached } from '@/lib/pageRanges';
import { exportTranslationsAsMarkdown } from '@/services/exportService';
import {
  capturePageCanvasAsBase64,
  capturePageCanvasAsCompactJpeg,
} from '@/services/ocrService';
import { runVisionOcrOnPage, UiAction } from '@/lib/apiClient';
import { usePdfDocument } from '@/hooks/usePdfDocument';
import { useTranslator } from '@/hooks/useTranslator';
import { useBilingualSync } from '@/hooks/useBilingualSync';
import { useClipsManager } from '@/hooks/useClipsManager';
import { useTextSelection } from '@/hooks/useTextSelection';
import { useAdkAssistant } from '@/hooks/useAdkAssistant';
import { useLiveCompanion } from '@/hooks/useLiveCompanion';
import { ReaderHeader } from './reader/ReaderHeader';
import { PdfPane } from './reader/PdfPane';
import { MarkdownPane } from './reader/MarkdownPane';
import { CompanionDrawer } from './reader/CompanionDrawer';
import { FloatingToolbar } from './reader/FloatingToolbar';
import { ReaderOverlays } from './reader/ReaderOverlays';
import { MobileReaderBar } from './reader/MobileReaderBar';
import { SettingsModal } from './SettingsModal';
import { BookOpen, ArrowRight, X } from 'lucide-react';

export default function PdfTranslator({ fileId }: { fileId: string }) {
  const {
    llmSettings,
    saveLlmSettings,
    activeModelId,
    activeModelShortLabel,
    modelCatalogs,
    catalogLoading,
    loadCatalogForProvider,
    theme,
    toggleTheme,
    fontSize,
    setFontSize,
    readerFont,
    setReaderFont,
    preloadCount,
    setPreloadCount,
    dimPdfInDark,
    setDimPdfInDark,
    autoAppendCompanionPage,
    setAutoAppendCompanionPage,
  } = useAppContext();
  const { showToast } = useToast();
  const router = useRouter();

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsProviderTab, setSettingsProviderTab] = useState<LlmProviderType | undefined>(
    undefined
  );
  const [activeCompanionTab, setActiveCompanionTab] = useState<'explain' | 'clips'>('explain');

  const openSettings = useCallback((providerTab?: LlmProviderType) => {
    setSettingsProviderTab(providerTab);
    setIsSettingsOpen(true);
  }, []);

  // 1. PDF 视口、三态阅读布局与多端同步状态
  const {
    dbRecord,
    setDbRecord,
    file,
    isLoadingPdf,
    numPages,
    pageNumber,
    goToPage,
    changePage,
    isEditingTitle,
    setIsEditingTitle,
    editTitleValue,
    setEditTitleValue,
    handleSaveTitle,
    leftPaneWidth,
    setLeftPaneWidth,
    layoutMode,
    setLayoutMode,
    isImmersive,
    setIsResizing,
    pdfRenderWidth,
    zoomScale,
    setZoomScale,
    zoomIn,
    zoomOut,
    resetZoom,
    containerRef,
    leftPaneRef,
    pdfWrapperRef,
    onDocumentLoadSuccess,
    pdfDocument,
    resumePrompt,
    setResumePrompt,
  } = usePdfDocument({ fileId });

  React.useEffect(() => {
    if (!resumePrompt) return;
    const timer = setTimeout(() => setResumePrompt(null), 15000);
    return () => clearTimeout(timer);
  }, [resumePrompt, setResumePrompt]);

  // 2. 原文版面分析与高亮定位
  const {
    pdfOriginalView,
    sourceBlocks,
    hoveredBlockId,
    setHoveredBlockId,
    exactHighlightSpans,
    highlightTextInPdf,
    pdfTextItems,
  } = useBilingualSync({
    file,
    pdfDocument,
    pageNumber,
    pdfRenderWidth,
    zoomScale,
    pdfWrapperRef,
  });

  // 3. 流式翻译与预加载
  const {
    displayedText,
    isNoTextPage,
    isThinking,
    isTranslating,
    error,
    setError,
    autoTranslate,
    setAutoTranslate,
    isPreTranslating,
    preloadProgress,
    translationCache,
    translateCurrentPage,
    executeTranslateText,
    preTranslateBatchNow,
    cancelPreload,
    persistLocalTranslationCache,
  } = useTranslator({
    file,
    pdfDocument,
    pageNumber,
    numPages,
    llmSettings,
    layoutMode,
    dbRecord,
    setDbRecord,
    preloadCount,
  });

  // 4. 版面视觉识别
  const [isOcrLoading, setIsOcrLoading] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'translation' | 'ocr_source'>('translation');
  const [fullWidthReading, setFullWidthReading] = useState<boolean>(false);
  const ocrCache = useMemo(() => dbRecord?.ocrPages ?? {}, [dbRecord?.ocrPages]);

  const getActivePdfPage = useCallback(async () => {
    let doc = pdfDocument;
    if (!doc && file) {
      doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    }
    if (!doc) throw new Error('PDF 尚未加载完成');
    return doc.getPage(pageNumber);
  }, [pdfDocument, file, pageNumber]);

  const captureCurrentPageCompactJpeg = useCallback(async (): Promise<string> => {
    const page = await getActivePdfPage();
    return capturePageCanvasAsCompactJpeg(page);
  }, [getActivePdfPage]);

  const runOcrOnCurrentPage = useCallback(
    async (autoTranslateAfter = false) => {
      if (!fileId || isOcrLoading) return;
      setIsOcrLoading(true);
      setError('');
      try {
        let imageBase64: string | undefined;
        try {
          const page = await getActivePdfPage();
          imageBase64 = await capturePageCanvasAsBase64(page, 1.8);
        } catch {
          imageBase64 = undefined;
        }

        const pageDto = await runVisionOcrOnPage({
          paperId: fileId,
          pageNumber,
          imageBase64,
          provider: llmSettings.provider,
          model: activeModelId,
          thinkingLevel: llmSettings.thinkingLevel,
          translateAfter: autoTranslateAfter,
        });

        await updateCachedPaper(fileId, cur => ({
          ...cur,
          ocrPages: { ...cur.ocrPages, [pageNumber]: pageDto.ocrMarkdown },
          translations: pageDto.translationMarkdown
            ? { ...cur.translations, [pageNumber]: pageDto.translationMarkdown }
            : cur.translations,
        }));

        setDbRecord(prev =>
          prev
            ? {
                ...prev,
                ocrPages: { ...prev.ocrPages, [pageNumber]: pageDto.ocrMarkdown },
                translations: pageDto.translationMarkdown
                  ? { ...prev.translations, [pageNumber]: pageDto.translationMarkdown }
                  : prev.translations,
              }
            : prev
        );

        if (autoTranslateAfter && pageDto.translationMarkdown) {
          await persistLocalTranslationCache(pageNumber, pageDto.translationMarkdown);
          setViewMode('translation');
          showToast('识别并翻译完成', 'success');
        } else {
          setViewMode('ocr_source');
          showToast('文字提取完成', 'success');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsOcrLoading(false);
      }
    },
    [
      fileId,
      isOcrLoading,
      setError,
      getActivePdfPage,
      pageNumber,
      llmSettings.provider,
      activeModelId,
      llmSettings.thinkingLevel,
      setDbRecord,
      persistLocalTranslationCache,
      showToast,
    ]
  );

  // 5. 书摘管理
  const handleClipsChange = useCallback(
    (allClips: ClipItem[]) => {
      setDbRecord(prev =>
        prev ? { ...prev, clips: allClips, clipCount: allClips.length } : prev
      );
    },
    [setDbRecord]
  );

  const initialClips = useMemo(() => activeClips(dbRecord?.clips), [dbRecord?.clips]);

  const {
    clips,
    isClipsDrawerOpen: isCompanionOpen,
    setIsClipsDrawerOpen: setIsCompanionOpen,
    toggleClipsDrawer: toggleCompanionDrawer,
    toggleBtnRef,
    flightPayload,
    handleAbsorb,
    handleFlightComplete,
    addClip,
    updateClipNote,
    mergeExternalClip,
    deleteClip: handleDeleteClip,
    copyClip: handleCopyClip,
    copyAllClips: handleCopyAllClips,
    exportClips: handleExportClipsMarkdown,
  } = useClipsManager({
    fileId,
    filename: dbRecord?.title || file?.name || 'book.pdf',
    initialClips,
    onClipsChange: handleClipsChange,
  });

  // 6. 共读联动指令
  const handleAgentUiAction = useCallback(
    (action: UiAction) => {
      if (action.type === 'navigate_page') {
        goToPage(action.pageNumber);
        if (action.highlightText) {
          highlightTextInPdf(action.highlightText, action.pageNumber);
        }
        showToast(`已翻至第 ${action.pageNumber} 页`, 'info');
      } else if (action.type === 'clip_saved') {
        mergeExternalClip(action.clip);
        showToast(`已存入书摘 · P.${action.clip.pageNumber}`, 'success');
      }
    },
    [goToPage, highlightTextInPdf, mergeExternalClip, showToast]
  );

  // 7. 多会话共读助手
  const {
    sessions,
    activeSessionId,
    messages,
    inputValue,
    setInputValue,
    isStreaming,
    runningTools,
    selectSession,
    startNewSession,
    removeSession,
    sendMessage,
    reloadSessions,
  } = useAdkAssistant({
    paperId: fileId,
    provider: llmSettings.provider,
    model: activeModelId,
    thinkingLevel: llmSettings.thinkingLevel,
    onUiAction: handleAgentUiAction,
  });

  // 8. 实时语音共读
  const {
    status: liveStatus,
    errorMessage: liveError,
    isMuted: liveMuted,
    toggleMute: toggleLiveMute,
    autoSyncPageVision,
    setAutoSyncPageVision,
    captions: liveCaptions,
    activeLiveTool,
    lastSyncedVisionPage,
    startLiveSession,
    stopLiveSession,
    sendCurrentPageSnapshot,
  } = useLiveCompanion({
    paperId: fileId,
    activeSessionId,
    voice: llmSettings.liveVoice,
    pageNumber,
    capturePageSnapshot: captureCurrentPageCompactJpeg,
    onSessionBound: sid => {
      reloadSessions(sid);
    },
    onTurnPersisted: sid => {
      reloadSessions(sid);
    },
    onUiAction: handleAgentUiAction,
  });

  const activateExplainTab = useCallback(() => {
    setActiveCompanionTab('explain');
    setIsCompanionOpen(true);
  }, [setIsCompanionOpen]);

  // 9. 划词选区（弹性适配中文书、外文书与论文）
  const {
    floatingToolbar,
    setFloatingToolbar,
    handleMarkdownSelection,
    handlePdfSelection,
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
  } = useTextSelection({
    clips,
    pageNumber,
    isCompanionOpen,
    activeCompanionTab,
    onActivateExplainTab: activateExplainTab,
    autoAppendCompanionPage,
    onExplainSelectedQuote: ({ selectedText, selectedPage, contextPages: nextPages }) => {
      sendMessage({
        question: '请结合上下文解析这段话的核心含义、作用与延伸背景。',
        contextPages: nextPages,
        selectedText,
        selectedPage,
      });
    },
  });

  const handleSendCompanionQuestion = useCallback(
    async (overrideQuestion?: string, attachPageImage = false) => {
      let pageImageBase64: string | undefined;
      if (attachPageImage) {
        try {
          pageImageBase64 = await captureCurrentPageCompactJpeg();
        } catch (err) {
          console.warn('获取当前页画面失败', err);
        }
      }
      await sendMessage({
        question: overrideQuestion,
        contextPages,
        selectedText: explainTargetText || undefined,
        selectedPage: explainTargetText ? explainTargetPage : undefined,
        pageImageBase64,
      });
    },
    [captureCurrentPageCompactJpeg, sendMessage, contextPages, explainTargetText, explainTargetPage]
  );

  const handleAddClip = async () => {
    if (!floatingToolbar || !floatingToolbar.text) return;
    const textToClip = floatingToolbar.text;

    if (floatingToolbar.isClipped && floatingToolbar.clipId) {
      await handleDeleteClip(floatingToolbar.clipId);
      setFloatingToolbar(null);
      window.getSelection()?.removeAllRanges();
      showToast('已移除书摘');
      return;
    }

    const selection = window.getSelection();
    let startRect = {
      top: floatingToolbar.top,
      left: floatingToolbar.left - 60,
      width: 120,
      height: 30,
    };
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      const r = selection.getRangeAt(0).getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        startRect = { top: r.top, left: r.left, width: r.width, height: r.height };
      }
    }

    setFloatingToolbar(null);
    window.getSelection()?.removeAllRanges();
    await addClip(textToClip, pageNumber, startRect);
  };

  const handleClippedSpanClick = useCallback(
    (e: React.MouseEvent, clip: ClipItem) => {
      e.stopPropagation();
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const placement: 'top' | 'bottom' = rect.top < 65 ? 'bottom' : 'top';
      const top = placement === 'bottom' ? rect.bottom + 8 : rect.top - 8;
      const toolbarHalfWidth = 110;
      const screenW = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const rawLeft = rect.left + rect.width / 2;
      const left = Math.max(
        toolbarHalfWidth + 12,
        Math.min(screenW - toolbarHalfWidth - 12, rawLeft)
      );

      setFloatingToolbar({
        visible: true,
        top,
        left,
        text: clip.text,
        placement,
        isClipped: true,
        clipId: clip.id,
      });
    },
    [setFloatingToolbar]
  );

  const downloadMarkdown = () => {
    if (Object.keys(translationCache).length === 0) return;
    exportTranslationsAsMarkdown({
      filename: dbRecord?.title || file?.name || 'book.pdf',
      translationCache,
    });
    showToast('已导出译文 (.md)', 'success');
  };

  const handlePreTranslateBatch = useCallback(
    (count?: number) => {
      const targetCount = count && count > 0 ? count : preloadCount > 0 ? preloadCount : 2;
      showToast(`已开始连续预译 ${targetCount} 页`, 'info');
      preTranslateBatchNow(targetCount)
        .then(done => {
          if (done > 0) {
            showToast(`已预译完成 ${done} 页`, 'success');
          } else {
            showToast('后续页面均已有译文', 'info');
          }
        })
        .catch(err => showToast(err instanceof Error ? err.message : '预译失败', 'error'));
    },
    [preloadCount, preTranslateBatchNow, showToast]
  );

  const handleCancelPreload = useCallback(() => {
    cancelPreload();
    showToast('已停止后续预译', 'info');
  }, [cancelPreload, showToast]);

  const cachedPagesCount = Object.keys(translationCache).length;
  const isLookaheadCached =
    autoTranslate &&
    isLookaheadWindowCached(pageNumber, numPages, preloadCount, translationCache);

  return (
    <div className={styles.readerShell}>
      <ReaderHeader
        title={dbRecord?.title || file?.name}
        toc={dbRecord?.toc}
        isEditingTitle={isEditingTitle}
        editTitleValue={editTitleValue}
        onStartEditTitle={() => {
          setEditTitleValue(dbRecord?.title || file?.name || '');
          setIsEditingTitle(true);
        }}
        onTitleChange={setEditTitleValue}
        onSaveTitle={handleSaveTitle}
        onCancelEditTitle={() => setIsEditingTitle(false)}
        onBackHome={() => router.push('/')}
        pageNumber={pageNumber}
        numPages={numPages}
        onChangePage={changePage}
        onSeekPage={goToPage}
        layoutMode={layoutMode}
        onChangeLayoutMode={setLayoutMode}
        viewMode={viewMode}
        hasOcrCache={Boolean(ocrCache[pageNumber])}
        onSetViewMode={setViewMode}
        llmSettings={llmSettings}
        activeModelId={activeModelId}
        activeModelShortLabel={activeModelShortLabel}
        modelCatalogs={modelCatalogs}
        catalogLoading={catalogLoading}
        onRefreshCatalog={(p, force) => {
          loadCatalogForProvider(p, force).catch(err =>
            showToast(err instanceof Error ? err.message : '拉取列表失败', 'error')
          );
        }}
        onQuickSaveLlm={patch => {
          saveLlmSettings(patch).catch(err =>
            showToast(err instanceof Error ? err.message : '切换失败', 'error')
          );
        }}
        onOpenSettings={openSettings}
        isTranslating={isTranslating}
        hasCachedTranslation={Boolean(translationCache[pageNumber])}
        cachedPagesCount={cachedPagesCount}
        autoTranslate={autoTranslate}
        onToggleAutoTranslate={() => setAutoTranslate(prev => !prev)}
        preloadCount={preloadCount}
        onChangePreloadCount={setPreloadCount}
        isPreTranslating={isPreTranslating}
        preloadProgress={preloadProgress}
        isLookaheadCached={isLookaheadCached}
        onTranslateCurrentPage={() => translateCurrentPage(true)}
        onPreTranslateBatch={handlePreTranslateBatch}
        onCancelPreload={handleCancelPreload}
        fontSize={fontSize}
        onChangeFontSize={setFontSize}
        readerFont={readerFont}
        onChangeReaderFont={setReaderFont}
        fullWidthReading={fullWidthReading}
        onToggleFullWidthReading={() => setFullWidthReading(w => !w)}
        zoomScale={zoomScale}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onResetZoom={resetZoom}
        isOcrLoading={isOcrLoading}
        onRunOcrAndTranslate={() => runOcrOnCurrentPage(true)}
        onRunOcrOnly={() => runOcrOnCurrentPage(false)}
        onDownloadMarkdown={downloadMarkdown}
        hasAnyTranslationCache={cachedPagesCount > 0}
        theme={theme}
        onToggleTheme={toggleTheme}
        dimPdfInDark={dimPdfInDark}
        onToggleDimPdfInDark={() => setDimPdfInDark(!dimPdfInDark)}
        isCompanionOpen={isCompanionOpen}
        onToggleCompanion={toggleCompanionDrawer}
        clipsCount={clips.length}
        toggleBtnRef={toggleBtnRef}
      />

      {resumePrompt && (
        <div className={styles.resumeBanner}>
          <div className={styles.resumeBannerText}>
            <BookOpen size={14} className={styles.resumeBannerIcon} />
            <span>
              上次读到第 <strong>{resumePrompt.page}</strong> 页
            </span>
          </div>
          <div className={styles.resumeBannerActions}>
            <button
              type="button"
              className={styles.resumeJumpBtn}
              onClick={() => {
                goToPage(resumePrompt.page);
                setResumePrompt(null);
              }}
            >
              <span>继续阅读</span>
              <ArrowRight size={12} />
            </button>
            <button
              type="button"
              className={styles.resumeDismissBtn}
              onClick={() => setResumePrompt(null)}
              aria-label="忽略续读提示"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      <ReaderOverlays
        isLoadingFile={isLoadingPdf || !file}
        flightPayload={flightPayload}
        onAbsorb={handleAbsorb}
        onFlightComplete={handleFlightComplete}
        isImmersive={isImmersive}
        pageNumber={pageNumber}
        numPages={numPages}
      />

      <FloatingToolbar
        toolbar={floatingToolbar}
        onAddOrRemoveClip={handleAddClip}
        onOpenExplain={handleOpenExplain}
        onCopy={() => {
          if (floatingToolbar?.text && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(floatingToolbar.text).catch(e => console.error(e));
          }
        }}
      />

      <div className={styles.readerWorkspace}>
        <div className={styles.panesSplitArea} ref={containerRef}>
          <PdfPane
            file={file}
            leftPaneRef={leftPaneRef}
            pdfWrapperRef={pdfWrapperRef}
            leftPaneWidth={leftPaneWidth}
            layoutMode={layoutMode}
            pdfRenderWidth={pdfRenderWidth}
            zoomScale={zoomScale}
            onSetZoomScale={setZoomScale}
            onZoomIn={zoomIn}
            onZoomOut={zoomOut}
            onResetZoom={resetZoom}
            dimPdfInDark={dimPdfInDark}
            pageNumber={pageNumber}
            numPages={numPages}
            onChangePage={changePage}
            exactHighlightSpans={exactHighlightSpans}
            onDocumentLoadSuccess={onDocumentLoadSuccess}
            onPdfSelection={handlePdfSelection}
            sourceBlocks={sourceBlocks}
            hoveredBlockId={hoveredBlockId}
            onHoverBlock={setHoveredBlockId}
            pdfOriginalView={pdfOriginalView}
            clips={clips}
            pdfTextItems={pdfTextItems}
            onClippedSpanClick={handleClippedSpanClick}
          />

          <div
            className={`${styles.resizer} ${layoutMode !== 'split' ? styles.hiddenPane : ''}`}
            onMouseDown={() => setIsResizing(true)}
            onDoubleClick={() => setLeftPaneWidth(50)}
            title="拖拽调整比例，双击恢复对半"
          />

          <MarkdownPane
            leftPaneWidth={leftPaneWidth}
            layoutMode={layoutMode}
            viewMode={viewMode}
            isTranslating={isTranslating}
            isOcrLoading={isOcrLoading}
            isNoTextPage={isNoTextPage}
            displayedText={displayedText}
            fullTextThinking={isThinking}
            error={error}
            ocrText={ocrCache[pageNumber]}
            translationCache={translationCache}
            pageNumber={pageNumber}
            numPages={numPages}
            onChangePage={changePage}
            fontSize={fontSize}
            readerFont={readerFont}
            fullWidthReading={fullWidthReading}
            autoTranslate={autoTranslate}
            preloadCount={preloadCount}
            isPreTranslating={isPreTranslating}
            onPreTranslateBatch={handlePreTranslateBatch}
            clips={clips}
            onTranslateCurrentPage={() => translateCurrentPage(true)}
            onEnableAutoTranslateAndRun={() => {
              setAutoTranslate(true);
              translateCurrentPage(true);
            }}
            onRunOcrAndTranslate={() => runOcrOnCurrentPage(true)}
            onRunOcrOnly={() => runOcrOnCurrentPage(false)}
            onExecuteTranslateText={executeTranslateText}
            onOpenSettings={() => openSettings()}
            onMarkdownSelection={handleMarkdownSelection}
            onClippedSpanClick={handleClippedSpanClick}
          />
        </div>

        <CompanionDrawer
          isOpen={isCompanionOpen}
          activeTab={activeCompanionTab}
          onChangeTab={setActiveCompanionTab}
          onClose={() => setIsCompanionOpen(false)}
          docCategory={dbRecord?.docCategory}
          pageNumber={pageNumber}
          numPages={numPages}
          contextPages={contextPages}
          onSetContextPages={setContextPages}
          onToggleContextPage={toggleContextPage}
          onRemoveContextPage={removeContextPage}
          onResetContextToCurrentPage={resetContextToCurrentPage}
          onIncludeCurrentPageInContext={includeCurrentPageInContext}
          pageTurnBanner={pageTurnBanner}
          onDismissPageTurnBanner={dismissPageTurnBanner}
          autoAppendCompanionPage={autoAppendCompanionPage}
          onChangeAutoAppendCompanionPage={setAutoAppendCompanionPage}
          translationCache={translationCache}
          explainTargetText={explainTargetText}
          explainTargetPage={explainTargetPage}
          onClearExplainSelection={clearExplainSelection}
          sessions={sessions}
          activeSessionId={activeSessionId}
          messages={messages}
          inputValue={inputValue}
          isStreaming={isStreaming}
          runningTools={runningTools}
          onInputChange={setInputValue}
          onSelectSession={selectSession}
          onNewSession={() => {
            startNewSession().catch(err => showToast(String(err), 'error'));
          }}
          onDeleteSession={sid => {
            removeSession(sid).catch(err => showToast(String(err), 'error'));
          }}
          onSendQuestion={handleSendCompanionQuestion}
          liveStatus={liveStatus}
          liveError={liveError}
          liveMuted={liveMuted}
          onToggleLiveMute={toggleLiveMute}
          autoSyncPageVision={autoSyncPageVision}
          onChangeAutoSyncVision={setAutoSyncPageVision}
          liveCaptions={liveCaptions}
          activeLiveTool={activeLiveTool}
          lastSyncedVisionPage={lastSyncedVisionPage}
          onStartLive={startLiveSession}
          onStopLive={stopLiveSession}
          onSendLivePageSnapshot={sendCurrentPageSnapshot}
          clips={clips}
          onJumpToPage={(page, text) => {
            goToPage(page);
            if (text) highlightTextInPdf(text, page);
          }}
          onUpdateClipNote={updateClipNote}
          onCopyClip={handleCopyClip}
          onDeleteClip={handleDeleteClip}
          onCopyAllClips={handleCopyAllClips}
          onExportClipsMarkdown={handleExportClipsMarkdown}
        />
      </div>

      <MobileReaderBar
        pageNumber={pageNumber}
        numPages={numPages}
        onChangePage={changePage}
        onSeekPage={goToPage}
        layoutMode={layoutMode}
        onChangeLayoutMode={setLayoutMode}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        initialProvider={settingsProviderTab}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
}
