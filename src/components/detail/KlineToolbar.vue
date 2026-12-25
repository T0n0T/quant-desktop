<script setup lang="ts">
// K 线工具栏与多副图读数壳（参考 btc-select/src/components/kline/KlineToolbar.vue）：
// - 顶部 OHLC 十字线读数条
// - 均线图例 + BOLL 开关 + 均线弹窗（MA/EMA/周期/颜色/显隐）+ 主图公式 JSON 弹窗
// - 中部插槽：lightweight-charts v5 画布
// - 底部副图多选开关（VOL / MACD / KDJ / RSI）+ 实时读数 + 翻页状态 + Powered by TradingView
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Check,
  ChevronDown,
  Crosshair,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from '@lucide/vue';
import { NDatePicker, NInputNumber, NPopover } from 'naive-ui';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useChartPrefsStore } from '@/stores/chartPrefs';
import { useImportedIndicatorsStore } from '@/stores/importedIndicators';
import type { KLineBar, PeriodType, SubIndicatorType } from '@/types';
import type { MaLegendItem } from '@/composables/useChart';
import { isMinuteK } from '@/composables/minutePeriod';
import { openExternal } from '@/utils/external';
import { formatPrice, formatQuoteVolume } from '@/utils/format';
import { formatWallSecDate, formatWallSecDateTime } from '@/utils/klineTime';
import {
  MAX_IMPORTED_INDICATORS,
  type IndicatorRuntimeSummary,
} from '@/utils/importedIndicators';
import {
  specUsesBuyContext,
  type BuyBarMatch,
  type BuyPointContext,
  type TrailingStopMode,
} from '@/utils/quantIndicatorRunner';
import type { StoredPositionEntry } from '@/stores/positionEntries';
import {
  MAX_MA_LINES,
  MAX_MA_PERIOD,
  MIN_MA_PERIOD,
  pickNextMaPeriod,
  type BollPoint,
  type MaType,
} from '@/utils/indicators';

const TRADINGVIEW_URL = 'https://www.tradingview.com/';

const SUB_OPTIONS: readonly { value: SubIndicatorType; label: string; icon: typeof BarChart3 }[] = [
  { value: 'VOL', label: '成交量', icon: BarChart3 },
  { value: 'MACD', label: 'MACD', icon: Activity },
  { value: 'KDJ', label: 'KDJ', icon: Activity },
  { value: 'RSI', label: 'RSI', icon: Activity },
];

const TRAILING_OPTIONS: readonly { value: TrailingStopMode; label: string }[] = [
  { value: 'fixed', label: '固定 10%' },
  { value: 'atr', label: '2×ATR14' },
  { value: 'hybrid', label: '混合取大' },
];

const props = withDefaults(
  defineProps<{
    visible: boolean;
    market: string;
    period: PeriodType;
    precision: number;
    displayBar: KLineBar | null;
    latestBar?: KLineBar | null;
    maLegendItems: readonly MaLegendItem[];
    displayBoll: BollPoint | null;
    loadingOlder?: boolean;
    reachedEarliest?: boolean;
    formulaPopoverOpen?: boolean;
    formulaImportError?: string;
    formulaRuntimeError?: string;
    indicatorSummary?: IndicatorRuntimeSummary | null;
    positionPopoverOpen?: boolean;
    positionEntry?: StoredPositionEntry | null;
    buyMatch?: BuyBarMatch | null;
    basicHoldingInfo?: {
      age: number;
      latestClose: number;
      pnlPct: number;
      matchedBuyDate: string;
    } | null;
    pickingBuyBar?: boolean;
    findOpenByDate?: (ymd: string) => number | null;
  }>(),
  {
    latestBar: null,
    loadingOlder: false,
    reachedEarliest: false,
    formulaPopoverOpen: false,
    formulaImportError: '',
    formulaRuntimeError: '',
    indicatorSummary: null,
    positionPopoverOpen: false,
    positionEntry: null,
    buyMatch: null,
    basicHoldingInfo: null,
    pickingBuyBar: false,
    findOpenByDate: undefined,
  },
);

const emit = defineEmits<{
  'update:formulaPopoverOpen': [open: boolean];
  'update:positionPopoverOpen': [open: boolean];
  'pick-formula': [];
  'formula-file-change': [event: Event];
  'activate-formula': [id: string];
  'deactivate-formula': [];
  'remove-formula': [id: string];
  'start-pick-buy-bar': [];
  'cancel-pick-buy-bar': [];
  'save-position-entry': [config: BuyPointContext];
  'clear-position-entry': [];
}>();

const chartPrefs = useChartPrefsStore();
const importedIndicators = useImportedIndicatorsStore();

const activeImportedRecord = computed(() => importedIndicators.activeRecord);
const formulaOpen = computed({
  get: () => props.formulaPopoverOpen,
  set: (open: boolean) => emit('update:formulaPopoverOpen', open),
});
const positionOpen = computed({
  get: () => props.positionPopoverOpen,
  set: (open: boolean) => emit('update:positionPopoverOpen', open),
});
const isDailyPeriod = computed(() => props.period === 'daily');

const maPopoverOpen = ref(false);
const formulaFileInputRef = ref<HTMLInputElement | null>(null);
const newMaType = ref<MaType>('MA');
const newMaPeriod = ref<number>(pickNextMaPeriod(chartPrefs.maLines));

const draftBuyDate = ref('');
const draftBuyPrice = ref<number | null>(null);
const draftTrailingMode = ref<TrailingStopMode>('fixed');
const datePickerOpen = ref(false);

function syncPositionDraft() {
  datePickerOpen.value = false;
  if (props.positionEntry) {
    draftBuyDate.value = props.positionEntry.buyDate;
    draftBuyPrice.value = props.positionEntry.buyPrice;
    draftTrailingMode.value = props.positionEntry.trailingMode;
    return;
  }
  const refBar = props.latestBar ?? props.displayBar;
  if (refBar && isDailyPeriod.value) {
    draftBuyDate.value = formatWallSecDate(refBar.time);
    draftBuyPrice.value = refBar.open;
  } else {
    draftBuyDate.value = '';
    draftBuyPrice.value = null;
  }
  draftTrailingMode.value = 'fixed';
}

watch(
  () => [positionOpen.value, props.positionEntry] as const,
  ([open]) => {
    if (open) syncPositionDraft();
    else datePickerOpen.value = false;
  },
);

function handleDraftDateUpdate(val: string | null) {
  draftBuyDate.value = val ?? '';
  if (val && props.findOpenByDate) {
    const matchedOpen = props.findOpenByDate(val);
    if (matchedOpen !== null && Number.isFinite(matchedOpen) && matchedOpen > 0) {
      draftBuyPrice.value = matchedOpen;
    }
  }
}

function handleSavePosition() {
  if (!draftBuyDate.value || draftBuyPrice.value === null || draftBuyPrice.value <= 0) return;
  emit('save-position-entry', {
    buyDate: draftBuyDate.value,
    buyPrice: draftBuyPrice.value,
    trailingMode: draftTrailingMode.value,
  });
}

const canSavePosition = computed(
  () =>
    isDailyPeriod.value &&
    /^\d{4}-\d{2}-\d{2}$/.test(draftBuyDate.value) &&
    draftBuyPrice.value !== null &&
    Number.isFinite(draftBuyPrice.value) &&
    draftBuyPrice.value > 0,
);

const formulaManagesPosition = computed(
  () =>
    Boolean(props.indicatorSummary?.supportsBuyContext) &&
    props.indicatorSummary?.matchStatus === 'matched' &&
    props.indicatorSummary?.positionStatus !== 'unmanaged',
);

const positionStatusBadge = computed(() => {
  if (!props.positionEntry) return null;
  if (!isDailyPeriod.value) return { text: '仅日K', cls: 'muted' };
  const match = props.buyMatch;
  if (!match || match.status !== 'matched') return { text: '待加载', cls: 'muted' };
  if (formulaManagesPosition.value && props.indicatorSummary) {
    const s = props.indicatorSummary;
    if (s.positionStatus === 'cleared') {
      return { text: s.clearEvent?.labels[0] ?? '已清', cls: 'cleared' };
    }
    if (s.positionStatus === 'reduced') {
      return { text: `半仓 T+${s.age}`, cls: 'reduced' };
    }
    return { text: `T+${s.age}`, cls: 'holding' };
  }
  const age = props.basicHoldingInfo?.age ?? 0;
  return { text: `T+${age}`, cls: 'holding' };
});

const positionPriceStep = computed(() => Number((1 / Math.pow(10, props.precision)).toFixed(props.precision)));

const displayBarPct = computed(() => {
  const bar = props.displayBar;
  if (!bar || !Number.isFinite(bar.open) || bar.open === 0) return null;
  return ((bar.close - bar.open) / bar.open) * 100;
});

const canAddMa = computed(() => chartPrefs.maLines.length < MAX_MA_LINES);

function handleAddMa() {
  if (!canAddMa.value) return;
  const added = chartPrefs.addMaLine(newMaPeriod.value, newMaType.value);
  if (added) {
    newMaPeriod.value = pickNextMaPeriod(chartPrefs.maLines);
  }
}

function handleMaPeriodUpdate(id: string, value: number | null) {
  if (value === null || !Number.isFinite(value)) return;
  chartPrefs.updateMaLine(id, { period: value });
}

function handleResetMa() {
  chartPrefs.resetMaLines();
  newMaPeriod.value = pickNextMaPeriod(chartPrefs.maLines);
}

// 捕获阶段拦截 Esc：先取消选点/关弹窗，不冒泡到详情页的 Esc 关闭监听
function handlePopoverEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  if (props.pickingBuyBar) {
    event.preventDefault();
    event.stopImmediatePropagation();
    emit('cancel-pick-buy-bar');
  } else if (maPopoverOpen.value) {
    event.preventDefault();
    event.stopImmediatePropagation();
    maPopoverOpen.value = false;
  } else if (formulaOpen.value) {
    event.preventDefault();
    event.stopImmediatePropagation();
    formulaOpen.value = false;
  } else if (datePickerOpen.value) {
    event.preventDefault();
    event.stopImmediatePropagation();
    datePickerOpen.value = false;
  } else if (positionOpen.value) {
    event.preventDefault();
    event.stopImmediatePropagation();
    positionOpen.value = false;
  }
}

watch(
  () => maPopoverOpen.value || formulaOpen.value || positionOpen.value || props.pickingBuyBar,
  (anyOpen) => {
    if (anyOpen) {
      window.addEventListener('keydown', handlePopoverEscape, true);
    } else {
      window.removeEventListener('keydown', handlePopoverEscape, true);
    }
  },
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handlePopoverEscape, true);
});

function handleOpenFormulaPicker() {
  emit('pick-formula');
  formulaFileInputRef.value?.click();
}

function handleFormulaInputChange(event: Event) {
  emit('formula-file-change', event);
}
</script>

<template>
  <div v-if="visible" class="ohlc-bar tabular-nums">
    <template v-if="displayBar">
      <span class="ohlc-time">{{ formatWallSecDateTime(displayBar.time, isMinuteK(period)) }}</span>
      <span>开 <b>{{ formatPrice(displayBar.open, '--', precision) }}</b></span>
      <span>高 <b class="up">{{ formatPrice(displayBar.high, '--', precision) }}</b></span>
      <span>低 <b class="down">{{ formatPrice(displayBar.low, '--', precision) }}</b></span>
      <span>
        收
        <b :class="displayBar.close >= displayBar.open ? 'up' : 'down'">
          {{ formatPrice(displayBar.close, '--', precision) }}
        </b>
      </span>
      <span
        v-if="displayBarPct !== null"
        class="ohlc-pct"
        :class="displayBarPct >= 0 ? 'up' : 'down'"
      >
        {{ displayBarPct >= 0 ? '+' : '' }}{{ displayBarPct.toFixed(2) }}%
      </span>
      <span>量 <b>{{ formatQuoteVolume(displayBar.volume, market) }}</b></span>
    </template>
    <span v-else class="ohlc-loading">
      <Loader2 :size="11" class="spin" aria-hidden="true" />
      <span>加载 K 线数据…</span>
    </span>
  </div>

  <div v-if="visible" class="ma-bar tabular-nums">
    <div class="ma-legend-items">
      <button
        v-for="item in maLegendItems"
        :key="item.cfg.id"
        type="button"
        class="ma-chip"
        :class="{ muted: !item.cfg.enabled }"
        :title="item.cfg.enabled ? `点击隐藏 ${item.label}` : `点击显示 ${item.label}`"
        @click="chartPrefs.updateMaLine(item.cfg.id, { enabled: !item.cfg.enabled })"
      >
        <span class="ma-dot" :style="{ background: item.cfg.color }" aria-hidden="true" />
        <span :style="{ color: item.cfg.enabled ? item.cfg.color : undefined }">
          {{ item.label }}
        </span>
        <b v-if="item.cfg.enabled" class="ma-val">
          {{ item.value !== null ? formatPrice(item.value, '--', precision) : '—' }}
        </b>
      </button>

      <span v-if="chartPrefs.showBoll" class="boll-legend">
        <span class="boll-tag">BOLL(20,2)</span>
        <template v-if="displayBoll">
          <span>UP <b class="boll-up">{{ formatPrice(displayBoll.upper, '--', precision) }}</b></span>
          <span>MID <b class="boll-mid">{{ formatPrice(displayBoll.mid, '--', precision) }}</b></span>
          <span>DN <b class="boll-dn">{{ formatPrice(displayBoll.lower, '--', precision) }}</b></span>
        </template>
        <span v-else class="dim">—</span>
      </span>

      <span v-if="maLegendItems.length === 0 && !chartPrefs.showBoll" class="dim ma-empty-hint">
        无叠加指标
      </span>
    </div>

    <div class="ma-controls">
      <button
        type="button"
        class="ma-config-btn"
        :class="{ active: chartPrefs.showBoll }"
        :aria-pressed="chartPrefs.showBoll"
        title="叠加/隐藏布林带 BOLL(20,2)"
        @click="chartPrefs.toggleBoll()"
      >
        BOLL
      </button>

      <n-popover
        v-model:show="maPopoverOpen"
        trigger="click"
        placement="bottom-end"
        :show-arrow="false"
      >
        <template #trigger>
          <button
            type="button"
            class="ma-config-btn"
            :class="{ open: maPopoverOpen }"
            title="自定义均线数量、类型（MA/EMA）与周期"
            aria-label="均线设置"
          >
            <SlidersHorizontal :size="11" aria-hidden="true" />
            <span>均线</span>
            <span class="ma-count">{{ chartPrefs.maLines.length }}/{{ MAX_MA_LINES }}</span>
          </button>
        </template>

        <div class="ma-popover">
          <div class="ma-pop-head">
            <div class="ma-pop-title">
              <b>均线指标</b>
              <span class="count-pill tabular-nums">{{ chartPrefs.maLines.length }} / {{ MAX_MA_LINES }}</span>
            </div>
            <button
              type="button"
              class="pop-link-btn"
              title="恢复默认 MA5 / MA10 / MA20 / MA60"
              @click="handleResetMa"
            >
              <RotateCcw :size="11" aria-hidden="true" />
              <span>重置</span>
            </button>
          </div>

          <div v-if="chartPrefs.maLines.length > 0" class="ma-pop-list">
            <div v-for="line in chartPrefs.maLines" :key="line.id" class="ma-pop-row">
              <button
                type="button"
                class="ma-icon-btn"
                :class="{ off: !line.enabled }"
                :title="line.enabled ? '隐藏均线' : '显示均线'"
                :aria-label="line.enabled ? '隐藏均线' : '显示均线'"
                @click="chartPrefs.updateMaLine(line.id, { enabled: !line.enabled })"
              >
                <Eye v-if="line.enabled" :size="13" aria-hidden="true" />
                <EyeOff v-else :size="13" aria-hidden="true" />
              </button>

              <button
                type="button"
                class="ma-color-btn"
                :style="{ background: line.color }"
                title="点击切换颜色"
                aria-label="切换均线颜色"
                @click="chartPrefs.cycleMaColor(line.id)"
              />

              <button
                type="button"
                class="ma-type-btn tabular-nums"
                title="点击切换 MA / EMA"
                @click="chartPrefs.updateMaLine(line.id, { type: line.type === 'MA' ? 'EMA' : 'MA' })"
              >
                {{ line.type }}
              </button>

              <n-input-number
                :value="line.period"
                size="tiny"
                :min="MIN_MA_PERIOD"
                :max="MAX_MA_PERIOD"
                :step="1"
                :precision="0"
                style="width: 82px"
                @update:value="(val: number | null) => handleMaPeriodUpdate(line.id, val)"
              />

              <button
                type="button"
                class="ma-icon-btn danger-hover"
                title="删除均线"
                aria-label="删除均线"
                @click="chartPrefs.removeMaLine(line.id)"
              >
                <Trash2 :size="12" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div v-else class="ma-pop-empty dim">暂无均线，可在下方添加</div>

          <div v-if="canAddMa" class="ma-pop-add">
            <button
              type="button"
              class="ma-type-btn tabular-nums"
              title="点击切换 MA / EMA"
              @click="newMaType = newMaType === 'MA' ? 'EMA' : 'MA'"
            >
              {{ newMaType }}
            </button>
            <n-input-number
              v-model:value="newMaPeriod"
              size="tiny"
              :min="MIN_MA_PERIOD"
              :max="MAX_MA_PERIOD"
              :step="1"
              :precision="0"
              style="width: 82px"
              @keyup.enter="handleAddMa"
            />
            <button type="button" class="pop-primary-btn" @click="handleAddMa">
              <Plus :size="12" aria-hidden="true" />
              <span>添加</span>
            </button>
          </div>
          <div v-else class="ma-pop-limit dim">已达上限（最多 {{ MAX_MA_LINES }} 条均线）</div>
        </div>
      </n-popover>

      <n-popover
        v-model:show="formulaOpen"
        trigger="click"
        placement="bottom-end"
        :show-arrow="false"
      >
        <template #trigger>
          <button
            type="button"
            class="formula-select-trigger"
            :class="{
              open: formulaOpen,
              active: Boolean(activeImportedRecord),
              'has-error': Boolean(formulaRuntimeError || formulaImportError),
            }"
            :title="
              formulaRuntimeError ||
              formulaImportError ||
              (activeImportedRecord
                ? `当前主图指标：${activeImportedRecord.title}（点击切换或导入）`
                : '选择或导入主图 JSON 指标')
            "
            aria-label="主图指标下拉选择"
            aria-haspopup="listbox"
            :aria-expanded="formulaOpen"
          >
            <AlertTriangle
              v-if="formulaRuntimeError || formulaImportError"
              :size="11"
              class="formula-trigger-icon"
              aria-hidden="true"
            />
            <Activity v-else :size="11" class="formula-trigger-icon" aria-hidden="true" />
            <span class="formula-trigger-label">
              {{ activeImportedRecord ? activeImportedRecord.title : '主图指标：无' }}
            </span>
            <ChevronDown
              :size="11"
              class="formula-chevron"
              :class="{ rotated: formulaOpen }"
              aria-hidden="true"
            />
          </button>
        </template>

        <div class="formula-popover" role="listbox" aria-label="已导入主图指标列表">
          <div class="ma-pop-head">
            <div class="ma-pop-title">
              <b>主图指标</b>
              <span class="count-pill tabular-nums">
                {{ importedIndicators.records.length }} / {{ MAX_IMPORTED_INDICATORS }}
              </span>
            </div>
            <span class="formula-scope dim">导入后自动保留</span>
          </div>

          <button
            type="button"
            class="formula-none-option"
            :class="{ active: !activeImportedRecord }"
            role="option"
            :aria-selected="!activeImportedRecord"
            @click="emit('deactivate-formula')"
          >
            <span class="formula-check" aria-hidden="true">
              <Check v-if="!activeImportedRecord" :size="12" :stroke-width="2.5" />
            </span>
            <span class="formula-none-text">无（默认 K 线）</span>
          </button>

          <div class="formula-divider" />

          <div v-if="importedIndicators.records.length > 0" class="formula-list">
            <div
              v-for="record in importedIndicators.records"
              :key="record.id"
              class="formula-row"
              :class="{ active: record.id === importedIndicators.activeId }"
              role="option"
              :aria-selected="record.id === importedIndicators.activeId"
            >
              <button
                type="button"
                class="formula-select"
                :title="`${record.title} (${record.fileName})`"
                @click="emit('activate-formula', record.id)"
              >
                <span class="formula-check" aria-hidden="true">
                  <Check
                    v-if="record.id === importedIndicators.activeId"
                    :size="12"
                    :stroke-width="2.5"
                  />
                </span>
                <span class="formula-info">
                  <span class="formula-title-row">
                    <b>{{ record.title }}</b>
                    <span v-if="specUsesBuyContext(record.spec)" class="formula-buy-tag">
                      买点联动
                    </span>
                  </span>
                  <small>{{ record.fileName }}</small>
                </span>
              </button>
              <button
                type="button"
                class="ma-icon-btn danger-hover"
                title="删除该主图指标"
                aria-label="删除该主图指标"
                @click.stop="emit('remove-formula', record.id)"
              >
                <Trash2 :size="12" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div v-else class="ma-pop-empty dim">尚未导入主图指标，点击下方导入 JSON</div>

          <div class="formula-actions">
            <button
              type="button"
              class="pop-primary-btn"
              @click="handleOpenFormulaPicker"
            >
              <Plus :size="12" aria-hidden="true" />
              <span>导入 JSON</span>
            </button>
            <span class="formula-scope dim">仅主图叠加 · ≤128 KB</span>
          </div>
          <div v-if="formulaImportError" class="formula-error">{{ formulaImportError }}</div>
          <div v-if="formulaRuntimeError" class="formula-error">{{ formulaRuntimeError }}</div>
        </div>
      </n-popover>

      <n-popover
        v-model:show="positionOpen"
        trigger="click"
        placement="bottom-end"
        :show-arrow="false"
      >
        <template #trigger>
          <button
            type="button"
            class="ma-config-btn"
            :class="{
              open: positionOpen || pickingBuyBar,
              active: Boolean(positionEntry),
            }"
            title="独立于主图公式：按当前标的设定买点，跟踪 6 条分级退出规则与参考线"
            aria-label="买点设置"
          >
            <Crosshair :size="11" aria-hidden="true" />
            <span>买点</span>
            <span
              v-if="positionStatusBadge"
              class="pos-trigger-badge tabular-nums"
              :class="positionStatusBadge.cls"
            >
              {{ positionStatusBadge.text }}
            </span>
            <span v-else class="ma-count">未设</span>
          </button>
        </template>

        <div class="pos-popover">
          <div class="ma-pop-head">
            <div class="ma-pop-title">
              <b>持仓买点跟踪</b>
              <span v-if="positionStatusBadge" class="count-pill tabular-nums">
                {{ positionStatusBadge.text }}
              </span>
            </div>
            <button
              v-if="positionEntry"
              type="button"
              class="pop-link-btn danger-text"
              title="清除当前标的买点，恢复纯量价展示"
              @click="emit('clear-position-entry')"
            >
              清除买点
            </button>
          </div>

          <p class="formula-hint dim">
            按当前标的单独保存并在日 K 独立标出买点与成本线；若当前主图公式支持买点上下文，退出信号与参考线会自动联动生效，未设买点则只算纯量价。
          </p>

          <div v-if="!isDailyPeriod" class="pos-notice">
            买点与退出规则按日 K 交易日判定（T+1），请切换到<b>日 K</b>查看标记与参考线。
          </div>

          <div class="pos-form">
            <div class="pos-field">
              <span>买入日 (T日)</span>
              <n-date-picker
                v-model:show="datePickerOpen"
                :formatted-value="draftBuyDate || null"
                type="date"
                size="small"
                value-format="yyyy-MM-dd"
                format="yyyy-MM-dd"
                placement="bottom-end"
                :to="false"
                :actions="null"
                :close-on-select="true"
                :clearable="false"
                :disabled="!isDailyPeriod"
                placeholder="YYYY-MM-DD"
                style="width: 140px"
                @update:formatted-value="handleDraftDateUpdate"
              />
            </div>

            <div class="pos-field">
              <span>买入价 (前复权)</span>
              <n-input-number
                v-model:value="draftBuyPrice"
                size="small"
                :disabled="!isDailyPeriod"
                :min="0.001"
                :step="positionPriceStep"
                :precision="precision"
                style="width: 140px"
              />
            </div>

            <div class="pos-field">
              <span>止盈回撤口径</span>
              <div class="pos-mode-group" role="group" aria-label="止盈回撤口径">
                <button
                  v-for="opt in TRAILING_OPTIONS"
                  :key="opt.value"
                  type="button"
                  class="pos-mode-btn"
                  :class="{ active: draftTrailingMode === opt.value }"
                  :disabled="!isDailyPeriod"
                  @click="draftTrailingMode = opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
          </div>

          <div class="formula-actions">
            <button
              type="button"
              class="pos-pick-btn"
              :disabled="!isDailyPeriod"
              title="直接在日 K 图上点击一根 K 线设为买入日（默认取开盘价）"
              @click="emit('start-pick-buy-bar')"
            >
              <Crosshair :size="11" aria-hidden="true" />
              <span>点选 K 线</span>
            </button>
            <button
              type="button"
              class="pop-primary-btn"
              :disabled="!canSavePosition"
              @click="handleSavePosition"
            >
              保存生效
            </button>
          </div>

          <template v-if="positionEntry && isDailyPeriod">
            <div v-if="!buyMatch || buyMatch.status !== 'matched'" class="pos-notice">
              <template v-if="buyMatch?.status === 'before_loaded'">
                买入日早于已加载最早 K 线，向左拖动图表加载更早历史后自动计算。
              </template>
              <template v-else>
                买入日未匹配到已加载的日 K 线，请检查日期。
              </template>
            </div>

            <div v-else class="pos-summary tabular-nums">
              <div class="pos-stat-grid">
                <div class="pos-stat">
                  <span class="dim">当前状态</span>
                  <b>
                    <template v-if="formulaManagesPosition && indicatorSummary">
                      <template v-if="indicatorSummary.positionStatus === 'cleared'">
                        已清仓 (T+{{ indicatorSummary.age }})
                      </template>
                      <template v-else-if="indicatorSummary.positionStatus === 'reduced'">
                        剩余 50% (T+{{ indicatorSummary.age }})
                      </template>
                      <template v-else>
                        持仓 100% (T+{{ indicatorSummary.age }})
                      </template>
                    </template>
                    <template v-else-if="basicHoldingInfo">
                      已设买点 (T+{{ basicHoldingInfo.age }})
                    </template>
                  </b>
                </div>

                <div class="pos-stat">
                  <span class="dim">
                    {{ formulaManagesPosition && indicatorSummary?.clearEvent ? '退出盈亏' : '当前浮盈' }}
                  </span>
                  <b
                    v-if="(formulaManagesPosition ? indicatorSummary?.pnlPct : basicHoldingInfo?.pnlPct) != null"
                    :class="((formulaManagesPosition ? indicatorSummary?.pnlPct : basicHoldingInfo?.pnlPct) ?? 0) >= 0 ? 'up' : 'down'"
                  >
                    {{ ((formulaManagesPosition ? indicatorSummary?.pnlPct : basicHoldingInfo?.pnlPct) ?? 0) >= 0 ? '+' : '' }}{{ ((formulaManagesPosition ? indicatorSummary?.pnlPct : basicHoldingInfo?.pnlPct) ?? 0).toFixed(2) }}%
                  </b>
                  <b v-else>—</b>
                </div>

                <template v-if="formulaManagesPosition && indicatorSummary">
                  <div v-if="indicatorSummary.peakClose !== null" class="pos-stat">
                    <span class="dim">持仓最高收</span>
                    <b>{{ formatPrice(indicatorSummary.peakClose, '--', precision) }}</b>
                  </div>
                  <div
                    v-for="pl in indicatorSummary.priceLines"
                    :key="pl.title"
                    class="pos-stat"
                  >
                    <span class="dim">{{ pl.title }}</span>
                    <b :style="{ color: pl.color }">{{ formatPrice(pl.price, '--', precision) }}</b>
                  </div>
                </template>
              </div>

              <div v-if="formulaManagesPosition && activeImportedRecord" class="pos-link-hint dim">
                退出联动公式：<b>{{ activeImportedRecord.title }}</b>
              </div>
              <div v-else class="pos-link-hint dim">
                当前未启用含持仓退出的主图公式，图上仅独立标出买点与成本线。
              </div>

              <div
                v-if="formulaManagesPosition && (indicatorSummary?.reduceEvent || indicatorSummary?.clearEvent)"
                class="pos-events"
              >
                <div v-if="indicatorSummary?.reduceEvent" class="pos-event-row reduce">
                  <span class="pos-event-tag">
                    {{ indicatorSummary.reduceEvent.labels.join('/') || '减仓' }}
                  </span>
                  <span>{{ indicatorSummary.reduceEvent.date }}</span>
                  <span class="pos-event-detail">
                    参考价 {{ formatPrice(indicatorSummary.reduceEvent.price, '--', precision) }}
                  </span>
                </div>
                <div v-if="indicatorSummary?.clearEvent" class="pos-event-row clear">
                  <span class="pos-event-tag">
                    {{ indicatorSummary.clearEvent.labels.join('/') || '清仓' }}
                  </span>
                  <span>{{ indicatorSummary.clearEvent.date }}</span>
                  <span class="pos-event-detail">
                    参考价 {{ formatPrice(indicatorSummary.clearEvent.price, '--', precision) }}
                  </span>
                </div>
              </div>
            </div>
          </template>
        </div>
      </n-popover>

      <input
        ref="formulaFileInputRef"
        class="formula-file-input"
        type="file"
        accept=".json,application/json"
        @change="handleFormulaInputChange"
      />
    </div>
  </div>

  <slot />

  <div v-if="visible" class="sub-pane-bar">
    <div class="sub-pane-left">
      <div class="indicator-picker" role="group" aria-label="副图指标（可多选）">
        <button
          v-for="opt in SUB_OPTIONS"
          :key="opt.value"
          type="button"
          class="indicator-toggle"
          :class="{ active: chartPrefs.subIndicators.includes(opt.value) }"
          :aria-pressed="chartPrefs.subIndicators.includes(opt.value)"
          :title="`${chartPrefs.subIndicators.includes(opt.value) ? '隐藏' : '显示'}${opt.label}副图`"
          @click="chartPrefs.toggleSubIndicator(opt.value)"
        >
          <component :is="opt.icon" :size="11" aria-hidden="true" />
          <span>{{ opt.label }}</span>
        </button>
      </div>
      <span v-if="chartPrefs.subIndicators.length === 0" class="sub-empty-hint dim">未显示副图</span>
    </div>

    <div class="sub-pane-right tabular-nums">
      <span v-if="loadingOlder" class="sub-load-status">
        <Loader2 :size="10" class="spin" aria-hidden="true" />
        加载更早历史…
      </span>
      <span v-else-if="reachedEarliest" class="sub-load-status dim">已到最早</span>
      <a
        class="tv-powered"
        :href="TRADINGVIEW_URL"
        title="TradingView Lightweight Charts"
        @click.prevent="openExternal(TRADINGVIEW_URL)"
      >
        Powered by TradingView
      </a>
    </div>
  </div>
</template>

<style scoped>
.ohlc-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 10px;
  min-height: 24px;
  padding: 2px 10px;
  background: var(--color-surface-1);
  border-bottom: 1px solid var(--color-border-0);
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.3;
  flex: none;
}
.ohlc-time {
  color: var(--color-text-secondary);
  font-weight: 500;
}
.ohlc-bar b {
  font-weight: 600;
  color: var(--color-text-primary);
}
.ohlc-bar b.up,
.ohlc-pct.up {
  color: var(--color-up);
}
.ohlc-bar b.down,
.ohlc-pct.down {
  color: var(--color-down);
}
.ohlc-pct {
  font-weight: 600;
}
.ohlc-loading {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.ma-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 24px;
  padding: 2px 8px 2px 10px;
  background: var(--color-surface-0);
  border-bottom: 1px solid var(--color-border-0);
  font-family: var(--font-mono);
  font-size: 10.5px;
  flex: none;
}
.ma-legend-items {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 8px;
  min-width: 0;
  flex: 1 1 auto;
}
.ma-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 3px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
}
.ma-chip:hover {
  background: var(--color-surface-2);
}
.ma-chip.muted {
  opacity: 0.45;
  text-decoration: line-through;
}
.ma-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
}
.ma-val {
  font-weight: 600;
  color: var(--color-text-primary);
}
.boll-legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-text-tertiary);
}
.boll-tag {
  font-weight: 600;
  color: var(--color-text-secondary);
}
.boll-up { color: #e5a93c; }
.boll-mid { color: #47b5d8; }
.boll-dn { color: #9b6ede; }
.ma-empty-hint {
  font-size: 10.5px;
}

.ma-controls {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
}
.ma-config-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.ma-config-btn:hover,
.ma-config-btn.open,
.ma-config-btn.active {
  background: var(--color-surface-3);
  color: var(--color-text-primary);
}
.ma-config-btn.has-error {
  color: var(--color-error);
}
.formula-select-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  min-width: 108px;
  max-width: 168px;
  padding: 0 6px;
  border: 1px solid var(--color-border-2);
  border-radius: var(--radius-sm);
  background: var(--color-surface-1);
  color: var(--color-text-secondary);
  font-family: var(--font-sans);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
}
.formula-select-trigger:hover,
.formula-select-trigger.open {
  background: var(--color-surface-2);
  border-color: var(--color-text-tertiary);
  color: var(--color-text-primary);
}
.formula-select-trigger.active {
  background: var(--color-surface-2);
  border-color: var(--color-star);
  color: var(--color-text-primary);
}
.formula-select-trigger.active .formula-trigger-label {
  color: var(--color-star);
  font-weight: 600;
}
.formula-select-trigger.has-error {
  border-color: var(--color-error);
  color: var(--color-error);
}
.formula-trigger-icon {
  flex: none;
}
.formula-trigger-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
.formula-chevron {
  flex: none;
  color: var(--color-text-tertiary);
  transition: transform var(--transition-fast);
}
.formula-chevron.rotated {
  transform: rotate(180deg);
}
.ma-count {
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10px;
}

/* ── Popovers ── */
.ma-popover {
  width: 268px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.formula-popover {
  width: 320px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ma-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--color-border-1);
}
.ma-pop-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--color-text-primary);
}
.count-pill {
  padding: 1px 5px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10px;
}
.pop-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 4px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 11px;
  cursor: pointer;
}
.pop-link-btn:hover {
  color: var(--color-text-primary);
  background: var(--color-surface-2);
}
.ma-pop-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}
.ma-pop-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ma-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
  flex: none;
}
.ma-icon-btn:hover {
  background: var(--color-surface-2);
  color: var(--color-text-primary);
}
.ma-icon-btn.off {
  opacity: 0.45;
}
.ma-icon-btn.danger-hover:hover {
  color: var(--color-error);
}
.ma-color-btn {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  flex: none;
  border: 1px solid var(--color-border-2);
  cursor: pointer;
}
.ma-color-btn:hover {
  transform: scale(1.12);
}
.ma-type-btn {
  min-width: 38px;
  height: 22px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-2);
  background: var(--color-surface-2);
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.ma-type-btn:hover {
  border-color: var(--color-text-tertiary);
}
.ma-pop-empty {
  padding: 8px 0;
  text-align: center;
  font-size: 11.5px;
}
.ma-pop-add {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border-1);
}
.pop-primary-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  margin-left: auto;
  border: 1px solid var(--color-cta-bg);
  border-radius: var(--radius-sm);
  background: var(--color-cta-bg);
  color: var(--color-cta-fg);
  font-family: var(--font-sans);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.pop-primary-btn:hover {
  background: var(--color-cta-hover);
}
.ma-pop-limit {
  padding-top: 6px;
  border-top: 1px solid var(--color-border-1);
  text-align: center;
  font-size: 11px;
}

.formula-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
}
.formula-none-option {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-family: var(--font-sans);
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}
.formula-none-option:hover {
  background: var(--color-surface-2);
  color: var(--color-text-primary);
}
.formula-none-option.active {
  background: var(--color-surface-2);
  border-color: var(--color-border-2);
  color: var(--color-text-primary);
  font-weight: 600;
}
.formula-none-text {
  flex: 1 1 auto;
  min-width: 0;
}
.formula-divider {
  height: 1px;
  background: var(--color-border-0);
}
.formula-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex: none;
  color: var(--color-star);
}
.formula-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow-y: auto;
}
.formula-row {
  display: flex;
  align-items: center;
  gap: 3px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  padding: 1px 3px 1px 0;
}
.formula-row.active {
  border-color: var(--color-star);
  background: var(--color-surface-3);
}
.formula-select {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 5px 6px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  text-align: left;
  cursor: pointer;
}
.formula-select:hover {
  color: var(--color-text-primary);
}
.formula-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1 1 auto;
}
.formula-title-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.formula-info b {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-primary);
  font-size: 11.5px;
  font-weight: 600;
}
.formula-buy-tag {
  flex: none;
  padding: 0 4px;
  border-radius: var(--radius-sm);
  background: rgba(59, 130, 246, 0.14);
  color: #3b82f6;
  font-size: 9.5px;
  font-weight: 500;
  line-height: 1.5;
}
.formula-info small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-tertiary);
  font-size: 10px;
}
.formula-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border-1);
}
.formula-actions .pop-primary-btn {
  margin-left: 0;
}
.formula-scope {
  font-size: 10.5px;
}
.formula-file-input {
  display: none;
}
.formula-error {
  max-height: 110px;
  overflow: auto;
  padding: 6px 7px;
  border: 1px solid var(--color-error-border);
  border-radius: var(--radius-sm);
  background: var(--color-error-bg);
  color: var(--color-error);
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}

/* ── 持仓买点跟踪弹窗 ── */
.pos-popover {
  width: 320px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pos-trigger-badge {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
}
.pos-trigger-badge.holding {
  color: #3b82f6;
}
.pos-trigger-badge.reduced {
  color: #eab308;
}
.pos-trigger-badge.cleared {
  color: #10b981;
}
.pos-trigger-badge.muted {
  color: var(--color-text-tertiary);
}
.danger-text:hover {
  color: var(--color-error);
}
.pos-notice {
  padding: 6px 8px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.45;
}
.pos-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pos-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--color-text-secondary);
}
.pos-mode-group {
  display: inline-flex;
  gap: 2px;
  padding: 1px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  border: 1px solid var(--color-border-1);
}
.pos-mode-btn {
  height: 20px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-size: 10.5px;
  cursor: pointer;
}
.pos-mode-btn.active {
  background: var(--color-surface-3);
  border-color: var(--color-border-2);
  color: var(--color-text-primary);
  font-weight: 600;
}
.pos-mode-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.pos-pick-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--color-border-2);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-primary);
  font-size: 11px;
  cursor: pointer;
}
.pos-pick-btn:hover:not(:disabled) {
  border-color: var(--color-accent);
}
.pos-pick-btn:disabled,
.pop-primary-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.pos-summary {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border-1);
}
.pos-stat-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px 10px;
}
.pos-stat {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 11px;
}
.pos-stat b {
  font-weight: 600;
  color: var(--color-text-primary);
}
.pos-stat b.up {
  color: var(--color-up);
}
.pos-stat b.down {
  color: var(--color-down);
}
.pos-link-hint {
  font-size: 10.5px;
  line-height: 1.4;
}
.pos-link-hint b {
  color: var(--color-text-secondary);
  font-weight: 600;
}
.pos-events {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px dashed var(--color-border-1);
}
.pos-event-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 6px;
  font-size: 10.5px;
  color: var(--color-text-secondary);
}
.pos-event-tag {
  padding: 0 4px;
  border-radius: var(--radius-sm);
  font-weight: 600;
  font-size: 10px;
}
.pos-event-row.reduce .pos-event-tag {
  background: rgba(234, 179, 8, 0.16);
  color: #ca8a04;
}
.pos-event-row.clear .pos-event-tag {
  background: rgba(16, 185, 129, 0.16);
  color: #059669;
}
.pos-event-detail {
  color: var(--color-text-tertiary);
  word-break: break-word;
}

/* ── 底部副图开关栏（单行紧凑；数值读数直接画在各副图左上角） ── */
.sub-pane-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
  padding: 3px 10px;
  background: var(--color-surface-1);
  border-top: 1px solid var(--color-border-0);
  flex: none;
}
.sub-pane-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.indicator-picker {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 1px;
  border-radius: var(--radius-md);
  background: var(--color-surface-2);
  border: 1px solid var(--color-border-1);
}
.indicator-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 19px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.indicator-toggle:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.indicator-toggle:hover:not(.active) {
  color: var(--color-text-primary);
}
.indicator-toggle.active {
  background: var(--color-surface-3);
  border-color: var(--color-border-2);
  color: var(--color-text-primary);
  font-weight: 600;
}
.sub-empty-hint {
  font-size: 10.5px;
  white-space: nowrap;
}

.sub-pane-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  flex: none;
  font-size: 10px;
  color: var(--color-text-tertiary);
  white-space: nowrap;
}
.sub-load-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-info);
}
.sub-load-status.dim {
  color: var(--color-text-tertiary);
}
.tv-powered {
  color: var(--color-text-tertiary);
  text-decoration: none;
  font-family: var(--font-sans);
  font-size: 10px;
  opacity: 0.78;
  transition: opacity var(--transition-fast), color var(--transition-fast);
}
.tv-powered:hover {
  opacity: 1;
  color: var(--color-text-secondary);
  text-decoration: underline;
}

.dim {
  color: var(--color-text-tertiary);
}
.spin {
  animation: kline-spin 1s linear infinite;
}
@keyframes kline-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
