import { ref, watch } from 'vue';
import type { SubIndicatorType } from '@/types';
import { loadDualSubPaneEnabled, saveDualSubPaneEnabled } from '@/utils/paneSize';

type OscillatorIndicator = Exclude<SubIndicatorType, 'VOL'>;

/**
 * K 线副图模式（双副图 / 单副图 + 当前指标）的纯前端偏好。
 *
 * 默认双副图：VOLUME 常驻，第二个副图默认 MACD；单副图时可任选成交量 / MACD /
 * KDJ / RSI。用户在双副图下点「成交量」等同单副图只看 VOL，点任何振荡指标则回到
 * 该指标所在的模式；偏好存 localStorage，不写入数据库设置表。
 */
export function useSubPaneMode() {
  const persistedDual = loadDualSubPaneEnabled();
  const dualSubPane = ref(persistedDual);
  const activeSubIndicator = ref<SubIndicatorType>(persistedDual ? 'MACD' : 'VOL');
  const lastOscillator = ref<OscillatorIndicator>('MACD');

  if (persistedDual) lastOscillator.value = 'MACD';

  watch(activeSubIndicator, (name) => {
    if (name !== 'VOL') lastOscillator.value = name;
  });

  function setActiveSubIndicator(name: SubIndicatorType) {
    if (name === 'VOL') {
      activeSubIndicator.value = 'VOL';
      if (dualSubPane.value) {
        dualSubPane.value = false;
        saveDualSubPaneEnabled(false);
      }
      return;
    }
    activeSubIndicator.value = name;
  }

  function setDualSubPane(enabled: boolean) {
    if (enabled === dualSubPane.value) return;
    dualSubPane.value = enabled;
    saveDualSubPaneEnabled(enabled);
    // 从只有 VOL 的单副图切到双副图：第二格回到上次看过的振荡指标，避免 VOL+VOL。
    if (enabled && activeSubIndicator.value === 'VOL') {
      activeSubIndicator.value = lastOscillator.value;
    }
  }

  return {
    dualSubPane,
    activeSubIndicator,
    setActiveSubIndicator,
    setDualSubPane,
  };
}
