// 长按拖动的纯算术：按压判定、落点换算、边缘自动滚动。
// 手势 DOM 事件留在组件里；这里只放容易「差一格 / 抖一下」的逻辑，便于单测。

import { computeDropTarget } from './dragSort';

/** 长按进入拖动的最短按住时间（毫秒）。 */
export const LONG_PRESS_MS = 420;
/** 按住期间允许的抖动半径（CSS 像素）；超过就视为点击被移动取消。 */
export const LONG_PRESS_TOLERANCE = 6;
/** 距列表上下/左右边缘多少像素内开始自动滚动。 */
export const DRAG_AUTOSCROLL_EDGE = 32;
/** 自动滚动每帧最大步长（CSS 像素）。 */
export const DRAG_AUTOSCROLL_MAX_STEP = 14;

export interface DropPlacement {
  /** 拖起时的下标 */
  from: number;
  /** 指针落点所在的目标项下标 */
  over: number;
  /** 是否落在目标项后半段（插到后面） */
  after: boolean;
  /** 交给 moveItem 的最终插入下标（已处理移除源项后的位移） */
  target: number;
}

interface Endpoints {
  start: number;
  end: number;
}

/**
 * 按下后是否已经超过抖动容差。
 * 使用平方距离，免开方；阈值 6 意味着横向+纵向各 4px 仍算按住不动。
 */
export function exceedsPressTolerance(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  tolerance = LONG_PRESS_TOLERANCE,
): boolean {
  const dx = currentX - startX;
  const dy = currentY - startY;
  return dx * dx + dy * dy > tolerance * tolerance;
}

function endpointsOfRects(
  rects: readonly { top: number; bottom: number }[],
): Endpoints[] {
  return rects.map((r) => ({ start: r.top, end: r.bottom }));
}

function endpointsOfSegments(
  rects: readonly { left: number; right: number }[],
): Endpoints[] {
  return rects.map((r) => ({ start: r.left, end: r.right }));
}

function resolvePlacement(
  from: number,
  spans: readonly Endpoints[],
  pointer: number,
): DropPlacement | null {
  if (spans.length === 0 || !Number.isFinite(pointer)) return null;
  if (!Number.isInteger(from) || from < 0 || from >= spans.length) return null;
  // 指针在两行之间的空隙时落到下一项；在最后一项之后夹到最后一项的后半段。
  let over = spans.findIndex((s) => pointer < s.end);
  if (over === -1) over = spans.length - 1;
  const span = spans[over];
  const after = pointer > (span.start + span.end) / 2;
  return {
    from,
    over,
    after,
    target: computeDropTarget(from, over, after),
  };
}

/** 纵向列表落点（自选表行）。rects 是当前可见行在视口里的上下边界。 */
export function resolveVerticalDrop(
  from: number,
  rects: readonly { top: number; bottom: number }[],
  pointerY: number,
): DropPlacement | null {
  return resolvePlacement(from, endpointsOfRects(rects), pointerY);
}

/** 横向列表落点（分组标签）。rects 是标签在视口里的左右边界。 */
export function resolveHorizontalDrop(
  from: number,
  rects: readonly { left: number; right: number }[],
  pointerX: number,
): DropPlacement | null {
  return resolvePlacement(from, endpointsOfSegments(rects), pointerX);
}

function edgeScrollDelta(
  pointer: number,
  start: number,
  end: number,
  edge: number,
  maxStep: number,
): number {
  if (!Number.isFinite(pointer) || !Number.isFinite(start) || !Number.isFinite(end)) return 0;
  const span = end - start;
  if (span <= 0 || maxStep <= 0) return 0;
  const zone = Math.min(edge, span / 3);
  if (zone <= 0) return 0;
  if (pointer < start + zone) {
    const strength = Math.min(1, (start + zone - pointer) / zone);
    return -Math.ceil(strength * maxStep);
  }
  if (pointer > end - zone) {
    const strength = Math.min(1, (pointer - (end - zone)) / zone);
    return Math.ceil(strength * maxStep);
  }
  return 0;
}

/** 纵向拖动靠近可滚动容器上/下边缘时的滚动增量（负=向上滚）。 */
export function verticalAutoScrollDelta(
  pointerY: number,
  bounds: { top: number; bottom: number },
  edge = DRAG_AUTOSCROLL_EDGE,
  maxStep = DRAG_AUTOSCROLL_MAX_STEP,
): number {
  return edgeScrollDelta(pointerY, bounds.top, bounds.bottom, edge, maxStep);
}

/** 横向拖动靠近标签视口左/右边缘时的滚动增量（负=向左滚）。 */
export function horizontalAutoScrollDelta(
  pointerX: number,
  bounds: { left: number; right: number },
  edge = DRAG_AUTOSCROLL_EDGE,
  maxStep = DRAG_AUTOSCROLL_MAX_STEP,
): number {
  return edgeScrollDelta(pointerX, bounds.left, bounds.right, edge, maxStep);
}
