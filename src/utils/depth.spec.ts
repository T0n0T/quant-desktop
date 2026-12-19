// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEPTH_COLLAPSED_STORAGE_KEY,
  computeOrderBook,
  formatWeibi,
  loadDepthCollapsed,
  saveDepthCollapsed,
} from './depth';

describe('computeOrderBook', () => {
  it('空盘口返回 5 卖 5 买占位、weibi 为 null 且 bidRatio 居中 50', () => {
    const ob = computeOrderBook(null);
    expect(ob.asks.map((s) => s.label)).toEqual(['卖5', '卖4', '卖3', '卖2', '卖1']);
    expect(ob.bids.map((s) => s.label)).toEqual(['买1', '买2', '买3', '买4', '买5']);
    expect(ob.asks.every((s) => s.level === null)).toBe(true);
    expect(ob.weibi).toBeNull();
    expect(ob.bidRatio).toBe(50);
    expect(ob.maxVol).toBe(1);
  });

  it('卖盘按 卖5→卖1（价高→价低），买盘按 买1→买5（价高→价低）排序并正确计算委比', () => {
    const ob = computeOrderBook({
      code: 'sz300308',
      asks: [
        { price: 10.03, volume: 300 },
        { price: 10.01, volume: 100 },
        { price: 10.02, volume: 200 },
      ],
      bids: [
        { price: 9.98, volume: 400 },
        { price: 10.00, volume: 600 },
        { price: 9.99, volume: 200 },
      ],
    });

    // 卖1 是 10.01（排在 asks 最后一位紧贴现价），卖4/卖5 缺失为 null
    expect(ob.asks[4]).toEqual({ label: '卖1', level: { price: 10.01, volume: 100 }, cumulative: 100 });
    expect(ob.asks[3]).toEqual({ label: '卖2', level: { price: 10.02, volume: 200 }, cumulative: 300 });
    expect(ob.asks[2]).toEqual({ label: '卖3', level: { price: 10.03, volume: 300 }, cumulative: 600 });
    expect(ob.asks[1].level).toBeNull();
    expect(ob.asks[0].level).toBeNull();

    // 买1 是 10.00（排在 bids 第一位紧贴现价）
    expect(ob.bids[0]).toEqual({ label: '买1', level: { price: 10.00, volume: 600 }, cumulative: 600 });
    expect(ob.bids[1]).toEqual({ label: '买2', level: { price: 9.99, volume: 200 }, cumulative: 800 });
    expect(ob.bids[2]).toEqual({ label: '买3', level: { price: 9.98, volume: 400 }, cumulative: 1200 });
    expect(ob.asks[1].cumulative).toBeUndefined();
    expect(ob.asks[0].cumulative).toBeUndefined();
    expect(ob.bids[3].cumulative).toBeUndefined();
    expect(ob.bids[4].cumulative).toBeUndefined();

    expect(ob.totalBid).toBe(1200);
    expect(ob.totalAsk).toBe(600);
    expect(ob.maxVol).toBe(600);
    expect(ob.weibi).toBeCloseTo(33.333, 2);
    expect(ob.bidRatio).toBeCloseTo(66.667, 2);
  });

  it('全买盘委比 +100%，全卖盘委比 -100%', () => {
    const buyOnly = computeOrderBook({
      code: 'sh600519',
      bids: [{ price: 100, volume: 500 }],
      asks: [],
    });
    expect(buyOnly.weibi).toBe(100);
    expect(buyOnly.bidRatio).toBe(100);

    const sellOnly = computeOrderBook({
      code: 'sh600519',
      bids: [],
      asks: [{ price: 100, volume: 500 }],
    });
    expect(sellOnly.weibi).toBe(-100);
    expect(sellOnly.bidRatio).toBe(0);
  });

  it('累计量按盘口深度方向累加：卖5→卖1递减、买1→买5递增，且容忍缺失与负量', () => {
    const ob = computeOrderBook({
      code: 'sh600519',
      asks: [
        { price: 10.02, volume: 20 },
        { price: 10.01, volume: -5 },
        { price: 10.04, volume: 80 },
      ],
      bids: [
        { price: 10.00, volume: 50 },
        { price: 9.97, volume: 70 },
      ],
    });
    // 展示顺序 卖5..卖1 = 空、空、卖3(80→100)、卖2(20→20)、卖1(-5 夹到 0→0)
    expect(ob.asks.map((s) => s.cumulative)).toEqual([undefined, undefined, 100, 20, 0]);
    // 买1 50 → 买2 70（累计 120）→ 买3/买4/买5 空
    expect(ob.bids.map((s) => s.cumulative)).toEqual([50, 120, undefined, undefined, undefined]);
    expect(ob.totalAsk).toBe(100);
    expect(ob.totalBid).toBe(120);
    expect(ob.maxVol).toBe(80);
  });
});

describe('formatWeibi', () => {
  it('正数带加号，负数带减号，null 退回 --', () => {
    expect(formatWeibi(38.42)).toBe('+38.4%');
    expect(formatWeibi(-12.04)).toBe('-12.0%');
    expect(formatWeibi(0)).toBe('0.0%');
    expect(formatWeibi(null)).toBe('--');
  });
});

describe('depth collapsed persistence', () => {
  afterEach(() => {
    window.localStorage.removeItem(DEPTH_COLLAPSED_STORAGE_KEY);
  });

  it('默认展开（false），保存并回读折叠状态', () => {
    expect(loadDepthCollapsed()).toBe(false);
    saveDepthCollapsed(true);
    expect(loadDepthCollapsed()).toBe(true);
    saveDepthCollapsed(false);
    expect(loadDepthCollapsed()).toBe(false);
  });
});
