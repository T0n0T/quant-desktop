<script setup lang="ts">
// 右侧工作台个股终端：Hero KPI（身份/价格/指标/播报或加自选）→ 顶部横向双列五档盘口
// （或盘面信息）→ 周期/叠加/副图工具栏 → 全宽图表。HeroBar 不再占全宽顶部行。
import { ref, computed, watch } from 'vue';
import type { StockTarget, PeriodType, MainOverlayType } from '@/types';
import { useWorkspaceStore } from '@/stores/workspace';
import { useEscapeKey } from '@/composables/useEscapeKey';
import { useSubPaneMode } from '@/composables/useSubPaneMode';
import { cnCategory } from '@/utils/format';
import { loadDepthCollapsed, saveDepthCollapsed } from '@/utils/depth';
import { PanelRightClose, PanelRightOpen } from '@lucide/vue';
import StockSummary from './StockSummary.vue';
import DepthPanel from './DepthPanel.vue';
import MinuteChart from './MinuteChart.vue';
import KLineChart from './KLineChart.vue';
import ChartSwitcher from './ChartSwitcher.vue';
import SubIndicatorSwitcher from './SubIndicatorSwitcher.vue';
import SubPaneModeToggle from './SubPaneModeToggle.vue';
import MainOverlaySwitcher from './MainOverlaySwitcher.vue';
import HeroBar from '@/components/layout/HeroBar.vue';

interface QuoteDepthMeta {
  ready: boolean;
  weibiText: string;
  weibiClass: '' | 'up' | 'down';
  bidPct: number;
  askPct: number;
}

const props = defineProps<{
  item: StockTarget;
}>();

const emit = defineEmits<{
  close: [];
}>();

const workspace = useWorkspaceStore();
const quote = computed(() => workspace.stockQuote);
const watchedItem = computed(() => workspace.watchedItem);
const displayName = computed(
  () =>
    watchedItem.value?.name
    || props.item.name
    || quote.value?.name
    || props.item.code,
);

/** 五档只对 A 股个股/ETF 等非指数标的开放；港美股无对应深度接口。 */
const hasDepth = computed(
  () => props.item.market.toUpperCase() === 'CN' && cnCategory(props.item.code) !== 'ZS',
);

const activePeriod = ref<PeriodType>('minute');
const activeMainOverlay = ref<MainOverlayType>('MA');
const {
  activeSubIndicator,
  dualSubPane,
  setActiveSubIndicator,
  setDualSubPane,
} = useSubPaneMode();

/** 顶部盘口区可折叠并记住偏好（复用 DEPTH_COLLAPSED_STORAGE_KEY）。 */
const depthCollapsed = ref(loadDepthCollapsed());
const rightTab = ref<'depth' | 'info'>(hasDepth.value ? 'depth' : 'info');
const depthMeta = ref<QuoteDepthMeta | null>(null);

watch(
  () => [props.item.code, props.item.market],
  () => {
    rightTab.value = hasDepth.value ? 'depth' : 'info';
    depthMeta.value = null;
  },
);

/** 分时兜底昨收：实时价 - 涨跌额。 */
const prevClose = computed(() => {
  const q = quote.value;
  if (!q || !Number.isFinite(q.change)) return undefined;
  const value = q.price - q.change;
  return value > 0 ? value : undefined;
});

function toggleDepthCollapsed() {
  depthCollapsed.value = !depthCollapsed.value;
  saveDepthCollapsed(depthCollapsed.value);
}

function setRightTab(tab: 'depth' | 'info') {
  rightTab.value = tab;
}

function onDepthMeta(meta: QuoteDepthMeta) {
  depthMeta.value = meta;
}

useEscapeKey(() => emit('close'));
</script>

<template>
  <div
    class="stock-detail"
    :class="{ 'depth-collapsed': depthCollapsed, 'no-depth': !hasDepth }"
    aria-label="个股盘口与图表"
  >
    <HeroBar @close="emit('close')" />

    <div v-if="hasDepth || quote" class="quote-panel">
      <div class="quote-head">
        <div class="quote-tabs" role="tablist" aria-label="顶部盘口区视图">
          <button
            v-if="hasDepth"
            type="button"
            role="tab"
            class="side-tab"
            :class="{ active: rightTab === 'depth' }"
            :aria-selected="rightTab === 'depth'"
            @click="setRightTab('depth')"
          >
            五档盘口
          </button>
          <button
            type="button"
            role="tab"
            class="side-tab"
            :class="{ active: rightTab === 'info' || !hasDepth }"
            :aria-selected="rightTab === 'info' || !hasDepth"
            @click="setRightTab('info')"
          >
            盘面信息
          </button>
          <span
            v-if="hasDepth && rightTab === 'depth' && !depthCollapsed"
            class="sidebar-live"
            title="五档盘口每 3 秒自动刷新"
          >实时 3s</span>
        </div>

        <div
          v-if="hasDepth && rightTab === 'depth' && !depthCollapsed && depthMeta?.ready"
          class="quote-meta"
          aria-label="买卖盘统计"
        >
          <span class="qm-item">
            委比
            <strong class="tabular-nums" :class="depthMeta.weibiClass">{{ depthMeta.weibiText }}</strong>
          </span>
          <span class="qm-dot" aria-hidden="true">·</span>
          <span class="qm-item">
            买 <strong class="tabular-nums">{{ depthMeta.bidPct.toFixed(1) }}%</strong>
          </span>
          <span class="qm-slash" aria-hidden="true">/</span>
          <span class="qm-item">
            卖 <strong class="tabular-nums">{{ depthMeta.askPct.toFixed(1) }}%</strong>
          </span>
        </div>

        <div class="quote-head-actions">
          <button
            type="button"
            class="pane-icon-btn"
            :class="{ active: depthCollapsed }"
            :title="depthCollapsed ? '展开盘口 / 盘面信息' : '收起盘口 / 盘面信息，放大图表'"
            :aria-label="depthCollapsed ? '展开盘口与盘面信息' : '收起盘口与盘面信息'"
            :aria-pressed="depthCollapsed"
            @click="toggleDepthCollapsed"
          >
            <PanelRightOpen v-if="depthCollapsed" :size="13" aria-hidden="true" />
            <PanelRightClose v-else :size="13" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div v-if="!depthCollapsed" class="quote-body">
        <div v-if="hasDepth && rightTab === 'depth'" class="depth-body">
          <DepthPanel
            :code="item.code"
            :market="item.market"
            @meta="onDepthMeta"
          />
        </div>
        <div v-else class="info-body">
          <StockSummary v-if="quote" :quote="quote" />
          <div v-else class="quote-placeholder">等待盘面数据...</div>
        </div>
      </div>
    </div>

    <div class="terminal-main">
      <div class="chart-toolbar">
        <div class="ct-left">
          <ChartSwitcher v-model="activePeriod" />
        </div>
        <div v-if="activePeriod !== 'minute'" class="ct-right">
          <MainOverlaySwitcher v-model="activeMainOverlay" />
          <span class="ct-sep" aria-hidden="true"></span>
          <SubIndicatorSwitcher
            :model-value="activeSubIndicator"
            @update:model-value="setActiveSubIndicator"
          />
          <span class="ct-sep" aria-hidden="true"></span>
          <SubPaneModeToggle
            :model-value="dualSubPane"
            @update:model-value="setDualSubPane"
          />
        </div>
      </div>

      <div class="chart-host">
        <MinuteChart
          v-if="activePeriod === 'minute'"
          :code="item.code"
          :market="item.market"
          :name="displayName"
          :prev-close="prevClose"
        />
        <KLineChart
          v-else
          :code="item.code"
          :market="item.market"
          :name="displayName"
          :period="activePeriod"
          :sub-indicator="activeSubIndicator"
          :dual-sub-pane="dualSubPane"
          :main-overlay="activeMainOverlay"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.stock-detail {
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-surface-0);
}

/* ── 顶部盘口 / 盘面信息：全宽横条，默认展开高度约 130px ── */
.quote-panel {
  flex: 0 0 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface-0);
}
.quote-head {
  height: 28px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0 8px 0 12px;
  background: var(--color-surface-0);
}
.quote-tabs {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 100%;
  min-width: 0;
}
.side-tab {
  display: inline-flex;
  align-items: center;
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--transition-fast);
}
.side-tab:hover { color: var(--color-text-secondary); }
.side-tab.active {
  color: var(--color-text-primary);
  font-weight: 600;
}
.side-tab:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
.sidebar-live {
  display: inline-flex;
  align-items: center;
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1;
  white-space: nowrap;
}
.sidebar-live::before {
  content: '·';
  margin-right: 3px;
  color: var(--color-text-tertiary);
}

.quote-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  margin-left: auto;
  overflow: hidden;
  color: var(--color-text-tertiary);
  font-size: 10.5px;
  line-height: 1;
  white-space: nowrap;
}
.qm-item strong {
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-weight: 600;
  margin-left: 2px;
}
.qm-item strong.up { color: var(--color-up); }
.qm-item strong.down { color: var(--color-down); }
.qm-dot,
.qm-slash { color: var(--color-border-2); }
.quote-head-actions {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  margin-left: 1px;
}
.pane-icon-btn {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.pane-icon-btn:hover,
.pane-icon-btn.active {
  background: var(--color-surface-3);
  color: var(--color-text-primary);
}
.pane-icon-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.quote-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface-0);
}
.depth-body { display: flex; min-width: 0; }
.info-body {
  min-height: 0;
  max-height: 150px;
  overflow-y: auto;
  padding: 4px 12px 8px;
  background: var(--color-surface-0);
}
.quote-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 60px;
  color: var(--color-text-tertiary);
  font-size: var(--text-xs);
}

/* ── 图表：工具栏 + 自适应填满剩余高度的图区 ── */
.terminal-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-surface-0);
}
.chart-toolbar {
  min-height: 32px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 2px 8px;
  padding: 3px 10px 3px 8px;
  border-top: 1px solid var(--color-border-1);
  border-bottom: 1px solid var(--color-border-0);
  background: var(--color-surface-0);
}
.ct-left,
.ct-right {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex-wrap: wrap;
}
.ct-right { margin-left: auto; }
.ct-sep {
  width: 1px;
  height: 13px;
  margin: 0 3px;
  flex-shrink: 0;
  background: var(--color-border-2);
}

.chart-host {
  flex: 1;
  min-width: 0;
  min-height: 120px;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
  background: var(--color-surface-0);
}

@media (max-width: 1039px) {
  .chart-toolbar { padding: 3px 8px; }
  .quote-meta { font-size: 10px; gap: 3px; }
}
@media (max-height: 820px) {
  .quote-head { height: 26px; }
  .chart-toolbar {
    min-height: 29px;
    padding-top: 2px;
    padding-bottom: 2px;
  }
}
</style>
