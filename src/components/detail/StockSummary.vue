<script setup lang="ts">
import { computed } from 'vue';
import type { Quote } from '@/types';
import { formatMarketPhase, formatQuoteAmount, formatQuotePrice, formatQuoteVolume } from '@/utils/format';

const props = defineProps<{
  quote: Quote;
}>();

const items = computed(() => [
  { label: '今开', value: formatQuotePrice(props.quote.open, props.quote.market) },
  { label: '最高', value: formatQuotePrice(props.quote.high, props.quote.market), tone: 'up' as const },
  { label: '最低', value: formatQuotePrice(props.quote.low, props.quote.market), tone: 'down' as const },
  { label: '成交量', value: formatQuoteVolume(props.quote.volume, props.quote.market) },
  { label: '成交额', value: formatQuoteAmount(props.quote.turnover, props.quote.market) },
  props.quote.market === 'US' || props.quote.market === 'HK'
    ? { label: '时段', value: formatMarketPhase(props.quote.market_phase, props.quote.market) }
    : {
      label: '换手率',
      value: props.quote.turnover_rate != null ? props.quote.turnover_rate.toFixed(2) + '%' : '--',
    },
]);
</script>

<template>
  <div class="stock-summary">
    <div class="summary-cell" v-for="item in items" :key="item.label">
      <span class="summary-label">{{ item.label }}</span>
      <span
        class="summary-value tabular-nums"
        :class="item.tone ? `tone-${item.tone}` : ''"
      >{{ item.value }}</span>
    </div>
  </div>
</template>

<style scoped>
.stock-summary {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
  padding: 7px 10px;
  background: var(--color-surface-0);
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  flex-shrink: 0;
}
.summary-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.summary-label {
  font-size: 10px;
  color: var(--color-text-tertiary);
  line-height: 1.2;
}
.summary-value {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.3;
}
.tone-up { color: var(--color-up); }
.tone-down { color: var(--color-down); }

@media (max-width: 520px) {
  .stock-summary {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
