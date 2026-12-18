// src/utils/marketSession.ts — A 股交易时段判定与状态文案
//
// 口径与 Rust 侧 `src-tauri/src/datasource/market_clock.rs` 严格对齐：
// 统一按北京时间（UTC+8）墙钟判断，不依赖本机时区。

import { beijingNow } from './minuteBars';

export type SessionKey = 'pre' | 'morning' | 'lunch' | 'afternoon' | 'closed';

export interface MarketSessionInfo {
  key: SessionKey;
  /** 顶栏状态胶囊展示的简短状态名 */
  label: string;
  /** 详细提示文案（tooltip） */
  detail: string;
  /** 是否处于连续竞价交易时段（脉冲灯亮绿） */
  trading: boolean;
  /** 与 market_clock::recommended_interval 对齐的刷新提示 */
  intervalLabel: string;
}

const SESSION_MAP: Record<SessionKey, MarketSessionInfo> = {
  pre: {
    key: 'pre',
    label: '盘前',
    detail: 'A 股盘前准备时段（每 5s 刷新）',
    trading: false,
    intervalLabel: '5s',
  },
  morning: {
    key: 'morning',
    label: '交易中',
    detail: 'A 股早盘连续竞价 09:30–11:30（每 2s 刷新）',
    trading: true,
    intervalLabel: '2s',
  },
  lunch: {
    key: 'lunch',
    label: '午休',
    detail: 'A 股午间休市 11:30–13:00（每 10s 刷新）',
    trading: false,
    intervalLabel: '10s',
  },
  afternoon: {
    key: 'afternoon',
    label: '交易中',
    detail: 'A 股午盘连续竞价 13:00–15:00（每 2s 刷新）',
    trading: true,
    intervalLabel: '2s',
  },
  closed: {
    key: 'closed',
    label: '已休市',
    detail: 'A 股已收盘或非交易日（缓存兜底 / 30s 巡检）',
    trading: false,
    intervalLabel: '30s',
  },
};

/**
 * 按真实时间戳（默认 Date.now()）推算当前 A 股交易时段。
 * 内部通过 `beijingNow` 换算为 UTC+8 墙钟，与后端保持同一口径。
 */
export function resolveMarketSession(realUtcMs: number = Date.now()): MarketSessionInfo {
  const bj = new Date(beijingNow(realUtcMs));
  const day = bj.getDay();
  if (day === 0 || day === 6) return SESSION_MAP.closed;

  const mins = bj.getHours() * 60 + bj.getMinutes();
  if (mins < 9 * 60 + 30) return SESSION_MAP.pre;
  if (mins < 11 * 60 + 30) return SESSION_MAP.morning;
  if (mins < 13 * 60) return SESSION_MAP.lunch;
  if (mins < 15 * 60) return SESSION_MAP.afternoon;
  return SESSION_MAP.closed;
}

/**
 * 解析后端 `market-session-changed` 事件里的中文时段名（见 market_clock.rs::name）。
 */
export function sessionFromBackendName(name: string | undefined): MarketSessionInfo | null {
  switch (name) {
    case '盘前': return SESSION_MAP.pre;
    case '早盘': return SESSION_MAP.morning;
    case '午休': return SESSION_MAP.lunch;
    case '午盘': return SESSION_MAP.afternoon;
    case '休市': return SESSION_MAP.closed;
    default: return null;
  }
}
