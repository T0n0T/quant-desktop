// src/utils/watchlistSort.ts — 自选表的排序口径（纯逻辑，供组件与单测共用）
//
// 排序值来自实时报价 Map，所以比较必须保持对 quoteStore 的响应式读取：
// Naive UI 会在报价更新时重新执行 sorter，表里的涨跌幅顺序才能跟着盘面走。

import type { Quote, WatchItem } from '@/types';
import type { ColumnKey } from './prefs';
import { formatCode } from './format';

export type WatchSortOrder = 'ascend' | 'descend';

export interface WatchSortState {
  key: ColumnKey;
  order: WatchSortOrder;
}

export type QuoteLookup = (code: string, market: string) => Quote | undefined;

/** 首次点到某列时的默认方向：代码/名称升序，行情数字降序（先看涨幅/成交额）。 */
export function defaultWatchSortOrder(key: ColumnKey): WatchSortOrder {
  return key === 'code' || key === 'name' ? 'ascend' : 'descend';
}

function sortFlag(order: WatchSortOrder): 1 | -1 {
  return order === 'ascend' ? 1 : -1;
}

/**
 * 返回「朴素比较结果」，方向系数由调用方乘。
 *
 * Naive UI 的 sorter 约定正是如此：它拿到原始比较值后再乘以升降序；
 * 缺失值要始终沉底，所以缺失比较的符号必须跟着 order 反向，乘完才恒为正。
 */
export function compareWatchItemsRaw(
  a: WatchItem,
  b: WatchItem,
  key: ColumnKey,
  order: WatchSortOrder,
  getQuote: QuoteLookup,
): number {
  if (key === 'code') {
    return formatCode(a.code).localeCompare(formatCode(b.code), 'zh-CN', { numeric: true })
      || a.code.localeCompare(b.code);
  }
  if (key === 'name') {
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      || a.code.localeCompare(b.code);
  }

  const qa = getQuote(a.code, a.market);
  const qb = getQuote(b.code, b.market);
  const av = quoteSortValue(qa, key);
  const bv = quoteSortValue(qb, key);

  if (av == null && bv == null) return 0;
  if (av == null) return order === 'ascend' ? 1 : -1;
  if (bv == null) return order === 'ascend' ? -1 : 1;
  return av - bv;
}

function quoteSortValue(q: Quote | undefined, key: ColumnKey): number | null {
  if (!q) return null;
  let value: number | null | undefined;
  switch (key) {
    case 'price': value = q.price; break;
    case 'change_pct': value = q.regular_change_pct ?? q.change_pct; break;
    case 'change': value = q.change; break;
    case 'volume': value = q.volume; break;
    case 'turnover': value = q.turnover; break;
    case 'turnover_rate': value = q.turnover_rate; break;
    default: return null;
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 给普通数组排序（与 Naive UI 的受控 sorter 使用同一口径）。 */
export function compareWatchItems(
  a: WatchItem,
  b: WatchItem,
  sort: WatchSortState,
  getQuote: QuoteLookup,
): number {
  return compareWatchItemsRaw(a, b, sort.key, sort.order, getQuote) * sortFlag(sort.order);
}

/**
 * 本地排序一份自选。未设置排序时保持组内顺序（复制数组，避免调用方误改快照）。
 * 相等值保持原顺序，让组内手工顺序成为稳定的平局兜底。
 */
export function sortWatchItems(
  items: WatchItem[],
  sort: WatchSortState | null,
  getQuote: QuoteLookup,
): WatchItem[] {
  if (!sort) return items.slice();
  return items.slice().sort((a, b) => compareWatchItems(a, b, sort, getQuote));
}
