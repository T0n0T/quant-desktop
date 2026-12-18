<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useSettingsStore } from '@/stores/settings';
import { NDropdown } from 'naive-ui';
import { Moon, Radio, RefreshCw, Search, Settings, Sun } from '@lucide/vue';
import {
  resolveMarketSession,
  sessionFromBackendName,
  type MarketSessionInfo,
} from '@/utils/marketSession';
import { handleTitlebarDoubleClick } from '@/composables/useWindowChrome';
import WindowControls from './WindowControls.vue';
import appIconUrl from '../../../src-tauri/icons/32x32.png';

const props = withDefaults(defineProps<{
  settingsOpen?: boolean;
}>(), {
  settingsOpen: false,
});

const emit = defineEmits<{
  'open-search': [];
  'open-settings': [];
}>();

const settings = useSettingsStore();

const session = ref<MarketSessionInfo>(resolveMarketSession());
let sessionTimer: ReturnType<typeof setInterval> | null = null;
let unlistenSession: UnlistenFn | null = null;

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
const searchShortcut = isMac ? '⌘ K' : 'Ctrl K';

const dsDisplayName = computed(() => {
  const found = settings.datasources.find(([id]) => id === settings.activeDatasource);
  return found ? found[1] : settings.activeDatasource;
});

const dsOptions = computed(() =>
  settings.datasources.map(([id, name]) => ({
    label: name,
    key: id,
  }))
);

const themeToggleTitle = computed(() => {
  const current = settings.theme === 'dark' ? '深色' : '浅色';
  const next = settings.theme === 'dark' ? '浅色' : '深色';
  const suffix = settings.themeMode === 'system' ? '（当前跟随系统）' : '';
  return `当前${current}${suffix}，点击切换为${next}`;
});

function handleDsSelect(key: string) {
  settings.switchDatasource(key);
}

function toggleTheme() {
  void settings.setThemeMode(settings.theme === 'dark' ? 'light' : 'dark');
}

function toggleTicker() {
  void settings.setTickerVisible(!settings.tickerVisible);
}

onMounted(async () => {
  sessionTimer = setInterval(() => {
    session.value = resolveMarketSession();
  }, 30_000);

  try {
    unlistenSession = await listen<{ session?: string }>('market-session-changed', (event) => {
      const mapped = sessionFromBackendName(event.payload?.session);
      session.value = mapped ?? resolveMarketSession();
    });
  } catch (e) {
    console.warn('[TopBar] Failed to listen market-session-changed:', e);
  }
});

onUnmounted(() => {
  if (sessionTimer) clearInterval(sessionTimer);
  unlistenSession?.();
});
</script>

<template>
  <!-- VS Code 风格一体标题栏：空白处支持拖拽窗口，双击切换最大化/还原 -->
  <header
    class="top-bar"
    data-tauri-drag-region
    @dblclick="handleTitlebarDoubleClick"
  >
    <!-- Left: App icon + Brand + Live session pulse -->
    <div class="tb-left" data-tauri-drag-region>
      <img :src="appIconUrl" alt="" class="brand-icon" width="16" height="16" draggable="false" data-tauri-drag-region />
      <span class="brand-name" data-tauri-drag-region>QuantDesktop</span>
      <span
        class="session-pill"
        :class="`session-${session.key}`"
        :title="session.detail"
        data-tauri-drag-region
      >
        <span class="session-dot" :class="{ pulsing: session.trading }" aria-hidden="true"></span>
        <span class="session-label">{{ session.label }}</span>
        <span v-if="session.trading" class="session-rate tabular-nums">· {{ session.intervalLabel }}</span>
      </span>
    </div>

    <!-- Center: VS Code Command Center style quick search -->
    <button
      type="button"
      class="tb-search"
      :aria-label="`快捷搜索股票 (${searchShortcut})`"
      title="快捷搜索查看图表或添加自选"
      @click="emit('open-search')"
    >
      <Search :size="13" class="tb-search-icon" aria-hidden="true" />
      <span class="tb-search-placeholder">搜索代码 / 名称，看图或添加...</span>
      <kbd class="tb-kbd">{{ searchShortcut }}</kbd>
    </button>

    <!-- Right: Utility controls + flush window chrome -->
    <div class="tb-right" data-tauri-drag-region>
      <div class="tb-tools">
        <n-dropdown
          trigger="click"
          :options="dsOptions"
          @select="handleDsSelect"
        >
          <button type="button" class="tb-chip tb-ds" title="点击切换行情数据源">
            <span class="ds-label">{{ dsDisplayName }}</span>
            <RefreshCw :size="11" class="ds-swap-icon" aria-hidden="true" />
          </button>
        </n-dropdown>

        <button
          type="button"
          class="tb-chip tb-ticker-btn"
          :class="{ active: settings.tickerVisible }"
          :aria-pressed="settings.tickerVisible"
          :title="settings.tickerVisible ? '点击隐藏桌面悬浮行情条' : '点击显示桌面悬浮行情条'"
          @click="toggleTicker"
        >
          <Radio :size="12" aria-hidden="true" />
          <span class="ticker-label">行情条</span>
          <span class="ticker-dot" aria-hidden="true"></span>
        </button>

        <button
          type="button"
          class="tb-icon-btn"
          :title="themeToggleTitle"
          :aria-label="themeToggleTitle"
          @click="toggleTheme"
        >
          <Sun v-if="settings.theme === 'dark'" :size="14" aria-hidden="true" />
          <Moon v-else :size="14" aria-hidden="true" />
        </button>

        <button
          type="button"
          class="tb-chip tb-settings-btn"
          :class="{ active: props.settingsOpen }"
          :aria-pressed="props.settingsOpen"
          title="打开应用设置"
          @click="emit('open-settings')"
        >
          <Settings :size="13" aria-hidden="true" />
          <span class="settings-label">设置</span>
        </button>
      </div>

      <span class="tb-chrome-sep" aria-hidden="true"></span>
      <WindowControls />
    </div>
  </header>
</template>

<style scoped>
.top-bar {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: var(--space-3);
  height: var(--header-height);
  /* 右侧零内边距，让窗口三键贴齐窗口右上边缘（VS Code / Win11 体验） */
  padding: 0 0 0 12px;
  background: var(--color-surface-1);
  border-bottom: 1px solid var(--color-border-0);
  flex-shrink: 0;
  user-select: none;
}

/* ── Left: Icon + Brand + Session ── */
.tb-left {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 100%;
  min-width: 0;
}

.brand-icon {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  flex-shrink: 0;
}

.brand-name {
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.session-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 19px;
  padding: 0 7px;
  border-radius: var(--radius-full);
  font-size: 11px;
  font-weight: var(--font-weight-medium);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  white-space: nowrap;
}

.session-pill.session-morning,
.session-pill.session-afternoon {
  background: rgba(34, 197, 94, 0.12);
  color: #22c55e;
}
[data-theme="light"] .session-pill.session-morning,
[data-theme="light"] .session-pill.session-afternoon {
  background: rgba(22, 163, 74, 0.10);
  color: #15803d;
}
.session-pill.session-pre {
  background: var(--color-warning-bg);
  color: var(--color-warning);
}

.session-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}
.session-dot.pulsing {
  box-shadow: 0 0 0 2px color-mix(in srgb, currentColor 28%, transparent);
}
.session-rate {
  font-family: var(--font-mono);
  font-size: 10px;
  opacity: 0.85;
}

/* ── Center: VS Code Command Center Pill ── */
.tb-search {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: clamp(220px, 28vw, 350px);
  height: 24px;
  padding: 0 7px 0 9px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-md);
  background: var(--color-surface-0);
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  cursor: pointer;
  transition: border-color var(--transition-fast), color var(--transition-fast),
    background var(--transition-fast);
}
.tb-search:hover {
  border-color: color-mix(in srgb, var(--color-accent) 55%, var(--color-border-1));
  color: var(--color-text-secondary);
  background: var(--color-surface-2);
}
.tb-search:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.tb-search-icon {
  flex-shrink: 0;
}
.tb-search-placeholder {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tb-kbd {
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 3px;
  background: var(--color-surface-2);
  border: 1px solid var(--color-border-0);
  color: var(--color-text-tertiary);
}

/* ── Right: Tools + Window Controls ── */
.tb-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 100%;
  min-width: 0;
}

.tb-tools {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding-right: 8px;
}

.tb-chrome-sep {
  width: 1px;
  height: 16px;
  background: var(--color-border-0);
  flex-shrink: 0;
}

.tb-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 23px;
  padding: 0 8px;
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: background var(--transition-fast), color var(--transition-fast),
    border-color var(--transition-fast);
}
.tb-chip:hover {
  color: var(--color-text-primary);
  border-color: var(--color-border-1);
  background: var(--color-surface-3);
}
.tb-chip:focus-visible,
.tb-icon-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.tb-ds {
  background: var(--color-accent-dim);
  border-color: color-mix(in srgb, var(--color-accent) 28%, transparent);
  color: var(--color-accent);
}
.tb-ds:hover {
  background: color-mix(in srgb, var(--color-accent) 20%, transparent);
  border-color: color-mix(in srgb, var(--color-accent) 45%, transparent);
  color: var(--color-accent);
}
.ds-label { line-height: 1; }
.ds-swap-icon { flex-shrink: 0; }

.tb-ticker-btn .ticker-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--color-text-tertiary);
  opacity: 0.45;
  transition: background var(--transition-fast), opacity var(--transition-fast);
}
.tb-ticker-btn.active { color: var(--color-text-primary); }
.tb-ticker-btn.active .ticker-dot {
  background: #22c55e;
  opacity: 1;
}

.tb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 25px;
  height: 23px;
  padding: 0;
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast),
    border-color var(--transition-fast);
}
.tb-icon-btn:hover {
  color: var(--color-text-primary);
  border-color: var(--color-border-1);
  background: var(--color-surface-3);
}

.tb-settings-btn.active {
  background: var(--color-accent-dim);
  border-color: color-mix(in srgb, var(--color-accent) 35%, transparent);
  color: var(--color-accent);
}

@media (max-width: 960px) {
  .tb-search { width: 176px; }
  .ticker-label,
  .settings-label { display: none; }
}
@media (max-width: 820px) {
  .brand-name { display: none; }
}
</style>
