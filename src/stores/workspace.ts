// src/stores/workspace.ts — 主界面纯前端选中态（股票临时预览 / 指数切换）
//
// 左侧自选表、右侧工作台与指数条都必须读同一份选中态，因此把它做成只存在于
// 本窗口内存里的 workspace store（不写 SQLite，也不新增设置键）。股票与指数互斥：
// 选中指数会清空个股，选中股票（含快捷键临时预览）会清空指数。
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { IndexQuote, Quote, StockTarget, WatchItem } from '@/types';
import { useQuoteStore } from './quote';
import { useWatchlistStore } from './watchlist';
import { useSettingsStore } from './settings';
import { isSameStockTarget, resolveQuotePollIntervalMs } from '@/utils/stockTarget';

export const useWorkspaceStore = defineStore('workspace', () => {
  const quoteStore = useQuoteStore();
  const watchlist = useWatchlistStore();
  const settings = useSettingsStore();

  const selectedStock = ref<StockTarget | null>(null);
  const selectedIndex = ref<IndexQuote | null>(null);

  // ── 自选标的实时报价 / 临时预览轮询 ──
  // 自选池内的标的由后端 Scheduler 统一推送；搜索出来的非自选预览标的不会入池，
  // 在这里按需拉取 get_stock_quote 并轮询，加入自选后由 store 报价接管并停止轮询。
  const previewQuote = ref<Quote | null>(null);
  let quoteTimer: ReturnType<typeof setInterval> | null = null;
  let quoteEpoch = 0;

  const storeQuote = computed<Quote | null>(() => {
    const target = selectedStock.value;
    if (!target) return null;
    return quoteStore.getQuote(target.code, target.market) ?? null;
  });

  /** 当前标的的报价：正常走 Pinia 行情缓存，临时预览走本地轮询结果。 */
  const stockQuote = computed<Quote | null>(() =>
    selectedStock.value ? (storeQuote.value ?? previewQuote.value) : null,
  );

  /** 当前选中股票对应的自选池记录（若已加入，含最新 id 与播报开关）。 */
  const watchedItem = computed<WatchItem | null>(() => {
    const target = selectedStock.value;
    if (!target) return null;
    if (target.id != null) return watchlist.itemsById.get(target.id) ?? null;
    return watchlist.items.find((item) => isSameStockTarget(item, target)) ?? null;
  });

  function stopPreviewQuotePoll() {
    if (quoteTimer !== null) {
      clearInterval(quoteTimer);
      quoteTimer = null;
    }
  }

  async function fetchPreviewQuote() {
    const target = selectedStock.value;
    if (!target) return;
    const epoch = quoteEpoch;
    try {
      const res = await invoke<Quote | null>('get_stock_quote', {
        code: target.code,
        market: target.market,
      });
      if (epoch !== quoteEpoch) return;
      if (res) previewQuote.value = res;
    } catch (e) {
      if (epoch !== quoteEpoch) return;
      console.warn('[workspace] get_stock_quote failed:', e);
    }
  }

  function syncPreviewQuotePoll() {
    stopPreviewQuotePoll();
    const target = selectedStock.value;
    if (!target || storeQuote.value) return;
    void fetchPreviewQuote();
    quoteTimer = setInterval(() => {
      void fetchPreviewQuote();
    }, resolveQuotePollIntervalMs(target.market));
  }

  watch(
    [
      () => selectedStock.value?.code,
      () => selectedStock.value?.market,
      () => settings.activeDatasource,
      () => storeQuote.value != null,
    ] as const,
    ([code, market, ds, hasStoreQuote], prev) => {
      const targetChanged = !prev || prev[0] !== code || prev[1] !== market || prev[2] !== ds;
      if (targetChanged) {
        quoteEpoch += 1;
        previewQuote.value = null;
      }
      if (!code || hasStoreQuote) {
        stopPreviewQuotePoll();
      } else {
        syncPreviewQuotePoll();
      }
    },
    { immediate: true },
  );

  // 指数条每轮刷新都会替换行情快照；选中项跟着按 code 同步，避免 Hero/图表显示旧点位。
  watch(
    () => quoteStore.indices,
    (list) => {
      if (!selectedIndex.value) return;
      const fresh = list.find((idx) => idx.code === selectedIndex.value!.code);
      if (fresh) selectedIndex.value = fresh;
    },
  );

  /** 打开/切换股票详情（不清空当前自选选择以外的任何业务数据）。 */
  function selectStock(target: StockTarget) {
    selectedIndex.value = null;
    selectedStock.value = target;
  }

  /** 点击自选行：同一只再点一次收起详情，否则切换。 */
  function toggleStock(target: StockTarget) {
    selectedIndex.value = null;
    if (isSameStockTarget(selectedStock.value, target)) {
      selectedStock.value = null;
    } else {
      selectedStock.value = target;
    }
  }

  function clearStock() {
    selectedStock.value = null;
  }

  /** 指数互斥切换：再点已选指数取消选择；选指数时清空个股图表。 */
  function toggleIndex(index: IndexQuote) {
    if (selectedIndex.value?.code === index.code) {
      selectedIndex.value = null;
    } else {
      selectedStock.value = null;
      selectedIndex.value = index;
    }
  }

  function clearIndex() {
    selectedIndex.value = null;
  }

  return {
    selectedStock,
    selectedIndex,
    stockQuote,
    watchedItem,
    selectStock,
    toggleStock,
    clearStock,
    toggleIndex,
    clearIndex,
  };
});
