<script setup lang="ts">
import { computed } from 'vue';
import type { PeriodType } from '@/types';
import { useSettingsStore } from '@/stores/settings';

const props = defineProps<{
  modelValue: PeriodType;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: PeriodType];
}>();

const settings = useSettingsStore();

// OKX 终端周期条：全部直接平铺，不再把分钟周期藏进「更多」下拉。
// 新浪源不支持 1 分钟，沿用 minutePeriod 的约定只隐藏这一档。
const allTabs: { key: PeriodType; label: string }[] = [
  { key: 'minute', label: '分时' },
  { key: '1min', label: '1分' },
  { key: '5min', label: '5分' },
  { key: '15min', label: '15分' },
  { key: '30min', label: '30分' },
  { key: '60min', label: '60分' },
  { key: 'daily', label: '日K' },
  { key: 'weekly', label: '周K' },
  { key: 'monthly', label: '月K' },
];

const tabs = computed(() =>
  settings.activeDatasource === 'sina'
    ? allTabs.filter((tab) => tab.key !== '1min')
    : allTabs,
);
</script>

<template>
  <div class="chart-switcher" role="tablist" aria-label="图表周期切换">
    <button
      v-for="tab in tabs"
      :key="tab.key"
      type="button"
      role="tab"
      class="switcher-tab"
      :class="{ active: props.modelValue === tab.key }"
      :aria-selected="props.modelValue === tab.key"
      @click="emit('update:modelValue', tab.key)"
    >
      {{ tab.label }}
    </button>
  </div>
</template>

<style scoped>
.chart-switcher {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 0;
  background: transparent;
}
.switcher-tab {
  height: 21px;
  padding: 0 7px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.switcher-tab:hover {
  background: var(--color-surface-2);
  color: var(--color-text-primary);
}
.switcher-tab.active {
  background: var(--color-surface-3);
  color: var(--color-text-primary);
  font-weight: 600;
}
.switcher-tab:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
@media (max-width: 1040px) {
  .switcher-tab { padding: 0 6px; font-size: 11px; }
}
</style>
