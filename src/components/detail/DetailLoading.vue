<script setup lang="ts">
/**
 * 详情面板懒加载时的占位。
 *
 * 尺寸与真实面板保持一致（右侧工作台的盘口 + 图表），
 * 避免异步 chunk 到位前后布局跳动。
 */
defineProps<{ variant: 'stock' | 'index' }>();
</script>

<template>
  <div
    class="detail-loading"
    :class="`detail-loading--${variant}`"
    role="status"
    aria-live="polite"
  >
    <span class="detail-loading-text">加载详情...</span>
  </div>
</template>

<style scoped>
.detail-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--color-surface-0);
  padding: 12px 16px;
}

.detail-loading-text {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

/* 个股与指数详情都占满右侧工作台，加载态不改变左右分栏几何 */
.detail-loading--stock {
  flex: 1;
  width: 100%;
  height: 100%;
}
.detail-loading--index {
  flex: 1;
  width: 100%;
  height: 100%;
}
</style>
