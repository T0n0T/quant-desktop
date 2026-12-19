<script setup lang="ts">
import type { SubIndicatorType } from '@/types';

const props = defineProps<{
  modelValue: SubIndicatorType;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: SubIndicatorType];
}>();

// 全部副图指标直接平铺（不再用「更多」下拉）：
// 成交量用于单副图 VOL；MACD/KDJ/RSI 是双副图常驻 VOL 之外的第二格指标。
const indicatorTabs: { key: SubIndicatorType; label: string; title: string }[] = [
  { key: 'VOL', label: '成交量', title: '成交量（单副图）' },
  { key: 'MACD', label: 'MACD', title: 'MACD 指标' },
  { key: 'KDJ', label: 'KDJ', title: 'KDJ 指标' },
  { key: 'RSI', label: 'RSI', title: 'RSI 指标' },
];
</script>

<template>
  <div class="sub-indicator-switcher" role="tablist" aria-label="副图指标切换">
    <button
      v-for="tab in indicatorTabs"
      :key="tab.key"
      type="button"
      role="tab"
      :title="tab.title"
      :aria-selected="props.modelValue === tab.key"
      class="indicator-chip"
      :class="{ active: props.modelValue === tab.key }"
      @click="emit('update:modelValue', tab.key)"
    >
      {{ tab.label }}
    </button>
  </div>
</template>

<style scoped>
.sub-indicator-switcher {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.indicator-chip {
  height: 21px;
  padding: 0 7px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.indicator-chip:hover {
  color: var(--color-text-primary);
  background: var(--color-surface-2);
}
.indicator-chip.active {
  color: var(--color-text-primary);
  background: var(--color-surface-3);
  font-weight: 600;
}
.indicator-chip:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
</style>
