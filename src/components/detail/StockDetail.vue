<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { useMessage } from 'naive-ui';
import type { Quote, StockTarget, WatchItem, PeriodType, SubIndicatorType, MainOverlayType } from '@/types';
import { useQuoteStore } from '@/stores/quote';
import { useWatchlistStore } from '@/stores/watchlist';
import { useSettingsStore } from '@/stores/settings';
import { useMinuteKUnavailable } from '@/composables/minutePeriod';
import { useEscapeKey } from '@/composables/useEscapeKey';
import {
  cnCategory,
  formatCode,
  formatQuoteChange,
  formatQuotePrice,
  formatUsExtendedMove,
  getQuotePrecision,
} from '@/utils/format';
import { loadDepthCollapsed, saveDepthCollapsed } from '@/utils/depth';
import { isSameStockTarget, resolveQuotePollIntervalMs } from '@/utils/stockTarget';
import { ChevronDown, ChevronUp, Plus, Radio, X } from '@lucide/vue';
import MarketTag from '@/components/watchlist/MarketTag.vue';
import StockSummary from './StockSummary.vue';
import DepthPanel from './DepthPanel.vue';
import MinuteChart from './MinuteChart.vue';
import KLineChart from './KLineChart.vue';
import ChartSwitcher from './ChartSwitcher.vue';
import SubIndicatorSwitcher from './SubIndicatorSwitcher.vue';
import MainOverlaySwitcher from './MainOverlaySwitcher.vue';

const props = defineProps<{
  item: StockTarget;
}>();

const emit = defineEmits<{
  close: [];
}>();

const quoteStore = useQuoteStore();
const watchlist = useWatchlistStore();
const settings = useSettingsStore();
const message = useMessage();

/** 若标的在自选池中（含预览后刚点加自选），实时关联数据库记录以同步播报开关 */
const watchedItem = computed<WatchItem | null>(() => {
  if (props.item.id != null) {
    return watchlist.itemsById.get(props.item.id) ?? null;
  }
  return watchlist.items.find((i) => isSameStockTarget(i, props.item)) ?? null;
});
const isWatched = computed(() => watchedItem.value !== null);

const storeQuote = computed(() => quoteStore.getQuote(props.item.code, props.item.market));
const previewQuote = ref<Quote | null>(null);
const quote = computed(() => storeQuote.value ?? previewQuote.value);

const displayName = computed(
  () => watchedItem.value?.name || props.item.name || quote.value?.name || props.item.code,
);
const hasDepth = computed(
  () => props.item.market === 'CN' && cnCategory(props.item.code) !== 'ZS',
);

const activePeriod = ref<PeriodType>('minute');
const activeSubIndicator = ref<SubIndicatorType>('VOL');
const activeMainOverlay = ref<MainOverlayType>('MA');
/** 允许用户一键收起五档盘口以获得更大图表视野，并记住偏好 */
const depthCollapsed = ref(loadDepthCollapsed());
const addingToWatchlist = ref(false);

useMinuteKUnavailable(activePeriod);
useEscapeKey(() => emit('close'));

// ── 非自选（临时预览）标的按需轮询实时报价 ──
// 自选池内的标的由后端 Scheduler 统一推送到 quoteStore；临时预览标的不会写入自选与缓存，
// 在此按需拉取单股报价，一旦加入自选且 Scheduler 推回首帧后自动停轮询。
let quoteTimer: ReturnType<typeof setInterval> | null = null;
let quoteEpoch = 0;

function stopPreviewQuotePoll() {
  if (quoteTimer !== null) {
    clearInterval(quoteTimer);
    quoteTimer = null;
  }
}

async function fetchPreviewQuote() {
  const epoch = quoteEpoch;
  try {
    const res = await invoke<Quote | null>('get_stock_quote', {
      code: props.item.code,
      market: props.item.market,
    });
    if (epoch !== quoteEpoch) return;
    if (res) previewQuote.value = res;
  } catch (e) {
    if (epoch !== quoteEpoch) return;
    console.warn('[StockDetail] get_stock_quote failed:', e);
  }
}

function syncPreviewQuotePoll() {
  stopPreviewQuotePoll();
  if (storeQuote.value) return;
  void fetchPreviewQuote();
  quoteTimer = setInterval(
    () => void fetchPreviewQuote(),
    resolveQuotePollIntervalMs(props.item.market),
  );
}

watch(
  () => [props.item.code, props.item.market, settings.activeDatasource, storeQuote.value != null] as const,
  ([code, market, ds, hasStoreQuote], prev) => {
    const targetChanged = !prev || prev[0] !== code || prev[1] !== market || prev[2] !== ds;
    if (targetChanged) {
      quoteEpoch += 1;
      previewQuote.value = null;
    }
    if (hasStoreQuote) {
      stopPreviewQuotePoll();
    } else {
      syncPreviewQuotePoll();
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  quoteEpoch += 1;
  stopPreviewQuotePoll();
});

const changePct = computed(() => quote.value?.regular_change_pct ?? quote.value?.change_pct ?? null);
const isUp = computed(() => (quote.value ? (changePct.value ?? quote.value.change_pct) >= 0 : true));

const heroPrice = computed(() => {
  const q = quote.value;
  if (!q) return '--';
  return formatQuotePrice(q.price, props.item.market, '--', getQuotePrecision(props.item.code, q.price));
});

const heroChange = computed(() => {
  const q = quote.value;
  if (!q) return '--';
  return formatQuoteChange(q.change, props.item.market, '--', getQuotePrecision(props.item.code, q.change));
});

const heroPct = computed(() => {
  const pct = changePct.value;
  if (pct == null) return '--';
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
});

const extendedMove = computed(() => {
  const q = quote.value;
  if (!q) return null;
  return formatUsExtendedMove(
    q.market_phase,
    q.market,
    q.pre_market_change_pct,
    q.post_market_change_pct,
    q.overnight_change_pct,
  );
});

function toggleTickerEnabled() {
  if (!watchedItem.value) return;
  void watchlist.setTickerEnabled(watchedItem.value.id, !watchedItem.value.ticker_enabled);
}

function toggleDepthCollapsed() {
  depthCollapsed.value = !depthCollapsed.value;
  saveDepthCollapsed(depthCollapsed.value);
}

async function handleAddToWatchlist() {
  if (addingToWatchlist.value || isWatched.value) return;
  const targetGroupId = watchlist.groups.some((g) => g.id === watchlist.activeGroupId)
    ? watchlist.activeGroupId
    : watchlist.defaultGroupId;
  addingToWatchlist.value = true;
  try {
    await watchlist.addStock(
      props.item.code,
      props.item.market,
      displayName.value,
      [targetGroupId],
    );
    if (watchlist.error) {
      message.error(watchlist.error);
      return;
    }
    const groupName = watchlist.groupName(targetGroupId);
    message.success(
      groupName ? `已将「${displayName.value}」加入「${groupName}」` : `已添加「${displayName.value}」`,
    );
  } catch (e) {
    message.error(`添加失败: ${e}`);
  } finally {
    addingToWatchlist.value = false;
  }
}
</script>

<template>
  <aside class="stock-detail" aria-label="个股详情">
    <!-- Hero Quote Header -->
    <div class="detail-header">
      <div class="detail-identity">
        <div class="detail-title-row">
          <MarketTag :code="item.code" :market="item.market" :category="cnCategory(item.code)" />
          <span class="detail-name">{{ displayName }}</span>
          <span class="detail-code tabular-nums">{{ formatCode(item.code) }}</span>
          <span
            v-if="!isWatched"
            class="preview-badge"
            title="当前仅为临时看图，未加入自选列表"
          >未加自选</span>
        </div>

        <div class="detail-quote-row">
          <span class="hero-price tabular-nums" :class="quote ? (isUp ? 'up' : 'down') : ''">
            {{ heroPrice }}
          </span>
          <span
            v-if="quote"
            class="hero-delta tabular-nums"
            :class="isUp ? 'up' : 'down'"
          >{{ heroChange }}</span>
          <span
            v-if="quote"
            class="hero-pct-pill tabular-nums"
            :class="isUp ? 'up' : 'down'"
          >{{ heroPct }}</span>
          <span
            v-if="extendedMove"
            class="hero-ext-move tabular-nums"
            :title="extendedMove.text"
          >{{ extendedMove.text }}</span>
        </div>
      </div>

      <div class="detail-actions">
        <button
          v-if="watchedItem"
          type="button"
          class="detail-action-btn"
          :class="{ active: watchedItem.ticker_enabled }"
          :aria-pressed="watchedItem.ticker_enabled"
          :title="watchedItem.ticker_enabled ? '已在行情条轮播中，点击移出' : '加入桌面行情条轮播'"
          @click="toggleTickerEnabled"
        >
          <Radio :size="12" aria-hidden="true" />
          <span>{{ watchedItem.ticker_enabled ? '播报中' : '播报' }}</span>
        </button>

        <button
          v-else
          type="button"
          class="detail-action-btn detail-add-btn"
          :disabled="addingToWatchlist"
          title="将此标的加入当前自选分组"
          @click="handleAddToWatchlist"
        >
          <Plus :size="12" aria-hidden="true" />
          <span>{{ addingToWatchlist ? '添加中...' : '加自选' }}</span>
        </button>

        <button
          v-if="hasDepth"
          type="button"
          class="detail-action-btn depth-toggle-btn"
          :title="depthCollapsed ? '展开五档盘口' : '收起五档盘口，放大图表'"
          @click="toggleDepthCollapsed"
        >
          <span>五档</span>
          <ChevronUp v-if="!depthCollapsed" :size="12" aria-hidden="true" />
          <ChevronDown v-else :size="12" aria-hidden="true" />
        </button>

        <button
          type="button"
          class="detail-close"
          aria-label="关闭详情"
          title="关闭详情 (Esc)"
          @click="emit('close')"
        >
          <X :size="15" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- Single-row compact summary -->
    <StockSummary v-if="quote" :quote="quote" />

    <!-- Main body: Chart + Compact Order Book -->
    <div class="detail-body">
      <div class="detail-chart-pane">
        <div class="chart-toolbar">
          <div class="chart-toolbar-group">
            <ChartSwitcher v-model="activePeriod" />
            <MainOverlaySwitcher
              v-if="activePeriod !== 'minute'"
              v-model="activeMainOverlay"
            />
          </div>
          <SubIndicatorSwitcher
            v-if="activePeriod !== 'minute'"
            v-model="activeSubIndicator"
          />
        </div>
        <MinuteChart
          v-if="activePeriod === 'minute'"
          :code="item.code"
          :market="item.market"
          :name="displayName"
          :prev-close="quote ? quote.price - quote.change : undefined"
        />
        <KLineChart
          v-else
          :code="item.code"
          :market="item.market"
          :name="displayName"
          :period="activePeriod"
          :sub-indicator="activeSubIndicator"
          :main-overlay="activeMainOverlay"
        />
      </div>

      <DepthPanel
        v-if="hasDepth && !depthCollapsed"
        class="detail-depth-pane"
        :code="item.code"
        :market="item.market"
        :current-price="quote?.price ?? null"
        :is-up="quote ? isUp : undefined"
      />
    </div>
  </aside>
</template>

<style scoped>
/* 宽屏默认：右侧常驻滑出抽屉，宽度由 WatchlistTable 的拖拽手柄通过 --detail-drawer-width 控制 */
.stock-detail {
  flex: 0 0 var(--detail-drawer-width, 520px);
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--color-surface-1);
  padding: 10px 14px 12px;
  overflow: hidden;
}

.detail-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
  flex-shrink: 0;
}

.detail-identity {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.detail-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.detail-name {
  font-size: 15px;
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.detail-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
  flex-shrink: 0;
}
.preview-badge {
  font-size: 10px;
  line-height: 16px;
  padding: 0 5px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  border: 1px solid var(--color-border-0);
  color: var(--color-text-tertiary);
  white-space: nowrap;
  flex-shrink: 0;
}

.detail-quote-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.hero-price {
  font-family: var(--font-mono);
  font-size: 1.25rem;
  font-weight: var(--font-weight-bold);
  line-height: 1.1;
  color: var(--color-text-primary);
}
.hero-delta {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
}
.hero-pct-pill {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
}
.hero-pct-pill.up {
  background: var(--color-up-bg);
  color: var(--color-up);
}
.hero-pct-pill.down {
  background: var(--color-down-bg);
  color: var(--color-down);
}
.hero-ext-move {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--color-accent);
}
.up { color: var(--color-up); }
.down { color: var(--color-down); }

.detail-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.detail-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--transition-fast), border-color var(--transition-fast),
    background var(--transition-fast);
}
.detail-action-btn:hover {
  color: var(--color-text-primary);
  border-color: var(--color-border-1);
}
.detail-action-btn.active {
  background: var(--color-accent-dim);
  border-color: color-mix(in srgb, var(--color-accent) 35%, transparent);
  color: var(--color-accent);
  font-weight: var(--font-weight-medium);
}
.detail-action-btn.detail-add-btn {
  background: var(--color-accent-dim);
  border-color: color-mix(in srgb, var(--color-accent) 40%, var(--color-border-0));
  color: var(--color-accent);
  font-weight: var(--font-weight-medium);
}
.detail-action-btn.detail-add-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-accent) 18%, transparent);
  border-color: var(--color-accent);
  color: var(--color-accent);
}
.detail-action-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.detail-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.detail-close:hover {
  background: var(--color-surface-2);
  color: var(--color-text-primary);
}

.detail-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-chart-pane {
  flex: 1;
  min-width: 0;
  min-height: 150px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.chart-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.chart-toolbar-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* 窄窗口回落：详情退回底部横向分栏，左侧竖排盘口、右侧图表 */
@media (max-width: 1039px) {
  .stock-detail {
    flex: 0 1 auto;
    width: 100%;
    height: clamp(260px, 52vh, 520px);
    border-left: none;
    border-top: 1px solid var(--color-border-0);
  }
  .detail-body {
    flex-direction: row;
    gap: 12px;
  }
  .detail-depth-pane {
    order: -1;
    width: 224px;
    overflow-y: auto;
  }
}

@media (max-height: 820px) {
  .stock-detail {
    padding: 8px 12px 10px;
    gap: 6px;
  }
  .hero-price {
    font-size: 1.125rem;
  }
}
</style>
