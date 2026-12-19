<script setup lang="ts">
import { ref, computed } from 'vue';
import type { IndexQuote, PeriodType, MainOverlayType } from '@/types';
import { formatPrice, formatVolume, formatIndexCode } from '@/utils/format';
import { useMinuteKUnavailable } from '@/composables/minutePeriod';
import { useEscapeKey } from '@/composables/useEscapeKey';
import { useSubPaneMode } from '@/composables/useSubPaneMode';
import { X } from '@lucide/vue';
import MinuteChart from './MinuteChart.vue';
import KLineChart from './KLineChart.vue';
import ChartSwitcher from './ChartSwitcher.vue';
import SubIndicatorSwitcher from './SubIndicatorSwitcher.vue';
import SubPaneModeToggle from './SubPaneModeToggle.vue';
import MainOverlaySwitcher from './MainOverlaySwitcher.vue';

const props = defineProps<{
  index: IndexQuote;
}>();

const emit = defineEmits<{
  close: [];
}>();

const isUp = computed(() => props.index.change_pct >= 0);

const activePeriod = ref<PeriodType>('minute');
const activeMainOverlay = ref<MainOverlayType>('MA');
const {
  activeSubIndicator,
  dualSubPane,
  setActiveSubIndicator,
  setDualSubPane,
} = useSubPaneMode();

// 新浪数据源不支持 1 分钟：若正在查看 1 分钟时切到新浪，自动回落到 5 分钟。
useMinuteKUnavailable(activePeriod);

// Esc 关闭详情（面板挂载期间才监听）
useEscapeKey(() => emit('close'));

// 指数摘要条：指数接口只带现价/涨跌/量额，不虚构开高低或换手率。
const statCards = computed(() => [
  {
    label: '最新价',
    value: formatPrice(props.index.price),
    up: isUp.value,
  },
  {
    label: '涨跌额',
    value: `${isUp.value ? '+' : ''}${formatPrice(props.index.change)}`,
    up: isUp.value,
  },
  {
    label: '涨跌幅',
    value: `${isUp.value ? '+' : ''}${props.index.change_pct.toFixed(2)}%`,
    up: isUp.value,
  },
  {
    label: '成交量',
    value: formatVolume(props.index.volume),
    up: undefined,
  },
  {
    label: '成交额',
    value: props.index.turnover >= 100000000
      ? (props.index.turnover / 100000000).toFixed(2) + '亿'
      : (props.index.turnover / 10000).toFixed(2) + '万',
    up: undefined,
  },
]);
</script>

<template>
  <div class="index-detail" aria-label="指数详情">
    <div class="index-detail-head">
      <div class="index-title-row">
        <span class="index-kind-chip">宽基指数</span>
        <span class="detail-name">{{ index.name }}</span>
        <span class="detail-code tabular-nums">{{ formatIndexCode(index.code) }}</span>
      </div>
      <button
        type="button"
        class="detail-close"
        aria-label="关闭指数详情"
        title="关闭指数详情 (Esc)"
        @click="emit('close')"
      >
        <X :size="14" aria-hidden="true" />
      </button>
    </div>

    <!-- 指数摘要：单行扁平指标带，不再用 3×2 圆角卡片 -->
    <div class="summary-grid">
      <div v-for="card in statCards" :key="card.label" class="summary-card">
        <span class="card-label">{{ card.label }}</span>
        <span
          class="card-value tabular-nums"
          :class="{ up: card.up === true, down: card.up === false }"
        >{{ card.value }}</span>
      </div>
    </div>

    <!-- 全宽图表工具栏：与个股共用同一套周期 / 均线叠加 / 副图双模式 -->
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

    <div class="chart-stage">
      <MinuteChart
        v-if="activePeriod === 'minute'"
        :code="index.code"
        market="CN"
        :name="index.name"
        :prev-close="index.price - index.change"
      />
      <KLineChart
        v-else
        :code="index.code"
        market="CN"
        :name="index.name"
        :period="activePeriod"
        :sub-indicator="activeSubIndicator"
        :dual-sub-pane="dualSubPane"
        :main-overlay="activeMainOverlay"
      />
    </div>
  </div>
</template>

<style scoped>
.index-detail {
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

.index-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 30px;
  flex-shrink: 0;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--color-border-0);
  background: var(--color-surface-0);
}
.index-title-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.index-kind-chip {
  display: inline-flex;
  align-items: center;
  height: 15px;
  padding: 0 4px;
  border: 1px solid color-mix(in srgb, var(--color-star) 30%, transparent);
  border-radius: var(--radius-sm);
  background: var(--color-star-bg);
  color: var(--color-star);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.detail-name {
  color: var(--color-text-primary);
  font-size: 13px;
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
}
.detail-code {
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10.5px;
  white-space: nowrap;
}
.detail-close {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.detail-close:hover {
  background: var(--color-surface-3);
  color: var(--color-text-primary);
}
.detail-close:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  flex-shrink: 0;
  border-bottom: 1px solid var(--color-border-1);
  background: var(--color-surface-0);
}
.summary-card {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  padding: 5px 12px 6px;
  border-right: 1px solid var(--color-border-0);
}
.summary-card:last-child { border-right: none; }
.card-label {
  color: var(--color-text-tertiary);
  font-size: 10px;
  line-height: 1.2;
}
.card-value {
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: var(--font-weight-semibold);
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-value.up { color: var(--color-up); }
.card-value.down { color: var(--color-down); }

.chart-toolbar {
  min-height: 32px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 2px 10px;
  padding: 3px 10px 3px 8px;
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

.chart-stage {
  flex: 1;
  min-height: 120px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

/* 矮视口收紧标题与摘要，给主图 + 双副图留出高度 */
@media (max-height: 820px) {
  .index-detail-head { height: 27px; }
  .summary-card { padding: 4px 10px; }
  .chart-toolbar { min-height: 29px; padding-top: 2px; padding-bottom: 2px; }
}
</style>
