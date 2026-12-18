// src/composables/useWindowChrome.ts — 无边框主窗口（VS Code 风格标题栏）的窗口状态与动作
//
// 多个组件（AppLayout、TopBar、SettingsPage、WindowControls、WindowResizeHandles）
// 都需要知道当前是否最大化，这里用模块级引用计数共享一个 Tauri onResized 监听，
// 避免每挂载一个组件就重复挂监听器。

import { onMounted, onUnmounted, ref } from 'vue';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type WindowResizeDirection = Parameters<ReturnType<typeof getCurrentWindow>['startResizeDragging']>[0];

const isMaximized = ref(false);
let refCount = 0;
let unlistenResize: (() => void) | null = null;
let resizeRaf = 0;

function safeCurrentWindow() {
  try {
    return getCurrentWindow();
  } catch {
    // 纯浏览器 dev 或单测环境无 Tauri 运行时
    return null;
  }
}

async function syncMaximizedState() {
  const win = safeCurrentWindow();
  if (!win) return;
  try {
    isMaximized.value = await win.isMaximized();
  } catch {
    // 忽略测试环境异常
  }
}

function attachListener() {
  refCount++;
  if (refCount > 1) return;

  void syncMaximizedState();
  const win = safeCurrentWindow();
  if (!win) return;

  win
    .onResized(() => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        void syncMaximizedState();
      });
    })
    .then((unlisten) => {
      if (refCount === 0) unlisten();
      else unlistenResize = unlisten;
    })
    .catch(() => {
      // 非 Tauri 环境降级忽略
    });
}

function detachListener() {
  refCount = Math.max(0, refCount - 1);
  if (refCount > 0) return;
  unlistenResize?.();
  unlistenResize = null;
  if (resizeRaf) {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = 0;
  }
}

export async function minimizeWindow() {
  const win = safeCurrentWindow();
  if (!win) return;
  try {
    await win.minimize();
  } catch (e) {
    console.warn('[window-chrome] minimize failed:', e);
  }
}

export async function toggleMaximizeWindow() {
  const win = safeCurrentWindow();
  if (!win) return;
  try {
    await win.toggleMaximize();
    await syncMaximizedState();
  } catch (e) {
    console.warn('[window-chrome] toggleMaximize failed:', e);
  }
}

/** 触发与原生 × 一致的关闭路径：Rust CloseRequested 会保存位置尺寸并隐藏到托盘 */
export async function closeWindow() {
  const win = safeCurrentWindow();
  if (!win) return;
  try {
    await win.close();
  } catch (e) {
    console.warn('[window-chrome] close failed:', e);
  }
}

export async function startResize(direction: WindowResizeDirection) {
  const win = safeCurrentWindow();
  if (!win) return;
  try {
    await win.startResizeDragging(direction);
  } catch (e) {
    console.warn('[window-chrome] startResizeDragging failed:', e);
  }
}

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"], [data-no-drag]';

/** 标题栏空白处双击切换最大化/还原，避开交互控件。 */
export function handleTitlebarDoubleClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (target?.closest(INTERACTIVE_SELECTOR)) return;
  void toggleMaximizeWindow();
}

export function useWindowChrome() {
  onMounted(attachListener);
  onUnmounted(detachListener);

  return {
    isMaximized,
    minimizeWindow,
    toggleMaximizeWindow,
    closeWindow,
    startResize,
    handleTitlebarDoubleClick,
  };
}
