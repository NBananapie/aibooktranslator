"use client";

import { useRef, useState, useCallback, useEffect } from 'react';

export interface UseSwipePageTurnOptions {
  pageNumber: number;
  numPages: number;
  onChangePage: (offset: number) => void;
  /** 可选：翻页完成后将容器滚回顶部 */
  onAfterTurn?: (direction: -1 | 1) => void;
  /** 返回 true 时跳过左右滑动翻页（如双指缩放中、未贴合边缘的横向滚动等） */
  shouldIgnoreSwipe?: (
    deltaX: number,
    target: Element | null,
    container: HTMLElement | null
  ) => boolean;
}

export interface SwipeFeedbackState {
  /** 当前页面的水平位移 (px)，1:1 跟随手指并在释放后直滑出屏 */
  offsetX: number;
  /** 过渡动画时长 (ms)，为 0 时关闭 transition 实现跟手或无缝复位 */
  transitionMs: number;
  /** 是否正处于滑动手势或滑出动画中 */
  active: boolean;
  /** 滑动方向：1 = 下一页，-1 = 上一页，0 = 无 */
  direction: -1 | 0 | 1;
}

const DIRECTION_LOCK_PX = 12;
const FLICK_DISTANCE_PX = 24;
const FLICK_VELOCITY = 0.32; // px/ms
const MIN_EXIT_MS = 120;
const MAX_EXIT_MS = 220;
const SNAP_BACK_MS = 180;
const PAGE_GUTTER_PX = 12;

export const SWIPE_PAGE_GUTTER_PX = PAGE_GUTTER_PX;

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
 * 1:1 跟手、可直接滑出屏幕的连续翻页引擎（无卡顿停顿、无反向回弹）：
 * - 手指拖动期间 1:1 跟随位移，相邻页同步跟进
 * - 松手达到距离或速度阈值后，沿惯性方向直滑至完整屏宽并无缝切换页码
 * - 支持连续快滑：上一页未滑完时立即提交翻页并响应新滑动
 * - 首尾页保留阻尼橡皮筋回弹反馈
 */
export function useSwipePageTurn(options: UseSwipePageTurnOptions) {
  const { pageNumber, numPages, onChangePage, onAfterTurn, shouldIgnoreSwipe } = options;

  const [swipe, setSwipe] = useState<SwipeFeedbackState>({
    offsetX: 0,
    transitionMs: 0,
    active: false,
    direction: 0,
  });

  const gestureRef = useRef<{
    tracking: boolean;
    locked: 'horizontal' | 'vertical' | null;
    startX: number;
    startY: number;
    lastX: number;
    lastTime: number;
    prevX: number;
    prevTime: number;
    containerWidth: number;
    target: Element | null;
    container: HTMLElement | null;
    disabled: boolean;
  }>({
    tracking: false,
    locked: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastTime: 0,
    prevX: 0,
    prevTime: 0,
    containerWidth: 390,
    target: null,
    container: null,
    disabled: false,
  });

  const pendingCommitRef = useRef<{
    timer: ReturnType<typeof setTimeout>;
    direction: -1 | 1;
  } | null>(null);

  const flushPendingTurn = useCallback(() => {
    const pending = pendingCommitRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingCommitRef.current = null;
    onChangePage(pending.direction);
    onAfterTurn?.(pending.direction);
    setSwipe({ offsetX: 0, transitionMs: 0, active: false, direction: 0 });
  }, [onChangePage, onAfterTurn]);

  useEffect(() => {
    return () => {
      if (pendingCommitRef.current) {
        clearTimeout(pendingCommitRef.current.timer);
        pendingCommitRef.current = null;
      }
    };
  }, []);

  const onTouchStart = useCallback(
    (e: React.TouchEvent<HTMLElement>) => {
      // 若上一页滑出动画尚未结束，立即提交翻页，确保连续快滑不卡顿
      if (pendingCommitRef.current) {
        flushPendingTurn();
      }

      if (e.touches.length !== 1) {
        gestureRef.current.tracking = false;
        gestureRef.current.disabled = true;
        setSwipe({ offsetX: 0, transitionMs: SNAP_BACK_MS, active: false, direction: 0 });
        return;
      }

      const target = e.target instanceof Element ? e.target : null;
      if (
        target?.closest(
          'button, a, input, textarea, select, [data-interactive-protected="true"], [data-clip-interactive="true"]'
        )
      ) {
        gestureRef.current.tracking = false;
        gestureRef.current.disabled = true;
        return;
      }

      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
        gestureRef.current.tracking = false;
        gestureRef.current.disabled = true;
        return;
      }

      const touch = e.touches[0];
      const now = performance.now();
      const container = e.currentTarget;
      gestureRef.current = {
        tracking: true,
        locked: null,
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastTime: now,
        prevX: touch.clientX,
        prevTime: now,
        containerWidth: container.clientWidth || window.innerWidth || 390,
        target,
        container,
        disabled: false,
      };
    },
    [flushPendingTurn]
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent<HTMLElement>) => {
      const g = gestureRef.current;
      if (!g.tracking || g.disabled) return;
      if (e.touches.length !== 1) {
        g.tracking = false;
        g.disabled = true;
        setSwipe({ offsetX: 0, transitionMs: SNAP_BACK_MS, active: false, direction: 0 });
        return;
      }

      const touch = e.touches[0];
      const now = performance.now();
      const dx = touch.clientX - g.startX;
      const dy = touch.clientY - g.startY;

      if (now - g.lastTime > 8) {
        g.prevX = g.lastX;
        g.prevTime = g.lastTime;
      }
      g.lastX = touch.clientX;
      g.lastTime = now;

      if (!g.locked) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 0.95) {
          g.locked = 'vertical';
          return;
        }
        if (Math.abs(dx) < DIRECTION_LOCK_PX) return;
        if (Math.abs(dx) <= Math.abs(dy) * 1.25) {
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

      const offsetX = isBlockedEdge ? Math.max(-72, Math.min(72, dx * 0.28)) : dx;

      setSwipe({
        offsetX,
        transitionMs: 0,
        active: true,
        direction: intendedDir,
      });
    },
    [pageNumber, numPages, shouldIgnoreSwipe]
  );

  const onTouchEnd = useCallback(() => {
    const g = gestureRef.current;
    if (!g.tracking || g.disabled || g.locked !== 'horizontal') {
      g.tracking = false;
      return;
    }

    const dx = g.lastX - g.startX;
    const recentDt = Math.max(1, g.lastTime - g.prevTime);
    const recentVelocity = Math.abs(g.lastX - g.prevX) / recentDt;
    const signedRecentVx = (g.lastX - g.prevX) / recentDt;
    const sameDirectionFlick =
      (dx < 0 && signedRecentVx < 0) || (dx > 0 && signedRecentVx > 0);
    const velocity = sameDirectionFlick ? recentVelocity : 0;

    const intendedDir: -1 | 1 = dx < 0 ? 1 : -1;
    const isBlockedEdge =
      (intendedDir === -1 && pageNumber <= 1) ||
      (intendedDir === 1 && numPages > 0 && pageNumber >= numPages);

    const distanceThreshold = Math.min(88, Math.max(54, g.containerWidth * 0.22));
    const shouldTurn =
      !isBlockedEdge &&
      (Math.abs(dx) >= distanceThreshold ||
        (Math.abs(dx) >= FLICK_DISTANCE_PX && velocity >= FLICK_VELOCITY));

    const exitDistance = g.containerWidth + PAGE_GUTTER_PX;
    g.tracking = false;
    g.locked = null;

    if (shouldTurn) {
      const targetX = intendedDir === 1 ? -exitDistance : exitDistance;
      const remainingPx = Math.max(0, Math.abs(targetX - dx));
      const speedPxPerMs = Math.max(1.35, velocity * 1.15);
      const durationMs = Math.min(
        MAX_EXIT_MS,
        Math.max(MIN_EXIT_MS, Math.round(remainingPx / speedPxPerMs))
      );

      // 沿手指方向一口气滑出整屏，相邻页同步滑入正中
      setSwipe({
        offsetX: targetX,
        transitionMs: durationMs,
        active: true,
        direction: intendedDir,
      });

      const timer = setTimeout(() => {
        pendingCommitRef.current = null;
        onChangePage(intendedDir);
        onAfterTurn?.(intendedDir);
        // 在新页已就位到正中的同一帧关闭过渡并归零偏移，实现零闪烁无缝衔接
        setSwipe({ offsetX: 0, transitionMs: 0, active: false, direction: 0 });
      }, durationMs);

      pendingCommitRef.current = { timer, direction: intendedDir };
    } else {
      setSwipe({
        offsetX: 0,
        transitionMs: SNAP_BACK_MS,
        active: false,
        direction: 0,
      });
    }
  }, [pageNumber, numPages, onChangePage, onAfterTurn]);

  const onTouchCancel = useCallback(() => {
    gestureRef.current.tracking = false;
    gestureRef.current.locked = null;
    setSwipe({ offsetX: 0, transitionMs: SNAP_BACK_MS, active: false, direction: 0 });
  }, []);

  /** 用于原生 non-passive touchmove 判断是否需要拦截浏览器默认手势 */
  const isHorizontalSwipeLocked = useCallback(
    () => gestureRef.current.tracking && gestureRef.current.locked === 'horizontal',
    []
  );

  return {
    swipe,
    isHorizontalSwipeLocked,
    swipeHandlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
    },
  };
}
