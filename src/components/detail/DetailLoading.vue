<script setup lang="ts">
/**
 * 详情面板懒加载时的占位。
 *
 * 尺寸与真实面板保持一致（宽屏右侧抽屉 / 窄屏底部分栏 / 指数浮层），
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
  background: var(--color-surface-1);
  padding: 12px 16px;
}

.detail-loading-text {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

/* 与 StockDetail 一致：宽屏右侧抽屉，宽度跟随 --detail-drawer-width */
.detail-loading--stock {
  flex: 0 0 var(--detail-drawer-width, 520px);
  height: 100%;
}

@media (max-width: 1039px) {
  .detail-loading--stock {
    flex: 0 1 auto;
    width: 100%;
    height: clamp(260px, 52vh, 520px);
    border-left: none;
    border-top: 1px solid var(--color-border-0);
  }
}

/* 与 IndexDetail 一致：挂在指数条下方的绝对定位浮层 */
.detail-loading--index {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  z-index: 10;
  border-top: 1px solid var(--color-border-0);
  height: min(560px, calc(100vh - 160px));
  box-shadow: var(--shadow-md);
}
</style>
