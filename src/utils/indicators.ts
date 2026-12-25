// src/utils/indicators.ts
//
// 技术指标纯函数计算（与图表库解耦）：
// - MA / EMA（主图均线配置与计算，兼容最多 10 条均线）
// - BOLL(20, 2)（主图布林带，总体标准差口径）
// - MACD(12, 26, 9)（A 股常用口径：MACD 柱 = 2 × (DIF - DEA)）
// - KDJ(9, 3, 3)（通达信递推 SMA(X, N, 1)，初值 K=D=50）
// - RSI(6, 12, 24)（A 股三线 RSI，Wilder / SMA(N, 1) 平滑）

import {
  DEFAULT_MOVING_AVERAGE_PERIODS,
  MAX_MOVING_AVERAGE_COUNT,
  MAX_MOVING_AVERAGE_PERIOD,
  MIN_MOVING_AVERAGE_PERIOD,
} from './movingAverage';

export interface OhlcClosePoint {
  time: number;
  close: number;
}

export interface KdjCandle {
  time: number;
  high: number;
  low: number;
  close: number;
}

export type MaType = 'MA' | 'EMA';

export interface MaLineConfig {
  id: string;
  type: MaType;
  period: number;
  color: string;
  enabled: boolean;
}

export interface MaPoint {
  time: number;
  value: number;
}

export interface BollPoint {
  time: number;
  upper: number;
  mid: number;
  lower: number;
}

export interface MacdPoint {
  time: number;
  dif: number;
  dea: number;
  /** A 股标准 MACD 柱：2 * (DIF - DEA) */
  macd: number;
}

export interface KdjPoint {
  time: number;
  k: number;
  d: number;
  j: number;
}

export interface RsiPoint {
  time: number;
  rsi6: number | null;
  rsi12: number | null;
  rsi24: number | null;
}

export const MAX_MA_LINES = MAX_MOVING_AVERAGE_COUNT;
export const MIN_MA_PERIOD = MIN_MOVING_AVERAGE_PERIOD;
export const MAX_MA_PERIOD = MAX_MOVING_AVERAGE_PERIOD;

/** 与原 quant-desktop 主图均线顺序一致的 10 色高对比色板 */
export const MA_COLOR_PALETTE: readonly string[] = [
  '#e5a93c', // MA5 琥珀
  '#47b5d8', // MA10 天蓝
  '#d96b43', // MA20 橙
  '#9b6ede', // MA60 紫
  '#2dd4bf', // 青
  '#f472b6', // 粉
  '#a3e635', // 青柠
  '#fb7185', // 玫红
  '#38bdf8', // 亮蓝
  '#facc15', // 黄
];

export const MA_SUGGESTED_PERIODS: readonly number[] = [5, 10, 20, 60, 120, 250, 30, 7, 25, 99];

export function createMaLinesFromPeriods(periods: readonly number[]): MaLineConfig[] {
  const list = periods.length > 0 ? periods : [...DEFAULT_MOVING_AVERAGE_PERIODS];
  return list.slice(0, MAX_MA_LINES).map((period, index) => ({
    id: `ma-default-${index + 1}`,
    type: 'MA' as const,
    period: clampMaPeriod(period, 20),
    color: MA_COLOR_PALETTE[index % MA_COLOR_PALETTE.length],
    enabled: true,
  }));
}

export function createDefaultMaLines(): MaLineConfig[] {
  return createMaLinesFromPeriods(DEFAULT_MOVING_AVERAGE_PERIODS);
}

export function clampMaPeriod(period: unknown, fallback = 20): number {
  const num = typeof period === 'number' ? period : Number(period);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(MIN_MA_PERIOD, Math.min(MAX_MA_PERIOD, Math.round(num)));
}

export function parseMaType(raw: unknown): MaType {
  return raw === 'EMA' ? 'EMA' : 'MA';
}

export function parseMaLines(
  raw: unknown,
  fallbackPeriods: readonly number[] = DEFAULT_MOVING_AVERAGE_PERIODS,
): MaLineConfig[] {
  if (!Array.isArray(raw)) {
    return createMaLinesFromPeriods(fallbackPeriods);
  }
  const result: MaLineConfig[] = [];
  const usedIds = new Set<string>();
  for (let i = 0; i < raw.length && result.length < MAX_MA_LINES; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<MaLineConfig>;
    const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `ma-${i + 1}`;
    let id = rawId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${rawId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    const color =
      typeof obj.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.color.trim())
        ? obj.color.trim()
        : MA_COLOR_PALETTE[result.length % MA_COLOR_PALETTE.length];

    result.push({
      id,
      type: parseMaType(obj.type),
      period: clampMaPeriod(obj.period, 20),
      color,
      enabled: obj.enabled !== false,
    });
  }
  return result;
}

export function pickNextMaPeriod(existing: readonly MaLineConfig[]): number {
  const used = new Set(existing.map((line) => line.period));
  for (const candidate of MA_SUGGESTED_PERIODS) {
    if (!used.has(candidate)) return candidate;
  }
  const max = existing.reduce((acc, line) => Math.max(acc, line.period), 0);
  return Math.min(MAX_MA_PERIOD, max + 1);
}

export function pickNextMaColor(existing: readonly MaLineConfig[]): string {
  const used = new Set(existing.map((line) => line.color.toLowerCase()));
  for (const color of MA_COLOR_PALETTE) {
    if (!used.has(color.toLowerCase())) return color;
  }
  return MA_COLOR_PALETTE[existing.length % MA_COLOR_PALETTE.length];
}

/**
 * 标准 EMA（首值用前 `period` 根简单均值播种，与 TA-Lib / TradingView / 通达信一致）。
 */
export function computeEmaSeries(values: readonly number[], period: number): (number | null)[] {
  const p = Math.round(period);
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (p <= 0 || values.length < p) return result;
  let sum = 0;
  for (let i = 0; i < p; i += 1) {
    sum += values[i];
  }
  let ema = sum / p;
  result[p - 1] = ema;
  const k = 2 / (p + 1);
  for (let i = p; i < values.length; i += 1) {
    ema = values[i] * k + ema * (1 - k);
    result[i] = ema;
  }
  return result;
}

/**
 * 简单移动平均（SMA），带滑动窗口与每 256 根重算防浮点漂移。
 */
export function computeSma(candles: readonly OhlcClosePoint[], period: number): MaPoint[] {
  const p = Math.round(period);
  if (p < MIN_MA_PERIOD || candles.length < p) return [];

  const points: MaPoint[] = [];
  let sum = 0;
  for (let i = 0; i < p; i += 1) {
    sum += candles[i].close;
  }
  if (Number.isFinite(sum)) {
    points.push({ time: candles[p - 1].time, value: sum / p });
  }

  for (let i = p; i < candles.length; i += 1) {
    if ((i - p) % 256 === 255) {
      let exact = 0;
      for (let j = i - p + 1; j <= i; j += 1) {
        exact += candles[j].close;
      }
      sum = exact;
    } else {
      sum += candles[i].close - candles[i - p].close;
    }
    if (Number.isFinite(sum)) {
      points.push({ time: candles[i].time, value: sum / p });
    }
  }
  return points;
}

/**
 * 主图均线（MA / EMA）。
 */
export function computeMovingAverage(
  candles: readonly OhlcClosePoint[],
  type: MaType,
  period: number,
): MaPoint[] {
  const p = Math.round(period);
  if (p < MIN_MA_PERIOD || candles.length < p) return [];
  if (type === 'MA') return computeSma(candles, p);

  const closes = candles.map((bar) => bar.close);
  const emaValues = computeEmaSeries(closes, p);
  const points: MaPoint[] = [];
  for (let i = p - 1; i < candles.length; i += 1) {
    const val = emaValues[i];
    if (val !== null && Number.isFinite(val)) {
      points.push({ time: candles[i].time, value: val });
    }
  }
  return points;
}

/**
 * 布林带 BOLL(20, 2)：
 *   MID   = SMA(close, period)
 *   STD   = sqrt(Σ(close - MID)^2 / period)（总体标准差，与 TradingView / 通达信一致）
 *   UPPER = MID + multiplier * STD
 *   LOWER = MID - multiplier * STD
 */
export function computeBoll(
  candles: readonly OhlcClosePoint[],
  period = 20,
  multiplier = 2,
): BollPoint[] {
  const p = Math.round(period);
  if (p < 2 || !Number.isFinite(multiplier) || multiplier <= 0 || candles.length < p) {
    return [];
  }

  const points: BollPoint[] = [];
  for (let i = p - 1; i < candles.length; i += 1) {
    let sum = 0;
    for (let j = i - p + 1; j <= i; j += 1) {
      sum += candles[j].close;
    }
    const mid = sum / p;
    let sqSum = 0;
    for (let j = i - p + 1; j <= i; j += 1) {
      const diff = candles[j].close - mid;
      sqSum += diff * diff;
    }
    const std = Math.sqrt(sqSum / p);
    if (Number.isFinite(mid) && Number.isFinite(std)) {
      points.push({
        time: candles[i].time,
        upper: mid + multiplier * std,
        mid,
        lower: mid - multiplier * std,
      });
    }
  }
  return points;
}

/**
 * A 股标准 MACD(12, 26, 9)：
 *   DIF  = EMA(close, fast) - EMA(close, slow)
 *   DEA  = EMA(DIF, signal)
 *   MACD = 2 * (DIF - DEA)
 */
export function computeMacd(
  candles: readonly OhlcClosePoint[],
  fast = 12,
  slow = 26,
  signal = 9,
): MacdPoint[] {
  if (fast <= 0 || slow <= 0 || signal <= 0 || candles.length < slow) {
    return [];
  }
  const closes = candles.map((bar) => bar.close);
  const fastEma = computeEmaSeries(closes, fast);
  const slowEma = computeEmaSeries(closes, slow);

  const difValues: number[] = [];
  const difIndices: number[] = [];
  for (let i = slow - 1; i < candles.length; i += 1) {
    const f = fastEma[i];
    const s = slowEma[i];
    if (f === null || s === null) continue;
    difValues.push(f - s);
    difIndices.push(i);
  }

  const deaValues = computeEmaSeries(difValues, signal);
  const points: MacdPoint[] = [];
  for (let j = 0; j < difValues.length; j += 1) {
    const dea = deaValues[j];
    if (dea === null) continue;
    const dif = difValues[j];
    const idx = difIndices[j];
    points.push({
      time: candles[idx].time,
      dif,
      dea,
      macd: (dif - dea) * 2,
    });
  }
  return points;
}

/**
 * 标准 KDJ(9, 3, 3)，采用通达信递推平滑：
 *   SMA(X, N, 1) = (X + (N - 1) * prev) / N
 * K、D 初值 50；高低价差为 0 时 RSV 取中性值 50。
 */
export function computeKdj(
  candles: readonly KdjCandle[],
  period = 9,
  kPeriod = 3,
  dPeriod = 3,
): KdjPoint[] {
  if (period <= 0 || kPeriod <= 0 || dPeriod <= 0 || candles.length < period) {
    return [];
  }
  let k = 50;
  let d = 50;
  const points: KdjPoint[] = [];
  for (let i = period - 1; i < candles.length; i += 1) {
    let high = -Infinity;
    let low = Infinity;
    for (let j = i - period + 1; j <= i; j += 1) {
      const bar = candles[j];
      if (!Number.isFinite(bar.high) || !Number.isFinite(bar.low) || !Number.isFinite(bar.close)) {
        continue;
      }
      if (bar.high > high) high = bar.high;
      if (bar.low < low) low = bar.low;
    }
    const range = high - low;
    const rsv =
      Number.isFinite(range) && range > 0
        ? ((candles[i].close - low) / range) * 100
        : 50;
    k = (rsv + (kPeriod - 1) * k) / kPeriod;
    d = (k + (dPeriod - 1) * d) / dPeriod;
    points.push({
      time: candles[i].time,
      k,
      d,
      j: 3 * k - 2 * d,
    });
  }
  return points;
}

function computeSingleRsi(closes: readonly number[], period: number): (number | null)[] {
  const p = Math.round(period);
  const result: (number | null)[] = new Array(closes.length).fill(null);
  if (p <= 0 || closes.length <= p) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= p; i += 1) {
    const delta = closes[i] - closes[i - 1];
    if (delta > 0) gainSum += delta;
    else lossSum += -delta;
  }

  let avgGain = gainSum / p;
  let avgLoss = lossSum / p;
  const toRsi = (g: number, l: number) => {
    const total = g + l;
    if (total === 0) return 50;
    return (g / total) * 100;
  };
  result[p] = toRsi(avgGain, avgLoss);

  // Wilder / 通达信 SMA(X, N, 1) 递推平滑
  for (let i = p + 1; i < closes.length; i += 1) {
    const delta = closes[i] - closes[i - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    result[i] = toRsi(avgGain, avgLoss);
  }
  return result;
}

/**
 * A 股常用三线 RSI(6, 12, 24)。
 * 只要最短周期（默认 6）具备有效值即开始输出，较长周期未凑齐前为 null。
 */
export function computeRsi(
  candles: readonly OhlcClosePoint[],
  periods: readonly [number, number, number] = [6, 12, 24],
): RsiPoint[] {
  if (candles.length === 0) return [];
  const closes = candles.map((bar) => bar.close);
  const r6 = computeSingleRsi(closes, periods[0]);
  const r12 = computeSingleRsi(closes, periods[1]);
  const r24 = computeSingleRsi(closes, periods[2]);

  const points: RsiPoint[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    if (r6[i] === null && r12[i] === null && r24[i] === null) continue;
    points.push({
      time: candles[i].time,
      rsi6: r6[i],
      rsi12: r12[i],
      rsi24: r24[i],
    });
  }
  return points;
}

export function formatOscillatorValue(value: number | null | undefined): string {
  return value != null && Number.isFinite(value) ? value.toFixed(2) : '—';
}

export function getIndicatorPrecision(samplePrice?: number | null): number {
  if (samplePrice == null || !Number.isFinite(samplePrice) || samplePrice === 0) return 2;
  const abs = Math.abs(samplePrice);
  if (abs >= 100) return 2;
  if (abs >= 10) return 3;
  return 4;
}

export function formatIndicatorValue(value: number, samplePrice?: number | null): string {
  if (!Number.isFinite(value)) return '—';
  const fixed = value.toFixed(getIndicatorPrecision(samplePrice));
  return fixed.replace(/^-(0+(?:\.0+)?)$/, '$1');
}
