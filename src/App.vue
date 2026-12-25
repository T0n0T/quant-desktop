<script setup lang="ts">
import { onMounted, onUnmounted, ref, computed, onErrorCaptured } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  NConfigProvider,
  darkTheme,
  lightTheme,
  zhCN,
  dateZhCN,
  NMessageProvider,
  type GlobalThemeOverrides,
} from 'naive-ui';
import { useSettingsStore } from '@/stores/settings';
import { useWatchlistStore } from '@/stores/watchlist';
import { useQuoteStore } from '@/stores/quote';
import { useUpdaterStore } from '@/stores/updater';
import AppLayout from '@/components/layout/AppLayout.vue';
import UpdateDialog from '@/components/updater/UpdateDialog.vue';
import { useUpdateCheck } from '@/composables/useUpdateCheck';

const settings = useSettingsStore();
const watchlist = useWatchlistStore();
const quote = useQuoteStore();
// Initialize updater event listeners early so backend events during
// startup are not missed (Pinia stores are lazy-initialized).
useUpdaterStore().initListeners();
// Composables must be called at setup top-level (not inside lifecycle
// hooks) per Vue 3 convention — ensures hooks are registered correctly
// even if the component is activated/deactivated by <KeepAlive>.
const { performStartupCheck } = useUpdateCheck();

const initError = ref<string | null>(null);
const initReady = ref(false);
const appError = ref<string | null>(null);
let unlistenSettings: UnlistenFn | undefined;

// 全局错误边界 — 捕获子组件中的未处理错误，防止静默崩溃
onErrorCaptured((err, instance, info) => {
  const componentName = instance?.$?.type?.__name
    || (instance?.$ as any)?.type?.name
    || 'Unknown';
  const msg = `[${componentName}] ${String(err).slice(0, 200)}`;
  console.error('[App] onErrorCaptured:', msg, info);

  if (!appError.value) {
    appError.value = `界面错误: ${msg}`;
  }
  // 阻止错误继续传播到浏览器控制台
  return false;
});

/**
 * naive-ui 主题覆盖 —— OKX 中性单色 + 纯黑自选表。
 *
 * cardColor / modalColor / popoverColor 有意保持 naive-ui 默认，不压成纯黑：
 * 设置页提交 905baa4 曾统一覆盖表面色，导致弹层/表头跟着变样而被否。浮层仍靠
 * 自身的中性灰抬升层与 1px 边框和画布区分。
 *
 * NDataTable 的 tdColor/thColor 默认派生自 cardColor（darkTheme 默认
 * neutralCard = rgb(24,24,28)），所以纯黑仅通过 `DataTable` 单独覆盖，不牵连
 * 弹窗、右键菜单等浮层。905baa4 的回归正是「改了全局表面色却没单独给表」。
 *
 * 全局主色改为高对比中性色后，实心主按钮/勾选框的图标文字必须同步使用
 * --color-cta-fg 对应的对比色：深色下是黑字，浅色下是白字，避免白底白字。
 * 开关的激活轨道用翡翠绿，让「已开启」有独立于中性主色的语义。
 *
 * 色值在这里是字面量而不是 var()：naive-ui 的主题覆盖在 JS 里做颜色运算
 * （derive 出 hover/pressed），CSS 变量在它那里只是不透明字符串，塞进去算不出来。
 */
const themeOverrides = computed<GlobalThemeOverrides>(() => {
  const isDark = settings.theme === 'dark';
  const c = isDark
    ? {
        border0: '#161616',
        border1: '#222222',
        textPrimary: '#f3f5f8',
        textSecondary: '#c2c8d1',
        textTertiary: '#7a828f',
        primary: '#eceff4',
        primaryHover: '#ffffff',
        primaryPressed: '#d1d5db',
        info: '#eceff4',
        infoHover: '#ffffff',
        infoPressed: '#d1d5db',
        error: '#f6465d',
        errorHover: '#ff7b8f',
        errorPressed: '#cf3349',
        accentDim: 'rgba(255, 255, 255, 0.09)',
        ctaFg: '#0b0b0b',
        checkboxBorder: '#555555',
        switchActive: '#0ecb81',
        table: {
          thColor: '#000000',
          tdColor: '#000000',
          tdColorHover: '#141414',
          thColorHover: '#0a0a0a',
          borderColor: '#161616',
          thTextColor: '#7a828f',
          tdTextColor: '#c2c8d1',
          tdPaddingSmall: '4px 10px',
          thPaddingSmall: '4px 10px',
        },
      }
    : {
        border0: '#eef0f2',
        border1: '#e2e5e9',
        textPrimary: '#111318',
        textSecondary: '#3b424d',
        textTertiary: '#6b7280',
        primary: '#111318',
        primaryHover: '#252830',
        primaryPressed: '#000000',
        info: '#111318',
        infoHover: '#252830',
        infoPressed: '#000000',
        error: '#e22943',
        errorHover: '#f04d63',
        errorPressed: '#b91c35',
        accentDim: 'rgba(17, 19, 24, 0.06)',
        ctaFg: '#ffffff',
        checkboxBorder: '#b8c0cc',
        switchActive: '#009c64',
        table: {
          thColor: '#ffffff',
          tdColor: '#ffffff',
          tdColorHover: '#f5f6f8',
          thColorHover: '#fafafa',
          borderColor: '#eef0f2',
          thTextColor: '#6b7280',
          tdTextColor: '#3b424d',
          tdPaddingSmall: '4px 10px',
          thPaddingSmall: '4px 10px',
        },
      };

  return {
    common: {
      primaryColor: c.primary,
      primaryColorHover: c.primaryHover,
      primaryColorPressed: c.primaryPressed,
      primaryColorSuppl: c.primary,
      infoColor: c.info,
      infoColorHover: c.infoHover,
      infoColorPressed: c.infoPressed,
      infoColorSuppl: c.info,
      errorColor: c.error,
      errorColorHover: c.errorHover,
      errorColorPressed: c.errorPressed,
      errorColorSuppl: c.error,
      borderColor: c.border1,
      dividerColor: c.border0,
      // 正文与标题用主文字色；弱化文字用 tertiary 而不是 naive-ui 默认的
      // 「主色叠透明度」—— 那套算法在深色底上会压到 3:1 以下
      textColorBase: c.textPrimary,
      textColor1: c.textPrimary,
      textColor2: c.textPrimary,
      textColor3: c.textTertiary,
      placeholderColor: c.textTertiary,
      iconColor: c.textSecondary,
      iconColorHover: c.textPrimary,
      iconColorPressed: c.textPrimary,
      hoverColor: c.accentDim,
    },
    Button: {
      textColorPrimary: c.ctaFg,
      textColorHoverPrimary: c.ctaFg,
      textColorPressedPrimary: c.ctaFg,
      textColorFocusPrimary: c.ctaFg,
      textColorDisabledPrimary: c.ctaFg,
    },
    Checkbox: {
      checkMarkColor: c.ctaFg,
      checkMarkColorDisabled: c.ctaFg,
      checkMarkColorDisabledChecked: c.ctaFg,
      colorChecked: c.primary,
      border: `1px solid ${c.checkboxBorder}`,
      borderChecked: `1px solid ${c.primary}`,
      borderFocus: `1px solid ${c.primary}`,
      boxShadowFocus: `0 0 0 2px ${c.accentDim}`,
    },
    Switch: {
      railColorActive: c.switchActive,
    },
    DatePicker: {
      itemTextColorActive: c.ctaFg,
    },
    DataTable: c.table,
  };
});

onMounted(async () => {
  try {
    // 托盘菜单、行情条右键菜单等原生入口会直接改库并广播 settings-changed；
    // 主窗口必须跟着更新，否则设置页的开关会停在旧状态（例如右键隐藏行情条
    // 后「显示行情条」仍显示为开）。applyRemoteSetting 只更新本地状态、不回
    // 广播，因此本窗口自己发出的 setSetting 事件也不会成环。
    unlistenSettings = await listen<{ key: string; value: string }>(
      'settings-changed',
      (event) => settings.applyRemoteSetting(event.payload.key, event.payload.value),
    );

    await settings.fetchSettings();
    // 涨跌配色必须在首屏渲染前落到 <html> 上，否则会先按默认的红涨绿跌画一帧，
    // 选绿涨红跌的用户能看到明显闪变。
    // 主题不用在这里应用：fetchSettings 一填好设置表，`<html data-theme>` 与窗口
    // 标题栏就跟着走了（见 stores/settings.ts 的三条 watch）。
    settings.applyColorScheme(settings.colorScheme);
    await watchlist.fetchWatchlist();
    await quote.startListening();
    initReady.value = true;

    // Startup update check (non-blocking, gated by trading session)
    performStartupCheck();
  } catch (e) {
    initError.value = `应用启动失败: ${String(e).slice(0, 200)}`;
    console.error('[App] init failed:', e);
  }
});

onUnmounted(() => {
  quote.stopListening();
  if (unlistenSettings) unlistenSettings();
});

function handleRetry() {
  initError.value = null;
  location.reload();
}
</script>

<template>
  <NConfigProvider
    :theme="settings.theme === 'dark' ? darkTheme : lightTheme"
    :theme-overrides="themeOverrides"
    :locale="zhCN"
    :date-locale="dateZhCN"
  >
    <NMessageProvider>
      <!-- 自选分组的删除确认是自建的 NModal 卡片（见 DeleteGroupDialog.vue），
           不再依赖 NDialogProvider；全局只剩消息通道这一层。 -->
      <AppLayout
        :init-error="initError"
        :init-ready="initReady"
        :quote-error="quote.error"
        :app-error="appError"
        @retry="handleRetry"
        @dismiss-app-error="appError = null"
      />
    </NMessageProvider>
    <UpdateDialog />
  </NConfigProvider>
</template>
