<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, computed } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { Depth } from '@/types';
import { getPricePrecision, formatVolume } from '@/utils/format';
import { computeOrderBook, formatWeibi } from '@/utils/depth';

const props = defineProps<{
  code: string;
  market: string;
  /** 最新价（用于居中分割条展示） */
  currentPrice?: number | null;
  /** 当日涨跌方向（决定居中最新价语义色） */
  isUp?: boolean;
}>();

const depth = ref<Depth | null>(null);
const loading = ref(false);
const error = ref('');
let refreshTimer: ReturnType<typeof setInterval> | null = null;

async function fetchDepth(showLoading = false) {
  if (showLoading) loading.value = true;
  error.value = '';
  try {
    depth.value = await invoke<Depth>('get_depth', { code: props.code, market: props.market });
  } catch (e) {
    error.value = String(e);
  } finally {
    if (showLoading) loading.value = false;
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

onUnmounted(() => stopAutoRefresh());

watch(() => [props.code, props.market], () => {
  fetchDepth(true);
  startAutoRefresh();
});

const book = computed(() => computeOrderBook(depth.value));
const weibiText = computed(() => formatWeibi(book.value.weibi));
const weibiClass = computed(() => {
  const w = book.value.weibi;
  if (w === null || w === 0) return '';
  return w > 0 ? 'up' : 'down';
});

const centerPriceText = computed(() => {
  if (props.currentPrice == null || !Number.isFinite(props.currentPrice)) return '--';
  return props.currentPrice.toFixed(getPricePrecision(props.currentPrice));
});

function barWidth(vol: number, max: number): string {
  return `${Math.max((vol / max) * 100, 3).toFixed(1)}%`;
}
</script>

<template>
  <div class="depth-panel">
    <div class="depth-header">
      <span class="depth-title">五档盘口</span>
      <span class="depth-weibi tabular-nums" :class="weibiClass" title="委比 = (委买手数 - 委卖手数) / (委买手数 + 委卖手数)">
        <span class="weibi-label">委比</span>
        {{ weibiText }}
      </span>
    </div>

    <div v-if="loading" class="depth-placeholder">加载盘口...</div>
    <div v-else-if="error" class="depth-placeholder error">{{ error }}</div>

    <!-- 经典竖排盘口阶梯：卖5→卖1 / 现价与委比条 / 买1→买5 -->
    <div v-else class="depth-ladder">
      <div class="depth-group asks">
        <div
          v-for="slot in book.asks"
          :key="slot.label"
          class="depth-row"
        >
          <span
            v-if="slot.level"
            class="depth-bar ask-bar"
            :style="{ width: barWidth(slot.level.volume, book.maxVol) }"
            aria-hidden="true"
          ></span>
          <span class="depth-slot-label">{{ slot.label }}</span>
          <span class="depth-price ask-price tabular-nums">
            {{ slot.level ? slot.level.price.toFixed(getPricePrecision(slot.level.price)) : '--' }}
          </span>
          <span class="depth-vol tabular-nums">
            {{ slot.level ? formatVolume(slot.level.volume) : '--' }}
          </span>
        </div>
      </div>

      <div class="depth-mid">
        <span class="depth-mid-price tabular-nums" :class="isUp === undefined ? '' : isUp ? 'up' : 'down'">
          {{ centerPriceText }}
        </span>
        <div
          class="weibi-track"
          role="img"
          :aria-label="`委买占比 ${book.bidRatio.toFixed(0)}%`"
        >
          <span class="weibi-bid" :style="{ width: `${book.bidRatio.toFixed(1)}%` }"></span>
          <span class="weibi-ask" :style="{ width: `${(100 - book.bidRatio).toFixed(1)}%` }"></span>
        </div>
      </div>

      <div class="depth-group bids">
        <div
          v-for="slot in book.bids"
          :key="slot.label"
          class="depth-row"
        >
          <span
            v-if="slot.level"
            class="depth-bar bid-bar"
            :style="{ width: barWidth(slot.level.volume, book.maxVol) }"
            aria-hidden="true"
          ></span>
          <span class="depth-slot-label">{{ slot.label }}</span>
          <span class="depth-price bid-price tabular-nums">
            {{ slot.level ? slot.level.price.toFixed(getPricePrecision(slot.level.price)) : '--' }}
          </span>
          <span class="depth-vol tabular-nums">
            {{ slot.level ? formatVolume(slot.level.volume) : '--' }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.depth-panel {
  display: flex;
  flex-direction: column;
  padding: 8px 10px;
  background: var(--color-surface-0);
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  flex-shrink: 0;
}

.depth-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 5px;
}

.depth-title {
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-secondary);
}

.depth-weibi {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-secondary);
}
.weibi-label {
  font-family: var(--font-sans);
  font-weight: var(--font-weight-normal);
  color: var(--color-text-tertiary);
}

.depth-placeholder {
  height: 180px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}
.depth-placeholder.error { color: var(--color-error); }

.depth-ladder {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.depth-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.depth-row {
  position: relative;
  display: grid;
  grid-template-columns: 30px 1fr auto;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  border-radius: 3px;
  overflow: hidden;
}

.depth-bar {
  position: absolute;
  right: 0;
  top: 1px;
  bottom: 1px;
  border-radius: 2px;
  opacity: 0.16;
  pointer-events: none;
  transition: width var(--transition-fast);
}
.bid-bar { background: var(--color-up); }
.ask-bar { background: var(--color-down); }

.depth-slot-label {
  position: relative;
  font-family: var(--font-sans);
  font-size: 11px;
  color: var(--color-text-tertiary);
}
.depth-price {
  position: relative;
  font-weight: var(--font-weight-semibold);
}
.depth-vol {
  position: relative;
  text-align: right;
  color: var(--color-text-secondary);
}

.bid-price, .up { color: var(--color-up); }
.ask-price, .down { color: var(--color-down); }

.depth-mid {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 5px;
  margin: 2px 0;
  border-top: 1px dashed var(--color-border-1);
  border-bottom: 1px dashed var(--color-border-1);
}
.depth-mid-price {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}
.weibi-track {
  display: flex;
  width: 96px;
  height: 5px;
  border-radius: var(--radius-full);
  overflow: hidden;
  background: var(--color-surface-2);
}
.weibi-bid {
  background: var(--color-up);
  transition: width var(--transition-fast);
}
.weibi-ask {
  background: var(--color-down);
  transition: width var(--transition-fast);
}

@media (max-height: 820px) {
  .depth-panel {
    padding: 6px 8px;
  }
  .depth-row {
    height: 16px;
  }
  .depth-mid {
    padding: 2px 5px;
  }
}
</style>
