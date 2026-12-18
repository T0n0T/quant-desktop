<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useMarketStore, type MarketDirection } from '@/stores/market';
import type { SectorItem } from '@/types';
import { formatAmount, formatTurnoverDelta } from '@/utils/format';
import {
  envScoreTone,
  formatRatioPct,
  sentimentPhaseTone,
} from '@/utils/marketRegime';
import { ChevronDown, ChevronRight } from '@lucide/vue';
import MarketDetailDialog from './MarketDetailDialog.vue';

const market = useMarketStore();
const detailOpen = ref(false);

const turnoverText = computed(() => formatAmount(market.overview?.turnover));
/** 较昨日同期的增量：后端拿不到（盘前 / 休市 / 接口异常）时是 null，整块隐藏 */
const turnoverDelta = computed(() => market.overview?.turnover_delta ?? null);
const turnoverDeltaText = computed(() => formatTurnoverDelta(turnoverDelta.value));
const turnoverTooltip = computed(() => {
  if (turnoverDelta.value === null) return `两市成交额：${turnoverText.value}`;
  return `两市成交额：${turnoverText.value}（较昨日同期 ${turnoverDeltaText.value}）`;
});

const up = computed(() => market.overview?.up ?? 0);
const down = computed(() => market.overview?.down ?? 0);
const flat = computed(() => market.overview?.flat ?? 0);
const breadthAvailable = computed(() => up.value + down.value + flat.value > 0);
const breadthTooltip = computed(() => `上涨 ${up.value} 家 · 平盘 ${flat.value} 家 · 下跌 ${down.value} 家`);

const regime = computed(() => market.overview?.regime ?? null);
const envTone = computed(() => (regime.value ? envScoreTone(regime.value.state_5) : 'neutral'));
const phaseTone = computed(() =>
  regime.value ? sentimentPhaseTone(regime.value.sentiment_phase) : 'neutral',
);
const summaryTone = computed(() =>
  regime.value?.sentiment_phase ? phaseTone.value : envTone.value,
);

const directionOptions: { key: MarketDirection; label: string }[] = [
  { key: 'up', label: '涨幅榜' },
  { key: 'down', label: '跌幅榜' },
];

/** 涨跌配色:A股惯例红涨绿跌,持平为中性灰 —— 平盘不是涨,不能标红。 */
function rowClass(pct: number) {
  return pct > 0 ? 'row-up' : pct < 0 ? 'row-down' : 'row-flat';
}
function pctClass(pct: number) {
  return pct > 0 ? 'pct-up' : pct < 0 ? 'pct-down' : 'pct-flat';
}

/** 榜单方向决定看哪只成分股:涨幅榜看领涨股,跌幅榜看领跌股(不是同一个字段)。 */
const leaderLabel = computed(() => (market.direction === 'up' ? '领涨' : '领跌'));
function leaderOf(s: SectorItem) {
  return market.direction === 'up' ? s.leader_name : s.laggard_name;
}

function pctText(pct: number) {
  if (pct === 0) return '0.00%';
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
}

/** 背景色条宽度:涨跌幅绝对值相对 10%(主板涨停)归一化,封顶 100%。 */
function barWidth(pct: number) {
  const capped = Math.min(Math.abs(pct) / 10, 1);
  return `${Math.max(capped * 100, 3).toFixed(1)}%`;
}

function toggleExpand() {
  market.setExpanded(!market.expanded);
}

function openDetail() {
  if (regime.value) detailOpen.value = true;
}

onMounted(() => {
  void market.startRefresh();
});

onUnmounted(() => {
  market.stopRefresh();
});
</script>

<template>
  <section class="market-overview" aria-label="市场概览">
    <!-- 统一宏观指标带：左侧纯折叠标题，右侧三组同构指标（成交额 / 涨跌比 / 环境情绪） -->
    <div class="overview-header" @click="toggleExpand">
      <button
        class="header-title"
        type="button"
        :aria-expanded="market.expanded"
        @click.stop="toggleExpand"
      >
        <ChevronDown
          class="chevron"
          :class="{ 'chevron-expanded': market.expanded }"
          :size="12"
          aria-hidden="true"
        />
        <span>市场概览</span>
      </button>

      <div class="metrics-strip">
        <!-- 指标 1：成交额 -->
        <div class="metric-unit" :title="turnoverTooltip">
          <span class="metric-label">成交额</span>
          <span class="metric-value tabular-nums">{{ turnoverText }}</span>
          <span
            v-if="turnoverDelta !== null"
            class="metric-badge tabular-nums"
            :class="{ 'is-up': turnoverDelta > 0, 'is-down': turnoverDelta < 0 }"
          >{{ turnoverDeltaText }}</span>
        </div>

        <span class="metric-sep" aria-hidden="true"></span>

        <!-- 指标 2：涨跌比 -->
        <div
          v-if="breadthAvailable"
          class="metric-unit"
          :title="breadthTooltip"
        >
          <span class="metric-label">涨跌比</span>
          <span class="metric-value metric-ratio tabular-nums">
            <span class="up">{{ up }}</span>
            <span class="metric-slash">/</span>
            <span class="down">{{ down }}</span>
          </span>
          <span
            class="breadth-bar"
            role="img"
            :aria-label="breadthTooltip"
          >
            <span class="bar-up" :style="{ flex: up }"></span>
            <span class="bar-flat" :style="{ flex: flat }"></span>
            <span class="bar-down" :style="{ flex: down }"></span>
          </span>
        </div>
        <div v-else class="metric-unit">
          <span class="metric-label">涨跌比</span>
          <span class="metric-missing tabular-nums">--</span>
        </div>

        <!-- 指标 3：环境情绪（与前两项完全统一的「标签 + 主值 + 语义辅标」结构，点击下钻六维详情） -->
        <template v-if="regime">
          <span class="metric-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="metric-unit metric-action"
            aria-label="查看市场环境与情绪详情"
            title="点击查看六维市场环境与短线情绪周期详情"
            @click.stop="openDetail"
          >
            <span class="metric-label">环境情绪</span>
            <span class="metric-value metric-env" :class="`tone-${envTone}`">
              <span class="env-dot" aria-hidden="true"></span>
              <span class="tabular-nums">{{ Math.round(regime.total_score) }}</span>
              <span class="env-state">{{ regime.state_label }}</span>
            </span>
            <span
              v-if="regime.sentiment_label"
              class="metric-phase"
              :class="`tone-${phaseTone}`"
            >· {{ regime.sentiment_label }}</span>
            <ChevronRight class="metric-arrow" :size="12" aria-hidden="true" />
          </button>
        </template>
      </div>
    </div>

    <!-- 展开态 body -->
    <div v-if="market.expanded" class="overview-body">
      <!-- 紧凑市场环境/情绪摘要条 + 详情入口 -->
      <div v-if="regime" class="regime-strip" :class="`strip-${summaryTone}`">
        <div class="regime-strip-left">
          <div class="regime-note">
            <span>{{ regime.breadth_note }}</span>
            <span class="regime-note-meta tabular-nums">
              · 涨停 {{ regime.facts.limit_up_count }} 家
              <template v-if="regime.limit_up_ma5 !== null">（MA5: {{ regime.limit_up_ma5.toFixed(1) }}）</template>
              · 封板率 {{ formatRatioPct(regime.facts.seal_rate) }}
              · 最高 {{ regime.facts.max_board }} 板
            </span>
          </div>
          <div class="mini-dims tabular-nums">
            <span class="mini-dim">盈利 <strong>{{ regime.profit_score.toFixed(1) }}</strong></span>
            <span class="mini-dim">投机 <strong>{{ regime.speculation_score.toFixed(1) }}</strong></span>
            <span class="mini-dim">韧性 <strong>{{ regime.resilience_score.toFixed(1) }}</strong></span>
            <span class="mini-dim">趋势 <strong>{{ regime.trend_score.toFixed(1) }}</strong></span>
            <span class="mini-sep" aria-hidden="true">|</span>
            <span class="mini-dim">量能* <strong>{{ regime.volume_score.toFixed(1) }}</strong></span>
            <span class="mini-dim">接力* <strong>{{ regime.relay_score.toFixed(1) }}</strong></span>
            <span class="mini-dim">· 跌停 <strong>{{ regime.facts.limit_down_count }}</strong> · 炸板 <strong>{{ regime.facts.broken_limit_count }}</strong></span>
          </div>
        </div>
        <button
          type="button"
          class="detail-entry-btn"
          @click="openDetail"
        >
          维度图与详情
          <ChevronRight :size="12" aria-hidden="true" />
        </button>
      </div>

      <div class="direction-toggle" role="tablist" aria-label="板块榜单方向">
        <button
          v-for="opt in directionOptions"
          :key="opt.key"
          class="direction-btn"
          :class="{ 'direction-btn-active': market.direction === opt.key }"
          type="button"
          role="tab"
          :aria-selected="market.direction === opt.key"
          @click="market.setDirection(opt.key)"
        >
          {{ opt.label }}
        </button>
      </div>

      <p v-if="market.error" class="sector-error">{{ market.error }}</p>
      <div v-else class="sector-columns">
        <div class="sector-column">
          <h4 class="sector-column-title">行业板块</h4>
          <ul v-if="market.overview && market.overview.industry.length > 0" class="sector-list">
            <li
              v-for="(s, i) in market.overview.industry"
              :key="s.code"
              class="sector-row"
              :class="rowClass(s.change_pct)"
            >
              <span v-if="s.change_pct !== 0" class="sector-bar" aria-hidden="true" :style="{ width: barWidth(s.change_pct) }"></span>
              <span class="sector-rank tabular-nums" :class="{ 'rank-top': i < 3 }">{{ i + 1 }}</span>
              <span class="sector-name">{{ s.name }}</span>
              <span class="sector-pct tabular-nums" :class="pctClass(s.change_pct)">
                {{ pctText(s.change_pct) }}
              </span>
              <span class="sector-leader">
                <template v-if="leaderOf(s)">
                  <span class="leader-label">{{ leaderLabel }}</span>{{ leaderOf(s) }}
                </template>
                <template v-else>--</template>
              </span>
            </li>
          </ul>
          <p v-else-if="market.loading" class="sector-empty">加载中…</p>
          <p v-else class="sector-empty">行业板块暂不可用</p>
        </div>

        <div class="sector-column">
          <h4 class="sector-column-title">概念板块</h4>
          <ul v-if="market.overview && market.overview.concept.length > 0" class="sector-list">
            <li
              v-for="(s, i) in market.overview.concept"
              :key="s.code"
              class="sector-row"
              :class="rowClass(s.change_pct)"
            >
              <span v-if="s.change_pct !== 0" class="sector-bar" aria-hidden="true" :style="{ width: barWidth(s.change_pct) }"></span>
              <span class="sector-rank tabular-nums" :class="{ 'rank-top': i < 3 }">{{ i + 1 }}</span>
              <span class="sector-name">{{ s.name }}</span>
              <span class="sector-pct tabular-nums" :class="pctClass(s.change_pct)">
                {{ pctText(s.change_pct) }}
              </span>
              <span class="sector-leader">
                <template v-if="leaderOf(s)">
                  <span class="leader-label">{{ leaderLabel }}</span>{{ leaderOf(s) }}
                </template>
                <template v-else>--</template>
              </span>
            </li>
          </ul>
          <p v-else-if="market.loading" class="sector-empty">加载中…</p>
          <p v-else class="sector-empty">概念板块暂不可用</p>
        </div>
      </div>
    </div>

    <MarketDetailDialog
      v-if="regime"
      :show="detailOpen"
      :regime="regime"
      @close="detailOpen = false"
    />
  </section>
</template>

<style scoped>
.market-overview {
  flex-shrink: 0;
  border-bottom: 1px solid var(--color-border-0);
  background: var(--color-surface-1);
}

/* ── 统一宏观指标标题栏 ── */
.overview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  width: 100%;
  min-height: 36px;
  padding: 5px var(--space-4);
  cursor: pointer;
  font-family: var(--font-sans);
  color: var(--color-text-primary);
  transition: background var(--transition-fast);
}
.overview-header:hover {
  background: var(--color-bg-elevated);
}

.header-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
  cursor: pointer;
  flex-shrink: 0;
}
.header-title:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.chevron {
  color: var(--color-text-tertiary);
  transition: transform var(--transition-fast);
  transform: rotate(-90deg);
}
.chevron-expanded {
  transform: rotate(0deg);
}

/* ── 三组同构宏观指标单元（成交额 | 涨跌比 | 环境情绪） ── */
.metrics-strip {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  min-width: 0;
}

.metric-unit {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  line-height: 1.2;
}

.metric-label {
  font-size: var(--text-xs);
  font-weight: var(--font-weight-normal);
  color: var(--color-text-tertiary);
}

.metric-value {
  font-family: var(--font-mono);
  font-size: var(--text-base);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}

.metric-badge {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-medium);
  padding: 1px 5px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
}
.metric-badge.is-up {
  background: var(--color-up-bg);
  color: var(--color-up);
}
.metric-badge.is-down {
  background: var(--color-down-bg);
  color: var(--color-down);
}

.metric-ratio {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}
.metric-slash {
  color: var(--color-text-tertiary);
  font-weight: var(--font-weight-normal);
  font-size: var(--text-xs);
}

.breadth-bar {
  display: flex;
  width: 84px;
  height: 5px;
  border-radius: var(--radius-full);
  overflow: hidden;
  background: var(--color-surface-2);
}
.bar-up { background: var(--color-up); }
.bar-flat { background: var(--color-text-tertiary); opacity: 0.45; }
.bar-down { background: var(--color-down); }

.metric-missing {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

.metric-sep {
  width: 1px;
  height: 13px;
  background: var(--color-border-1);
  flex-shrink: 0;
}

/* 环境情绪单元：保持与前两项完全一致的字号与基线，仅增加轻微可点击态 + 右箭头 */
.metric-action {
  padding: 2px 6px 2px 7px;
  margin: -2px -6px -2px -2px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  font-family: var(--font-sans);
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
}
.metric-action:hover {
  background: var(--color-surface-2);
  border-color: var(--color-border-1);
}
.metric-action:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.metric-env {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.env-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}
.env-state {
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
}
.metric-phase {
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
}
.metric-arrow {
  color: var(--color-text-tertiary);
  margin-left: -2px;
  transition: color var(--transition-fast), transform var(--transition-fast);
}
.metric-action:hover .metric-arrow {
  color: var(--color-accent);
  transform: translateX(1px);
}

.tone-up { color: var(--color-up); }
.tone-down { color: var(--color-down); }
.tone-warn { color: var(--color-warning); }
.tone-info { color: var(--color-accent); }
.tone-neutral { color: var(--color-text-secondary); }

.up { color: var(--color-up); }
.down { color: var(--color-down); }

/* ── 展开体 ── */
.overview-body {
  padding: var(--space-2) var(--space-4) var(--space-3);
  background: var(--color-surface-0);
  border-top: 1px solid var(--color-border-0);
}

.regime-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-2);
  padding: 8px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-0);
  background: var(--color-surface-1);
}
.strip-up {
  background: color-mix(in srgb, var(--color-up) 6%, var(--color-surface-1));
  border-color: color-mix(in srgb, var(--color-up) 22%, var(--color-border-0));
}
.strip-down {
  background: color-mix(in srgb, var(--color-down) 6%, var(--color-surface-1));
  border-color: color-mix(in srgb, var(--color-down) 22%, var(--color-border-0));
}
.strip-warn {
  background: color-mix(in srgb, var(--color-warning) 6%, var(--color-surface-1));
  border-color: color-mix(in srgb, var(--color-warning) 24%, var(--color-border-0));
}
.strip-info {
  background: color-mix(in srgb, var(--color-accent) 6%, var(--color-surface-1));
  border-color: color-mix(in srgb, var(--color-accent) 24%, var(--color-border-0));
}

.regime-strip-left {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.regime-note {
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-primary);
  display: flex;
  align-items: baseline;
  gap: 4px;
  flex-wrap: wrap;
}
.regime-note-meta {
  font-size: var(--text-xs);
  font-weight: var(--font-weight-normal);
  color: var(--color-text-secondary);
}
.mini-dims {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}
.mini-dim strong {
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-weight: var(--font-weight-semibold);
  margin-left: 2px;
}
.mini-sep {
  color: var(--color-border-1);
}
.detail-entry-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 4px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-accent-dim);
  border: 1px solid color-mix(in srgb, var(--color-accent) 34%, var(--color-border-0));
  color: var(--color-accent);
  font-size: var(--text-xs);
  font-family: var(--font-sans);
  font-weight: var(--font-weight-semibold);
  cursor: pointer;
  white-space: nowrap;
  transition: filter var(--transition-fast);
}
.detail-entry-btn:hover {
  filter: brightness(1.15);
}
.detail-entry-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.direction-toggle {
  display: flex;
  gap: 2px;
  margin-bottom: var(--space-2);
  padding: 2px;
  border-radius: var(--radius-md);
  background: var(--color-surface-2);
  width: fit-content;
}
.direction-btn {
  padding: 3px 12px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-size: var(--text-xs);
  font-family: var(--font-sans);
  line-height: 1.4;
  cursor: pointer;
  transition: all var(--transition-fast);
}
.direction-btn:hover {
  color: var(--color-text-secondary);
}
.direction-btn-active {
  background: var(--color-accent-dim);
  color: var(--color-accent);
  font-weight: var(--font-weight-medium);
}

.sector-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-6);
}

.sector-column-title {
  margin: 0 0 var(--space-2);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
}

.sector-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.sector-row {
  position: relative;
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr) auto 104px;
  align-items: center;
  gap: var(--space-3);
  padding: 4px 8px;
  border-radius: var(--radius-md);
}

.sector-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: var(--radius-md);
  pointer-events: none;
}
.row-up .sector-bar {
  background: linear-gradient(90deg, var(--color-up-bar), var(--color-up-bar-end));
}
.row-down .sector-bar {
  background: linear-gradient(90deg, var(--color-down-bar), var(--color-down-bar-end));
}

.sector-rank {
  position: relative;
  text-align: right;
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}
.rank-top {
  color: var(--color-text-secondary);
  font-weight: var(--font-weight-medium);
}
.sector-name {
  position: relative;
  min-width: 0;
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sector-pct {
  position: relative;
  justify-self: end;
  min-width: 56px;
  text-align: right;
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
.pct-up { background: var(--color-up-bg); color: var(--color-up); }
.pct-down { background: var(--color-down-bg); color: var(--color-down); }
.pct-flat { background: var(--color-surface-2); color: var(--color-text-secondary); }
.sector-leader {
  position: relative;
  color: var(--color-text-secondary);
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.leader-label {
  margin-right: 4px;
  color: var(--color-text-tertiary);
}

.sector-empty,
.sector-error {
  margin: 0;
  padding: var(--space-2) 0;
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}
.sector-error {
  color: var(--color-text-secondary);
}
</style>
