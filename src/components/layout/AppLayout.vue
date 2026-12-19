<script setup lang="ts">
import TopBar from './TopBar.vue';
import IndexBar from '@/components/index/IndexBar.vue';
import MarketOverviewPanel from '@/components/market/MarketOverviewPanel.vue';
import WatchlistTable from '@/components/watchlist/WatchlistTable.vue';
import StatusBar from './StatusBar.vue';
import QuickSearchDialog from './QuickSearchDialog.vue';
import WindowResizeHandles from './WindowResizeHandles.vue';
import { useWindowChrome } from '@/composables/useWindowChrome';
import { defineAsyncComponent, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useSettingsStore } from '@/stores/settings';
import { useWatchlistStore } from '@/stores/watchlist';
import { useWorkspaceStore } from '@/stores/workspace';
import type { StockBrief, WatchItem } from '@/types';
import { CircleAlert, RefreshCw, TriangleAlert } from '@lucide/vue';
import { prefetchWhenIdle } from '@/utils/prefetch';
import { CLEAR_INDEX_DETAIL_KEY } from '@/utils/keys';
import SettingsFallback from '@/components/settings/SettingsFallback.vue';

const loadSettingsPage = () => import('@/components/settings/SettingsPage.vue');
const SettingsPage = defineAsyncComponent({
  loader: loadSettingsPage,
  loadingComponent: SettingsFallback,
  errorComponent: SettingsFallback,
  delay: 150,
  timeout: 15000,
  onError(_error, retry, fail, attempts) {
    if (attempts <= 2) retry();
    else fail();
  },
});

const settings = useSettingsStore();
const watchlist = useWatchlistStore();
const workspace = useWorkspaceStore();
const { isMaximized } = useWindowChrome();

/**
 * 设置页用 v-if 而不是 v-show 覆盖看盘界面（停轮询 + 返回时重建自选表以重用默认排序）。
 */
const showSettings = ref(false);
const showQuickSearch = ref(false);
const watchlistTableRef = ref<InstanceType<typeof WatchlistTable> | null>(null);

const clearIndexDetailFn = ref<(() => void) | null>(null);
const clearStockDetailFn = ref<(() => void) | null>(null);

provide(CLEAR_INDEX_DETAIL_KEY, {
  registerClearIndexFn: (fn: () => void) => { clearIndexDetailFn.value = fn; },
  clearIndexDetail: () => {
    workspace.clearIndex();
    clearIndexDetailFn.value?.();
  },
  registerClearStockFn: (fn: () => void) => { clearStockDetailFn.value = fn; },
  clearStockDetail: () => {
    workspace.clearStock();
    clearStockDetailFn.value?.();
  },
});

/**
 * 首屏默认选中：自选快照首次到达（或当前分组首次有标的）时自动选第一只，
 * 让右侧工作台的图表 + 五档盘口直接有内容。只做一次；用户此后主动收起或点指数不再抢焦点。
 */
let didInitialAutoSelect = false;
watch(
  () => [
    watchlist.visibleItems.map((item) => item.id).join(','),
    workspace.selectedStock != null,
    workspace.selectedIndex != null,
  ] as const,
  ([, hasStock, hasIndex]) => {
    if (didInitialAutoSelect) return;
    if (hasStock || hasIndex) {
      didInitialAutoSelect = true;
      return;
    }
    const first = watchlist.visibleItems[0];
    if (first) {
      didInitialAutoSelect = true;
      workspace.selectStock(first);
    }
  },
  { immediate: true },
);

function handleGlobalKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    if (showSettings.value) return;
    e.preventDefault();
    showQuickSearch.value = !showQuickSearch.value;
  }
}

async function handleQuickSelectStock(item: WatchItem) {
  workspace.clearIndex();
  // 若目标标的未在当前分组，自动切到它所在的第一个分组
  const inCurrentGroup = watchlist.visibleItems.some((i) => i.id === item.id);
  if (!inCurrentGroup) {
    const groups = watchlist.groupsOf(item.id);
    if (groups.length > 0) {
      watchlist.activeGroupId = groups[0].id;
    }
  }
  await nextTick();
  watchlistTableRef.value?.selectStock(item);
}

/** 快捷搜索直接看图：不加入自选、不切换当前分组，直接在右侧详情抽屉预览 */
async function handleQuickPreviewStock(stock: StockBrief) {
  workspace.clearIndex();
  await nextTick();
  watchlistTableRef.value?.selectStock({
    code: stock.code,
    market: stock.market,
    name: stock.name,
  });
}

let unlistenOpenSettings: UnlistenFn | null = null;

onMounted(async () => {
  prefetchWhenIdle(loadSettingsPage);
  window.addEventListener('keydown', handleGlobalKeydown);
  try {
    unlistenOpenSettings = await listen('open-settings', () => {
      showQuickSearch.value = false;
      showSettings.value = true;
    });
  } catch (e) {
    console.error('[AppLayout] Failed to listen open-settings:', e);
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown);
  if (unlistenOpenSettings) unlistenOpenSettings();
});

defineProps<{
  initError?: string | null;
  initReady?: boolean;
  quoteError?: string | null;
  appError?: string | null;
}>();

defineEmits<{
  retry: [];
  dismissAppError: [];
}>();
</script>

<template>
  <div class="app-layout" :class="{ 'is-maximized': isMaximized }">
    <WindowResizeHandles v-if="!isMaximized" />
    <!-- Global init error banner -->
    <div v-if="initError" class="error-banner" role="alert">
      <div class="error-banner-content">
        <CircleAlert class="error-icon" :size="14" aria-hidden="true" />
        <span class="error-text">{{ initError }}</span>
        <button class="error-retry-btn" @click="$emit('retry')" aria-label="重新加载应用">
          <RefreshCw :size="12" aria-hidden="true" />
          重试
        </button>
      </div>
    </div>

    <!-- Global child component error boundary (non-blocking) -->
    <div v-else-if="appError && initReady" class="warning-banner" role="alert">
      <div class="warning-banner-content">
        <TriangleAlert class="warning-icon" :size="13" aria-hidden="true" />
        <span class="warning-text">{{ appError }}</span>
        <button class="error-dismiss-btn" @click="$emit('dismissAppError')" aria-label="关闭">✕</button>
      </div>
    </div>

    <!-- Quote listener error (non-blocking warning) -->
    <div v-else-if="quoteError && initReady" class="warning-banner" role="alert">
      <div class="warning-banner-content">
        <TriangleAlert class="warning-icon" :size="13" aria-hidden="true" />
        <span class="warning-text">行情数据连接异常，部分数据可能不是最新</span>
      </div>
    </div>

    <SettingsPage v-if="showSettings" @close="showSettings = false" />

    <template v-else>
      <TopBar
        :settings-open="showSettings"
        @open-search="showQuickSearch = true"
        @open-settings="showSettings = true"
      />
      <IndexBar />
      <MarketOverviewPanel v-if="settings.marketOverviewVisible" />
      <main class="main-content">
        <WatchlistTable ref="watchlistTableRef" />
      </main>
    </template>
    <StatusBar />

    <QuickSearchDialog
      v-if="!showSettings"
      v-model:show="showQuickSearch"
      @select-stock="handleQuickSelectStock"
      @preview-stock="handleQuickPreviewStock"
    />
  </div>
</template>

<style scoped>
.app-layout {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--color-surface-0);
  /* 无边框窗口在常规态补 1px 外轮廓，与桌面背景清晰分层（最大化时去掉以贴边） */
  border: 1px solid var(--color-border-1);
  overflow: hidden;
}
.app-layout.is-maximized {
  border: none;
}

.main-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* --- Error banner (blocking) --- */
.error-banner {
  background: var(--color-warning-bg);
  border-bottom: 1px solid var(--color-warning-border);
  flex-shrink: 0;
}
.error-banner-content {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  max-width: 100%;
}
.error-icon {
  color: var(--color-warning);
  flex-shrink: 0;
}
.error-text {
  flex: 1;
  min-width: 0;
  font-size: var(--text-xs);
  color: var(--color-warning);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.error-retry-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 2px 8px;
  border: 1px solid var(--color-warning-border);
  border-radius: var(--radius-sm);
  background: var(--color-warning-bg);
  color: var(--color-warning);
  font-size: var(--text-xs);
  font-family: var(--font-sans);
  cursor: pointer;
  transition: background var(--transition-fast);
}
.error-retry-btn:hover {
  filter: brightness(1.2);
}

/* --- Warning banner (non-blocking, quote error) --- */
.warning-banner {
  background: var(--color-warning-bg);
  border-bottom: 1px solid var(--color-warning-border);
  flex-shrink: 0;
  opacity: 0.7;
}
.warning-banner-content {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
}
.warning-icon {
  color: var(--color-warning);
  flex-shrink: 0;
}
.warning-text {
  font-size: 11px;
  color: var(--color-warning);
}
.error-dismiss-btn {
  flex-shrink: 0;
  background: none;
  border: none;
  color: var(--color-warning);
  font-size: 12px;
  cursor: pointer;
  padding: 2px 4px;
  line-height: 1;
  opacity: 0.6;
  transition: opacity var(--transition-fast);
}
.error-dismiss-btn:hover {
  opacity: 1;
}
</style>
