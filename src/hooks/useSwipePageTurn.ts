"use client";

import { useRef, useState, useCallback } from 'react';

export interface UseSwipePageTurnOptions {
  pageNumber: number;
  numPages: number;
  onChangePage: (offset: number) => void;
  /** 返回 true 时跳过左右滑动翻页（如双指缩放中、未贴合边缘的横向滚动等） */
  shouldIgnoreSwipe?: (deltaX: number, target: Element | null, container: HTMLElement | null) => boolean;
}

export interface SwipeFeedbackState {
  /** 正在拖拽或回弹的水平位移 (px) */
  offsetX: number;
  /** 是否处于释放后的平滑过渡动画中 */
  animating: boolean;
  /** 滑动方向提示：1 = 下一页，-1 = 上一页，0 = 无 */
  direction: -1 | 0 | 1;
  /** 是否已经跨过翻页触发阈值 */
  ready: boolean;
}

const DIRECTION_LOCK_PX = 16;
const TRIGGER_DISTANCE_PX = 58;
const FLICK_DISTANCE_PX = 28;
const FLICK_VELOCITY = 0.35; // px/ms
const MAX_VISUAL_OFFSET = 92;

function hasScrollableHorizontalAncestor(
  target: Element | null,
  stopAt: HTMLElement | null,
  deltaX: number
): boolean {
  let node: Element | null = target;
  while (node && node !== stopAt) {
    if (node instanceof HTMLElement) {
      const style = window.getComputedStyle(node);
      const canScrollX =
        (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
        node.scrollWidth > node.clientWidth + 2;
      if (canScrollX) {
        const atLeft = node.scrollLeft <= 2;
        const atRight = node.scrollLeft + node.clientWidth >= node.scrollWidth - 2;
        // 只有在内部横向区域还没滑到边缘时才让给内部滚动
        if ((deltaX > 0 && !atLeft) || (deltaX < 0 && !atRight)) {
          return true;
        }
      }
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * 微信读书风格的左滑/右滑翻页手势 hook：
 * - 左滑翻下一页，右滑翻上一页
 * - 纵向滚动、双指捏合、划词选区、表格/公式横向滚动均自动让路
 * - 第一页右滑/最后一页左滑提供阻尼回弹反馈
 */
export function useSwipePageTurn(options: UseSwipePageTurnOptions) {
  const { pageNumber, numPages, onChangePage, shouldIgnoreSwipe } = options;

  const [swipe, setSwipe] = useState<SwipeFeedbackState>({
    offsetX: 0,
    animating: false,
    direction: 0,
    ready: false,
  });

  const gestureRef = useRef<{
    active: boolean;
    locked: 'horizontal' | 'vertical' | null;
    startX: number;
    startY: number;
    startTime: number;
    lastX: number;
    target: Element | null;
    container: HTMLElement | null;
    disabled: boolean;
  }>({
    active: false,
    locked: null,
    startX: 0,
    startY: 0,
    startTime: 0,
    lastX: 0,
    target: null,
    container: null,
    disabled: false,
  });

  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearResetTimer = () => {
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  const onTouchStart = useCallback((e: React.TouchEvent<HTMLElement>) => {
    clearResetTimer();
    if (e.touches.length !== 1) {
      gestureRef.current.active = false;
      gestureRef.current.disabled = true;
      setSwipe({ offsetX: 0, animating: true, direction: 0, ready: false });
      return;
    }

    const target = e.target instanceof Element ? e.target : null;
    if (
      target?.closest(
        'button, a, input, textarea, select, [data-interactive-protected="true"], [data-clip-interactive="true"]'
      )
    ) {
      gestureRef.current.active = false;
      gestureRef.current.disabled = true;
      return;
    }

    // 用户正在拖动选区时不干扰划词
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
      gestureRef.current.active = false;
      gestureRef.current.disabled = true;
      return;
    }

    const touch = e.touches[0];
    gestureRef.current = {
      active: true,
      locked: null,
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: Date.now(),
      lastX: touch.clientX,
      target,
      container: e.currentTarget,
      disabled: false,
    };
  }, []);

  const onTouchMove = useCallback(
    (e: React.TouchEvent<HTMLElement>) => {
      const g = gestureRef.current;
      if (!g.active || g.disabled) return;
      if (e.touches.length !== 1) {
        g.active = false;
        g.disabled = true;
        setSwipe({ offsetX: 0, animating: true, direction: 0, ready: false });
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - g.startX;
      const dy = touch.clientY - g.startY;
      g.lastX = touch.clientX;

      if (!g.locked) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 0.9) {
          g.locked = 'vertical';
          return;
        }
        if (Math.abs(dx) < DIRECTION_LOCK_PX) return;
        if (Math.abs(dx) <= Math.abs(dy) * 1.4) {
          g.locked = 'vertical';
          return;
        }
        if (
          shouldIgnoreSwipe?.(dx, g.target, g.container) ||
          hasScrollableHorizontalAncestor(g.target, g.container, dx)
        ) {
          g.locked = 'vertical';
          return;
        }
        g.locked = 'horizontal';
      }

      if (g.locked !== 'horizontal') return;

      const intendedDir: -1 | 1 = dx < 0 ? 1 : -1;
      const isBlockedEdge =
        (intendedDir === -1 && pageNumber <= 1) ||
        (intendedDir === 1 && numPages > 0 && pageNumber >= numPages);

      const damping = isBlockedEdge ? 0.22 : 0.62;
      const rawOffset = dx * damping;
      const clampedOffset = Math.max(-MAX_VISUAL_OFFSET, Math.min(MAX_VISUAL_OFFSET, rawOffset));
      const ready = !isBlockedEdge && Math.abs(dx) >= TRIGGER_DISTANCE_PX;

      setSwipe({
        offsetX: clampedOffset,
        animating: false,
        direction: intendedDir,
        ready,
      });
    },
    [pageNumber, numPages, shouldIgnoreSwipe]
  );

  const onTouchEnd = useCallback(() => {
    const g = gestureRef.current;
    if (!g.active || g.disabled || g.locked !== 'horizontal') {
      g.active = false;
      return;
    }

    const dx = g.lastX - g.startX;
    const elapsed = Math.max(1, Date.now() - g.startTime);
    const velocity = Math.abs(dx) / elapsed;
    const intendedDir: -1 | 1 = dx < 0 ? 1 : -1;
    const isBlockedEdge =
      (intendedDir === -1 && pageNumber <= 1) ||
      (intendedDir === 1 && numPages > 0 && pageNumber >= numPages);

    const shouldTurn =
      !isBlockedEdge &&
      (Math.abs(dx) >= TRIGGER_DISTANCE_PX ||
        (Math.abs(dx) >= FLICK_DISTANCE_PX && velocity >= FLICK_VELOCITY));

    g.active = false;
    g.locked = null;

    if (shouldTurn) {
      // 短暂滑出再从反方向微幅弹入，模拟微信读书柔和翻页手感
      setSwipe({
        offsetX: intendedDir === 1 ? -46 : 46,
        animating: true,
        direction: intendedDir,
        ready: true,
      });
      resetTimerRef.current = setTimeout(() => {
        onChangePage(intendedDir);
        setSwipe({
          offsetX: intendedDir === 1 ? 26 : -26,
          animating: false,
          direction: 0,
          ready: false,
        });
        requestAnimationFrame(() => {
          setSwipe({ offsetX: 0, animating: true, direction: 0, ready: false });
        });
      }, 110);
    } else {
      setSwipe({ offsetX: 0, animating: true, direction: 0, ready: false });
    }
  }, [pageNumber, numPages, onChangePage]);

  const onTouchCancel = useCallback(() => {
    gestureRef.current.active = false;
    gestureRef.current.locked = null;
    setSwipe({ offsetX: 0, animating: true, direction: 0, ready: false });
  }, []);

  return {
    swipe,
    swipeHandlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
    },
  };
}
