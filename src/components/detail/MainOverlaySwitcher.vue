<script setup lang="ts">
import type { MainOverlayType } from '@/types';

const props = defineProps<{
  modelValue: MainOverlayType;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: MainOverlayType];
}>();

const overlays: { key: MainOverlayType; label: string; title: string }[] = [
  { key: 'MA', label: 'MA', title: '均线' },
  { key: 'BOLL', label: 'BOLL', title: '布林带' },
];
</script>

<template>
  <div class="main-overlay-switcher" role="tablist" aria-label="主图叠加指标切换">
    <button
      v-for="tab in overlays"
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
.main-overlay-switcher {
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
