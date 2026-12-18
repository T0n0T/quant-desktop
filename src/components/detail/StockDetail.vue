<script setup lang="ts">
import { ref, computed } from 'vue';
import type { WatchItem, PeriodType, SubIndicatorType, MainOverlayType } from '@/types';
import { useQuoteStore } from '@/stores/quote';
import { useWatchlistStore } from '@/stores/watchlist';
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
import { ChevronDown, ChevronUp, Radio, X } from '@lucide/vue';
import MarketTag from '@/components/watchlist/MarketTag.vue';
import StockSummary from './StockSummary.vue';
import DepthPanel from './DepthPanel.vue';
import MinuteChart from './MinuteChart.vue';
import KLineChart from './KLineChart.vue';
import ChartSwitcher from './ChartSwitcher.vue';
import SubIndicatorSwitcher from './SubIndicatorSwitcher.vue';
import MainOverlaySwitcher from './MainOverlaySwitcher.vue';

const props = defineProps<{
  item: WatchItem;
}>();

const emit = defineEmits<{
  close: [];
}>();

const quoteStore = useQuoteStore();
const watchlist = useWatchlistStore();

const quote = computed(() => quoteStore.getQuote(props.item.code, props.item.market));

/** 从 store 中读实时 ticker_enabled，确保开关点击后图标状态立刻同步 */
const liveItem = computed(
  () => watchlist.itemsById.get(props.item.id) ?? props.item,
);

const activePeriod = ref<PeriodType>('minute');
const activeSubIndicator = ref<SubIndicatorType>('VOL');
const activeMainOverlay = ref<MainOverlayType>('MA');
/** 允许用户一键收起五档盘口以获得更大 K 线视野 */
const depthCollapsed = ref(false);

useMinuteKUnavailable(activePeriod);
useEscapeKey(() => emit('close'));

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
  void watchlist.setTickerEnabled(liveItem.value.id, !liveItem.value.ticker_enabled);
}
</script>

<template>
  <aside class="stock-detail" aria-label="个股详情">
    <!-- Hero Quote Header -->
    <div class="detail-header">
      <div class="detail-identity">
        <div class="detail-title-row">
          <MarketTag :code="item.code" :market="item.market" :category="cnCategory(item.code)" />
          <span class="detail-name">{{ item.name }}</span>
          <span class="detail-code tabular-nums">{{ formatCode(item.code) }}</span>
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
          type="button"
          class="detail-action-btn"
          :class="{ active: liveItem.ticker_enabled }"
          :aria-pressed="liveItem.ticker_enabled"
          :title="liveItem.ticker_enabled ? '已在行情条轮播中，点击移出' : '加入桌面行情条轮播'"
          @click="toggleTickerEnabled"
        >
          <Radio :size="12" aria-hidden="true" />
          <span>{{ liveItem.ticker_enabled ? '播报中' : '播报' }}</span>
        </button>

        <button
          v-if="item.market === 'CN'"
          type="button"
          class="detail-action-btn depth-toggle-btn"
          :title="depthCollapsed ? '展开五档盘口' : '收起五档盘口，放大图表'"
          @click="depthCollapsed = !depthCollapsed"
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

    <!-- Main body: Chart + Classic Vertical Order Book -->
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
          :name="item.name"
          :prev-close="quote ? quote.price - quote.change : undefined"
        />
        <KLineChart
          v-else
          :code="item.code"
          :market="item.market"
          :name="item.name"
          :period="activePeriod"
          :sub-indicator="activeSubIndicator"
          :main-overlay="activeMainOverlay"
        />
      </div>

      <DepthPanel
        v-if="item.market === 'CN' && !depthCollapsed"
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
