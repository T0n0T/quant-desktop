// src/utils/splitPane.ts — 左右分屏宽度钳制、拖拽计算与持久化
//
// 纯算术逻辑集中在这里以便单测覆盖；组件只负责指针事件与样式绑定。

export const SPLIT_MIN_DRAWER_WIDTH = 380;
export const SPLIT_MAX_DRAWER_WIDTH = 760;
export const SPLIT_MIN_WATCHLIST_WIDTH = 360;
/** 默认右栏约占工作区 47.8%：1388px 窗口下约 663px，对齐设计图右侧终端宽度。 */
export const SPLIT_DEFAULT_RATIO = 0.478;
export const SPLIT_DRAWER_STORAGE_KEY = 'quant:detail-drawer-width';

export interface SplitBounds {
  min: number;
  max: number;
}

/**
 * 根据当前工作区容器总宽计算右侧详情抽屉允许的宽度区间。
 * 同时保证：
 * - 右侧工作台不小于 380px（保证双列五档、工具栏与图表不拥挤）；
 * - 右侧工作台不超过 760px 且不超过容器 65%；
 * - 左侧自选表至少保留 360px 可读宽度。
 */
export function getDrawerBounds(containerWidth: number): SplitBounds {
  const safeContainer = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 1200;
  const maxByRatio = Math.floor(safeContainer * 0.65);
  const maxByLeft = Math.floor(safeContainer - SPLIT_MIN_WATCHLIST_WIDTH);
  const max = Math.max(
    SPLIT_MIN_DRAWER_WIDTH,
    Math.min(SPLIT_MAX_DRAWER_WIDTH, maxByRatio, maxByLeft),
  );
  return { min: SPLIT_MIN_DRAWER_WIDTH, max };
}

/** 将目标抽屉宽度钳制到合法区间内并取整。 */
export function clampDrawerWidth(desired: number, containerWidth: number): number {
  const { min, max } = getDrawerBounds(containerWidth);
  if (!Number.isFinite(desired)) return defaultDrawerWidth(containerWidth);
  return Math.round(Math.min(Math.max(desired, min), max));
}

/** 默认抽屉宽度：占工作区约 47.8%，落在合法范围内。 */
export function defaultDrawerWidth(containerWidth: number): number {
  const safeContainer = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 1200;
  return clampDrawerWidth(Math.round(safeContainer * SPLIT_DEFAULT_RATIO), safeContainer);
}

/**
 * 根据拖拽起点与当前指针横坐标计算新的右侧抽屉宽度。
 * 抽屉位于右侧，向左拖动（currentX < startX）增加宽度，向右拖动减小宽度。
 */
export function computeDraggedWidth(
  startWidth: number,
  startX: number,
  currentX: number,
  containerWidth: number,
): number {
  return clampDrawerWidth(startWidth + (startX - currentX), containerWidth);
}

export function loadSavedDrawerWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(SPLIT_DRAWER_STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function saveDrawerWidth(width: number | null): void {
  try {
    if (width === null) {
      window.localStorage.removeItem(SPLIT_DRAWER_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SPLIT_DRAWER_STORAGE_KEY, String(Math.round(width)));
    }
  } catch {
    // 隐私模式或测试环境无 localStorage 时静默跳过
  }
}
