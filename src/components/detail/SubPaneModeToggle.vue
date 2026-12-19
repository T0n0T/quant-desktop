<script setup lang="ts">
const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
}>();
</script>

<template>
  <div class="sub-pane-mode" role="group" aria-label="副图数量">
    <button
      type="button"
      class="mode-btn"
      :class="{ active: props.modelValue }"
      :aria-pressed="props.modelValue"
      title="成交量 + MACD/KDJ/RSI 双副图"
      @click="emit('update:modelValue', true)"
    >
      双副图
    </button>
    <button
      type="button"
      class="mode-btn"
      :class="{ active: !props.modelValue }"
      :aria-pressed="!props.modelValue"
      title="只显示当前选中的单个副图指标"
      @click="emit('update:modelValue', false)"
    >
      单副图
    </button>
  </div>
</template>

<style scoped>
.sub-pane-mode {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 1px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-md);
  background: var(--color-surface-1);
}
.mode-btn {
  height: 19px;
  padding: 0 7px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 10.5px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.mode-btn:hover {
  color: var(--color-text-secondary);
}
.mode-btn.active {
  background: var(--color-surface-3);
  color: var(--color-text-primary);
  font-weight: 600;
}
.mode-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
</style>
