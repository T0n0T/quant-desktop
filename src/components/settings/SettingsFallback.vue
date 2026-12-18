<script setup lang="ts">
/**
 * 设置页异步 chunk 的加载/失败占位。
 *
 * 设置页把整块看盘界面替换掉（AppLayout 的 v-if），所以加载中或加载失败时
 * 不能什么都不画 —— 那样用户既看不到反馈，也没有「返回」按钮可点。
 * 失败态给一个整窗重载入口：chunk 加载失败通常意味着资源/环境异常，重启窗口
 * 是最直接且一定能退出的恢复路径。
 */
import { handleTitlebarDoubleClick } from '@/composables/useWindowChrome';
import WindowControls from '@/components/layout/WindowControls.vue';

defineProps<{ error?: Error | null }>();

function reload() {
  location.reload();
}
</script>

<template>
  <div class="settings-fallback-shell">
    <header
      class="fallback-header"
      data-tauri-drag-region
      @dblclick="handleTitlebarDoubleClick"
    >
      <span class="fallback-header-title" data-tauri-drag-region>设置</span>
      <div class="fallback-spacer" data-tauri-drag-region></div>
      <WindowControls />
    </header>
    <div class="settings-fallback" role="status" aria-live="polite">
      <template v-if="error">
        <p class="fallback-title fallback-title--error">设置页加载失败</p>
        <p class="fallback-detail">{{ error.message || String(error) }}</p>
        <button class="btn" @click="reload">重新加载</button>
      </template>
      <p v-else class="fallback-title">加载设置...</p>
    </div>
  </div>
</template>

<style scoped>
.settings-fallback-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface-0);
}
.fallback-header {
  display: flex;
  align-items: center;
  height: var(--header-height);
  padding: 0 0 0 12px;
  background: var(--color-surface-1);
  border-bottom: 1px solid var(--color-border-0);
  flex-shrink: 0;
  user-select: none;
}
.fallback-header-title {
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}
.fallback-spacer {
  flex: 1;
  height: 100%;
}
.settings-fallback {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-6);
}

.fallback-title {
  font-size: var(--text-sm);
  color: var(--color-text-secondary);
}
.fallback-title--error {
  color: var(--color-warning);
}

.fallback-detail {
  max-width: 420px;
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
  text-align: center;
  word-break: break-word;
}
</style>
