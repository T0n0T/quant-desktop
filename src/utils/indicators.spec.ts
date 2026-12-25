import { describe, expect, it } from 'vitest';
import {
  computeBoll,
  computeEmaSeries,
  computeKdj,
  computeMacd,
  computeMovingAverage,
  computeRsi,
  computeSma,
  createDefaultMaLines,
  formatIndicatorValue,
  formatOscillatorValue,
  parseMaLines,
  pickNextMaPeriod,
} from './indicators';

function makeCandles(closes: number[]) {
  return closes.map((close, idx) => ({
    time: 1_700_000_000 + idx * 86_400,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
  }));
}

describe('MA / EMA', () => {
  it('computes SMA accurately and resets cleanly over 256+ bars', () => {
    const pts = computeSma(makeCandles([10, 20, 30, 40, 50]), 3);
    expect(pts.map((p) => p.value)).toEqual([20, 30, 40]);

    const longBars = makeCandles(Array.from({ length: 300 }, (_, i) => i + 1));
    const longSma = computeSma(longBars, 5);
    expect(longSma).toHaveLength(296);
    expect(longSma[longSma.length - 1].value).toBeCloseTo(298, 10);
  });

  it('computes EMA seeded with initial SMA', () => {
    const ema = computeEmaSeries([10, 20, 30, 40], 3);
    expect(ema[0]).toBeNull();
    expect(ema[1]).toBeNull();
    expect(ema[2]).toBe(20);
    // k = 2 / (3 + 1) = 0.5 => 40 * 0.5 + 20 * 0.5 = 30
    expect(ema[3]).toBeCloseTo(30, 10);

    const maPts = computeMovingAverage(makeCandles([10, 20, 30, 40]), 'EMA', 3);
    expect(maPts.map((p) => p.value)).toEqual([20, 30]);
  });

  it('parses MA line config safely and avoids duplicate ids', () => {
    expect(parseMaLines(null).map((l) => l.period)).toEqual([5, 10, 20, 60]);
    const parsed = parseMaLines([
      { id: 'x', type: 'EMA', period: 13, color: '#112233', enabled: false },
      { id: 'x', type: 'INVALID', period: 99999, color: 'bad' },
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      id: 'x',
      type: 'EMA',
      period: 13,
      color: '#112233',
      enabled: false,
    });
    expect(parsed[1].id).toBe('x-2');
    expect(parsed[1].type).toBe('MA');
    expect(parsed[1].period).toBe(9999);
    expect(pickNextMaPeriod(createDefaultMaLines())).toBe(120);
  });
});

describe('BOLL', () => {
  it('computes MID and symmetric UPPER/LOWER bands using population std dev', () => {
    // [10, 12, 14, 16]: mean = 13, variance = ((9+1+1+9)/4) = 5, std = sqrt(5)
    const pts = computeBoll(makeCandles([10, 12, 14, 16]), 4, 2);
    expect(pts).toHaveLength(1);
    const std = Math.sqrt(5);
    expect(pts[0].mid).toBeCloseTo(13, 10);
    expect(pts[0].upper).toBeCloseTo(13 + 2 * std, 10);
    expect(pts[0].lower).toBeCloseTo(13 - 2 * std, 10);
  });

  it('returns empty array when candles are shorter than period', () => {
    expect(computeBoll(makeCandles([10, 11, 12]), 20, 2)).toEqual([]);
  });
});

describe('MACD', () => {
  it('follows A-share MACD = 2 * (DIF - DEA)', () => {
    const closes = Array.from({ length: 45 }, (_, i) => 10 + i * 0.5 + Math.sin(i / 3));
    const pts = computeMacd(makeCandles(closes), 12, 26, 9);
    // slow=26 starts at index 25; signal=9 starts at index 25+8=33 => 45 - 33 = 12 points
    expect(pts).toHaveLength(12);
    for (const pt of pts) {
      expect(pt.macd).toBeCloseTo((pt.dif - pt.dea) * 2, 10);
    }
  });

  it('returns empty when candles < slow + signal - 1', () => {
    expect(computeMacd(makeCandles(Array.from({ length: 30 }, () => 10)), 12, 26, 9)).toEqual([]);
  });
});

describe('KDJ', () => {
  it('computes Chinese SMA(N,1) recursion seeded at 50 and J = 3K - 2D', () => {
    const flat = Array.from({ length: 12 }, (_, i) => ({
      time: 1_700_000_000 + i * 86_400,
      high: 10,
      low: 10,
      close: 10,
    }));
    const flatPts = computeKdj(flat, 9, 3, 3);
    expect(flatPts).toHaveLength(4);
    expect(flatPts[0]).toMatchObject({ k: 50, d: 50, j: 50 });

    const rising = Array.from({ length: 12 }, (_, i) => ({
      time: 1_700_000_000 + i * 86_400,
      high: 10 + i + 0.5,
      low: 10 + i - 0.5,
      close: 10 + i + 0.5,
    }));
    const risingPts = computeKdj(rising, 9, 3, 3);
    // 第一根 RSV = 100 -> K = (100 + 100)/3 = 66.6667, D = (66.6667 + 100)/3 = 55.5556
    expect(risingPts[0].k).toBeCloseTo(200 / 3, 6);
    expect(risingPts[0].d).toBeCloseTo((200 / 3 + 100) / 3, 6);
    expect(risingPts[0].j).toBeCloseTo(3 * risingPts[0].k - 2 * risingPts[0].d, 10);
  });
});

describe('RSI', () => {
  it('computes A-share 3-line RSI(6,12,24) with proper warmup and edge handling', () => {
    const rising = makeCandles(Array.from({ length: 30 }, (_, i) => 10 + i));
    const risingPts = computeRsi(rising, [6, 12, 24]);
    // 最短周期 6 在 index=6 开始输出 => 30 - 6 = 24 条
    expect(risingPts).toHaveLength(24);
    expect(risingPts[0].rsi6).toBeCloseTo(100, 6);
    expect(risingPts[0].rsi12).toBeNull();
    expect(risingPts[0].rsi24).toBeNull();
    // 最后一条三条线均已就绪且全涨为 100
    const last = risingPts[risingPts.length - 1];
    expect(last.rsi6).toBeCloseTo(100, 6);
    expect(last.rsi12).toBeCloseTo(100, 6);
    expect(last.rsi24).toBeCloseTo(100, 6);

    const falling = makeCandles(Array.from({ length: 15 }, (_, i) => 100 - i));
    const fallPts = computeRsi(falling, [6, 12, 24]);
    expect(fallPts[0].rsi6).toBeCloseTo(0, 6);

    const flat = makeCandles(Array.from({ length: 10 }, () => 10));
    const flatPts = computeRsi(flat, [6, 12, 24]);
    expect(flatPts[0].rsi6).toBe(50);
  });
});

describe('formatting helpers', () => {
  it('formats oscillator and indicator values cleanly without -0.00', () => {
    expect(formatOscillatorValue(65.432)).toBe('65.43');
    expect(formatOscillatorValue(null)).toBe('—');
    expect(formatIndicatorValue(-0.00001, 200)).toBe('0.00');
    expect(formatIndicatorValue(0.12345, 5)).toBe('0.1235');
  });
});
