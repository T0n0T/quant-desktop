// src/composables/useChart.ts
// K 线图 composable（lightweight-charts v5 单库栈）：
// - 主图蜡烛 + 可视区高低价 primitive + MA/EMA 均线 + 可选 BOLL + 解耦 JSON 主图公式
// - 多选副图（VOL / MACD / KDJ / RSI 0–4 格独立窗格，支持中线拖拽调高）
// - 完整 A 股并发护栏：AbortController + dataEpoch、canPageHistory、去重、失败停翻页与停旧定时器

import { computed, onUnmounted, ref, unref, watch, type MaybeRef, type Ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import {
  CandlestickSeries,
  createChart,
  HistogramSeries,
  LineSeries,
  type IChartApi,
  type IPaneApi,
  type ISeriesApi,
  type LogicalRange,
  type MouseEventParams,
  type Time,
} from 'lightweight-charts';
import type { KLineBar, KLineData, PeriodType } from '@/types';
import { useSettingsStore } from '@/stores/settings';
import { useChartPrefsStore } from '@/stores/chartPrefs';
import { VisibleHighLowPrimitive } from '@/charts/visibleHighLowPrimitive';
import { PaneLegendPrimitive, type PaneLegendSegment } from '@/charts/paneLegendPrimitive';
import { useKlineBuyPoint } from '@/composables/useKlineBuyPoint';
import { useKlineImportedIndicators } from '@/composables/useKlineImportedIndicators';
import { isMinuteK, minuteKSpan } from '@/composables/minutePeriod';
import { formatQuoteVolume } from '@/utils/format';
import {
  buildCandlestickData,
  buildCandlestickPoint,
  buildBollLineData,
  buildKdjLineData,
  buildMacdHistData,
  buildMacdLineData,
  buildMaLineData,
  buildRsiLineData,
  buildVolumeData,
  buildVolumePoint,
  OSCILLATOR_PRICE_FORMAT,
  upsertHistogramSeries,
  upsertLineSeries,
} from '@/components/detail/chartHelpers';
import {
  buildChartThemeOptions,
  buildPriceFormat,
  detectBarsPrecision,
  resolveChartPalette,
  type ChartPalette,
} from '@/utils/chartTheme';
import {
  computeBoll,
  computeKdj,
  computeMacd,
  computeMovingAverage,
  computeRsi,
  formatIndicatorValue,
  formatOscillatorValue,
  getIndicatorPrecision,
  type BollPoint,
  type KdjPoint,
  type MacdPoint,
  type MaLineConfig,
  type MaPoint,
  type RsiPoint,
} from '@/utils/indicators';
import {
  formatWallSecMinuteStamp,
  parseKLineDateToWallSec,
  previousWallSecDate,
} from '@/utils/klineTime';

export interface MaLegendItem {
  cfg: MaLineConfig;
  label: string;
  value: number | null;
}

export function useChart(options: {
  chartRef: Ref<HTMLElement | null>;
  code: MaybeRef<string>;
  market: MaybeRef<string>;
  name?: MaybeRef<string>;
}) {
  const settings = useSettingsStore();
  const chartPrefs = useChartPrefsStore();

  const loading = ref(false);
  const loadingOlder = ref(false);
  const reachedEarliest = ref(false);
  const error = ref('');
  const currentPeriod = ref<PeriodType>('daily');
  const pricePrecision = ref(2);

  // 累积全部已加载的 K 线（严格按时间升序去重）
  const allData = ref<KLineBar[]>([]);
  const hasMoreForward = ref(true);

  const hoveredBar = ref<KLineBar | null>(null);
  const latestBar = ref<KLineBar | null>(null);
  const indicatorDataVersion = ref(0);

  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<'Candlestick'> | null = null;
  let highLowPrimitive: VisibleHighLowPrimitive | null = null;
  let volLegendPrimitive: PaneLegendPrimitive | null = null;
  let macdLegendPrimitive: PaneLegendPrimitive | null = null;
  let kdjLegendPrimitive: PaneLegendPrimitive | null = null;
  let rsiLegendPrimitive: PaneLegendPrimitive | null = null;

  let volumePane: IPaneApi<Time> | null = null;
  let macdPane: IPaneApi<Time> | null = null;
  let kdjPane: IPaneApi<Time> | null = null;
  let rsiPane: IPaneApi<Time> | null = null;

  let volumeSeries: ISeriesApi<'Histogram'> | null = null;
  let macdHistSeries: ISeriesApi<'Histogram'> | null = null;
  let macdDifSeries: ISeriesApi<'Line'> | null = null;
  let macdDeaSeries: ISeriesApi<'Line'> | null = null;
  let kdjKSeries: ISeriesApi<'Line'> | null = null;
  let kdjDSeries: ISeriesApi<'Line'> | null = null;
  let kdjJSeries: ISeriesApi<'Line'> | null = null;
  let rsi6Series: ISeriesApi<'Line'> | null = null;
  let rsi12Series: ISeriesApi<'Line'> | null = null;
  let rsi24Series: ISeriesApi<'Line'> | null = null;

  let bollUpperSeries: ISeriesApi<'Line'> | null = null;
  let bollMidSeries: ISeriesApi<'Line'> | null = null;
  let bollLowerSeries: ISeriesApi<'Line'> | null = null;

  const maSeriesMap = new Map<string, ISeriesApi<'Line'>>();
  const maPointsMap = new Map<string, MaPoint[]>();
  const maByTimeMap = new Map<string, Map<number, number>>();

  let barByTimeMap = new Map<number, KLineBar>();
  let bollPoints: BollPoint[] = [];
  let bollByTimeMap = new Map<number, BollPoint>();
  let macdPoints: MacdPoint[] = [];
  let macdByTimeMap = new Map<number, MacdPoint>();
  let kdjPoints: KdjPoint[] = [];
  let kdjByTimeMap = new Map<number, KdjPoint>();
  let rsiPoints: RsiPoint[] = [];
  let rsiByTimeMap = new Map<number, RsiPoint>();

  let appliedSubPaneLayoutKey = '';
  let resizeObserver: ResizeObserver | null = null;
  let resizeRaf = 0;

  // 并发护栏
  let abortController: AbortController | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let dataEpoch = 0;
  let lastLoadKey = '';
  let suppressRangeLoad = false;
  let rangeRafId: number | null = null;

  const buyPoint = useKlineBuyPoint({
    code: options.code,
    market: options.market,
    period: currentPeriod,
    bars: allData,
  });
  const imported = useKlineImportedIndicators(
    () => allData.value,
    buyPoint.activeBuyContext,
    () => {
      const palette = currentPalette();
      return { up: palette.rise, down: palette.fall };
    },
  );

  const hasCandles = computed(() => allData.value.length > 0);
  const displayBar = computed(() => hoveredBar.value ?? latestBar.value);

  const displayBoll = computed<BollPoint | null>(() => {
    void indicatorDataVersion.value;
    const bar = displayBar.value;
    if (bar) return bollByTimeMap.get(bar.time) ?? null;
    return bollPoints.length > 0 ? bollPoints[bollPoints.length - 1] : null;
  });

  const displayMacd = computed<MacdPoint | null>(() => {
    void indicatorDataVersion.value;
    const bar = displayBar.value;
    if (bar) return macdByTimeMap.get(bar.time) ?? null;
    return macdPoints.length > 0 ? macdPoints[macdPoints.length - 1] : null;
  });

  const displayKdj = computed<KdjPoint | null>(() => {
    void indicatorDataVersion.value;
    const bar = displayBar.value;
    if (bar) return kdjByTimeMap.get(bar.time) ?? null;
    return kdjPoints.length > 0 ? kdjPoints[kdjPoints.length - 1] : null;
  });

  const displayRsi = computed<RsiPoint | null>(() => {
    void indicatorDataVersion.value;
    const bar = displayBar.value;
    if (bar) return rsiByTimeMap.get(bar.time) ?? null;
    return rsiPoints.length > 0 ? rsiPoints[rsiPoints.length - 1] : null;
  });

  const maLegendItems = computed<MaLegendItem[]>(() => {
    void indicatorDataVersion.value;
    const refBar = displayBar.value;
    return chartPrefs.maLines.map((cfg) => ({
      cfg,
      label: `${cfg.type}${cfg.period}`,
      value:
        cfg.enabled && refBar
          ? (maByTimeMap.get(cfg.id)?.get(refBar.time) ?? null)
          : null,
    }));
  });

  // ---- 辅助函数 ----

  function currentPalette(): ChartPalette {
    return resolveChartPalette(settings.theme, settings.colorScheme);
  }

  /**
   * 当前周期 + 数据源/市场能否向前翻页。
   * 腾讯/新浪分钟接口不认 `end_date`，只有 yahoo_tdx 的 CN 走通达信可真正分页。
   */
  function canPageHistory(period: PeriodType): boolean {
    if (settings.activeDatasource === 'sina') return false;
    if (minuteKSpan(period) === null) return true;
    return (
      settings.activeDatasource === 'yahoo_tdx' &&
      unref(options.market).toUpperCase() === 'CN'
    );
  }

  function mapKLineToBars(data: KLineData[]): KLineBar[] {
    const byTime = new Map<number, KLineBar>();
    for (const d of data) {
      const time = parseKLineDateToWallSec(d.date);
      if (time <= 0) continue;
      if (
        !Number.isFinite(d.open) ||
        !Number.isFinite(d.high) ||
        !Number.isFinite(d.low) ||
        !Number.isFinite(d.close)
      ) {
        continue;
      }
      byTime.set(time, {
        time,
        open: d.open,
        high: d.high,
        low: d.low,
        close: d.close,
        volume: Number.isFinite(d.volume) ? d.volume : 0,
      });
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  }

  function rebuildBarLookup(bars: readonly KLineBar[]) {
    barByTimeMap = new Map(bars.map((bar) => [bar.time, bar]));
    latestBar.value = bars.length > 0 ? bars[bars.length - 1] : null;
    if (hoveredBar.value) {
      hoveredBar.value = barByTimeMap.get(hoveredBar.value.time) ?? null;
    }
  }

  function recomputeAllIndicators(bars: readonly KLineBar[]) {
    maPointsMap.clear();
    maByTimeMap.clear();
    for (const cfg of chartPrefs.maLines) {
      if (!cfg.enabled) continue;
      const pts = computeMovingAverage(bars, cfg.type, cfg.period);
      maPointsMap.set(cfg.id, pts);
      maByTimeMap.set(cfg.id, new Map(pts.map((pt) => [pt.time, pt.value])));
    }

    bollPoints = computeBoll(bars, 20, 2);
    bollByTimeMap = new Map(bollPoints.map((pt) => [pt.time, pt]));

    macdPoints = computeMacd(bars, 12, 26, 9);
    macdByTimeMap = new Map(macdPoints.map((pt) => [pt.time, pt]));

    kdjPoints = computeKdj(bars, 9, 3, 3);
    kdjByTimeMap = new Map(kdjPoints.map((pt) => [pt.time, pt]));

    rsiPoints = computeRsi(bars, [6, 12, 24]);
    rsiByTimeMap = new Map(rsiPoints.map((pt) => [pt.time, pt]));

    indicatorDataVersion.value += 1;
  }

  // ---- Range suppression（避免 init/prepend/切样式重入触发翻页）----

  function cancelPendingRangeCheck() {
    if (rangeRafId !== null) {
      cancelAnimationFrame(rangeRafId);
      rangeRafId = null;
    }
  }

  function beginRangeSuppression() {
    suppressRangeLoad = true;
  }

  function releaseRangeSuppressionAndRecheck(expectedEpoch: number) {
    cancelPendingRangeCheck();
    if (typeof requestAnimationFrame === 'undefined') {
      suppressRangeLoad = false;
      return;
    }
    rangeRafId = requestAnimationFrame(() => {
      rangeRafId = null;
      if (expectedEpoch !== dataEpoch) return;
      suppressRangeLoad = false;
      const range = chart?.timeScale().getVisibleLogicalRange() ?? null;
      if (
        range !== null &&
        range.from <= 25 &&
        hasMoreForward.value &&
        !loading.value &&
        !loadingOlder.value &&
        allData.value.length > 0
      ) {
        void loadMoreHistory();
      }
    });
  }

  function handleVisibleLogicalRangeChange(range: LogicalRange | null) {
    if (
      suppressRangeLoad ||
      loading.value ||
      loadingOlder.value ||
      !hasMoreForward.value ||
      allData.value.length === 0 ||
      range === null ||
      range.from > 25
    ) {
      return;
    }
    void loadMoreHistory();
  }

  // ---- 图表系列与窗格同步 ----

  function applyPriceAndTimeOptions() {
    if (!chart || !candleSeries) return;
    const palette = currentPalette();
    const precision = detectBarsPrecision(allData.value, unref(options.code));
    pricePrecision.value = precision;
    const priceFormat = buildPriceFormat(precision);

    candleSeries.applyOptions({
      upColor: palette.rise,
      downColor: palette.fall,
      wickUpColor: palette.rise,
      wickDownColor: palette.fall,
      borderVisible: false,
      priceFormat,
    });
    highLowPrimitive?.setStyle(palette.highLowText, precision);

    for (const series of maSeriesMap.values()) {
      series.applyOptions({ priceFormat });
    }
    bollUpperSeries?.applyOptions({ priceFormat, color: palette.bollUpper });
    bollMidSeries?.applyOptions({ priceFormat, color: palette.bollMid });
    bollLowerSeries?.applyOptions({ priceFormat, color: palette.bollLower });

    chart.timeScale().applyOptions({
      timeVisible: isMinuteK(currentPeriod.value),
      secondsVisible: false,
      borderColor: palette.border,
    });
  }

  function ensureSubPanes() {
    if (!chart) return;
    if (!volumePane) {
      volumePane = chart.addPane(true);
      volumePane.setPreserveEmptyPane(true);
    }
    if (!macdPane) {
      macdPane = chart.addPane(true);
      macdPane.setPreserveEmptyPane(true);
    }
    if (!kdjPane) {
      kdjPane = chart.addPane(true);
      kdjPane.setPreserveEmptyPane(true);
    }
    if (!rsiPane) {
      rsiPane = chart.addPane(true);
      rsiPane.setPreserveEmptyPane(true);
    }
  }

  function applySubPaneLayout() {
    if (!chart || !volumePane || !macdPane || !kdjPane || !rsiPane) return;
    const enabled = chartPrefs.subIndicators;
    volumePane.setVisible(enabled.includes('VOL'));
    macdPane.setVisible(enabled.includes('MACD'));
    kdjPane.setVisible(enabled.includes('KDJ'));
    rsiPane.setVisible(enabled.includes('RSI'));

    const layoutKey = enabled.join(',');
    if (layoutKey === appliedSubPaneLayoutKey) return;
    appliedSubPaneLayoutKey = layoutKey;

    // 仅在启用的副图集合变化时重新分配比例，保留用户手工拖拽中线的高度
    const mainStretch = enabled.length >= 3 ? 3.2 : 3.6;
    chart.panes()[0]?.setStretchFactor(mainStretch);
    volumePane.setStretchFactor(1);
    macdPane.setStretchFactor(1);
    kdjPane.setStretchFactor(1);
    rsiPane.setStretchFactor(1);
  }

  function syncMaSeries() {
    if (!chart) return;
    const enabledLines = chartPrefs.maLines.filter((line) => line.enabled);
    const enabledIds = new Set(enabledLines.map((line) => line.id));

    for (const [id, series] of Array.from(maSeriesMap.entries())) {
      if (!enabledIds.has(id)) {
        chart.removeSeries(series);
        maSeriesMap.delete(id);
      }
    }

    const priceFormat = buildPriceFormat(pricePrecision.value);
    for (const cfg of enabledLines) {
      let series = maSeriesMap.get(cfg.id);
      if (!series) {
        series = chart.addSeries(
          LineSeries,
          {
            color: cfg.color,
            lineWidth: 1,
            priceFormat,
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
          },
          0,
        );
        maSeriesMap.set(cfg.id, series);
      } else {
        series.applyOptions({ color: cfg.color, priceFormat });
      }
      series.setData(buildMaLineData(maPointsMap.get(cfg.id) ?? []));
    }
  }

  function removeBollSeries() {
    if (!chart) return;
    if (bollUpperSeries) {
      chart.removeSeries(bollUpperSeries);
      bollUpperSeries = null;
    }
    if (bollMidSeries) {
      chart.removeSeries(bollMidSeries);
      bollMidSeries = null;
    }
    if (bollLowerSeries) {
      chart.removeSeries(bollLowerSeries);
      bollLowerSeries = null;
    }
  }

  function syncBollSeries(palette: ChartPalette) {
    if (!chart) return;
    if (!chartPrefs.showBoll) {
      removeBollSeries();
      return;
    }
    const priceFormat = buildPriceFormat(pricePrecision.value);
    bollUpperSeries = upsertLineSeries(chart, bollUpperSeries, palette.bollUpper, priceFormat, 0);
    bollMidSeries = upsertLineSeries(chart, bollMidSeries, palette.bollMid, priceFormat, 0);
    bollLowerSeries = upsertLineSeries(chart, bollLowerSeries, palette.bollLower, priceFormat, 0);
    bollUpperSeries.setData(buildBollLineData(bollPoints, 'upper'));
    bollMidSeries.setData(buildBollLineData(bollPoints, 'mid'));
    bollLowerSeries.setData(buildBollLineData(bollPoints, 'lower'));
  }

  function syncSubSeriesData(palette: ChartPalette) {
    if (!chart) return;
    ensureSubPanes();
    applySubPaneLayout();
    if (!volumePane || !macdPane || !kdjPane || !rsiPane) return;

    const bars = allData.value;

    // 1. VOL
    const volPaneIdx = volumePane.paneIndex();
    if (!volumeSeries) {
      volumeSeries = chart.addSeries(
        HistogramSeries,
        {
          priceFormat: { type: 'volume' },
          lastValueVisible: false,
          priceLineVisible: false,
        },
        volPaneIdx,
      );
      volLegendPrimitive = new PaneLegendPrimitive();
      volumeSeries.attachPrimitive(volLegendPrimitive);
    }
    volumeSeries.priceScale().applyOptions({
      autoScale: true,
      borderVisible: false,
      scaleMargins: { top: 0.24, bottom: 0.04 },
    });
    volumeSeries.setData(buildVolumeData(bars, palette));

    // 2. MACD(12, 26, 9)
    const macdPaneIdx = macdPane.paneIndex();
    const macdPrec = getIndicatorPrecision(latestBar.value?.close);
    const macdFormat = {
      type: 'price' as const,
      precision: macdPrec,
      minMove: Number((1 / Math.pow(10, macdPrec)).toFixed(macdPrec)),
    };
    const isNewMacd = !macdHistSeries;
    macdHistSeries = upsertHistogramSeries(chart, macdHistSeries, macdFormat, macdPaneIdx);
    if (isNewMacd) {
      macdLegendPrimitive = new PaneLegendPrimitive();
      macdHistSeries.attachPrimitive(macdLegendPrimitive);
    }
    macdHistSeries.priceScale().applyOptions({
      autoScale: true,
      borderVisible: false,
      scaleMargins: { top: 0.24, bottom: 0.1 },
    });
    macdDifSeries = upsertLineSeries(chart, macdDifSeries, palette.macdDif, macdFormat, macdPaneIdx);
    macdDeaSeries = upsertLineSeries(chart, macdDeaSeries, palette.macdDea, macdFormat, macdPaneIdx);
    macdHistSeries.setData(buildMacdHistData(macdPoints, palette));
    macdDifSeries.setData(buildMacdLineData(macdPoints, 'dif'));
    macdDeaSeries.setData(buildMacdLineData(macdPoints, 'dea'));

    // 3. KDJ(9, 3, 3)
    const kdjPaneIdx = kdjPane.paneIndex();
    const isNewKdj = !kdjKSeries;
    kdjKSeries = upsertLineSeries(chart, kdjKSeries, palette.kdjK, OSCILLATOR_PRICE_FORMAT, kdjPaneIdx);
    if (isNewKdj) {
      kdjLegendPrimitive = new PaneLegendPrimitive();
      kdjKSeries.attachPrimitive(kdjLegendPrimitive);
    }
    kdjDSeries = upsertLineSeries(chart, kdjDSeries, palette.kdjD, OSCILLATOR_PRICE_FORMAT, kdjPaneIdx);
    kdjJSeries = upsertLineSeries(chart, kdjJSeries, palette.kdjJ, OSCILLATOR_PRICE_FORMAT, kdjPaneIdx);
    kdjKSeries.priceScale().applyOptions({
      autoScale: true,
      borderVisible: false,
      scaleMargins: { top: 0.24, bottom: 0.1 },
    });
    kdjKSeries.setData(buildKdjLineData(kdjPoints, 'k'));
    kdjDSeries.setData(buildKdjLineData(kdjPoints, 'd'));
    kdjJSeries.setData(buildKdjLineData(kdjPoints, 'j'));

    // 4. RSI(6, 12, 24)
    const rsiPaneIdx = rsiPane.paneIndex();
    const isNewRsi = !rsi6Series;
    rsi6Series = upsertLineSeries(chart, rsi6Series, palette.rsi6, OSCILLATOR_PRICE_FORMAT, rsiPaneIdx);
    if (isNewRsi) {
      rsiLegendPrimitive = new PaneLegendPrimitive();
      rsi6Series.attachPrimitive(rsiLegendPrimitive);
    }
    rsi12Series = upsertLineSeries(chart, rsi12Series, palette.rsi12, OSCILLATOR_PRICE_FORMAT, rsiPaneIdx);
    rsi24Series = upsertLineSeries(chart, rsi24Series, palette.rsi24, OSCILLATOR_PRICE_FORMAT, rsiPaneIdx);
    rsi6Series.priceScale().applyOptions({
      autoScale: true,
      borderVisible: false,
      scaleMargins: { top: 0.24, bottom: 0.1 },
    });
    rsi6Series.setData(buildRsiLineData(rsiPoints, 'rsi6'));
    rsi12Series.setData(buildRsiLineData(rsiPoints, 'rsi12'));
    rsi24Series.setData(buildRsiLineData(rsiPoints, 'rsi24'));

    updateSubPaneLegends(palette);
  }

  function updateSubPaneLegends(palette = currentPalette()) {
    const isDark = settings.theme === 'dark';
    const bg = isDark ? 'rgba(0, 0, 0, 0.72)' : 'rgba(255, 255, 255, 0.84)';
    const titleColor = isDark ? '#c2c8d1' : '#3b424d';
    const labelColor = palette.text;
    const valueColor = isDark ? '#f3f5f8' : '#111318';

    const bar = displayBar.value;
    const market = unref(options.market);

    if (volLegendPrimitive) {
      const segs: PaneLegendSegment[] = [
        { text: 'VOL', color: titleColor, bold: true },
        {
          text: bar ? formatQuoteVolume(bar.volume, market) : '—',
          color: bar ? (bar.close >= bar.open ? palette.rise : palette.fall) : labelColor,
          bold: true,
          gap: 5,
        },
      ];
      volLegendPrimitive.setContent(segs, bg);
    }

    if (macdLegendPrimitive) {
      const macd = displayMacd.value;
      const sampleClose = latestBar.value?.close;
      const segs: PaneLegendSegment[] = [{ text: 'MACD(12,26,9)', color: titleColor, bold: true }];
      if (macd) {
        segs.push(
          { text: 'DIF', color: labelColor, gap: 7 },
          { text: formatIndicatorValue(macd.dif, sampleClose), color: palette.macdDif, bold: true, gap: 3 },
          { text: 'DEA', color: labelColor, gap: 7 },
          { text: formatIndicatorValue(macd.dea, sampleClose), color: palette.macdDea, bold: true, gap: 3 },
          { text: 'MACD', color: labelColor, gap: 7 },
          {
            text: formatIndicatorValue(macd.macd, sampleClose),
            color: macd.macd >= 0 ? palette.rise : palette.fall,
            bold: true,
            gap: 3,
          },
        );
      } else {
        segs.push({ text: '—', color: labelColor, gap: 5 });
      }
      macdLegendPrimitive.setContent(segs, bg);
    }

    if (kdjLegendPrimitive) {
      const kdj = displayKdj.value;
      const segs: PaneLegendSegment[] = [{ text: 'KDJ(9,3,3)', color: titleColor, bold: true }];
      if (kdj) {
        segs.push(
          { text: 'K', color: labelColor, gap: 7 },
          { text: formatOscillatorValue(kdj.k), color: palette.kdjK, bold: true, gap: 3 },
          { text: 'D', color: labelColor, gap: 7 },
          { text: formatOscillatorValue(kdj.d), color: palette.kdjD, bold: true, gap: 3 },
          { text: 'J', color: labelColor, gap: 7 },
          { text: formatOscillatorValue(kdj.j), color: palette.kdjJ, bold: true, gap: 3 },
        );
      } else {
        segs.push({ text: '—', color: labelColor, gap: 5 });
      }
      kdjLegendPrimitive.setContent(segs, bg);
    }

    if (rsiLegendPrimitive) {
      const rsi = displayRsi.value;
      const segs: PaneLegendSegment[] = [{ text: 'RSI(6,12,24)', color: titleColor, bold: true }];
      if (rsi) {
        segs.push(
          { text: '6', color: labelColor, gap: 7 },
          { text: formatOscillatorValue(rsi.rsi6), color: palette.rsi6, bold: true, gap: 3 },
          { text: '12', color: labelColor, gap: 7 },
          { text: formatOscillatorValue(rsi.rsi12), color: palette.rsi12, bold: true, gap: 3 },
          { text: '24', color: labelColor, gap: 7 },
          { text: formatOscillatorValue(rsi.rsi24), color: palette.rsi24, bold: true, gap: 3 },
        );
      } else {
        segs.push({ text: '—', color: valueColor, gap: 5 });
      }
      rsiLegendPrimitive.setContent(segs, bg);
    }
  }

  function syncAllSeries() {
    if (!chart || !candleSeries) return;
    const palette = currentPalette();
    candleSeries.setData(buildCandlestickData(allData.value));
    syncMaSeries();
    syncBollSeries(palette);
    syncSubSeriesData(palette);
    imported.renderImportedIndicator();
    buyPoint.renderLayer();
    highLowPrimitive?.refresh();
  }

  function clearAllSeriesData() {
    candleSeries?.setData([]);
    for (const series of maSeriesMap.values()) series.setData([]);
    bollUpperSeries?.setData([]);
    bollMidSeries?.setData([]);
    bollLowerSeries?.setData([]);
    volumeSeries?.setData([]);
    macdHistSeries?.setData([]);
    macdDifSeries?.setData([]);
    macdDeaSeries?.setData([]);
    kdjKSeries?.setData([]);
    kdjDSeries?.setData([]);
    kdjJSeries?.setData([]);
    rsi6Series?.setData([]);
    rsi12Series?.setData([]);
    rsi24Series?.setData([]);
    imported.resetImportedRenderer();
    buyPoint.resetLayer();
    highLowPrimitive?.refresh();
    updateSubPaneLegends();
  }

  function handleCrosshairMove(param: MouseEventParams<Time>) {
    if (!param.time || typeof param.time !== 'number') {
      hoveredBar.value = null;
      updateSubPaneLegends();
      return;
    }
    hoveredBar.value = barByTimeMap.get(param.time) ?? null;
    updateSubPaneLegends();
  }

  // ---- 前向翻页历史数据 ----

  async function loadMoreHistory(): Promise<KLineBar[]> {
    const epoch = dataEpoch;
    if (!hasMoreForward.value || loading.value || loadingOlder.value) return [];
    if (!canPageHistory(currentPeriod.value)) {
      hasMoreForward.value = false;
      return [];
    }

    const earliest = allData.value[0];
    if (!earliest) {
      hasMoreForward.value = false;
      return [];
    }

    loadingOlder.value = true;
    try {
      const endDate =
        minuteKSpan(currentPeriod.value) !== null
          ? formatWallSecMinuteStamp(earliest.time)
          : previousWallSecDate(earliest.time);
      const count = 200;
      const data = await invoke<KLineData[]>('get_kline', {
        code: unref(options.code),
        market: unref(options.market),
        period: currentPeriod.value,
        endDate,
        count,
      });

      // 切股/切周期后旧请求才回来：直接丢弃，不改 allData，不碰图表
      if (epoch !== dataEpoch) return [];

      const incoming = mapKLineToBars(data);
      const existing = new Set(allData.value.map((d) => d.time));
      const uniqueBars = incoming.filter((d) => !existing.has(d.time));

      if (uniqueBars.length > 0) {
        const prevRange = chart?.timeScale().getVisibleLogicalRange() ?? null;
        const merged = [...uniqueBars, ...allData.value].sort((a, b) => a.time - b.time);
        // 计算真正落在原首根之前的条数以精准保持视口不跳动
        let prependedBeforeFirst = 0;
        for (const bar of uniqueBars) {
          if (bar.time < earliest.time) prependedBeforeFirst += 1;
        }

        allData.value = merged;
        rebuildBarLookup(merged);
        recomputeAllIndicators(merged);

        if (chart && candleSeries) {
          beginRangeSuppression();
          applyPriceAndTimeOptions();
          syncAllSeries();
          if (prevRange && prependedBeforeFirst > 0) {
            chart.timeScale().setVisibleLogicalRange({
              from: prevRange.from + prependedBeforeFirst,
              to: prevRange.to + prependedBeforeFirst,
            });
          }
          releaseRangeSuppressionAndRecheck(epoch);
        }
      }

      hasMoreForward.value = uniqueBars.length > 0 && incoming.length >= 100;
      if (!hasMoreForward.value && allData.value.length > 0) {
        reachedEarliest.value = true;
      }
      return uniqueBars;
    } catch (e) {
      if (epoch === dataEpoch) {
        // 加载失败后不再前向翻页，避免持续触发错误
        hasMoreForward.value = false;
      }
      console.error('[useChart] forward load failed:', e);
      return [];
    } finally {
      if (epoch === dataEpoch) {
        loadingOlder.value = false;
      }
    }
  }

  // ---- 自动刷新 ----

  function getRefreshInterval(period: PeriodType): number {
    const span = minuteKSpan(period);
    if (span !== null) return span <= 5 ? 8000 : 20000;
    switch (period) {
      case 'daily': return 30000;
      case 'weekly': return 60000;
      case 'monthly': return 60000;
      default: return 30000;
    }
  }

  function startAutoRefresh(period: PeriodType) {
    stopAutoRefresh();

    if (settings.activeDatasource === 'sina') {
      refreshTimer = setInterval(() => {
        if (!loading.value) {
          void loadData(period);
        }
      }, getRefreshInterval(period));
      return;
    }

    refreshTimer = setInterval(async () => {
      if (loading.value || loadingOlder.value) return;
      const epoch = dataEpoch;
      try {
        const data = await invoke<KLineData[]>('get_kline', {
          code: unref(options.code),
          market: unref(options.market),
          period,
          count: 10,
        });
        if (epoch !== dataEpoch || period !== currentPeriod.value) return;
        const incoming = mapKLineToBars(data);
        if (incoming.length === 0) return;

        const prevLastTime = allData.value[allData.value.length - 1]?.time ?? -1;
        const map = new Map(allData.value.map((d) => [d.time, d]));
        let onlyTailChanged = allData.value.length > 0;
        for (const bar of incoming) {
          if (bar.time < prevLastTime) {
            const old = map.get(bar.time);
            if (!old || old.close !== bar.close || old.high !== bar.high || old.low !== bar.low || old.volume !== bar.volume) {
              onlyTailChanged = false;
            }
          }
          map.set(bar.time, bar);
        }

        const merged = [...map.values()].sort((a, b) => a.time - b.time);
        allData.value = merged;
        rebuildBarLookup(merged);
        recomputeAllIndicators(merged);

        if (chart && candleSeries) {
          const palette = currentPalette();
          const last = merged[merged.length - 1];
          if (onlyTailChanged && last && last.time >= prevLastTime) {
            candleSeries.update(buildCandlestickPoint(last));
            volumeSeries?.update(buildVolumePoint(last, palette));
            syncMaSeries();
            syncBollSeries(palette);
            // 副图振荡指标与导入公式安全更新
            syncSubSeriesData(palette);
            imported.renderImportedIndicator();
            buyPoint.renderLayer();
            highLowPrimitive?.refresh();
          } else {
            const prevRange = chart.timeScale().getVisibleLogicalRange();
            beginRangeSuppression();
            applyPriceAndTimeOptions();
            syncAllSeries();
            if (prevRange) {
              chart.timeScale().setVisibleLogicalRange(prevRange);
            }
            releaseRangeSuppressionAndRecheck(epoch);
          }
        }
      } catch (e) {
        console.error('[useChart] incremental update failed:', e);
      }
    }, getRefreshInterval(period));
  }

  function stopAutoRefresh() {
    if (refreshTimer !== null) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  // ---- 主数据加载 ----

  async function loadData(period: PeriodType) {
    const loadKey = `${unref(options.code)}:${unref(options.market)}:${period}`;
    const isSwitch = loadKey !== lastLoadKey;
    if (isSwitch) {
      stopAutoRefresh();
      lastLoadKey = loadKey;
    }

    currentPeriod.value = period;
    dataEpoch += 1;
    const epoch = dataEpoch;
    cancelPendingRangeCheck();
    loadingOlder.value = false;

    if (abortController) {
      abortController.abort();
    }
    abortController = new AbortController();
    const { signal } = abortController;

    loading.value = true;
    error.value = '';
    if (isSwitch) {
      hoveredBar.value = null;
      reachedEarliest.value = false;
      imported.resetImportedRenderer();
      buyPoint.resetLayer();
    }

    allData.value = [];
    hasMoreForward.value = true;

    try {
      const data = await invoke<KLineData[]>('get_kline', {
        code: unref(options.code),
        market: unref(options.market),
        period,
      });
      if (signal.aborted || epoch !== dataEpoch) return;

      const mapped = mapKLineToBars(data);
      if (mapped.length > 0) {
        allData.value = mapped;
        hasMoreForward.value = canPageHistory(period);
        reachedEarliest.value = !hasMoreForward.value;
      } else {
        allData.value = [];
        hasMoreForward.value = false;
        reachedEarliest.value = false;
      }

      rebuildBarLookup(allData.value);
      recomputeAllIndicators(allData.value);

      if (signal.aborted || epoch !== dataEpoch) return;

      if (chart && candleSeries) {
        beginRangeSuppression();
        applyPriceAndTimeOptions();
        if (allData.value.length > 0) {
          syncAllSeries();
          chart.timeScale().setVisibleLogicalRange({
            from: Math.max(0, allData.value.length - 120),
            to: allData.value.length + 3,
          });
        } else {
          clearAllSeriesData();
        }
        releaseRangeSuppressionAndRecheck(epoch);
      }

      startAutoRefresh(period);
    } catch (e) {
      if (signal.aborted || epoch !== dataEpoch) return;
      hasMoreForward.value = false;
      reachedEarliest.value = false;
      error.value = `加载数据失败: ${String(e).slice(0, 160)}`;
      console.error('[useChart] loadData failed:', e);
    } finally {
      if (!signal.aborted && epoch === dataEpoch) {
        loading.value = false;
      }
    }
  }

  // ---- 初始化与销毁 ----

  function observeResize(el: HTMLElement) {
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (typeof ResizeObserver === 'undefined') return;
    resizeObserver = new ResizeObserver(() => {
      if (!chart || resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        if (chart && el.clientWidth > 0 && el.clientHeight > 0) {
          chart.resize(el.clientWidth, el.clientHeight);
        }
      });
    });
    resizeObserver.observe(el);
  }

  function initChart(period: PeriodType) {
    currentPeriod.value = period;
    const el = options.chartRef.value;
    if (!el) return;

    if (!chart) {
      const palette = currentPalette();
      chart = createChart(el, {
        autoSize: true,
        ...buildChartThemeOptions(palette),
        rightPriceScale: {
          borderVisible: false,
          scaleMargins: { top: 0.08, bottom: 0.08 },
        },
        timeScale: {
          timeVisible: isMinuteK(period),
          secondsVisible: false,
          borderColor: palette.border,
        },
        localization: {
          locale: 'zh-CN',
        },
      });

      candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: palette.rise,
        downColor: palette.fall,
        wickUpColor: palette.rise,
        wickDownColor: palette.fall,
        borderVisible: false,
      });

      highLowPrimitive = new VisibleHighLowPrimitive(() => allData.value);
      candleSeries.attachPrimitive(highLowPrimitive);

      ensureSubPanes();
      applySubPaneLayout();
      imported.bindLayer(chart, candleSeries);
      buyPoint.bindLayer(chart, candleSeries);

      chart.subscribeCrosshairMove(handleCrosshairMove);
      chart.timeScale().subscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);
      observeResize(el);
    }

    applyPriceAndTimeOptions();
  }

  function disposeChart() {
    stopAutoRefresh();
    cancelPendingRangeCheck();
    if (resizeRaf) {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    imported.disposeLayer();
    buyPoint.disposeLayer();
    if (candleSeries && highLowPrimitive) {
      candleSeries.detachPrimitive(highLowPrimitive);
    }
    if (volumeSeries && volLegendPrimitive) {
      volumeSeries.detachPrimitive(volLegendPrimitive);
    }
    if (macdHistSeries && macdLegendPrimitive) {
      macdHistSeries.detachPrimitive(macdLegendPrimitive);
    }
    if (kdjKSeries && kdjLegendPrimitive) {
      kdjKSeries.detachPrimitive(kdjLegendPrimitive);
    }
    if (rsi6Series && rsiLegendPrimitive) {
      rsi6Series.detachPrimitive(rsiLegendPrimitive);
    }
    highLowPrimitive = null;
    volLegendPrimitive = null;
    macdLegendPrimitive = null;
    kdjLegendPrimitive = null;
    rsiLegendPrimitive = null;
    if (chart) {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chart = null;
    }
    candleSeries = null;
    volumePane = null;
    macdPane = null;
    kdjPane = null;
    rsiPane = null;
    volumeSeries = null;
    macdHistSeries = null;
    macdDifSeries = null;
    macdDeaSeries = null;
    kdjKSeries = null;
    kdjDSeries = null;
    kdjJSeries = null;
    rsi6Series = null;
    rsi12Series = null;
    rsi24Series = null;
    bollUpperSeries = null;
    bollMidSeries = null;
    bollLowerSeries = null;
    maSeriesMap.clear();
    appliedSubPaneLayoutKey = '';
  }

  onUnmounted(() => {
    disposeChart();
  });

  // ---- 响应式联动 ----

  watch(() => [settings.theme, settings.colorScheme], () => {
    if (!chart) return;
    const palette = currentPalette();
    const prevRange = hasCandles.value ? chart.timeScale().getVisibleLogicalRange() : null;
    chart.applyOptions(buildChartThemeOptions(palette));
    applyPriceAndTimeOptions();
    if (hasCandles.value) {
      const epoch = dataEpoch;
      beginRangeSuppression();
      syncBollSeries(palette);
      syncSubSeriesData(palette);
      imported.renderImportedIndicator();
      if (prevRange) chart.timeScale().setVisibleLogicalRange(prevRange);
      releaseRangeSuppressionAndRecheck(epoch);
    }
  });

  watch(
    () => chartPrefs.subIndicators,
    () => {
      if (!chart) return;
      const prevRange = hasCandles.value ? chart.timeScale().getVisibleLogicalRange() : null;
      const epoch = dataEpoch;
      beginRangeSuppression();
      syncSubSeriesData(currentPalette());
      if (prevRange) chart.timeScale().setVisibleLogicalRange(prevRange);
      releaseRangeSuppressionAndRecheck(epoch);
    },
    { deep: true },
  );

  watch(
    () => chartPrefs.maLines,
    () => {
      recomputeAllIndicators(allData.value);
      if (!chart) return;
      const prevRange = hasCandles.value ? chart.timeScale().getVisibleLogicalRange() : null;
      const epoch = dataEpoch;
      beginRangeSuppression();
      syncMaSeries();
      if (prevRange) chart.timeScale().setVisibleLogicalRange(prevRange);
      releaseRangeSuppressionAndRecheck(epoch);
    },
    { deep: true },
  );

  watch(
    () => chartPrefs.showBoll,
    () => {
      if (!chart) return;
      const prevRange = hasCandles.value ? chart.timeScale().getVisibleLogicalRange() : null;
      const epoch = dataEpoch;
      beginRangeSuppression();
      syncBollSeries(currentPalette());
      if (prevRange) chart.timeScale().setVisibleLogicalRange(prevRange);
      releaseRangeSuppressionAndRecheck(epoch);
    },
  );

  return {
    loading,
    loadingOlder,
    reachedEarliest,
    error,
    hasCandles,
    hasMoreForward,
    allData,
    pricePrecision,
    displayBar,
    latestBar,
    maLegendItems,
    displayBoll,
    displayMacd,
    displayKdj,
    displayRsi,
    imported,
    buyPoint,
    initChart,
    loadData,
    loadMoreHistory,
    disposeChart,
  };
}
