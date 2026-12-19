// src/utils/depth.ts — 五档盘口竖排阶梯排序与委比计算

import type { Depth, Level } from '@/types';

export interface DepthSlot {
  /** 档位标签：卖5..卖1 / 买1..买5 */
  label: string;
  level: Level | null;
  /**
   * 从盘口最靠近价差的一档累计到当前档的挂单量（手）。
   * 可选字段：该档缺失时不写；卖侧从卖1向上累加、买侧从买1向下累加，
   * 因此卖5→卖1 递减、买1→买5 递增，直接作为累计量柱的归一化依据。
   */
  cumulative?: number;
}

export interface OrderBookModel {
  /** 卖盘 5 档，价格从高到低（卖5 在最上，卖1 紧贴现价） */
  asks: DepthSlot[];
  /** 买盘 5 档，价格从高到低（买1 紧贴现价，买5 在最下） */
  bids: DepthSlot[];
  /** 十档中最大挂单量，用于条形宽度归一化（至少为 1 避免除零） */
  maxVol: number;
  totalBid: number;
  totalAsk: number;
  /** 委比 = (委买 - 委卖) / (委买 + 委卖) × 100；总量为 0 时为 null */
  weibi: number | null;
  /** 买盘占比 0–100，用于委比双向进度条（无数据时居中 50） */
  bidRatio: number;
}

export function computeOrderBook(depth: Depth | null): OrderBookModel {
  const rawAsks = depth ? [...depth.asks] : [];
  const rawBids = depth ? [...depth.bids] : [];

  // 卖盘先按价格升序取最近的 5 档（卖1..卖5），再翻转为 卖5..卖1 自上而下展示
  rawAsks.sort((a, b) => a.price - b.price);
  const askLevels: (Level | null)[] = Array.from({ length: 5 }, (_, i) => rawAsks[i] ?? null);
  const asks: DepthSlot[] = [4, 3, 2, 1, 0].map((idx) => ({
    label: `卖${idx + 1}`,
    level: askLevels[idx],
  }));

  // 买盘按价格降序取最近的 5 档（买1..买5）自上而下展示
  rawBids.sort((a, b) => b.price - a.price);
  const bids: DepthSlot[] = Array.from({ length: 5 }, (_, i) => ({
    label: `买${i + 1}`,
    level: rawBids[i] ?? null,
  }));

  // 累计挂单量（按盘口深度方向）：卖盘从卖1向外累加到卖5，买盘从买1向外累加到买5。
  // 缺失档位不参与累加也不写 cumulative（可选字段保持缺省）。
  let askCumulative = 0;
  for (let i = asks.length - 1; i >= 0; i--) {
    const level = asks[i].level;
    if (!level) continue;
    askCumulative += Math.max(0, level.volume);
    asks[i].cumulative = askCumulative;
  }
  let bidCumulative = 0;
  for (let i = 0; i < bids.length; i++) {
    const level = bids[i].level;
    if (!level) continue;
    bidCumulative += Math.max(0, level.volume);
    bids[i].cumulative = bidCumulative;
  }

  const totalAsk = askLevels.reduce((acc, l) => acc + (l ? Math.max(0, l.volume) : 0), 0);
  const totalBid = bids.reduce((acc, s) => acc + (s.level ? Math.max(0, s.level.volume) : 0), 0);

  let maxVol = 1;
  for (const s of [...asks, ...bids]) {
    if (s.level && s.level.volume > maxVol) maxVol = s.level.volume;
  }

  const total = totalBid + totalAsk;
  const weibi = total > 0 ? ((totalBid - totalAsk) / total) * 100 : null;
  const bidRatio = total > 0 ? (totalBid / total) * 100 : 50;

  return { asks, bids, maxVol, totalBid, totalAsk, weibi, bidRatio };
}

export function formatWeibi(weibi: number | null): string {
  if (weibi === null || !Number.isFinite(weibi)) return '--';
  const sign = weibi > 0 ? '+' : '';
  return `${sign}${weibi.toFixed(1)}%`;
}

export const DEPTH_COLLAPSED_STORAGE_KEY = 'quant:detail-depth-collapsed';

export function loadDepthCollapsed(): boolean {
  try {
    return window.localStorage.getItem(DEPTH_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveDepthCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(DEPTH_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // 隐私模式或测试环境无 localStorage 时静默跳过
  }
}
