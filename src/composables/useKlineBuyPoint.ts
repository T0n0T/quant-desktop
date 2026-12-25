// src/composables/useKlineBuyPoint.ts
// 独立管理当前股票的买点配置、日 K 点选交互与纯买点绘制层（BuyPointLayer），
// 并将归一化后的 `buyContext` 提供给统一 JSON 主图公式层消费。

import type { IChartApi, ISeriesApi, MouseEventParams, Time } from 'lightweight-charts';
import { computed, ref, unref, watch, type MaybeRef, type Ref } from 'vue';
import { BuyPointLayer } from '@/charts/buyPointLayer';
import { usePositionEntriesStore } from '@/stores/positionEntries';
import type { KLineBar, PeriodType } from '@/types';
import { formatWallSecDate } from '@/utils/klineTime';
import {
  matchBuyBar,
  type BuyBarMatch,
  type BuyPointContext,
} from '@/utils/quantIndicatorRunner';

export function useKlineBuyPoint(options: {
  code: MaybeRef<string>;
  market: MaybeRef<string>;
  period: Ref<PeriodType>;
  bars: Ref<KLineBar[]>;
}) {
  const store = usePositionEntriesStore();
  store.init();

  const popoverOpen = ref(false);
  const pickingBuyBar = ref(false);

  let boundChart: IChartApi | null = null;
  let layer: BuyPointLayer | null = null;

  const isDaily = computed(() => options.period.value === 'daily');

  const currentEntry = computed(() =>
    store.getEntry(unref(options.market), unref(options.code)),
  );

  /** 传给统一 JSON 公式层与买点绘制层的生效上下文（仅日 K 生效，非日 K 为 null） */
  const activeBuyContext = computed<BuyPointContext | null>(() => {
    const entry = currentEntry.value;
    if (!entry || !isDaily.value) return null;
    return {
      buyDate: entry.buyDate,
      buyPrice: entry.buyPrice,
      trailingMode: entry.trailingMode,
    };
  });

  const buyMatch = computed<BuyBarMatch>(() =>
    matchBuyBar(options.bars.value, activeBuyContext.value),
  );

  const basicHoldingInfo = computed(() => {
    const ctx = activeBuyContext.value;
    const match = buyMatch.value;
    const bars = options.bars.value;
    if (!ctx || match.status !== 'matched' || match.buyBarIndex === null || bars.length === 0) {
      return null;
    }
    const lastIdx = bars.length - 1;
    const latestClose = bars[lastIdx].close;
    const age = Math.max(0, lastIdx - match.buyBarIndex);
    const pnlPct = ((latestClose - ctx.buyPrice) / ctx.buyPrice) * 100;
    return { age, latestClose, pnlPct, matchedBuyDate: match.matchedBuyDate! };
  });

  function renderLayer() {
    if (!layer) return;
    const ctx = activeBuyContext.value;
    const match = buyMatch.value;
    if (!ctx || match.status !== 'matched' || match.buyBarTime === null) {
      layer.clear();
      return;
    }
    layer.render({
      buyBarTime: match.buyBarTime,
      buyPrice: ctx.buyPrice,
    });
  }

  function handleChartClick(param: MouseEventParams<Time>) {
    if (!pickingBuyBar.value || !isDaily.value) return;
    if (typeof param.time !== 'number') return;
    const bar = options.bars.value.find((item) => item.time === param.time);
    if (!bar) return;

    store.setEntry(unref(options.market), unref(options.code), {
      buyDate: formatWallSecDate(bar.time),
      buyPrice: bar.open,
      trailingMode: currentEntry.value?.trailingMode ?? 'fixed',
    });
    pickingBuyBar.value = false;
    popoverOpen.value = true;
  }

  function bindLayer(chart: IChartApi, candleSeries: ISeriesApi<'Candlestick'>) {
    disposeLayer();
    boundChart = chart;
    layer = new BuyPointLayer(candleSeries);
    boundChart.subscribeClick(handleChartClick);
    renderLayer();
  }

  function resetLayer() {
    layer?.clear();
  }

  function disposeLayer() {
    if (boundChart) {
      boundChart.unsubscribeClick(handleChartClick);
      boundChart = null;
    }
    layer?.dispose();
    layer = null;
  }

  function startPickBuyBar() {
    if (!isDaily.value) return;
    popoverOpen.value = false;
    pickingBuyBar.value = true;
  }

  function cancelPickBuyBar() {
    pickingBuyBar.value = false;
  }

  function saveEntry(config: BuyPointContext) {
    store.setEntry(unref(options.market), unref(options.code), config);
    pickingBuyBar.value = false;
  }

  function clearEntry() {
    store.clearEntry(unref(options.market), unref(options.code));
    pickingBuyBar.value = false;
  }

  function findOpenPriceByDate(ymd: string): number | null {
    if (!isDaily.value) return null;
    for (const bar of options.bars.value) {
      if (formatWallSecDate(bar.time) === ymd) {
        return bar.open;
      }
    }
    return null;
  }

  watch([activeBuyContext, buyMatch], () => {
    renderLayer();
  });

  watch(
    () => [unref(options.code), unref(options.market), options.period.value],
    () => {
      pickingBuyBar.value = false;
    },
  );

  return {
    popoverOpen,
    pickingBuyBar,
    isDaily,
    currentEntry,
    activeBuyContext,
    buyMatch,
    basicHoldingInfo,
    bindLayer,
    renderLayer,
    resetLayer,
    disposeLayer,
    startPickBuyBar,
    cancelPickBuyBar,
    saveEntry,
    clearEntry,
    findOpenPriceByDate,
  };
}
