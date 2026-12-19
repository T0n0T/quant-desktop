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
    :title="`${index.name} ${formatPrice(index.price)} ${index.change >= 0 ? '+' : ''}${formatPrice(index.change)} ${index.change_pct >= 0 ? '+' : ''}${index.change_pct.toFixed(2)}%`"
    @click="emit('select', index)"
    @keydown.enter="emit('select', index)"
    @keydown.space.prevent="emit('select', index)"
  >
    <div class="index-info">
      <div class="index-top-row">
        <span class="index-name">{{ index.name }}</span>
        <span class="index-pct tabular-nums" :class="isUp ? 'up' : 'down'">
          {{ isUp ? '+' : '' }}{{ index.change_pct.toFixed(2) }}%
        </span>
      </div>
      <span class="index-price tabular-nums">
        {{ formatPrice(index.price) }}
      </span>
    </div>

    <div class="index-sparkline">
      <TickerSparkline
        :code="index.code"
        market="CN"
        chart-style="plain"
        :width="40"
        :height="20"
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
  gap: 8px;
  background: var(--color-surface-0);
  border: none;
  border-right: 1px solid var(--color-border-0);
  border-radius: 0;
  padding: 0 10px;
  flex: 1 0 144px;
  min-width: 144px;
  height: var(--index-bar-height, 40px);
  overflow: hidden;
  cursor: pointer;
  container-type: inline-size;
  transition: background var(--transition-fast);
}
.index-card:last-child {
  border-right: none;
}
/* 选中态：中性底 + 底部 2px 白线（浅色主题黑线），不引入额外色相 */
.index-card::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: var(--color-text-primary);
  opacity: 0;
  transition: opacity var(--transition-fast);
}

.index-card:hover {
  background: var(--color-surface-hover);
}
.index-card:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}

.card-selected {
  background: var(--color-surface-selected);
}
.card-selected::after {
  opacity: 1;
}

.index-info {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  white-space: nowrap;
}

.index-top-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}

.index-name {
  font-size: 10.5px;
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.15;
}

.index-pct {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: var(--font-weight-medium);
  line-height: 1.1;
  flex-shrink: 0;
}

.index-price {
  font-size: 12px;
  font-weight: var(--font-weight-bold);
  font-family: var(--font-mono);
  line-height: 1.15;
  color: var(--color-text-primary);
}

.index-sparkline {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  opacity: 0.9;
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
