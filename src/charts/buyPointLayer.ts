// src/charts/buyPointLayer.ts
// 独立的「买点标注」主图叠层：
// - 只负责绘制用户为当前股票设定的买入点（蓝色「买」箭头 + 「买入」成本虚线），
//   不含任何硬编码退出规则；
// - 无论是否开启自定义主图 JSON 公式，只要设了买点即可独立清晰展示。

import {
  createSeriesMarkers,
  LineStyle,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Time,
} from 'lightweight-charts';

export interface BuyPointRenderTarget {
  buyBarTime: number;
  buyPrice: number;
}

export class BuyPointLayer {
  private markersPlugin: ISeriesMarkersPluginApi<Time> | null = null;
  private costLine: IPriceLine | null = null;

  constructor(private readonly candleSeries: ISeriesApi<'Candlestick'>) {}

  render(target: BuyPointRenderTarget | null): void {
    this.clearCostLine();

    if (!target || !Number.isFinite(target.buyPrice) || target.buyPrice <= 0) {
      this.markersPlugin?.setMarkers([]);
      return;
    }

    const markers = [
      {
        time: target.buyBarTime as Time,
        position: 'belowBar' as const,
        shape: 'arrowUp' as const,
        color: '#2563eb',
        text: '买',
        size: 1,
      },
    ];

    if (!this.markersPlugin) {
      this.markersPlugin = createSeriesMarkers(this.candleSeries, markers);
    } else {
      this.markersPlugin.setMarkers(markers);
    }

    this.costLine = this.candleSeries.createPriceLine({
      price: target.buyPrice,
      color: '#3b82f6',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      axisLabelVisible: true,
      title: '买入',
    });
  }

  clear(): void {
    this.clearCostLine();
    this.markersPlugin?.setMarkers([]);
  }

  dispose(): void {
    this.clearCostLine();
    if (this.markersPlugin) {
      this.markersPlugin.detach();
      this.markersPlugin = null;
    }
  }

  private clearCostLine(): void {
    if (this.costLine) {
      this.candleSeries.removePriceLine(this.costLine);
      this.costLine = null;
    }
  }
}
