<script setup lang="ts">
import { computed } from 'vue';
import { marketTag } from '@/utils/format';

const props = defineProps<{ code: string; category: string; market?: string }>();

const label = computed(() => {
  if (props.market === 'HK') return '港股';
  if (props.market === 'US') return '美股';
  return marketTag(props.code, props.category);
});

const cls = computed(() => {
  if (props.market === 'HK') return 'tag-hk';
  if (props.market === 'US') return 'tag-us';
  if (props.category === 'ZS') return 'tag-index';
  return 'tag-stock';
});
</script>

<template>
  <span v-if="label" class="market-tag" :class="cls">{{ label }}</span>
</template>

<style scoped>
.market-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* 固定最小宽度，让「沪指/深A/ETF」等不同字数标签等宽，代码列对齐 */
  min-width: 28px;
  height: 15px;
  padding: 0 4px;
  border: 1px solid transparent;
  font-size: 9.5px;
  line-height: 1;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  font-family: var(--font-sans);
  font-weight: 600;
}
.tag-stock {
  color: var(--color-text-secondary);
  background: var(--color-surface-3);
  border-color: var(--color-border-2);
}
.tag-index {
  color: var(--color-warning);
  background: var(--color-warning-bg);
  border-color: color-mix(in srgb, var(--color-warning) 28%, transparent);
}
.tag-hk {
  color: var(--color-info);
  background: var(--color-info-bg);
  border-color: var(--color-info-border);
}
.tag-us {
  color: var(--color-market-us);
  background: var(--color-market-us-bg);
  border-color: var(--color-market-us-border);
}
</style>
