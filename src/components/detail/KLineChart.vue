<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue';
import { useChart } from '@/composables/useChart';
import type { PeriodType } from '@/types';
import { CircleAlert } from '@lucide/vue';
import KlineToolbar from './KlineToolbar.vue';

const props = defineProps<{
  code: string;
  market: string;
  name?: string;
  period: PeriodType;
}>();

const chartRef = ref<HTMLElement | null>(null);

const {
  loading,
  loadingOlder,
  reachedEarliest,
  error,
  hasCandles,
  pricePrecision,
  displayBar,
  maLegendItems,
  displayBoll,
  latestBar,
  imported,
  buyPoint,
  initChart,
  loadData,
} = useChart({
  chartRef,
  code: computed(() => props.code),
  market: computed(() => props.market),
  name: computed(() => props.name ?? ''),
});

onMounted(async () => {
  await nextTick();
  initChart(props.period);
  await loadData(props.period);
});

watch(
  () => [props.code, props.market, props.period],
  async () => {
    await nextTick();
    initChart(props.period);
    await loadData(props.period);
  },
);
</script>

<template>
  <div class="kline-chart">
    <KlineToolbar
      v-model:formula-popover-open="imported.formulaPopoverOpen.value"
      v-model:position-popover-open="buyPoint.popoverOpen.value"
      :visible="hasCandles || loading || Boolean(error)"
      :market="market"
      :period="period"
      :precision="pricePrecision"
      :display-bar="displayBar"
      :latest-bar="latestBar"
      :ma-legend-items="maLegendItems"
      :display-boll="displayBoll"
      :loading-older="loadingOlder"
      :reached-earliest="reachedEarliest"
      :formula-import-error="imported.formulaImportError.value"
      :formula-runtime-error="imported.formulaRuntimeError.value"
      :indicator-summary="imported.runtimeSummary.value"
      :position-entry="buyPoint.currentEntry.value"
      :buy-match="buyPoint.buyMatch.value"
      :basic-holding-info="buyPoint.basicHoldingInfo.value"
      :picking-buy-bar="buyPoint.pickingBuyBar.value"
      :find-open-by-date="buyPoint.findOpenPriceByDate"
      @pick-formula="imported.clearFormulaImportError"
      @formula-file-change="imported.handleFormulaFileChange"
      @activate-formula="imported.activateImportedIndicator"
      @deactivate-formula="imported.deactivateImportedIndicator"
      @remove-formula="imported.removeImportedIndicator"
      @start-pick-buy-bar="buyPoint.startPickBuyBar"
      @cancel-pick-buy-bar="buyPoint.cancelPickBuyBar"
      @save-position-entry="buyPoint.saveEntry"
      @clear-position-entry="buyPoint.clearEntry"
    >
      <div class="kline-stage" :class="{ 'is-picking-buy': buyPoint.pickingBuyBar.value }">
        <div v-if="buyPoint.pickingBuyBar.value" class="pick-buy-banner" role="status">
          <span>点击日 K 线设定买入日（默认取该日开盘价，按 Esc 取消）</span>
          <button
            type="button"
            class="pick-buy-cancel"
            @click="buyPoint.cancelPickBuyBar"
          >
            取消
          </button>
        </div>
        <div v-if="loading && !hasCandles" class="chart-overlay">
          <span class="chart-status-text">加载K线数据...</span>
        </div>
        <div v-else-if="error && !hasCandles" class="chart-overlay chart-error-overlay" role="alert">
          <CircleAlert class="chart-error-icon" :size="14" aria-hidden="true" />
          <span class="chart-error-text">{{ error }}</span>
          <button class="chart-retry-btn" @click="loadData(period)" aria-label="重新加载K线数据">重试</button>
        </div>
        <div ref="chartRef" class="chart-container"></div>
      </div>
    </KlineToolbar>
  </div>
</template>

<style scoped>
@import '@/assets/chart.css';

.kline-chart {
  flex: 1;
  min-height: 120px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

.kline-stage {
  flex: 1 1 auto;
  min-height: 100px;
  position: relative;
  overflow: hidden;
}

.kline-stage.is-picking-buy :deep(canvas) {
  cursor: crosshair !important;
}

.pick-buy-banner {
  position: absolute;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border: 1px solid var(--color-accent);
  border-radius: var(--radius-md);
  background: var(--color-surface-1);
  color: var(--color-text-primary);
  font-size: 11px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);
  white-space: nowrap;
}

.pick-buy-cancel {
  padding: 1px 6px;
  border: 1px solid var(--color-border-2);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  font-size: 10.5px;
  cursor: pointer;
}
.pick-buy-cancel:hover {
  color: var(--color-text-primary);
  border-color: var(--color-text-tertiary);
}
</style>
