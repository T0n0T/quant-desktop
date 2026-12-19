<script setup lang="ts">
// 五档盘口：顶部横向双列（左买盘 / 右卖盘），每列 买1→买5 / 卖1→卖5 自上而下。
// 两列都用「委比 / 委买占比 / 委卖占比」同一口径；挂单量条按十档最大挂单量归一化。
// 盘口数据仍每 3 秒拉取，统计值通过 meta 事件交给 StockDetail 的盘口标题栏展示。
import { ref, onMounted, onUnmounted, watch, computed } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { Depth } from '@/types';
import { formatPrice, getQuotePrecision, formatVolume } from '@/utils/format';
import { computeOrderBook, formatWeibi } from '@/utils/depth';

const props = defineProps<{
  code: string;
  market: string;
}>();

interface DepthMeta {
  ready: boolean;
  weibiText: string;
  weibiClass: '' | 'up' | 'down';
  bidPct: number;
  askPct: number;
}

const emit = defineEmits<{
  meta: [meta: DepthMeta];
}>();

const depth = ref<Depth | null>(null);
const loading = ref(true);
const error = ref('');
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let fetchEpoch = 0;

async function fetchDepth(showLoading = false) {
  const epoch = ++fetchEpoch;
  if (showLoading) loading.value = true;
  error.value = '';
  try {
    const res = await invoke<Depth>('get_depth', { code: props.code, market: props.market });
    if (epoch !== fetchEpoch) return;
    depth.value = res;
  } catch (e) {
    if (epoch !== fetchEpoch) return;
    error.value = String(e);
  } finally {
    if (epoch === fetchEpoch && showLoading) loading.value = false;
  }
}

function startAutoRefresh() {
  stopAutoRefresh();
  refreshTimer = setInterval(() => fetchDepth(false), 3000);
}

function stopAutoRefresh() {
  if (refreshTimer !== null) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

onMounted(() => {
  fetchDepth(true);
  startAutoRefresh();
});

onUnmounted(() => {
  fetchEpoch++;
  stopAutoRefresh();
});

watch(() => [props.code, props.market], () => {
  depth.value = null;
  fetchDepth(true);
  startAutoRefresh();
});

const book = computed(() => computeOrderBook(depth.value));
const askSlots = computed(() => [...book.value.asks].reverse());

function barWidth(volume: number | undefined, maxVol: number): string {
  if (volume == null || !(volume > 0) || !(maxVol > 0)) return '0%';
  return `${Math.min(94, (volume / maxVol) * 94).toFixed(1)}%`;
}

function formatLevelPrice(price: number): string {
  return price.toFixed(getQuotePrecision(props.code, price));
}

/** 盘口数量单位在标题语义里是「手」，单元格只留紧凑数字。 */
function formatLevelVolume(volume: number): string {
  return formatVolume(volume).replace(/手$/, '');
}

watch(
  book,
  (b) => {
    emit('meta', {
      ready: depth.value !== null,
      weibiText: formatWeibi(b.weibi),
      weibiClass: b.weibi === null || !Number.isFinite(b.weibi) || b.weibi === 0
        ? ''
        : b.weibi > 0 ? 'up' : 'down',
      bidPct: b.bidRatio,
      askPct: 100 - b.bidRatio,
    });
  },
  { immediate: true },
);

// 供模板兜底使用，避免与计算属性重名。
const priceText = (price: number) => formatPrice(price, '--', getQuotePrecision(props.code, price));
</script>

<template>
  <section class="depth-panel" aria-label="五档盘口">
    <div v-if="loading && !depth" class="depth-placeholder">加载盘口...</div>
    <div v-else-if="error && !depth" class="depth-placeholder error" role="alert">{{ error }}</div>

    <div v-else class="depth-groups">
      <div class="depth-side bids" role="group" aria-label="买盘五档">
        <div
          v-for="slot in book.bids"
          :key="slot.label"
          class="d-row bid"
          :class="{ 'is-empty': !slot.level }"
          :title="slot.level
            ? `${slot.label} ${priceText(slot.level.price)} · 挂单 ${formatVolume(slot.level.volume)}`
            : `${slot.label} 暂无挂单`"
        >
          <span
            v-if="slot.level"
            class="d-bar bid-bar"
            :style="{ width: barWidth(slot.level.volume, book.maxVol) }"
            aria-hidden="true"
          ></span>
          <span class="d-slot">{{ slot.label }}</span>
          <span class="d-price bid-price tabular-nums">
            {{ slot.level ? formatLevelPrice(slot.level.price) : '--' }}
          </span>
          <span class="d-vol tabular-nums">
            {{ slot.level ? formatLevelVolume(slot.level.volume) : '--' }}
          </span>
        </div>
      </div>

      <div class="depth-side asks" role="group" aria-label="卖盘五档">
        <div
          v-for="slot in askSlots"
          :key="slot.label"
          class="d-row ask"
          :class="{ 'is-empty': !slot.level }"
          :title="slot.level
            ? `${slot.label} ${priceText(slot.level.price)} · 挂单 ${formatVolume(slot.level.volume)}`
            : `${slot.label} 暂无挂单`"
        >
          <span
            v-if="slot.level"
            class="d-bar ask-bar"
            :style="{ width: barWidth(slot.level.volume, book.maxVol) }"
            aria-hidden="true"
          ></span>
          <span class="d-slot">{{ slot.label }}</span>
          <span class="d-price ask-price tabular-nums">
            {{ slot.level ? formatLevelPrice(slot.level.price) : '--' }}
          </span>
          <span class="d-vol tabular-nums">
            {{ slot.level ? formatLevelVolume(slot.level.volume) : '--' }}
          </span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.depth-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-surface-0);
}

.depth-placeholder {
  flex: 1;
  min-height: 100px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  color: var(--color-text-tertiary);
  font-size: var(--text-xs);
}
.depth-placeholder.error { color: var(--color-error); }

.depth-groups {
  flex: 0 0 auto;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding: 0 12px 5px;
}
.depth-side {
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.depth-side.bids { padding-right: 12px; }
.depth-side.asks {
  padding-left: 12px;
  border-left: 1px solid var(--color-border-1);
}

.d-row {
  position: relative;
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 2px;
  height: 20px;
  padding: 0 2px;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1;
}
.d-row > span:not(.d-bar) {
  position: relative;
  z-index: 1;
}
.d-bar {
  position: absolute;
  top: 1px;
  bottom: 2px;
  right: 0;
  z-index: 0;
  border-radius: 1px;
  pointer-events: none;
  transition: width var(--transition-fast);
}
.bid-bar { background: color-mix(in srgb, var(--color-up) 20%, transparent); }
.ask-bar { background: color-mix(in srgb, var(--color-down) 20%, transparent); }

.d-slot {
  padding-left: 2px;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 10.5px;
  white-space: nowrap;
}
.d-price {
  padding-left: 2px;
  font-weight: 600;
  white-space: nowrap;
}
.bid .d-price { color: var(--color-up); }
.ask .d-price { color: var(--color-down); }
.is-empty .d-price { color: var(--color-text-tertiary); font-weight: 400; }

.d-vol {
  padding-right: 2px;
  color: var(--color-text-primary);
  font-size: 11px;
  font-weight: 500;
  text-align: right;
  white-space: nowrap;
}
.is-empty .d-vol { color: var(--color-text-tertiary); }
</style>
