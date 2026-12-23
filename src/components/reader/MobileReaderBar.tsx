"use client";

import React, { useState } from 'react';
import styles from '@/app/page.module.css';
import { ReaderLayoutMode } from '@/lib/db';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface MobileReaderBarProps {
  pageNumber: number;
  numPages: number;
  onChangePage: (offset: number) => void;
  onSeekPage: (page: number) => void;
  layoutMode: ReaderLayoutMode;
  onChangeLayoutMode: (mode: ReaderLayoutMode) => void;
}

/** 移动端（<= 768px）底部阅读控制栏：大热区翻页、页码跳转与视图切换 */
export function MobileReaderBar({
  pageNumber,
  numPages,
  onChangePage,
  onSeekPage,
  layoutMode,
  onChangeLayoutMode,
}: MobileReaderBarProps) {
  const [isJumping, setIsJumping] = useState(false);
  const [jumpVal, setJumpVal] = useState('');

  const commitJump = () => {
    const parsed = parseInt(jumpVal.trim(), 10);
    if (!Number.isNaN(parsed) && parsed >= 1) {
      onSeekPage(Math.min(parsed, numPages || parsed));
    }
    setIsJumping(false);
  };

  return (
    <nav className={styles.mobileBottomBar} aria-label="移动端阅读导航" data-interactive-protected="true">
      <div className={styles.mobilePageStepper}>
        <button
          type="button"
          className={styles.mobileNavBtn}
          onClick={() => onChangePage(-1)}
          disabled={pageNumber <= 1}
          aria-label="上一页"
        >
          <ChevronLeft size={18} />
        </button>

        {isJumping ? (
          <input
            name="mobileJumpPage"
            aria-label="输入跳转页码"
            type="text"
            inputMode="numeric"
            value={jumpVal}
            onChange={e => setJumpVal(e.target.value)}
            onBlur={commitJump}
            onKeyDown={e => {
              if (e.key === 'Enter') commitJump();
              if (e.key === 'Escape') setIsJumping(false);
            }}
            className={styles.mobileJumpInput}
            autoFocus
          />
        ) : (
          <button
            type="button"
            className={styles.mobilePageDisplay}
            onClick={() => {
              setJumpVal(String(pageNumber));
              setIsJumping(true);
            }}
            aria-label="跳转页码"
          >
            <strong>{pageNumber}</strong>
            <span className={styles.pageJumpSlash}>/</span>
            <span>{numPages || '–'}</span>
          </button>
        )}

        <button
          type="button"
          className={styles.mobileNavBtn}
          onClick={() => onChangePage(1)}
          disabled={numPages > 0 && pageNumber >= numPages}
          aria-label="下一页"
        >
          <ChevronRight size={18} />
        </button>
      </div>

      <div className={styles.mobileViewSwitch} role="tablist" aria-label="阅读视图">
        <button
          type="button"
          role="tab"
          aria-selected={layoutMode === 'source'}
          className={`${styles.mobileViewBtn} ${
            layoutMode === 'source' ? styles.mobileViewBtnActive : ''
          }`}
          onClick={() => onChangeLayoutMode('source')}
        >
          原文
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={layoutMode === 'split'}
          className={`${styles.mobileViewBtn} ${
            layoutMode === 'split' ? styles.mobileViewBtnActive : ''
          }`}
          onClick={() => onChangeLayoutMode('split')}
        >
          对照
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={layoutMode === 'translation'}
          className={`${styles.mobileViewBtn} ${
            layoutMode === 'translation' ? styles.mobileViewBtnActive : ''
          }`}
          onClick={() => onChangeLayoutMode('translation')}
        >
          译文
        </button>
      </div>
    </nav>
  );
}
