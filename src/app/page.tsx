"use client";

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useAppContext } from '@/context/AppContext';
import { useToast } from '@/components/Toast';
import {
  CachedPaperRecord,
  deleteCachedPaper,
  getAllCachedPapers,
  ReadingStatus,
  saveCachedPaper,
  saveCachedPdf,
} from '@/lib/db';
import {
  deletePaperRemote,
  fetchPapers,
  importPaperByUrlOrArxiv,
  mergeDtoIntoCachedPaper,
  PaperDto,
  patchPaperMeta,
  uploadPaperPdf,
} from '@/lib/apiClient';
import { ProgressRing } from '@/components/ProgressRing';
import { SettingsModal } from '@/components/SettingsModal';
import styles from './page.module.css';
import {
  Sun,
  Moon,
  Sparkles,
  Upload,
  Pencil,
  Trash2,
  Check,
  X,
  BookOpen,
  Search,
  Link2,
  Plus,
  RefreshCw,
  Tag,
} from 'lucide-react';

const STATUS_TABS: { value: ReadingStatus | 'all'; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'unread', label: '待读' },
  { value: 'reading', label: '在读' },
  { value: 'archived', label: '已归档' },
];

const STATUS_LABELS: Record<ReadingStatus, string> = {
  unread: '待读',
  reading: '在读',
  archived: '已归档',
};

function formatTime(timestamp?: number): string {
  if (!timestamp) return '刚刚';
  const now = Date.now();
  const diff = now - timestamp;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / (60 * 1000))} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / (60 * 60 * 1000))} 小时前`;
  const date = new Date(timestamp);
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

function renderBreakableTitle(title: string): React.ReactNode {
  const parts = title.split(/([_-])/);
  if (parts.length <= 1) return title;
  const nodes: React.ReactNode[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const word = parts[i];
    const sep = parts[i + 1] || '';
    nodes.push(
      <React.Fragment key={i}>
        {word}
        {sep}
        {sep ? <wbr /> : null}
      </React.Fragment>
    );
  }
  return nodes;
}

export default function Home() {
  const router = useRouter();
  const { activeModelShortLabel, profileError, theme, toggleTheme } = useAppContext();
  const { showToast } = useToast();

  const [papers, setPapers] = useState<PaperDto[]>([]);
  const [isLoadingLibrary, setIsLoadingLibrary] = useState<boolean>(true);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [urlInput, setUrlInput] = useState<string>('');
  const [isImportingUrl, setIsImportingUrl] = useState<boolean>(false);

  const [statusFilter, setStatusFilter] = useState<ReadingStatus | 'all'>('all');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedQuery, setDebouncedQuery] = useState<string>('');

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editingCardName, setEditingCardName] = useState<string>('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [addingTagPaperId, setAddingTagPaperId] = useState<string | null>(null);
  const [newTagDraft, setNewTagDraft] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 260);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const loadLibrary = useCallback(async () => {
    try {
      const remoteList = await fetchPapers({
        status: statusFilter,
        tag: selectedTag || undefined,
        q: debouncedQuery || undefined,
      });
      setPapers(remoteList);

      const cachedList = await getAllCachedPapers();
      const cacheMap = new Map<string, CachedPaperRecord>(cachedList.map(c => [c.id, c]));
      await Promise.all(
        remoteList.map(dto =>
          saveCachedPaper(mergeDtoIntoCachedPaper(dto, cacheMap.get(dto.id)))
        )
      );
    } catch (err) {
      console.error('Failed to load shelf', err);
      const fallback = await getAllCachedPapers().catch(() => []);
      if (fallback.length > 0) setPapers(fallback);
    } finally {
      setIsLoadingLibrary(false);
    }
  }, [statusFilter, selectedTag, debouncedQuery]);

  useEffect(() => {
    let active = true;
    (async () => {
      if (!active) return;
      await loadLibrary();
    })();
    return () => {
      active = false;
    };
  }, [loadLibrary]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') loadLibrary();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadLibrary]);

  const allTags = useMemo(() => {
    const s = new Set<string>();
    for (const p of papers) {
      for (const t of p.tags || []) s.add(t);
    }
    if (selectedTag) s.add(selectedTag);
    return Array.from(s).sort();
  }, [papers, selectedTag]);

  const openReader = (id: string) => router.push(`/translate/?id=${encodeURIComponent(id)}`);

  const handleFileUpload = async (file: File) => {
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      showToast('请选择 PDF 文件', 'warning');
      return;
    }

    setIsUploading(true);
    try {
      const [arrayBuffer, dto] = await Promise.all([
        file.arrayBuffer(),
        uploadPaperPdf(file, selectedTag ? [selectedTag] : []),
      ]);
      await saveCachedPaper(mergeDtoIntoCachedPaper(dto));
      await saveCachedPdf(dto.id, arrayBuffer, dto.fingerprint);
      openReader(dto.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入失败', 'error');
    } finally {
      setIsUploading(false);
    }
  };

  const handleUrlImport = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const raw = urlInput.trim();
    if (!raw || isImportingUrl) return;

    setIsImportingUrl(true);
    try {
      const dto = await importPaperByUrlOrArxiv(raw, selectedTag ? [selectedTag] : []);
      await saveCachedPaper(mergeDtoIntoCachedPaper(dto));
      setUrlInput('');
      openReader(dto.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '链接导入失败', 'error');
    } finally {
      setIsImportingUrl(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.currentTarget === e.target) setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFileUpload(e.target.files[0]);
      e.target.value = '';
    }
  };

  const openPaperCard = (id: string) => {
    if (editingCardId === id || confirmDeleteId === id || addingTagPaperId === id) return;
    openReader(id);
  };

  const confirmDeletePaper = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await deletePaperRemote(id);
      await deleteCachedPaper(id);
      setConfirmDeleteId(null);
      setPapers(prev => prev.filter(p => p.id !== id));
      showToast('已从书架移除');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败', 'error');
    }
  };

  const startEditingCard = (e: React.MouseEvent, item: PaperDto) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
    setEditingCardId(item.id);
    setEditingCardName(item.title || item.filename.replace(/\.pdf$/i, ''));
  };

  const saveCardName = async (e: React.MouseEvent | React.KeyboardEvent, id: string) => {
    e.stopPropagation();
    if (!editingCardName.trim()) {
      setEditingCardId(null);
      return;
    }
    try {
      const updated = await patchPaperMeta(id, { title: editingCardName.trim() });
      setPapers(prev => prev.map(p => (p.id === id ? updated : p)));
      setEditingCardId(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  };

  const handleChangeStatus = async (
    e: React.ChangeEvent<HTMLSelectElement>,
    item: PaperDto
  ) => {
    e.stopPropagation();
    const nextStatus = e.target.value as ReadingStatus;
    try {
      const updated = await patchPaperMeta(item.id, { readingStatus: nextStatus });
      setPapers(prev =>
        statusFilter !== 'all' && statusFilter !== nextStatus
          ? prev.filter(p => p.id !== item.id)
          : prev.map(p => (p.id === item.id ? updated : p))
      );
      showToast(`已设为「${STATUS_LABELS[nextStatus]}」`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新状态失败', 'error');
    }
  };

  const handleAddTagToPaper = async (paper: PaperDto) => {
    const tag = newTagDraft.trim();
    setAddingTagPaperId(null);
    setNewTagDraft('');
    if (!tag || paper.tags.includes(tag)) return;
    try {
      const updated = await patchPaperMeta(paper.id, { tags: [...paper.tags, tag] });
      setPapers(prev => prev.map(p => (p.id === paper.id ? updated : p)));
    } catch (err) {
      showToast(err instanceof Error ? err.message : '添加标签失败', 'error');
    }
  };

  const handleRemoveTagFromPaper = async (
    e: React.MouseEvent,
    paper: PaperDto,
    tagToRemove: string
  ) => {
    e.stopPropagation();
    try {
      const updated = await patchPaperMeta(paper.id, {
        tags: paper.tags.filter(t => t !== tagToRemove),
      });
      setPapers(prev => prev.map(p => (p.id === paper.id ? updated : p)));
    } catch (err) {
      showToast(err instanceof Error ? err.message : '移除标签失败', 'error');
    }
  };

  const isFiltering = statusFilter !== 'all' || Boolean(selectedTag) || Boolean(debouncedQuery);
  const showEmptyWelcome = !isLoadingLibrary && papers.length === 0 && !isFiltering;

  return (
    <div
      className={styles.homeContainer}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        name="pdfUpload"
        aria-label="上传 PDF 文件"
        type="file"
        accept="application/pdf,.pdf"
        onChange={handleFileInput}
        style={{ display: 'none' }}
      />

      {isDragging && (
        <div className={styles.globalDropOverlay}>
          <div className={styles.globalDropCard}>
            <Upload size={26} />
            <span>松开鼠标导入书架</span>
          </div>
        </div>
      )}

      {/* 极简书架顶栏 */}
      <header className={styles.homeHeader}>
        <div className={styles.brand}>
          <span className={styles.brandMark}>阅译</span>
        </div>

        <div className={styles.controls}>
          {profileError && <span className={styles.statusInlineError}>{profileError}</span>}

          <button
            type="button"
            className={styles.headerBtn}
            onClick={() => setIsSettingsOpen(true)}
            title="模型与阅读设置"
          >
            <Sparkles size={13} style={{ color: 'var(--primary)' }} />
            <span>{activeModelShortLabel}</span>
          </button>

          <button
            type="button"
            className={styles.headerIconSquareBtn}
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? '切换浅色模式' : '切换夜间模式'}
            title={theme === 'dark' ? '切换浅色模式' : '切换夜间模式'}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      <main className={styles.homeMain}>
        <form className={styles.arxivImportBar} onSubmit={handleUrlImport}>
          <div className={styles.arxivInputWrap}>
            <Link2 size={14} className={styles.inputPrefixIcon} />
            <input
              name="importUrl"
              aria-label="粘贴 PDF 链接或 ArXiv 编号"
              type="text"
              value={urlInput}
              onChange={e => setUrlInput(e.target.value)}
              placeholder="粘贴 PDF 链接或 ArXiv 编号..."
              className={styles.arxivInput}
              disabled={isImportingUrl}
            />
          </div>
          <button
            type="submit"
            className={styles.btnSecondary}
            disabled={!urlInput.trim() || isImportingUrl}
          >
            <span>{isImportingUrl ? '导入中...' : '链接导入'}</span>
          </button>
          {!showEmptyWelcome && (
            <button
              type="button"
              className={styles.btn}
              disabled={isUploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} />
              <span>{isUploading ? '导入中...' : '导入 PDF'}</span>
            </button>
          )}
        </form>

        {showEmptyWelcome ? (
          <div
            className={`${styles.uploadHero} ${isDragging ? styles.uploadHeroActive : ''}`}
            onClick={() => fileInputRef.current?.click()}
          >
            <div className={styles.uploadHeroIcon}>
              <BookOpen size={26} />
            </div>
            <h2 className={styles.uploadHeroTitle}>导入书籍或文献</h2>
            <p className={styles.uploadHeroDesc}>拖入 PDF 文件即可跨设备随时续读</p>
            <button
              type="button"
              className={styles.btn}
              onClick={e => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
            >
              <Upload size={14} />
              <span>选择 PDF 文件</span>
            </button>
          </div>
        ) : (
          <>
            <div className={styles.libraryControlsBar}>
              <div className={styles.statusFilterTabs} role="tablist" aria-label="阅读状态筛选">
                {STATUS_TABS.map(tab => (
                  <button
                    key={tab.value}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === tab.value}
                    className={`${styles.statusFilterTab} ${
                      statusFilter === tab.value ? styles.statusFilterTabActive : ''
                    }`}
                    onClick={() => setStatusFilter(tab.value)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className={styles.libraryRightFilters}>
                <div className={styles.librarySearchWrap}>
                  <Search size={13} className={styles.inputPrefixIcon} />
                  <input
                    name="shelfSearch"
                    aria-label="搜索书架与正文"
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="搜索书名、作者或正文..."
                    className={styles.librarySearchInput}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className={styles.clearInputBtn}
                      onClick={() => setSearchQuery('')}
                      aria-label="清空搜索"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  className={styles.headerIconSquareBtn}
                  onClick={loadLibrary}
                  aria-label="刷新书架"
                  title="刷新书架"
                  disabled={isLoadingLibrary}
                >
                  <RefreshCw size={14} className={isLoadingLibrary ? styles.spinAnim : ''} />
                </button>
              </div>
            </div>

            {allTags.length > 0 && (
              <div className={styles.tagFilterRow}>
                <Tag size={12} style={{ color: 'var(--text-dim)' }} />
                <button
                  type="button"
                  className={`${styles.tagFilterChip} ${
                    !selectedTag ? styles.tagFilterChipActive : ''
                  }`}
                  onClick={() => setSelectedTag('')}
                >
                  全部标签
                </button>
                {allTags.map(tag => (
                  <button
                    key={tag}
                    type="button"
                    className={`${styles.tagFilterChip} ${
                      selectedTag === tag ? styles.tagFilterChipActive : ''
                    }`}
                    onClick={() => setSelectedTag(prev => (prev === tag ? '' : tag))}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}

            {papers.length === 0 ? (
              <div className={styles.emptyFilterState}>
                {isLoadingLibrary ? '正在载入书架...' : '暂无匹配读物'}
              </div>
            ) : (
              <div className={styles.booksGrid}>
                {papers.map(item => {
                  const total = item.totalPages || 0;
                  const currentPage = item.lastReadPage || 1;
                  const translatedCount = item.translatedPageCount || 0;
                  const readPercent =
                    total > 0
                      ? Math.min(
                          100,
                          Math.round((Math.max(currentPage, translatedCount) / total) * 100)
                        )
                      : 0;

                  return (
                    <div
                      key={item.id}
                      className={styles.bookCard}
                      onClick={() => openPaperCard(item.id)}
                    >
                      <div className={styles.bookSpine} aria-hidden="true">
                        <div
                          className={styles.bookSpineFill}
                          style={{ height: `${Math.max(8, readPercent)}%` }}
                        />
                      </div>

                      <div className={styles.bookCardMain}>
                        <div className={styles.bookCardTop}>
                          {editingCardId === item.id ? (
                            <div
                              className={styles.cardRenameBox}
                              onClick={e => e.stopPropagation()}
                            >
                              <input
                                name="renameCard"
                                aria-label="修改名称"
                                type="text"
                                value={editingCardName}
                                onChange={e => setEditingCardName(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter') saveCardName(e, item.id);
                                  if (e.key === 'Escape') setEditingCardId(null);
                                }}
                                autoFocus
                                className={styles.cardRenameInput}
                              />
                              <button
                                type="button"
                                className={styles.iconBtn}
                                onClick={e => saveCardName(e, item.id)}
                                aria-label="保存名称"
                              >
                                <Check size={13} />
                              </button>
                              <button
                                type="button"
                                className={styles.iconBtn}
                                onClick={e => {
                                  e.stopPropagation();
                                  setEditingCardId(null);
                                }}
                                aria-label="取消"
                              >
                                <X size={13} />
                              </button>
                            </div>
                          ) : (
                            <>
                              <h3 className={styles.bookTitle} title={item.title}>
                                {renderBreakableTitle(item.title)}
                              </h3>

                              <div
                                className={`${styles.bookCardActions} ${
                                  confirmDeleteId === item.id ? styles.bookCardActionsVisible : ''
                                }`}
                                onClick={e => e.stopPropagation()}
                              >
                                {confirmDeleteId === item.id ? (
                                  <div className={styles.inlineConfirmGroup}>
                                    <button
                                      type="button"
                                      className={styles.inlineConfirmDanger}
                                      onClick={e => confirmDeletePaper(e, item.id)}
                                    >
                                      删除
                                    </button>
                                    <button
                                      type="button"
                                      className={styles.inlineConfirmCancel}
                                      onClick={() => setConfirmDeleteId(null)}
                                    >
                                      取消
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className={styles.iconBtn}
                                      onClick={e => startEditingCard(e, item)}
                                      aria-label="重命名"
                                      title="重命名"
                                    >
                                      <Pencil size={13} />
                                    </button>
                                    <button
                                      type="button"
                                      className={styles.deleteBtn}
                                      onClick={() => setConfirmDeleteId(item.id)}
                                      aria-label="移除读物"
                                      title="移除"
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  </>
                                )}
                              </div>
                            </>
                          )}
                        </div>

                        {item.authors && item.authors.length > 0 && (
                          <div className={styles.paperAuthorsLine}>
                            {item.authors.slice(0, 4).join(', ')}
                            {item.authors.length > 4 ? ' 等' : ''}
                          </div>
                        )}

                        <div
                          className={styles.paperTagsRow}
                          onClick={e => e.stopPropagation()}
                        >
                          {item.tags.map(tag => (
                            <span key={tag} className={styles.paperTagChip}>
                              <span>{tag}</span>
                              <button
                                type="button"
                                className={styles.paperTagRemove}
                                onClick={e => handleRemoveTagFromPaper(e, item, tag)}
                                aria-label={`移除标签 ${tag}`}
                              >
                                ×
                              </button>
                            </span>
                          ))}

                          {addingTagPaperId === item.id ? (
                            <input
                              name="newTag"
                              aria-label="输入新标签"
                              type="text"
                              value={newTagDraft}
                              onChange={e => setNewTagDraft(e.target.value)}
                              onBlur={() => handleAddTagToPaper(item)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') handleAddTagToPaper(item);
                                if (e.key === 'Escape') {
                                  setAddingTagPaperId(null);
                                  setNewTagDraft('');
                                }
                              }}
                              placeholder="新标签"
                              className={styles.newTagInlineInput}
                              autoFocus
                            />
                          ) : (
                            <button
                              type="button"
                              className={styles.addTagMiniBtn}
                              onClick={() => {
                                setAddingTagPaperId(item.id);
                                setNewTagDraft('');
                              }}
                            >
                              <Plus size={10} />
                              <span>标签</span>
                            </button>
                          )}
                        </div>

                        <div className={styles.bookCardBody}>
                          <ProgressRing percent={readPercent} size={40} strokeWidth={3.2} />
                          <div className={styles.bookStatsCol}>
                            <div className={styles.bookMetaLine} style={{ fontVariantNumeric: 'tabular-nums' }}>
                              <span>
                                第 <strong>{currentPage}</strong>
                                {total > 0 ? ` / ${total}` : ''} 页
                              </span>
                              {translatedCount > 0 && (
                                <>
                                  <span className={styles.metaDot}>·</span>
                                  <span>已译 {translatedCount} 页</span>
                                </>
                              )}
                              {item.clipCount > 0 && (
                                <>
                                  <span className={styles.metaDot}>·</span>
                                  <span>书摘 {item.clipCount}</span>
                                </>
                              )}
                            </div>
                            <div className={styles.bookFooterLine}>
                              <span>{formatTime(item.lastReadTime || item.updatedAt)}</span>
                              <select
                                name={`status-${item.id}`}
                                value={item.readingStatus}
                                onClick={e => e.stopPropagation()}
                                onChange={e => handleChangeStatus(e, item)}
                                className={styles.paperStatusSelect}
                                aria-label="阅读状态"
                              >
                                <option value="unread">待读</option>
                                <option value="reading">在读</option>
                                <option value="archived">已归档</option>
                              </select>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
    </div>
  );
}
