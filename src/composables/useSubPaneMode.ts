// src/composables/useSubPaneMode.ts
// K 线多选副图模式包装（委托给 useChartPrefsStore，支持 VOL / MACD / KDJ / RSI 四选多）。

import { computed } from 'vue';
import type { SubIndicatorType } from '@/types';
import { useChartPrefsStore } from '@/stores/chartPrefs';

export function useSubPaneMode() {
  const prefs = useChartPrefsStore();

  const activeSubIndicators = computed(() => prefs.subIndicators);

  function toggleSubIndicator(indicator: SubIndicatorType) {
    prefs.toggleSubIndicator(indicator);
  }

  function setSubIndicators(indicators: readonly SubIndicatorType[]) {
    prefs.setSubIndicators(indicators);
  }

  function hasSubIndicator(indicator: SubIndicatorType): boolean {
    return prefs.subIndicators.includes(indicator);
  }

  return {
    activeSubIndicators,
    toggleSubIndicator,
    setSubIndicators,
    hasSubIndicator,
  };
}
