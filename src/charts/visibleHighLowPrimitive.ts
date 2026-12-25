// src/charts/visibleHighLowPrimitive.ts
// 轻量级 lightweight-charts v5 Series Primitive：在主图可视区间内动态标注最高价与最低价。
// 滚动/缩放/换股时自动重算，与 IndicatorRenderer 的 marker 插件完全独立、互不冲突。

import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { KLineBar } from '@/types';
import { formatPrice } from '@/utils/format';

interface HighLowLabel {
  x: number;
  y: number;
  text: string;
  isHigh: boolean;
}

class HighLowPaneRenderer implements IPrimitivePaneRenderer {
  constructor(
    private readonly labels: readonly HighLowLabel[],
    private readonly color: string,
  ) {}

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    if (this.labels.length === 0) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      ctx.font = '500 10px "JetBrains Mono", "Cascadia Code", "Consolas", monospace';
      ctx.fillStyle = this.color;
      ctx.strokeStyle = this.color;
      ctx.lineWidth = 1;
      ctx.textBaseline = 'middle';

      const tickLen = 10;
      const gap = 3;
      const padEdge = 6;

      for (const item of this.labels) {
        const textWidth = ctx.measureText(item.text).width;
        const neededRight = item.x + tickLen + gap + textWidth + padEdge;
        const drawLeft = neededRight > mediaSize.width;

        const y = Math.max(10, Math.min(mediaSize.height - 10, item.y));
        const x1 = item.x;
        const x2 = drawLeft ? item.x - tickLen : item.x + tickLen;

        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.stroke();

        ctx.textAlign = drawLeft ? 'right' : 'left';
        ctx.fillText(item.text, drawLeft ? x2 - gap : x2 + gap, y);
      }

      ctx.restore();
    });
  }
}

class HighLowPaneView implements IPrimitivePaneView {
  private labels: HighLowLabel[] = [];
  private color = '#7a828f';

  update(labels: HighLowLabel[], color: string): void {
    this.labels = labels;
    this.color = color;
  }

  zOrder(): 'top' {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer {
    return new HighLowPaneRenderer(this.labels, this.color);
  }
}

export class VisibleHighLowPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly view = new HighLowPaneView();
  private readonly views: readonly IPrimitivePaneView[] = [this.view];

  private precision = 2;
  private color = '#7a828f';

  constructor(private readonly getBars: () => readonly KLineBar[]) {}

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  setStyle(color: string, precision: number): void {
    this.color = color;
    this.precision = precision;
    this.requestUpdate?.();
  }

  refresh(): void {
    this.requestUpdate?.();
  }

  updateAllViews(): void {
    if (!this.chart || !this.series) {
      this.view.update([], this.color);
      return;
    }
    const bars = this.getBars();
    if (bars.length === 0) {
      this.view.update([], this.color);
      return;
    }

    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) {
      this.view.update([], this.color);
      return;
    }

    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(bars.length - 1, Math.ceil(range.to));
    if (from > to) {
      this.view.update([], this.color);
      return;
    }

    let maxIdx = from;
    let minIdx = from;
    let maxHigh = bars[from].high;
    let minLow = bars[from].low;

    for (let i = from + 1; i <= to; i += 1) {
      const bar = bars[i];
      if (bar.high > maxHigh) {
        maxHigh = bar.high;
        maxIdx = i;
      }
      if (bar.low < minLow) {
        minLow = bar.low;
        minIdx = i;
      }
    }

    const labels: HighLowLabel[] = [];
    const timeScale = this.chart.timeScale();

    const highX = timeScale.logicalToCoordinate(maxIdx as Logical);
    const highY = this.series.priceToCoordinate(maxHigh);
    if (highX !== null && highY !== null) {
      labels.push({
        x: highX,
        y: highY,
        text: formatPrice(maxHigh, '--', this.precision),
        isHigh: true,
      });
    }

    const lowX = timeScale.logicalToCoordinate(minIdx as Logical);
    const lowY = this.series.priceToCoordinate(minLow);
    if (lowX !== null && lowY !== null && (minIdx !== maxIdx || Math.abs(lowY - (highY ?? 0)) > 12)) {
      labels.push({
        x: lowX,
        y: lowY,
        text: formatPrice(minLow, '--', this.precision),
        isHigh: false,
      });
    }

    this.view.update(labels, this.color);
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }
}
