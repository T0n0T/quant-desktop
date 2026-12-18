<script setup lang="ts">
// VS Code 风格原生窗口控制按钮组（最小化 / 最大化还原 / 隐藏到托盘）
import { useWindowChrome } from '@/composables/useWindowChrome';

const { isMaximized, minimizeWindow, toggleMaximizeWindow, closeWindow } = useWindowChrome();
</script>

<template>
  <div class="window-controls" data-no-drag>
    <button
      type="button"
      class="wc-btn"
      title="最小化"
      aria-label="最小化窗口"
      @click="minimizeWindow"
    >
      <svg viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
        <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" stroke-width="1.15" />
      </svg>
    </button>

    <button
      type="button"
      class="wc-btn"
      :title="isMaximized ? '向下还原' : '最大化'"
      :aria-label="isMaximized ? '还原窗口' : '最大化窗口'"
      @click="toggleMaximizeWindow"
    >
      <!-- 已最大化：双框还原图标；常规态：单框最大化图标 -->
      <svg v-if="isMaximized" viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
        <path d="M2.5 3.5V1.5H8.5V7.5H6.5" stroke="currentColor" stroke-width="1.05" />
        <rect x="1.5" y="3.5" width="5" height="5" stroke="currentColor" stroke-width="1.05" />
      </svg>
      <svg v-else viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
        <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" stroke-width="1.05" />
      </svg>
    </button>

    <button
      type="button"
      class="wc-btn wc-close"
      title="关闭（隐藏到系统托盘）"
      aria-label="关闭窗口并隐藏到托盘"
      @click="closeWindow"
    >
      <svg viewBox="0 0 10 10" width="10" height="10" fill="none" aria-hidden="true">
        <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.window-controls {
  display: inline-flex;
  align-items: stretch;
  height: 100%;
  flex-shrink: 0;
}

.wc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 100%;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}

.wc-btn:hover {
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
}
[data-theme="light"] .wc-btn:hover {
  background: rgba(0, 0, 0, 0.06);
}

.wc-btn:active {
  background: var(--color-surface-3);
}

.wc-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}

.wc-close:hover {
  background: #e81123;
  color: #ffffff;
}
.wc-close:active {
  background: #c50f1f;
  color: #ffffff;
}
</style>
