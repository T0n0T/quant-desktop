<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { NSwitch } from 'naive-ui';
import { useSettingsStore } from '@/stores/settings';
import { useUpdaterStore } from '@/stores/updater';
import { useUpdateCheck } from '@/composables/useUpdateCheck';
import { openExternal } from '@/utils/external';
import { getVersion } from '@tauri-apps/api/app';
import { Keyboard } from '@lucide/vue';

const settings = useSettingsStore();
const updater = useUpdaterStore();
const { manualCheck } = useUpdateCheck();
const appVersion = ref('');

const GITHUB_URL = 'https://github.com/T0n0T/quant-desktop';

const props = withDefaults(defineProps<{
  copyright?: string;
}>(), {
  copyright: '© 2026 T0n0T',
});

/* 状态栏同排是 11px 文字与 13px 图标，将 NSwitch small 压到 15px 保持垂直对齐。 */
const autolaunchSwitchTheme = {
  railHeightSmall: '15px',
  railWidthSmall: '26px',
  buttonHeightSmall: '11px',
  buttonWidthSmall: '11px',
  buttonWidthPressedSmall: '16px',
};

onMounted(async () => {
  try {
    appVersion.value = await getVersion();
  } catch (e) {
    appVersion.value = '';
    console.warn('[StatusBar] getVersion failed:', e);
  }
});
</script>

<template>
  <footer class="status-bar">
    <!-- Zone 1: Version & Project links -->
    <div class="sb-zone sb-info">
      <span class="sb-version" v-if="appVersion">v{{ appVersion }}</span>
      <button
        v-if="settings.updaterAvailable"
        class="sb-check-btn"
        :class="{ 'sb-up-to-date': updater.isUpToDate }"
        :disabled="updater.updateStatus === 'checking'"
        @click="manualCheck"
      >
        {{ updater.updateStatus === 'checking' ? '检查中...' : updater.isUpToDate ? '已是最新' : '检查更新' }}
      </button>
      <span class="sb-sep">·</span>
      <a
        class="sb-link"
        :href="GITHUB_URL"
        target="_blank"
        rel="noopener noreferrer"
        title="访问本仓库 GitHub 主页"
        @click.prevent="openExternal(GITHUB_URL)"
      >{{ copyright }}</a>
      <a
        class="sb-icon-link"
        :href="GITHUB_URL"
        target="_blank"
        rel="noopener noreferrer"
        title="访问本仓库 GitHub 主页"
        aria-label="访问本仓库 GitHub 主页"
        @click.prevent="openExternal(GITHUB_URL)"
      >
        <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
          <path d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943"/>
        </svg>
      </a>
    </div>

    <!-- Zone 2: System preferences hints -->
    <div class="sb-zone sb-center">
      <div class="sb-autolaunch">
        <span class="sb-autolaunch-label">开机自启</span>
        <NSwitch
          size="small"
          :theme-overrides="autolaunchSwitchTheme"
          :value="settings.autoLaunch"
          aria-label="开机自启"
          @update:value="settings.toggleAutoLaunch()"
        />
      </div>
      <template v-if="settings.bossKey">
        <span class="sb-sep">·</span>
        <span class="sb-hotkey" title="全局老板键：一键隐藏主窗口">
          <Keyboard :size="12" aria-hidden="true" />
          老板键 <span class="mono">{{ settings.bossKey }}</span>
        </span>
      </template>
    </div>

  </footer>
</template>

<style scoped>
.status-bar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  height: var(--status-bar-height, 24px);
  padding: 0 12px;
  background: var(--color-surface-1);
  border-top: 1px solid var(--color-border-1);
  flex-shrink: 0;
  font-size: var(--text-xs);
  line-height: 1;
  color: var(--color-text-tertiary);
}

.sb-zone {
  display: flex;
  align-items: center;
  height: 100%;
  gap: 8px;
}
.sb-info {
  justify-self: start;
  min-width: 0;
}
.sb-center {
  justify-self: center;
}

.sb-sep {
  color: var(--color-border-2);
  user-select: none;
  font-weight: var(--font-weight-bold);
  line-height: 1;
}

.sb-version {
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
  font-family: var(--font-mono);
  line-height: 1;
}

.sb-check-btn {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-size: var(--text-xs);
  line-height: 1;
  font-family: var(--font-sans);
  cursor: pointer;
  transition: color var(--transition-fast), background var(--transition-fast);
}
.sb-check-btn:hover:not(:disabled) {
  color: var(--color-text-primary);
  background: var(--color-surface-2);
}
.sb-check-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.sb-check-btn.sb-up-to-date {
  color: var(--color-live);
}

.sb-link,
.sb-icon-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-text-tertiary);
  text-decoration: none;
  line-height: 1;
  transition: color var(--transition-fast);
  cursor: pointer;
}
.sb-link:hover,
.sb-icon-link:hover {
  color: var(--color-text-primary);
}

.sb-autolaunch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  line-height: 1;
  user-select: none;
}
.sb-autolaunch-label {
  color: var(--color-text-tertiary);
  transition: color var(--transition-fast);
}
.sb-autolaunch:hover .sb-autolaunch-label {
  color: var(--color-text-secondary);
}

.sb-hotkey {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-text-tertiary);
}
.mono {
  font-family: var(--font-mono);
}

</style>
