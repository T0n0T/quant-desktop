// src/utils/paneSize.ts

/**
 * 图表副图窗格（pane）的目标高度。
 *
 * klinecharts 的 pane 高度是**固定像素**，主图吃掉剩余空间。默认 100px 在小视口下会占到
 * 图区三分之一以上，喧宾夺主；这里按图区高度的 28% 计算并夹在 48–80px：大窗口不会无限
 * 长高，小窗口也保得住主图的面积。
 *
 * K 线的指标副图与分时图的成交量副图共用这一份口径 —— 两张图在详情面板里占同一块
 * 区域，切换周期时副图高度不该跳。
 */
const SUB_PANE_RATIO = 0.28;
const SUB_PANE_MIN = 48;
const SUB_PANE_MAX = 80;
/** 图区还没量到高度时的兜底值（约等于中等窗口下的一档） */
const SUB_PANE_FALLBACK = 72;

export function subPaneHeight(totalHeight: number): number {
  if (!(totalHeight > 0)) return SUB_PANE_FALLBACK;
  return Math.round(Math.min(SUB_PANE_MAX, Math.max(SUB_PANE_MIN, totalHeight * SUB_PANE_RATIO)));
}

// ── K 线双副图（VOLUME + MACD/KDJ/RSI）──
// 主图保底约 58%；成交量约 16%（通常夹在 40–64px），振荡指标约 18%（44–72px）。
// 矮图区（例如 1280×720 下双副图）仍需把两格留在可读范围，主图不被副图挤没。
const DUAL_VOL_RATIO = 0.16;
const DUAL_VOL_MIN = 40;
const DUAL_VOL_MAX = 64;
const DUAL_SUB_RATIO = 0.18;
const DUAL_SUB_MIN = 44;
const DUAL_SUB_MAX = 72;
const DUAL_MAIN_MIN_RATIO = 0.58;
/** klinecharts 单个 pane 的默认 minHeight，极矮图区下不能低于它。 */
const PANE_MIN_HEIGHT = 30;
const DUAL_REFERENCE_TOTAL = 360;

export interface DualPaneHeights {
  /** 主蜡烛图 pane 可分配高度（总高减去两个副图高度） */
  mainHeight: number;
  /** 成交量副图高度（创建在独立 pane 上） */
  volumeHeight: number;
  /** 振荡指标副图高度（MACD / KDJ / RSI） */
  subHeight: number;
}

/**
 * 双副图的高度分配。
 *
 * VOL 与振荡指标各有独立的最小/最大像素，主图保底 58%。如果两格常规高度之和
 * 超过剩余 42%（矮视口），按比例收紧两格但维持 30px 的图表下限；非法的总高
 * 用中等窗口参考值 360 计算，返回的均为整数，三者和恰等于总高。
 */
export function dualSubPaneHeights(totalHeight: number): DualPaneHeights {
  const total = Number.isFinite(totalHeight) && totalHeight > 0
    ? Math.round(totalHeight)
    : DUAL_REFERENCE_TOTAL;
  let volumeHeight = Math.round(
    Math.min(DUAL_VOL_MAX, Math.max(DUAL_VOL_MIN, total * DUAL_VOL_RATIO)),
  );
  let subHeight = Math.round(
    Math.min(DUAL_SUB_MAX, Math.max(DUAL_SUB_MIN, total * DUAL_SUB_RATIO)),
  );
  const mainFloor = Math.ceil(total * DUAL_MAIN_MIN_RATIO);
  const allowed = Math.max(PANE_MIN_HEIGHT * 2, total - mainFloor);
  if (volumeHeight + subHeight > allowed) {
    const scale = allowed / (volumeHeight + subHeight);
    volumeHeight = Math.max(PANE_MIN_HEIGHT, Math.floor(volumeHeight * scale));
    subHeight = Math.max(PANE_MIN_HEIGHT, allowed - volumeHeight);
  }
  if (volumeHeight + subHeight > total) {
    const share = Math.max(PANE_MIN_HEIGHT, Math.floor(total * 0.4));
    volumeHeight = Math.min(volumeHeight, share);
    subHeight = Math.max(0, total - volumeHeight);
  }
  return {
    mainHeight: Math.max(0, total - volumeHeight - subHeight),
    volumeHeight,
    subHeight,
  };
}

export const DUAL_SUB_PANE_STORAGE_KEY = 'quant:kline-dual-subpane';

/** 双副图偏好：缺省开启（与选定方案一致），只有显式 '0' 才是单副图。 */
export function loadDualSubPaneEnabled(): boolean {
  try {
    return window.localStorage.getItem(DUAL_SUB_PANE_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveDualSubPaneEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(DUAL_SUB_PANE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // 无 localStorage 时静默跳过
  }
}
