"use client";

import { useState, useRef, useEffect, useCallback, startTransition } from 'react';
import { ClipItem, activeClips, updateCachedPaper } from '@/lib/db';
import {
  createPaperClip,
  deletePaperClipRemote,
  patchPaperClip,
} from '@/lib/apiClient';
import { exportClipsAsMarkdown, formatClipsForClipboard } from '@/services/exportService';
import { isValidClippedText } from './useTextSelection';
import styles from '@/app/page.module.css';
import { FlightPayload } from '@/components/reader/ClipFlightCanvas';

export interface UseClipsManagerOptions {
  fileId: string | null;
  initialClips?: ClipItem[];
  filename?: string;
  onClipsChange?: (allClips: ClipItem[]) => void;
}

function sameClipsSignature(a: ClipItem[], b: ClipItem[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, i) => item.id === b[i]?.id && item.note === b[i]?.note && item.text === b[i]?.text)
  );
}

export function useClipsManager(options: UseClipsManagerOptions) {
  const { fileId, initialClips, filename = 'paper.pdf', onClipsChange } = options;

  const [clips, setClips] = useState<ClipItem[]>(() =>
    activeClips(initialClips).filter(c => isValidClippedText(c.text))
  );

  const [prevInitialClips, setPrevInitialClips] = useState(initialClips);
  if (initialClips !== prevInitialClips) {
    setPrevInitialClips(initialClips);
    const valid = activeClips(initialClips).filter(c => isValidClippedText(c.text));
    if (!sameClipsSignature(clips, valid)) setClips(valid);
  }

  const [isClipsDrawerOpen, setIsClipsDrawerOpen] = useState<boolean>(false);
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const absorbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [flightPayload, setFlightPayload] = useState<FlightPayload | null>(null);

  useEffect(() => {
    return () => {
      if (absorbTimerRef.current) clearTimeout(absorbTimerRef.current);
    };
  }, []);

  const handleAbsorb = useCallback(() => {
    const btn = toggleBtnRef.current;
    if (!btn) return;
    btn.classList.remove(styles.toggleBtnAbsorbPulse);
    void btn.offsetWidth;
    btn.classList.add(styles.toggleBtnAbsorbPulse);
    if (absorbTimerRef.current) clearTimeout(absorbTimerRef.current);
    absorbTimerRef.current = setTimeout(() => {
      btn.classList.remove(styles.toggleBtnAbsorbPulse);
    }, 550);
  }, []);

  const handleFlightComplete = useCallback(() => {
    setFlightPayload(null);
  }, []);

  const commitClipsList = useCallback(
    async (nextClips: ClipItem[]) => {
      const visible = activeClips(nextClips).filter(c => isValidClippedText(c.text));
      if (fileId) {
        await updateCachedPaper(fileId, cur => ({
          ...cur,
          clips: visible,
          clipCount: visible.length,
        })).catch(console.error);
      }
      startTransition(() => {
        setClips(visible);
        onClipsChange?.(visible);
      });
    },
    [fileId, onClipsChange]
  );

  const addClip = async (
    textToClip: string,
    pageNumber: number,
    startBoundingRect?: { top: number; left: number; width?: number; height?: number },
    note = ''
  ): Promise<ClipItem | undefined> => {
    if (!isValidClippedText(textToClip) || !fileId) return;

    const startRect = startBoundingRect || {
      top: window.innerHeight / 2,
      left: window.innerWidth / 2,
      width: 140,
      height: 32,
    };

    const startX = startRect.left + (startRect.width || 120) / 2;
    const startY = startRect.top + (startRect.height || 32) / 2;

    let targetX: number;
    let targetY: number;
    const btnRect = toggleBtnRef.current?.getBoundingClientRect();
    if (isClipsDrawerOpen) {
      targetX = window.innerWidth - 168;
      targetY = 86;
    } else if (btnRect) {
      targetX = btnRect.left + btnRect.width / 2;
      targetY = btnRect.top + btnRect.height / 2;
    } else {
      targetX = window.innerWidth - 24;
      targetY = 24;
    }

    setFlightPayload({ startX, startY, targetX, targetY, text: textToClip });

    const now = Date.now();
    const optimistic: ClipItem = {
      id: crypto.randomUUID(),
      pageNumber,
      text: textToClip,
      sourceText: `第 ${pageNumber} 页书摘`,
      note,
      createdAt: now,
      updatedAt: now,
    };

    const nextList = [optimistic, ...clips.filter(c => c.id !== optimistic.id)];
    await commitClipsList(nextList);

    try {
      const saved = await createPaperClip(fileId, {
        id: optimistic.id,
        pageNumber,
        text: textToClip,
        sourceText: optimistic.sourceText,
        note,
      });
      await commitClipsList([saved, ...clips.filter(c => c.id !== saved.id)]);
      return saved;
    } catch (err) {
      console.error('保存云端书摘失败', err);
      return optimistic;
    }
  };

  const updateClipNote = async (clipId: string, note: string) => {
    if (!fileId) return;
    const nextList = clips.map(c =>
      c.id === clipId ? { ...c, note, updatedAt: Date.now() } : c
    );
    await commitClipsList(nextList);
    try {
      await patchPaperClip(fileId, clipId, { note });
    } catch (err) {
      console.error('同步书摘批注失败', err);
    }
  };

  const mergeExternalClip = useCallback(
    async (clip: ClipItem) => {
      const nextList = [clip, ...clips.filter(c => c.id !== clip.id)];
      await commitClipsList(nextList);
      handleAbsorb();
    },
    [clips, commitClipsList, handleAbsorb]
  );

  const deleteClip = async (clipId: string) => {
    if (!fileId) return;
    const nextList = clips.filter(c => c.id !== clipId);
    await commitClipsList(nextList);
    try {
      await deletePaperClipRemote(fileId, clipId);
    } catch (err) {
      console.error('删除云端书摘失败', err);
    }
  };

  const copyClip = (text: string) => {
    navigator.clipboard?.writeText(text).catch(err => console.error('Copy failed', err));
  };

  const copyAllClips = () => {
    if (clips.length === 0) return;
    navigator.clipboard?.writeText(formatClipsForClipboard(clips)).catch(err => console.error('Copy failed', err));
  };

  const exportClips = () => {
    if (clips.length === 0) return;
    exportClipsAsMarkdown({ filename, clips });
  };

  const toggleClipsDrawer = () => setIsClipsDrawerOpen(prev => !prev);

  return {
    clips,
    isClipsDrawerOpen,
    setIsClipsDrawerOpen,
    toggleClipsDrawer,
    toggleBtnRef,
    flightPayload,
    handleAbsorb,
    handleFlightComplete,
    addClip,
    updateClipNote,
    mergeExternalClip,
    deleteClip,
    copyClip,
    copyAllClips,
    exportClips,
  };
}
