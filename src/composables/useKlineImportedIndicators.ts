// src/composables/useKlineImportedIndicators.ts
// 连接主图自定义 JSON 指标库 store、ImportedIndicatorLayer、买点上下文与工具栏弹窗。

import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import { computed, ref, watch, type Ref } from 'vue';
import { ImportedIndicatorLayer } from '@/charts/importedIndicatorLayer';
import { useImportedIndicatorsStore } from '@/stores/importedIndicators';
import type { KLineBar } from '@/types';
import {
  MAX_IMPORTED_INDICATOR_BYTES,
  type BuyPointContext,
  type ImportedIndicatorRecord,
  type IndicatorRuntimeSummary,
  type IndicatorSemanticColors,
} from '@/utils/importedIndicators';

function importedErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useKlineImportedIndicators(
  getCandles: () => readonly KLineBar[],
  buyContext?: Ref<BuyPointContext | null>,
  getSemanticColors?: () => IndicatorSemanticColors,
) {
  const importedIndicators = useImportedIndicatorsStore();
  importedIndicators.init();

  const formulaPopoverOpen = ref(false);
  const formulaImportError = ref('');
  const formulaRuntimeError = ref('');
  const runtimeSummary = ref<IndicatorRuntimeSummary | null>(null);
  const activeImportedRecord = computed(() => importedIndicators.activeRecord);

  let importedLayer: ImportedIndicatorLayer | null = null;
  let importedLayerReady = false;

  function currentOakBars() {
    return getCandles().map((bar) => ({
      time: bar.time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
    }));
  }

  function applyActiveImportedRecord(record: ImportedIndicatorRecord | null) {
    importedLayerReady = false;
    runtimeSummary.value = null;
    if (!importedLayer) return;
    formulaRuntimeError.value = importedLayer.setIndicator(record) ?? '';
    importedLayerReady = formulaRuntimeError.value === '';
  }

  function renderImportedIndicator() {
    if (!importedLayer || !importedLayerReady) {
      runtimeSummary.value = null;
      return;
    }
    const outcome = importedLayer.render();
    formulaRuntimeError.value = outcome.error ?? '';
    runtimeSummary.value = outcome.summary;
  }

  function resetImportedRenderer() {
    importedLayer?.resetRenderer();
    runtimeSummary.value = null;
  }

  function bindLayer(chart: IChartApi, mainSeries: ISeriesApi<'Candlestick'>) {
    importedLayer = new ImportedIndicatorLayer(chart, mainSeries, currentOakBars, {
      paneIndex: 0,
      getBuyContext: () => buyContext?.value ?? null,
      getSemanticColors,
    });
    applyActiveImportedRecord(activeImportedRecord.value);
  }

  function disposeLayer() {
    importedLayer?.dispose();
    importedLayer = null;
    importedLayerReady = false;
    runtimeSummary.value = null;
  }

  function clearFormulaImportError() {
    formulaImportError.value = '';
  }

  async function handleFormulaFileChange(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    formulaImportError.value = '';
    try {
      if (file.size > MAX_IMPORTED_INDICATOR_BYTES) {
        throw new Error(
          `指标文件超过 ${Math.round(MAX_IMPORTED_INDICATOR_BYTES / 1024)} KB 上限`,
        );
      }
      importedIndicators.importFile(file.name, await file.text());
      formulaPopoverOpen.value = false;
    } catch (error) {
      formulaImportError.value = importedErrorText(error);
      formulaPopoverOpen.value = true;
    }
  }

  function activateImportedIndicator(id: string) {
    formulaImportError.value = '';
    importedIndicators.setActive(id);
    formulaPopoverOpen.value = false;
  }

  function deactivateImportedIndicator() {
    formulaImportError.value = '';
    importedIndicators.setActive(null);
    formulaPopoverOpen.value = false;
  }

  function removeImportedIndicator(id: string) {
    const wasActive = importedIndicators.activeId === id;
    importedIndicators.remove(id);
    formulaImportError.value = '';
    if (wasActive) {
      formulaRuntimeError.value = '';
      runtimeSummary.value = null;
    }
  }

  watch(
    activeImportedRecord,
    (record) => {
      applyActiveImportedRecord(record);
      renderImportedIndicator();
    },
    { immediate: true },
  );

  if (buyContext) {
    watch(
      buyContext,
      () => {
        renderImportedIndicator();
      },
      { deep: true },
    );
  }

  return {
    activeImportedRecord,
    formulaPopoverOpen,
    formulaImportError,
    formulaRuntimeError,
    runtimeSummary,
    bindLayer,
    disposeLayer,
    renderImportedIndicator,
    resetImportedRenderer,
    clearFormulaImportError,
    handleFormulaFileChange,
    activateImportedIndicator,
    deactivateImportedIndicator,
    removeImportedIndicator,
  };
}
