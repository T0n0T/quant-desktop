// src/charts/importedIndicatorLayer.ts
// 统一无代码 JSON 指标与 lightweight-charts v5 之间的渲染适配层：
// - 仅从 `lightweight-charts-indicators/render` 子入口引入 `IndicatorRenderer`；
// - 支持传入宿主买点上下文（BuyPointContext），并把 JSON 声明的动态 `priceLines`
//   渲染为主图水平参考线（createPriceLine），输出统一运行摘要供工具栏展示。

import {
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type SeriesType,
  type Time,
} from 'lightweight-charts';
import type { Bar } from 'oakscriptjs';
import {
  IndicatorRenderer,
  type RenderableIndicator,
} from 'lightweight-charts-indicators/render';
import {
  buildImportedIndicatorRunner,
  type BuyPointContext,
  type ImportedIndicatorRecord,
  type IndicatorRuntimeSummary,
  type QuantIndicatorRunner,
  type ResolvedPriceLine,
} from '@/utils/importedIndicators';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toLwcLineStyle(style: ResolvedPriceLine['style']): LineStyle {
  if (style === 'solid') return LineStyle.Solid;
  if (style === 'dotted') return LineStyle.Dotted;
  return LineStyle.Dashed;
}

export interface ImportedIndicatorLayerOptions {
  /** 目标窗格下标：主图叠加固定 0；预留给未来独立副图指标（pane: "separate"）。 */
  paneIndex?: number;
  /** 未来开放独立副图指标时可设为 true。 */
  allowSeparate?: boolean;
  /** 读取当前标的生效的日 K 买点上下文（未设买点或非日 K 时返回 null）。 */
  getBuyContext?: () => BuyPointContext | null;
}

export interface ImportedIndicatorRenderOutcome {
  error: string | null;
  summary: IndicatorRuntimeSummary | null;
}

/**
 * 承载单个已导入无代码 JSON 指标的计算与绘制生命周期。
 * 所有由它创建的 series / markers / primitives / barColor / priceLines 都在 `clearRenderer()` 中彻底清理。
 */
export class ImportedIndicatorLayer {
  private renderer: IndicatorRenderer | null = null;
  private runner: QuantIndicatorRunner | null = null;
  private entry: RenderableIndicator | null = null;
  private priceLines: IPriceLine[] = [];
  private readonly paneIndex: number;
  private readonly allowSeparate: boolean;
  private readonly getBuyContext: () => BuyPointContext | null;

  constructor(
    private readonly chart: IChartApi,
    private readonly mainSeries: ISeriesApi<'Candlestick'>,
    private readonly getBars: () => Bar[],
    options: ImportedIndicatorLayerOptions = {},
  ) {
    this.paneIndex = options.paneIndex ?? 0;
    this.allowSeparate = options.allowSeparate ?? false;
    this.getBuyContext = options.getBuyContext ?? (() => null);
  }

  /** 替换当前激活指标（不立即绘制，等待 `render()`）。 */
  setIndicator(record: ImportedIndicatorRecord | null): string | null {
    this.clearRenderer();
    this.runner = null;
    this.entry = null;
    if (!record) return null;

    try {
      const runner = buildImportedIndicatorRunner(record.spec);
      if (!runner.overlay && !this.allowSeparate) {
        return '当前仅支持主图指标：JSON 的 pane 需要设为 "price"，或输出主图价格类序列';
      }
      this.runner = runner;
      const def = runner.definition;
      this.entry = {
        overlay: runner.overlay,
        plotConfig: def.plotConfig,
        hlineConfig: def.hlineConfig,
        fillConfig: def.fillConfig,
        arrowConfig: def.arrowConfig,
      };
      return null;
    } catch (error) {
      return `指标定义无效：${errorMessage(error)}`;
    }
  }

  /** 按当前已加载 K 线与买点上下文重算并增量绘制（`reuseSeries: true`）。 */
  render(): ImportedIndicatorRenderOutcome {
    if (!this.runner || !this.entry) {
      this.clearPriceLines();
      return { error: null, summary: null };
    }
    const bars = this.getBars();
    if (bars.length === 0) {
      this.clearPriceLines();
      return { error: null, summary: null };
    }

    try {
      const inputs = this.runner.definition.defaultInputs;
      const buyContext = this.getBuyContext();
      const { result, summary } = this.runner.calculate(bars, inputs, buyContext);
      if (!this.renderer) {
        this.renderer = new IndicatorRenderer(this.chart, {
          paneIndex: this.entry.overlay ? 0 : this.paneIndex,
          mainSeries: this.mainSeries as unknown as ISeriesApi<SeriesType, Time>,
        });
      }
      this.renderer.render(this.entry, result, bars, {
        inputs,
        reuseSeries: true,
      });
      this.syncPriceLines(summary.priceLines);
      return { error: null, summary };
    } catch (error) {
      this.clearRenderer();
      return { error: `公式运行失败：${errorMessage(error)}`, summary: null };
    }
  }

  /** 释放已绘制图形但保留指标定义（换股/换周期重置数据时调用）。 */
  resetRenderer(): void {
    this.clearRenderer();
  }

  dispose(): void {
    this.clearRenderer();
    this.runner = null;
    this.entry = null;
  }

  private syncPriceLines(lines: readonly ResolvedPriceLine[]): void {
    this.clearPriceLines();
    for (const pl of lines) {
      if (!Number.isFinite(pl.price) || pl.price <= 0) continue;
      const handle = this.mainSeries.createPriceLine({
        price: pl.price,
        color: pl.color,
        lineWidth: 1,
        lineStyle: toLwcLineStyle(pl.style),
        axisLabelVisible: true,
        title: pl.title,
      });
      this.priceLines.push(handle);
    }
  }

  private clearPriceLines(): void {
    for (const line of this.priceLines) {
      this.mainSeries.removePriceLine(line);
    }
    this.priceLines = [];
  }

  private clearRenderer(): void {
    this.clearPriceLines();
    if (this.renderer) {
      this.renderer.clear();
      this.renderer = null;
    }
  }
}
