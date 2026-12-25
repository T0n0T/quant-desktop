// src/components/detail/chartHelpers.ts
// Lightweight Charts v5 序列数据构造与增量创建/更新辅助函数。

import {
  HistogramSeries,
  LineSeries,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type LineData,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { KLineBar } from '@/types';
import type { ChartPalette } from '@/utils/chartTheme';
import type {
  BollPoint,
  KdjPoint,
  MacdPoint,
  MaPoint,
  RsiPoint,
} from '@/utils/indicators';

export type IndicatorPriceFormat = {
  type: 'price';
  precision: number;
  minMove: number;
};

export const OSCILLATOR_PRICE_FORMAT: IndicatorPriceFormat = {
  type: 'price',
  precision: 2,
  minMove: 0.01,
};

export function buildCandlestickPoint(bar: KLineBar): CandlestickData<UTCTimestamp> {
  return {
    time: bar.time as UTCTimestamp,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
  };
}

export function buildCandlestickData(candles: readonly KLineBar[]): CandlestickData<UTCTimestamp>[] {
  return candles.map(buildCandlestickPoint);
}

export function buildMaLinePoint(point: MaPoint): LineData<UTCTimestamp> {
  return {
    time: point.time as UTCTimestamp,
    value: point.value,
  };
}

export function buildMaLineData(points: readonly MaPoint[]): LineData<UTCTimestamp>[] {
  return points.map(buildMaLinePoint);
}

export function buildBollLineData(
  points: readonly BollPoint[],
  field: 'upper' | 'mid' | 'lower',
): LineData<UTCTimestamp>[] {
  return points.map((pt) => ({
    time: pt.time as UTCTimestamp,
    value: pt[field],
  }));
}

export function buildVolumePoint(
  bar: KLineBar,
  palette: ChartPalette,
): HistogramData<UTCTimestamp> {
  return {
    time: bar.time as UTCTimestamp,
    value: bar.volume,
    color: bar.close >= bar.open ? palette.riseVol : palette.fallVol,
  };
}

export function buildVolumeData(
  candles: readonly KLineBar[],
  palette: ChartPalette,
): HistogramData<UTCTimestamp>[] {
  return candles.map((bar) => buildVolumePoint(bar, palette));
}

export function buildMacdHistPoint(
  point: MacdPoint,
  palette: ChartPalette,
): HistogramData<UTCTimestamp> {
  return {
    time: point.time as UTCTimestamp,
    value: point.macd,
    color: point.macd >= 0 ? palette.riseHist : palette.fallHist,
  };
}

export function buildMacdHistData(
  points: readonly MacdPoint[],
  palette: ChartPalette,
): HistogramData<UTCTimestamp>[] {
  return points.map((pt) => buildMacdHistPoint(pt, palette));
}

export function buildMacdLinePoint(
  point: MacdPoint,
  field: 'dif' | 'dea',
): LineData<UTCTimestamp> {
  return {
    time: point.time as UTCTimestamp,
    value: point[field],
  };
}

export function buildMacdLineData(
  points: readonly MacdPoint[],
  field: 'dif' | 'dea',
): LineData<UTCTimestamp>[] {
  return points.map((pt) => buildMacdLinePoint(pt, field));
}

export function buildKdjLineData(
  points: readonly KdjPoint[],
  field: 'k' | 'd' | 'j',
): LineData<UTCTimestamp>[] {
  return points.map((pt) => ({
    time: pt.time as UTCTimestamp,
    value: pt[field],
  }));
}

export function buildRsiLineData(
  points: readonly RsiPoint[],
  field: 'rsi6' | 'rsi12' | 'rsi24',
): LineData<UTCTimestamp>[] {
  const out: LineData<UTCTimestamp>[] = [];
  for (const pt of points) {
    const value = pt[field];
    if (value !== null && Number.isFinite(value)) {
      out.push({ time: pt.time as UTCTimestamp, value });
    }
  }
  return out;
}

export function upsertHistogramSeries(
  chart: IChartApi,
  current: ISeriesApi<'Histogram'> | null,
  priceFormat: IndicatorPriceFormat,
  paneIndex: number,
): ISeriesApi<'Histogram'> {
  if (current) {
    current.applyOptions({ priceFormat });
    return current;
  }
  return chart.addSeries(
    HistogramSeries,
    {
      priceFormat,
      lastValueVisible: false,
      priceLineVisible: false,
    },
    paneIndex,
  );
}

export function upsertLineSeries(
  chart: IChartApi,
  current: ISeriesApi<'Line'> | null,
  color: string,
  priceFormat: IndicatorPriceFormat | ReturnType<typeof import('@/utils/chartTheme').buildPriceFormat>,
  paneIndex: number,
  lineWidth: 1 | 2 | 3 | 4 = 1,
): ISeriesApi<'Line'> {
  if (current) {
    current.applyOptions({ color, priceFormat, lineWidth });
    return current;
  }
  return chart.addSeries(
    LineSeries,
    {
      color,
      lineWidth,
      priceFormat,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
    },
    paneIndex,
  );
}
