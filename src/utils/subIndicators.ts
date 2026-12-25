// src/utils/subIndicators.ts
// K 线多选副图配置与本地持久化（0–4 个副图独立开关）。

import type { SubIndicatorType } from '@/types';

export const ALL_SUB_INDICATORS: readonly SubIndicatorType[] = ['VOL', 'MACD', 'KDJ', 'RSI'];
export const DEFAULT_SUB_INDICATORS: readonly SubIndicatorType[] = ['VOL', 'MACD'];

export const SUB_INDICATORS_STORAGE_KEY = 'quant:kline-sub-indicators:v1';
export const LEGACY_DUAL_SUB_PANE_STORAGE_KEY = 'quant:kline-dual-subpane';

/**
 * 解析副图列表：
 * - 数组：按固定展示顺序（VOL / MACD / KDJ / RSI）过滤去重，允许显式空数组 `[]`（隐藏全部副图）；
 * - 单个合法字符串（历史单选值）：包装成单元素数组；
 * - 缺失或非法值：回退默认 `['VOL', 'MACD']`。
 */
export function parseSubIndicators(raw: unknown): SubIndicatorType[] {
  if (Array.isArray(raw)) {
    return ALL_SUB_INDICATORS.filter((indicator) => raw.includes(indicator));
  }
  if (typeof raw === 'string' && (ALL_SUB_INDICATORS as readonly string[]).includes(raw)) {
    return [raw as SubIndicatorType];
  }
  return [...DEFAULT_SUB_INDICATORS];
}

export function loadSubIndicators(): SubIndicatorType[] {
  try {
    const raw = window.localStorage.getItem(SUB_INDICATORS_STORAGE_KEY);
    if (raw !== null) {
      return parseSubIndicators(JSON.parse(raw));
    }
    // 兼容旧版单/双副图开关：显式关闭双副图时回退单 VOL
    const legacyDual = window.localStorage.getItem(LEGACY_DUAL_SUB_PANE_STORAGE_KEY);
    if (legacyDual === '0') {
      return ['VOL'];
    }
  } catch {
    // 忽略存储异常
  }
  return [...DEFAULT_SUB_INDICATORS];
}

export function saveSubIndicators(indicators: readonly SubIndicatorType[]): void {
  try {
    const normalized = parseSubIndicators([...indicators]);
    window.localStorage.setItem(SUB_INDICATORS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // 无 localStorage 时静默跳过
  }
}
