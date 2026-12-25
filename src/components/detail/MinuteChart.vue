<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue';
import { useMinuteChart } from '@/composables/useMinuteChart';
import { openExternal } from '@/utils/external';
import { formatPrice, formatQuoteVolume } from '@/utils/format';
import { percentText, sessionHoursLabel } from '@/utils/minuteAxis';
import { formatWallSecTime, localMsToWallSec } from '@/utils/klineTime';
import { CircleAlert } from '@lucide/vue';

const TRADINGVIEW_URL = 'https://www.tradingview.com/';

const props = defineProps<{
  code: string;
  market: string;
  name?: string;
  /** 兜底昨收（`price - change`）：正常从分时数据里算，只在窗口里没有上一交易日时用到 */
  prevClose?: number;
}>();

const chartRef = ref<HTMLElement | null>(null);

const {
  loading,
  error,
  hasBars,
  displayBar,
  effectivePrevClose,
  pricePrecision,
  sessionDate,
  initChart,
  loadData,
} = useMinuteChart({
  chartRef,
  code: computed(() => props.code),
  market: computed(() => props.market),
  name: computed(() => props.name ?? ''),
  prevClose: computed(() => props.prevClose),
});

const displayTimeText = computed(() => {
  const bar = displayBar.value;
  if (!bar) return '--';
  return formatWallSecTime(localMsToWallSec(bar.timestamp));
});

const displayPctText = computed(() => {
  const bar = displayBar.value;
  const prev = effectivePrevClose.value;
  if (!bar || prev <= 0) return '';
  return percentText(bar.close, prev);
});

const displayDirection = computed<'' | 'up' | 'down'>(() => {
  const bar = displayBar.value;
  const prev = effectivePrevClose.value;
  if (!bar || prev <= 0) return '';
  if (bar.close > prev) return 'up';
  if (bar.close < prev) return 'down';
  return '';
});

onMounted(async () => {
  await nextTick();
  initChart();
  await loadData();
});

watch(() => [props.code, props.market], async () => {
  await nextTick();
  initChart();
  await loadData();
});
</script>

<template>
  <div class="minute-chart">
    <div v-if="hasBars || loading" class="minute-info-bar tabular-nums">
      <template v-if="displayBar">
        <span class="mi-time">{{ displayTimeText }}</span>
        <span>
          现价
          <b :class="displayDirection">{{ formatPrice(displayBar.close, '--', pricePrecision) }}</b>
        </span>
        <span v-if="displayPctText" class="mi-pct" :class="displayDirection">
          {{ displayPctText }}
        </span>
        <span class="mi-avg">
          均价
          <b>{{ formatPrice(displayBar.avgPrice ?? displayBar.close, '--', pricePrecision) }}</b>
        </span>
        <span>
          量 <b>{{ formatQuoteVolume(displayBar.volume ?? 0, market) }}</b>
        </span>
      </template>
      <span v-else class="dim">加载分时数据…</span>
    </div>

    <div class="minute-stage">
      <div v-if="loading && !hasBars" class="chart-overlay">
        <span class="chart-status-text">加载分时图...</span>
      </div>
      <div v-else-if="error && !hasBars" class="chart-overlay chart-error-overlay" role="alert">
        <CircleAlert class="chart-error-icon" :size="14" aria-hidden="true" />
        <span class="chart-error-text">{{ error }}</span>
        <button class="chart-retry-btn" @click="loadData()" aria-label="重新加载分时图">重试</button>
      </div>
      <div ref="chartRef" class="chart-container"></div>
    </div>

    <div class="minute-foot-bar tabular-nums">
      <span class="mf-meta">
        <span v-if="sessionDate">{{ sessionDate }}</span>
        <span>{{ sessionHoursLabel(market) }}</span>
        <span>5s 刷新</span>
      </span>
      <a
        class="tv-powered"
        :href="TRADINGVIEW_URL"
        title="TradingView Lightweight Charts"
        @click.prevent="openExternal(TRADINGVIEW_URL)"
      >
        Powered by TradingView
      </a>
    </div>
  </div>
</template>

<style scoped>
@import '@/assets/chart.css';

.minute-chart {
  flex: 1;
  min-height: 120px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

.minute-info-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 10px;
  min-height: 24px;
  padding: 2px 10px;
  background: var(--color-surface-1);
  border-bottom: 1px solid var(--color-border-0);
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.3;
  flex: none;
}
.mi-time {
  color: var(--color-text-secondary);
  font-weight: 500;
}
.minute-info-bar b {
  font-weight: 600;
  color: var(--color-text-primary);
}
.minute-info-bar b.up,
.mi-pct.up {
  color: var(--color-up);
}
.minute-info-bar b.down,
.mi-pct.down {
  color: var(--color-down);
}
.mi-pct {
  font-weight: 600;
}
.mi-avg,
.mi-avg b {
  color: var(--color-chart-avg);
}

.minute-stage {
  flex: 1 1 auto;
  min-height: 100px;
  position: relative;
  overflow: hidden;
}

.minute-foot-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 22px;
  padding: 2px 10px;
  background: var(--color-surface-1);
  border-top: 1px solid var(--color-border-0);
  color: var(--color-text-tertiary);
  font-size: 10px;
  flex: none;
}
.mf-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
}
.tv-powered {
  color: var(--color-text-tertiary);
  text-decoration: none;
  font-family: var(--font-sans);
  font-size: 10px;
  opacity: 0.78;
  transition: opacity var(--transition-fast), color var(--transition-fast);
}
.tv-powered:hover {
  opacity: 1;
  color: var(--color-text-secondary);
  text-decoration: underline;
}
.dim {
  color: var(--color-text-tertiary);
}
</style>
