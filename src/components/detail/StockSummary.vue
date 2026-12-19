<script setup lang="ts">
import { computed } from 'vue';
import type { Quote } from '@/types';
import {
  formatMarketPhase,
  formatQuoteAmount,
  formatQuotePrice,
  formatQuoteVolume,
  getQuotePrecision,
} from '@/utils/format';

const props = defineProps<{ quote: Quote }>();

interface SummaryItem {
  label: string;
  value: string;
  tone?: 'up' | 'down';
}

/** 顶部盘口区无五档时落到的紧凑盘面信息：5 列 × 2 行，保持图表主视觉高度。 */
const items = computed<SummaryItem[]>(() => {
  const q = props.quote;
  const precision = getQuotePrecision(q.code, q.price);
  const prevClose = q.price - q.change;
  const amplitude = prevClose > 0 && Number.isFinite(q.high) && Number.isFinite(q.low)
    ? `${(((q.high - q.low) / prevClose) * 100).toFixed(2)}%`
    : '--';
  const pct = q.regular_change_pct ?? q.change_pct;
  const tone = pct >= 0 ? 'up' as const : 'down' as const;
  const last: SummaryItem = (q.market === 'US' || q.market === 'HK')
    ? { label: '时段', value: formatMarketPhase(q.market_phase, q.market) }
    : {
        label: '换手率',
        value: q.turnover_rate != null ? `${q.turnover_rate.toFixed(2)}%` : '--',
      };
  return [
    { label: '最新价', value: formatQuotePrice(q.price, q.market, '--', precision), tone },
    { label: '涨跌幅', value: `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`, tone },
    {
      label: '昨收',
      value: formatQuotePrice(prevClose > 0 ? prevClose : null, q.market, '--', getQuotePrecision(q.code, prevClose)),
    },
    { label: '今开', value: formatQuotePrice(q.open, q.market, '--', precision) },
    { label: '最高', value: formatQuotePrice(q.high, q.market, '--', precision), tone: 'up' as const },
    { label: '最低', value: formatQuotePrice(q.low, q.market, '--', precision), tone: 'down' as const },
    { label: '振幅', value: amplitude },
    { label: '成交量', value: formatQuoteVolume(q.volume, q.market) },
    { label: '成交额', value: formatQuoteAmount(q.turnover, q.market) },
    last,
  ];
});
</script>

<template>
  <div class="stock-summary-top">
    <div class="summary-top-grid" role="list" aria-label="盘面行情摘要">
      <div
        v-for="item in items"
        :key="item.label"
        class="top-cell"
        role="listitem"
      >
        <span class="summary-label">{{ item.label }}</span>
        <span
          class="summary-value tabular-nums"
          :class="item.tone ? `tone-${item.tone}` : ''"
        >{{ item.value }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.stock-summary-top {
  min-width: 0;
  background: var(--color-surface-0);
}
.summary-top-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  border-top: 1px solid var(--color-border-0);
  border-left: 1px solid var(--color-border-0);
}
.top-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  padding: 4px 8px;
  border-right: 1px solid var(--color-border-0);
  border-bottom: 1px solid var(--color-border-0);
}
.summary-label {
  color: var(--color-text-tertiary);
  font-size: 10px;
  line-height: 1.2;
}
.summary-value {
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-weight: 600;
  font-size: 11.5px;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tone-up { color: var(--color-up); }
.tone-down { color: var(--color-down); }
</style>
