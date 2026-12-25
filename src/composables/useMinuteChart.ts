// src/composables/useMinuteChart.ts
// 分时图 composable（lightweight-charts v5 单库栈）：
// - AreaSeries 价格曲线 + LineSeries 当日累计 VWAP 均价线 + createPriceLine 昨收 0% 虚线 + 独立成交量 pane
// - 固定交易日横轴（CN 240 / HK 330 / US 390 格 whitespace 占位 + 午休合并刻度，禁缩放/拖拽）
// - 左右双 Y 轴同步（右价格 + 左涨跌幅百分比，共用 adaptiveRange 区间，无昨收安全回退默认轴）
// - 5s 增量刷新与跨交易日自动 reset；数据整形复用 @/utils/minuteBars 与 @/utils/minuteAxis

import { computed, onUnmounted, ref, unref, watch, type MaybeRef, type Ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import {
  AreaSeries,
  createChart,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type AreaData,
  type AutoscaleInfo,
  type HistogramData,
  type IChartApi,
  type IPaneApi,
  type IPriceLine,
  type ISeriesApi,
  type LineData,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
  type WhitespaceData,
} from 'lightweight-charts';
import type { ChartBar, MinuteData } from '@/types';
import { useSettingsStore } from '@/stores/settings';
import {
  buildChartThemeOptions,
  buildPriceFormat,
  detectBarsPrecision,
  resolveChartPalette,
  type ChartPalette,
} from '@/utils/chartTheme';
import {
  beijingNow,
  mapMinuteBars,
  sessionKeyOf,
  sessionPrevClose,
  sessionUpdate,
  visibleMinuteBars,
} from '@/utils/minuteBars';
import {
  adaptiveRange,
  buildSessionSlots,
  formatSessionTickMark,
  inferBarMinutes,
  percentText,
} from '@/utils/minuteAxis';
import { formatWallSecTime, localMsToWallSec } from '@/utils/klineTime';

type LinePoint = LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>;
type AreaPoint = AreaData<UTCTimestamp> | WhitespaceData<UTCTimestamp>;
type HistPoint = HistogramData<UTCTimestamp> | WhitespaceData<UTCTimestamp>;

export function useMinuteChart(options: {
  chartRef: Ref<HTMLElement | null>;
  code: MaybeRef<string>;
  market: MaybeRef<string>;
  name?: MaybeRef<string>;
  /** 兜底昨收（实时行情 `price - change`），数据窗口内无上一交易日时使用。 */
  prevClose?: MaybeRef<number | undefined>;
}) {
  const settings = useSettingsStore();

  const loading = ref(false);
  const error = ref('');
  const bars = ref<ChartBar[]>([]);
  const hoveredBar = ref<ChartBar | null>(null);
  const pricePrecision = ref(2);
  const sessionDate = ref('');

  let chart: IChartApi | null = null;
  let priceSeries: ISeriesApi<'Area'> | null = null;
  let avgSeries: ISeriesApi<'Line'> | null = null;
  let percentSeries: ISeriesApi<'Line'> | null = null;
  let volumePane: IPaneApi<Time> | null = null;
  let volumeSeries: ISeriesApi<'Histogram'> | null = null;
  let prevCloseLine: IPriceLine | null = null;

  let barByWallSec = new Map<number, ChartBar>();
  let dataPrevClose: number | null = null;
  let renderedSession: string | null = null;
  let lastSlotCount = 0;

  let abortController: AbortController | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let resizeRaf = 0;
  let lockRangeRaf = 0;
  let dataEpoch = 0;

  const hasBars = computed(() => bars.value.length > 0);
  const latestBar = computed<ChartBar | null>(() =>
    bars.value.length > 0 ? bars.value[bars.value.length - 1] : null,
  );
  const displayBar = computed<ChartBar | null>(() => hoveredBar.value ?? latestBar.value);

  /**
   * 有效昨收：优先用分时数据窗口内上一交易日收盘价（盘前画昨日行情时只有它对得上），
   * 无上一交易日（新股首日）再退回实时行情兜底值。
   */
  const effectivePrevClose = computed<number>(() => {
    void bars.value;
    const value = dataPrevClose ?? Number(unref(options.prevClose ?? 0));
    return Number.isFinite(value) && value > 0 ? value : 0;
  });

  function prevCloseValue(): number {
    const value = dataPrevClose ?? Number(unref(options.prevClose ?? 0));
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  function currentPalette(): ChartPalette {
    return resolveChartPalette(settings.theme, settings.colorScheme);
  }

  function sharedAutoscaleProvider(original: () => AutoscaleInfo | null): AutoscaleInfo | null {
    const prev = prevCloseValue();
    if (prev <= 0 || bars.value.length === 0) {
      return original();
    }
    const { from, to } = adaptiveRange(bars.value, prev);
    return {
      priceRange: {
        minValue: from,
        maxValue: to,
      },
    };
  }

  function lockSessionVisibleRange() {
    if (!chart || lastSlotCount <= 1) return;
    chart.timeScale().setVisibleLogicalRange({
      from: 0,
      to: lastSlotCount - 1,
    });
  }

  function scheduleLockSessionVisibleRange() {
    lockSessionVisibleRange();
    if (typeof requestAnimationFrame === 'undefined') return;
    if (lockRangeRaf) cancelAnimationFrame(lockRangeRaf);
    lockRangeRaf = requestAnimationFrame(() => {
      lockRangeRaf = 0;
      lockSessionVisibleRange();
    });
  }

  function syncPrevCloseArtifacts(palette: ChartPalette) {
    if (!chart || !priceSeries || !percentSeries) return;
    const prev = prevCloseValue();
    const hasPrev = prev > 0;

    chart.applyOptions({
      leftPriceScale: {
        visible: hasPrev,
        borderVisible: false,
        scaleMargins: { top: 0.05, bottom: 0.05 },
      },
    });

    if (prevCloseLine) {
      priceSeries.removePriceLine(prevCloseLine);
      prevCloseLine = null;
    }
    if (hasPrev) {
      prevCloseLine = priceSeries.createPriceLine({
        price: prev,
        color: palette.prevCloseLine,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: '',
      });
    }

    percentSeries.applyOptions({
      priceFormat: {
        type: 'custom',
        minMove: 0.0001,
        formatter: (value: number) => percentText(value, prevCloseValue()),
      },
    });
  }

  function applyThemeAndPriceOptions() {
    if (!chart || !priceSeries || !avgSeries || !percentSeries) return;
    const palette = currentPalette();
    const precision = detectBarsPrecision(bars.value, unref(options.code));
    pricePrecision.value = precision;
    const priceFormat = buildPriceFormat(precision);
    const market = unref(options.market);

    chart.applyOptions({
      ...buildChartThemeOptions(palette),
      rightPriceScale: {
        visible: true,
        borderVisible: false,
        scaleMargins: { top: 0.05, bottom: 0.05 },
      },
      timeScale: {
        borderColor: palette.border,
        timeVisible: true,
        secondsVisible: false,
        // 关键：不得开启 fixRightEdge！LWC 的 baseIndex 是最后一根非 whitespace 实盘 bar，
        // fixRightEdge: true 会把 _rightOffset 钳死在 0，导致盘中右侧未走到的 whitespace
        // 被整体推到 09:30 左侧形成左空边。handleScroll/handleScale 已禁手势，关闭边界钳制即可。
        fixLeftEdge: false,
        fixRightEdge: false,
        minBarSpacing: 0.25,
        tickMarkFormatter: (time: Time) =>
          typeof time === 'number' ? formatSessionTickMark(time, market) : '',
      },
      localization: {
        locale: 'zh-CN',
        timeFormatter: (time: Time) =>
          typeof time === 'number' ? formatWallSecTime(time) : '',
      },
    });

    priceSeries.applyOptions({
      lineColor: palette.minuteLine,
      topColor: palette.minuteAreaTop,
      bottomColor: palette.minuteAreaBottom,
      priceFormat,
    });

    avgSeries.applyOptions({
      color: palette.avgLine,
      priceFormat,
    });

    syncPrevCloseArtifacts(palette);
  }

  function renderBarsToChart() {
    if (!chart || !priceSeries || !avgSeries || !percentSeries || !volumeSeries) return;
    const currentBars = bars.value;
    const palette = currentPalette();

    barByWallSec = new Map();
    if (currentBars.length === 0) {
      sessionDate.value = '';
      renderedSession = null;
      lastSlotCount = 0;
      priceSeries.setData([]);
      avgSeries.setData([]);
      percentSeries.setData([]);
      volumeSeries.setData([]);
      syncPrevCloseArtifacts(palette);
      return;
    }

    const market = unref(options.market);
    const day = sessionKeyOf(currentBars[currentBars.length - 1].timestamp);
    sessionDate.value = day;
    renderedSession = day;

    const barMinutes = inferBarMinutes(currentBars, market);
    const wallSecs: number[] = [];
    for (const bar of currentBars) {
      const sec = localMsToWallSec(bar.timestamp);
      if (sec > 0) {
        barByWallSec.set(sec, bar);
        wallSecs.push(sec);
      }
    }

    const slots = buildSessionSlots(day, barMinutes, market, wallSecs);
    lastSlotCount = slots.length;

    const areaData: AreaPoint[] = [];
    const avgData: LinePoint[] = [];
    const percentData: LinePoint[] = [];
    const volData: HistPoint[] = [];

    let prevCloseForVol = prevCloseValue();
    for (const sec of slots) {
      const time = sec as UTCTimestamp;
      const bar = barByWallSec.get(sec);
      if (!bar) {
        areaData.push({ time });
        avgData.push({ time });
        percentData.push({ time });
        volData.push({ time });
        continue;
      }

      areaData.push({ time, value: bar.close });
      avgData.push({
        time,
        value: typeof bar.avgPrice === 'number' && Number.isFinite(bar.avgPrice)
          ? bar.avgPrice
          : bar.close,
      });
      percentData.push({ time, value: bar.close });

      const refPrice = prevCloseForVol > 0 ? prevCloseForVol : bar.open;
      volData.push({
        time,
        value: Number.isFinite(bar.volume) ? (bar.volume as number) : 0,
        color: bar.close >= refPrice ? palette.riseVol : palette.fallVol,
      });
      prevCloseForVol = bar.close;
    }

    applyThemeAndPriceOptions();
    priceSeries.setData(areaData);
    avgSeries.setData(avgData);
    percentSeries.setData(percentData);
    volumeSeries.setData(volData);
    scheduleLockSessionVisibleRange();
  }

  function handleCrosshairMove(param: MouseEventParams<Time>) {
    if (!param.time || typeof param.time !== 'number') {
      hoveredBar.value = null;
      return;
    }
    hoveredBar.value = barByWallSec.get(param.time) ?? null;
  }

  // ---- 自动刷新 ----

  function stopAutoRefresh() {
    if (refreshTimer !== null) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    refreshTimer = setInterval(async () => {
      if (loading.value) return;
      const epoch = dataEpoch;
      try {
        const data = await invoke<MinuteData[]>('get_intraday', {
          code: unref(options.code),
          market: unref(options.market),
        });
        if (epoch !== dataEpoch) return;

        const validBars = visibleMinuteBars(
          mapMinuteBars(data),
          beijingNow(),
          unref(options.market),
        );
        if (validBars.length === 0) return;

        // 跨交易日检测（盘前到开盘）：reset 时清掉旧悬停态并全量重建网格
        const mode = sessionUpdate(renderedSession, validBars);
        if (mode === 'reset') {
          hoveredBar.value = null;
        }
        bars.value = validBars;
        dataPrevClose = sessionPrevClose(data);
        renderBarsToChart();
      } catch (e) {
        console.error('[useMinuteChart] incremental update failed:', e);
      }
    }, 5000);
  }

  // ---- 数据加载 ----

  async function loadData() {
    stopAutoRefresh();
    dataEpoch += 1;
    const epoch = dataEpoch;

    if (abortController) {
      abortController.abort();
    }
    abortController = new AbortController();
    const { signal } = abortController;

    loading.value = true;
    error.value = '';
    hoveredBar.value = null;

    try {
      const data = await invoke<MinuteData[]>('get_intraday', {
        code: unref(options.code),
        market: unref(options.market),
      });
      if (signal.aborted || epoch !== dataEpoch) return;

      if (data.length > 0) {
        bars.value = visibleMinuteBars(
          mapMinuteBars(data),
          beijingNow(),
          unref(options.market),
        );
        dataPrevClose = sessionPrevClose(data);
      } else {
        bars.value = [];
        dataPrevClose = null;
      }

      renderBarsToChart();
      startAutoRefresh();
    } catch (e) {
      if (signal.aborted || epoch !== dataEpoch) return;
      error.value = `加载数据失败: ${String(e).slice(0, 160)}`;
      console.error('[useMinuteChart] loadData failed:', e);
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
          lockSessionVisibleRange();
        }
      });
    });
    resizeObserver.observe(el);
  }

  function initChart() {
    const el = options.chartRef.value;
    if (!el) return;

    if (!chart) {
      const palette = currentPalette();
      const market = unref(options.market);

      chart = createChart(el, {
        autoSize: true,
        ...buildChartThemeOptions(palette),
        handleScroll: false,
        handleScale: false,
        rightPriceScale: {
          visible: true,
          borderVisible: false,
          scaleMargins: { top: 0.05, bottom: 0.05 },
        },
        leftPriceScale: {
          visible: prevCloseValue() > 0,
          borderVisible: false,
          scaleMargins: { top: 0.05, bottom: 0.05 },
        },
        timeScale: {
          borderColor: palette.border,
          timeVisible: true,
          secondsVisible: false,
          fixLeftEdge: false,
          fixRightEdge: false,
          minBarSpacing: 0.25,
          tickMarkFormatter: (time: Time) =>
            typeof time === 'number' ? formatSessionTickMark(time, market) : '',
        },
        localization: {
          locale: 'zh-CN',
          timeFormatter: (time: Time) =>
            typeof time === 'number' ? formatWallSecTime(time) : '',
        },
      });

      priceSeries = chart.addSeries(AreaSeries, {
        priceScaleId: 'right',
        lineColor: palette.minuteLine,
        lineWidth: 2,
        topColor: palette.minuteAreaTop,
        bottomColor: palette.minuteAreaBottom,
        priceLineVisible: false,
        lastValueVisible: true,
        autoscaleInfoProvider: sharedAutoscaleProvider,
      });

      avgSeries = chart.addSeries(LineSeries, {
        priceScaleId: 'right',
        color: palette.avgLine,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        // 有昨收时由 priceSeries 的 adaptiveRange（已含 avgPrice）统一定界
        autoscaleInfoProvider: (original: () => AutoscaleInfo | null) =>
          (prevCloseValue() > 0 ? null : original()),
      });

      // 左侧涨跌幅轴镜像透明线：与右侧价格轴共用同一 priceRange 和 scaleMargins，实现双轴刻度逐行对齐
      percentSeries = chart.addSeries(LineSeries, {
        priceScaleId: 'left',
        color: 'rgba(0, 0, 0, 0)',
        lineVisible: false,
        pointMarkersVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
        autoscaleInfoProvider: sharedAutoscaleProvider,
      });

      volumePane = chart.addPane(true);
      volumePane.setPreserveEmptyPane(true);
      volumeSeries = chart.addSeries(
        HistogramSeries,
        {
          priceFormat: { type: 'volume' },
          lastValueVisible: false,
          priceLineVisible: false,
        },
        volumePane.paneIndex(),
      );
      volumeSeries.priceScale().applyOptions({
        autoScale: true,
        borderVisible: false,
        scaleMargins: { top: 0.16, bottom: 0.02 },
      });

      chart.panes()[0]?.setStretchFactor(3.4);
      volumePane.setStretchFactor(1);

      chart.subscribeCrosshairMove(handleCrosshairMove);
      observeResize(el);
    }

    applyThemeAndPriceOptions();
  }

  function disposeChart() {
    stopAutoRefresh();
    if (resizeRaf) {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    if (lockRangeRaf) {
      cancelAnimationFrame(lockRangeRaf);
      lockRangeRaf = 0;
    }
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    if (chart) {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      chart.remove();
      chart = null;
    }
    priceSeries = null;
    avgSeries = null;
    percentSeries = null;
    volumePane = null;
    volumeSeries = null;
    prevCloseLine = null;
    lastSlotCount = 0;
  }

  // 主题/涨跌配色切换重绘
  watch(() => [settings.theme, settings.colorScheme], () => {
    if (!chart) return;
    renderBarsToChart();
  });

  // 兜底昨收异步到达（行情晚于分时返回）时同步左右轴与基准线
  if (options.prevClose) {
    watch(() => unref(options.prevClose), () => {
      if (!chart || dataPrevClose !== null) return;
      renderBarsToChart();
    });
  }

  onUnmounted(() => {
    disposeChart();
  });

  return {
    loading,
    error,
    hasBars,
    displayBar,
    effectivePrevClose,
    pricePrecision,
    sessionDate,
    initChart,
    loadData,
    disposeChart,
  };
}
