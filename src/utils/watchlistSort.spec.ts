import { describe, expect, it } from 'vitest';
import type { Quote, WatchItem } from '@/types';
import {
  compareWatchItemsRaw,
  defaultWatchSortOrder,
  sortWatchItems,
  type QuoteLookup,
} from './watchlistSort';

function item(id: number, code: string, name: string): WatchItem {
  return {
    id,
    code,
    market: 'CN',
    name,
    added_at: '2026-01-01T00:00:00',
    ticker_enabled: true,
    ticker_order: id,
  };
}

function quote(code: string, over: Partial<Quote>): Quote {
  return {
    code,
    market: 'CN',
    name: code,
    price: 10,
    change: 0,
    change_pct: 0,
    open: 10,
    high: 10,
    low: 10,
    volume: 100,
    turnover: 1000,
    turnover_rate: 1,
    timestamp: 0,
    market_phase: 'regular',
    ...over,
  };
}

describe('watchlistSort', () => {
  it('代码/名称默认升序，行情数字默认降序', () => {
    expect(defaultWatchSortOrder('code')).toBe('ascend');
    expect(defaultWatchSortOrder('name')).toBe('ascend');
    expect(defaultWatchSortOrder('change_pct')).toBe('descend');
    expect(defaultWatchSortOrder('turnover')).toBe('descend');
  });

  it('涨跌幅用 regular_change_pct，并让缺失报价始终沉底', () => {
    const items = [
      item(1, 'sh600001', '甲'),
      item(2, 'sh600002', '乙'),
      item(3, 'sh600003', '丙'),
    ];
    const quotes = new Map<string, Quote>([
      ['CN:sh600001', quote('sh600001', { change_pct: 1, regular_change_pct: 2.5 })],
      ['CN:sh600002', quote('sh600002', { change_pct: -4, regular_change_pct: -1 })],
    ]);
    const lookup: QuoteLookup = (code) => quotes.get(`CN:${code}`);

    expect(
      sortWatchItems(items, { key: 'change_pct', order: 'descend' }, lookup).map((i) => i.id),
    ).toEqual([1, 2, 3]);
    expect(
      sortWatchItems(items, { key: 'change_pct', order: 'ascend' }, lookup).map((i) => i.id),
    ).toEqual([2, 1, 3]);
  });

  it('原始比较器给 Naive UI 使用时，下降序下缺失值乘完方向仍沉底', () => {
    const a = item(1, 'sh600001', '甲');
    const b = item(2, 'sh600002', '乙');
    const lookup: QuoteLookup = (code) => (code === 'sh600002' ? quote(code, { price: 12 }) : undefined);

    const raw = compareWatchItemsRaw(a, b, 'price', 'descend', lookup);
    // Naive UI 会把 raw 再乘 -1；结果必须 > 0，缺失的 a 才排在 b 后面。
    expect(raw * -1).toBeGreaterThan(0);
  });

  it('按不带市场前缀的代码数字排序，并保持相等值原顺序', () => {
    const items = [
      item(1, 'sh600519', '贵州茅台'),
      item(2, 'sz000001', '平安银行'),
      item(3, 'sh600519', '贵州茅台'),
    ];
    expect(
      sortWatchItems(items, { key: 'code', order: 'ascend' }, () => undefined).map((i) => i.id),
    ).toEqual([2, 1, 3]);
  });

  it('不排序时返回原组内顺序的副本', () => {
    const items = [item(2, 'sh600002', '乙'), item(1, 'sh600001', '甲')];
    const sorted = sortWatchItems(items, null, () => undefined);
    expect(sorted.map((i) => i.id)).toEqual([2, 1]);
    expect(sorted).not.toBe(items);
  });
});
