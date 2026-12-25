// src/stores/chartPrefs.ts
// K 线图前端交互偏好：多选副图、BOLL 开关、主图均线配置（MA/EMA、颜色、显隐）
// 并与设置表 `settings.movingAveragePeriods` 保持双向同步，确保「设置 → 通用」与
// 图表工具栏均线弹窗始终一致。

import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type { SubIndicatorType } from '@/types';
import { useSettingsStore } from '@/stores/settings';
import {
  clampMaPeriod,
  createDefaultMaLines,
  createMaLinesFromPeriods,
  MA_COLOR_PALETTE,
  MAX_MA_LINES,
  parseMaLines,
  parseMaType,
  pickNextMaColor,
  pickNextMaPeriod,
  type MaLineConfig,
  type MaType,
} from '@/utils/indicators';
import {
  loadSubIndicators,
  parseSubIndicators,
  saveSubIndicators,
} from '@/utils/subIndicators';
import { DEFAULT_MOVING_AVERAGE_PERIODS } from '@/utils/movingAverage';

const MA_LINES_STORAGE_KEY = 'quant:kline-ma-lines:v1';
const SHOW_BOLL_STORAGE_KEY = 'quant:kline-show-boll:v1';

function loadStoredMaLines(fallbackPeriods: readonly number[]): MaLineConfig[] {
  try {
    const raw = window.localStorage.getItem(MA_LINES_STORAGE_KEY);
    if (raw !== null) {
      return parseMaLines(JSON.parse(raw), fallbackPeriods);
    }
  } catch {
    // 忽略存储异常
  }
  return createMaLinesFromPeriods(fallbackPeriods);
}

function saveStoredMaLines(lines: readonly MaLineConfig[]): void {
  try {
    window.localStorage.setItem(MA_LINES_STORAGE_KEY, JSON.stringify(lines));
  } catch {
    // 无 localStorage 时静默跳过
  }
}

function loadStoredShowBoll(): boolean {
  try {
    return window.localStorage.getItem(SHOW_BOLL_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveStoredShowBoll(show: boolean): void {
  try {
    window.localStorage.setItem(SHOW_BOLL_STORAGE_KEY, show ? '1' : '0');
  } catch {
    // 无 localStorage 时静默跳过
  }
}

function periodsKey(periods: readonly number[]): string {
  return periods.join(',');
}

export const useChartPrefsStore = defineStore('chartPrefs', () => {
  const settings = useSettingsStore();

  const subIndicators = ref<SubIndicatorType[]>(loadSubIndicators());
  const showBoll = ref<boolean>(loadStoredShowBoll());
  const maLines = ref<MaLineConfig[]>(loadStoredMaLines(settings.movingAveragePeriods));

  // 标记正在由图表工具栏回写 settings，避免回环触发覆盖本地 MA/EMA 类型与颜色
  let syncingToSettings = false;

  watch(
    () => settings.movingAveragePeriods,
    (nextPeriods) => {
      if (syncingToSettings) return;
      const currentPeriods = maLines.value.map((line) => line.period);
      if (periodsKey(currentPeriods) === periodsKey(nextPeriods)) return;
      // 保留同下标已有均线的类型/颜色/开关状态，仅按设置页的新周期列表对齐
      maLines.value = nextPeriods.slice(0, MAX_MA_LINES).map((period, idx) => {
        const prev = maLines.value[idx];
        return {
          id: prev?.id ?? `ma-default-${idx + 1}`,
          type: prev?.type ?? 'MA',
          period: clampMaPeriod(period, 20),
          color: prev?.color ?? MA_COLOR_PALETTE[idx % MA_COLOR_PALETTE.length],
          enabled: prev?.enabled ?? true,
        };
      });
      saveStoredMaLines(maLines.value);
    },
    { deep: true },
  );

  function syncPeriodsToSettings(lines: readonly MaLineConfig[]) {
    if (lines.length === 0) return;
    const nextPeriods = lines.map((line) => line.period);
    if (periodsKey(nextPeriods) === periodsKey(settings.movingAveragePeriods)) return;
    syncingToSettings = true;
    void settings.setMovingAveragePeriods(nextPeriods).finally(() => {
      syncingToSettings = false;
    });
  }

  function setSubIndicators(indicators: readonly SubIndicatorType[]) {
    subIndicators.value = parseSubIndicators([...indicators]);
    saveSubIndicators(subIndicators.value);
  }

  function toggleSubIndicator(indicator: SubIndicatorType) {
    const next = subIndicators.value.includes(indicator)
      ? subIndicators.value.filter((item) => item !== indicator)
      : [...subIndicators.value, indicator];
    setSubIndicators(next);
  }

  function setShowBoll(enabled: boolean) {
    showBoll.value = Boolean(enabled);
    saveStoredShowBoll(showBoll.value);
  }

  function toggleBoll() {
    setShowBoll(!showBoll.value);
  }

  function addMaLine(period?: number, type: MaType = 'MA'): boolean {
    if (maLines.value.length >= MAX_MA_LINES) return false;
    const nextPeriod = clampMaPeriod(period ?? pickNextMaPeriod(maLines.value), 20);
    const nextColor = pickNextMaColor(maLines.value);
    const id = `ma-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    maLines.value = [
      ...maLines.value,
      {
        id,
        type: parseMaType(type),
        period: nextPeriod,
        color: nextColor,
        enabled: true,
      },
    ];
    saveStoredMaLines(maLines.value);
    syncPeriodsToSettings(maLines.value);
    return true;
  }

  function updateMaLine(
    id: string,
    patch: Partial<Pick<MaLineConfig, 'period' | 'type' | 'color' | 'enabled'>>,
  ) {
    let changed = false;
    let periodChanged = false;
    maLines.value = maLines.value.map((line) => {
      if (line.id !== id) return line;
      changed = true;
      const nextPeriod = patch.period !== undefined
        ? clampMaPeriod(patch.period, line.period)
        : line.period;
      if (nextPeriod !== line.period) periodChanged = true;
      return {
        ...line,
        ...(patch.type !== undefined ? { type: parseMaType(patch.type) } : {}),
        period: nextPeriod,
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
      };
    });
    if (changed) {
      saveStoredMaLines(maLines.value);
      if (periodChanged) syncPeriodsToSettings(maLines.value);
    }
  }

  function cycleMaColor(id: string) {
    const line = maLines.value.find((item) => item.id === id);
    if (!line) return;
    const idx = MA_COLOR_PALETTE.findIndex(
      (c) => c.toLowerCase() === line.color.toLowerCase(),
    );
    const nextColor = MA_COLOR_PALETTE[(idx + 1) % MA_COLOR_PALETTE.length];
    updateMaLine(id, { color: nextColor });
  }

  function removeMaLine(id: string) {
    const next = maLines.value.filter((line) => line.id !== id);
    if (next.length === maLines.value.length) return;
    maLines.value = next;
    saveStoredMaLines(maLines.value);
    syncPeriodsToSettings(maLines.value);
  }

  function resetMaLines() {
    maLines.value = createDefaultMaLines();
    saveStoredMaLines(maLines.value);
    syncPeriodsToSettings(createMaLinesFromPeriods(DEFAULT_MOVING_AVERAGE_PERIODS));
  }

  return {
    subIndicators,
    showBoll,
    maLines,
    setSubIndicators,
    toggleSubIndicator,
    setShowBoll,
    toggleBoll,
    addMaLine,
    updateMaLine,
    cycleMaColor,
    removeMaLine,
    resetMaLines,
  };
});
