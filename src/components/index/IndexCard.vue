<script setup lang="ts">
import type { IndexQuote } from '@/types';
import { computed } from 'vue';
import { formatPrice } from '@/utils/format';
import TickerSparkline from '@/components/ticker/TickerSparkline.vue';

const props = defineProps<{
  index: IndexQuote;
  selected?: boolean;
}>();

const emit = defineEmits<{
  select: [index: IndexQuote];
}>();

const isUp = computed(() => props.index.change_pct >= 0);
const prevClose = computed(() => {
  const prev = props.index.price - props.index.change;
  return Number.isFinite(prev) && prev > 0 ? prev : undefined;
});
</script>

<template>
  <div
    class="index-card"
    :class="{
      'card-up': isUp,
      'card-down': !isUp,
      'card-selected': selected,
    }"
    role="button"
    tabindex="0"
    :aria-label="`查看 ${index.name} 详情`"
    @click="emit('select', index)"
    @keydown.enter="emit('select', index)"
    @keydown.space.prevent="emit('select', index)"
  >
    <div class="index-info">
      <span class="index-name">{{ index.name }}</span>
      <span class="index-price tabular-nums" :class="isUp ? 'up' : 'down'">
        {{ formatPrice(index.price) }}
      </span>
      <div class="index-change-row tabular-nums" :class="isUp ? 'up' : 'down'">
        <span>{{ isUp ? '+' : '' }}{{ formatPrice(index.change) }}</span>
        <span>{{ isUp ? '+' : '' }}{{ index.change_pct.toFixed(2) }}%</span>
      </div>
    </div>

    <div class="index-sparkline">
      <TickerSparkline
        :code="index.code"
        market="CN"
        chart-style="plain"
        :width="56"
        :prev-close="prevClose"
        :price="index.price"
      />
    </div>
  </div>
</template>

<style scoped>
.index-card {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  background: var(--color-surface-1);
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-lg);
  padding: 8px 10px 8px 13px;
  flex: 1 1 0;
  min-width: 124px;
  height: 64px;
  overflow: hidden;
  cursor: pointer;
  container-type: inline-size;
  transition: border-color var(--transition-fast), background var(--transition-fast),
    box-shadow var(--transition-fast);
}

/* 左侧 3px 语义色指示条，取代整卡大面积红/绿染底，降低普涨行情下的视觉噪度 */
.index-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--color-border-1);
  transition: opacity var(--transition-fast);
}
.card-up::before {
  background: var(--color-up);
}
.card-down::before {
  background: var(--color-down);
}

.index-card:hover {
  background: var(--color-surface-2);
  border-color: var(--color-border-1);
}
.index-card:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.card-selected {
  border-color: var(--color-accent) !important;
  background: color-mix(in srgb, var(--color-accent) 7%, var(--color-surface-1));
  box-shadow: 0 0 0 1px var(--color-accent);
}

.index-info {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 1px;
  min-width: 0;
}

.index-name {
  font-size: var(--text-xs);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
  white-space: nowrap;
  line-height: 1.2;
}

.index-price {
  font-size: 1.0625rem;
  font-weight: var(--font-weight-bold);
  font-family: var(--font-mono);
  line-height: 1.25;
  letter-spacing: -0.01em;
}

.index-change-row {
  display: flex;
  gap: 6px;
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  line-height: 1.15;
  white-space: nowrap;
}

.index-sparkline {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  opacity: 0.92;
}

/* 卡片过窄时（窄窗口或启用较多指数）自动隐藏迷你走势，优先保证数字不截断 */
@container (max-width: 158px) {
  .index-sparkline {
    display: none;
  }
}

.up { color: var(--color-up); }
.down { color: var(--color-down); }
</style>
