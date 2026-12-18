<script setup lang="ts">
import { computed, useId } from 'vue';
import { NModal } from 'naive-ui';
import { X } from '@lucide/vue';
import type { MarketRegime, SentimentPhase } from '@/types';
import {
  buildDimBreakdownRows,
  buildGuardStatusRows,
  buildLimitBarChartGeometry,
  buildMetricTiles,
  buildSixDimRadarGeometry,
  envScoreTone,
  formatBoardChange,
  sentimentActionBadge,
  sentimentPhaseTone,
  type RegimeTone,
} from '@/utils/marketRegime';

const props = defineProps<{
  show: boolean;
  regime: MarketRegime;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const titleId = useId();

const envTone = computed(() => envScoreTone(props.regime.state_5));
const phaseTone = computed(() => sentimentPhaseTone(props.regime.sentiment_phase));
const actionBadge = computed(() => sentimentActionBadge(props.regime));

const radar = computed(() => buildSixDimRadarGeometry(props.regime));
const dimRows = computed(() => buildDimBreakdownRows(props.regime));
const coreDimRows = computed(() => dimRows.value.filter((r) => !r.isReference));
const refDimRows = computed(() => dimRows.value.filter((r) => r.isReference));
const guardRows = computed(() => buildGuardStatusRows(props.regime));
const metricTiles = computed(() => buildMetricTiles(props.regime));
const barChart = computed(() =>
  buildLimitBarChartGeometry(props.regime.trailing_limits, props.regime.limit_up_ma5),
);

const snapshotTag = computed(() => {
  const mode = props.regime.is_intraday ? '盘中快照' : '收盘快照';
  return `${mode} · ${props.regime.trade_date} ${props.regime.updated_at}`;
});

const boardChangeText = computed(() => formatBoardChange(props.regime.board_chg));

const STAGES: Array<{ key: SentimentPhase; idx: string; label: string; sub: string; tone: RegimeTone }> = [
  { key: 'launch', idx: '01', label: '启动', sub: '冰点修复', tone: 'info' },
  { key: 'diffuse', idx: '02', label: '扩散', sub: '温和轮动', tone: 'up' },
  { key: 'climax', idx: '03', label: '高潮', sub: '一致防追', tone: 'warn' },
  { key: 'ebb', idx: '04', label: '退潮', sub: '亏钱空仓', tone: 'down' },
];

const TIERS = [
  { key: 'weak', cls: 't-weak' },
  { key: 'lean_weak', cls: 't-lweak' },
  { key: 'range', cls: 't-range' },
  { key: 'lean_strong', cls: 't-lwarm' },
  { key: 'strong', cls: 't-strong' },
] as const;

function toneColorVar(tone: RegimeTone): string {
  switch (tone) {
    case 'up':
      return 'var(--color-up)';
    case 'down':
      return 'var(--color-down)';
    case 'warn':
      return 'var(--color-warning)';
    case 'info':
      return 'var(--color-accent)';
    default:
      return 'var(--color-text-secondary)';
  }
}

const radarColor = computed(() => toneColorVar(envTone.value));
const todayBarColor = computed(() => toneColorVar(phaseTone.value));
</script>

<template>
  <NModal
    :show="show"
    :auto-focus="false"
    @update:show="(v: boolean) => { if (!v) emit('close'); }"
  >
    <div
      class="regime-dialog"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="titleId"
    >
      <!-- 顶部标题栏 -->
      <div class="dialog-head">
        <div class="dialog-head-left">
          <h2 :id="titleId" class="dialog-title">市场环境与情绪详情</h2>
          <span class="snap-tag tabular-nums">{{ snapshotTag }}</span>
        </div>
        <button
          type="button"
          class="close-btn"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X :size="15" aria-hidden="true" />
        </button>
      </div>

      <!-- 主体双列：横向展开布局，窗口内一屏完整呈现无滚动条 -->
      <div class="main-grid">
        <!-- 左卡：市场环境分（上：总分+标尺，下：左六维雷达 + 右六维明细） -->
        <section class="sub-card" aria-label="市场环境分">
          <div class="card-kicker">
            <span>市场环境分</span>
            <span class="card-sub">四维加权总分 · 六维雷达含两项参考维</span>
          </div>

          <div class="score-band">
            <div class="score-hero">
              <span class="score-num tabular-nums" :class="`text-${envTone}`">
                {{ regime.total_score.toFixed(1) }}
              </span>
              <span class="score-denom tabular-nums">/ 100</span>
              <span class="badge" :class="`badge-${envTone}`">{{ regime.state_label }}</span>
            </div>

            <div class="tier-wrap">
              <div
                class="tier-bar"
                role="img"
                :aria-label="`市场环境总分 ${regime.total_score.toFixed(1)}，状态 ${regime.state_label}`"
              >
                <span
                  v-for="tier in TIERS"
                  :key="tier.key"
                  class="t-seg"
                  :class="[tier.cls, { active: regime.state_5 === tier.key }]"
                ></span>
                <span
                  class="tier-pin"
                  :style="{ left: `${Math.max(0, Math.min(100, regime.total_score))}%` }"
                ></span>
              </div>
              <div class="tier-labels tabular-nums">
                <span class="tl-tick tl-start">0</span>
                <span class="tl-tick" style="left: 30%;">30</span>
                <span class="tl-tick" style="left: 45%;">45</span>
                <span class="tl-tick" style="left: 55%;">55</span>
                <span class="tl-tick" style="left: 70%;">70</span>
                <span class="tl-tick tl-end">100</span>
              </div>
            </div>
          </div>

          <div class="env-split">
            <!-- 六维雷达图（SVG 自适应，1:1 比例清晰无裁切） -->
            <div class="radar-box">
              <svg
                viewBox="0 0 236 184"
                class="radar-svg"
                role="img"
                aria-label="市场环境六维雷达图"
              >
                <polygon
                  v-for="ring in radar.rings"
                  :key="ring.level"
                  :points="ring.points"
                  fill="none"
                  :stroke="ring.level === 50 ? 'var(--color-text-secondary)' : 'var(--color-border-1)'"
                  :stroke-width="ring.level === 50 ? 1.15 : 0.85"
                  :stroke-dasharray="ring.level === 100 ? undefined : ring.level === 50 ? '4 3' : '2 3'"
                  :opacity="ring.level === 50 ? 0.72 : 0.6"
                />
                <line
                  v-for="axis in radar.axes"
                  :key="`spoke-${axis.key}`"
                  :x1="radar.cx"
                  :y1="radar.cy"
                  :x2="axis.outerX"
                  :y2="axis.outerY"
                  stroke="var(--color-border-1)"
                  stroke-width="0.85"
                  :stroke-dasharray="axis.isReference ? '2 2' : undefined"
                  opacity="0.7"
                />
                <text
                  :x="radar.baselineLabelX"
                  :y="radar.baselineLabelY"
                  font-size="8.5"
                  class="svg-mono"
                  fill="var(--color-text-tertiary)"
                >50</text>
                <polygon
                  :points="radar.dataPolygon"
                  :fill="radarColor"
                  fill-opacity="0.18"
                  :stroke="radarColor"
                  stroke-width="2"
                  stroke-linejoin="round"
                />
                <circle
                  v-for="axis in radar.axes"
                  :key="`dot-${axis.key}`"
                  :cx="axis.x"
                  :cy="axis.y"
                  :r="axis.isReference ? 3 : 3.4"
                  :fill="axis.isReference ? 'var(--color-text-secondary)' : radarColor"
                  stroke="var(--color-surface-2)"
                  stroke-width="1.3"
                >
                  <title>{{ axis.label }}: {{ axis.score.toFixed(1) }}{{ axis.isReference ? '（参考维，不计入总分）' : `（权重 ${axis.weightLabel}）` }}</title>
                </circle>
                <text
                  v-for="axis in radar.axes"
                  :key="`lbl-${axis.key}`"
                  :x="axis.labelX"
                  :y="axis.labelY"
                  :text-anchor="axis.textAnchor"
                  font-size="10"
                  :font-weight="axis.isReference ? '500' : '600'"
                  :fill="axis.isReference ? 'var(--color-text-secondary)' : 'var(--color-text-primary)'"
                >
                  {{ axis.label }}
                  <tspan
                    class="svg-mono"
                    :fill="axis.isReference ? 'var(--color-text-secondary)' : radarColor"
                  >{{ Math.round(axis.score) }}</tspan>
                </text>
              </svg>
            </div>

            <!-- 维度进度与依据（4 核心 + 2 参考） -->
            <div class="dims-col">
              <div class="dim-list">
                <div v-for="row in coreDimRows" :key="row.key" class="dim-row">
                  <div class="dim-top">
                    <span class="dim-name">
                      {{ row.label }}<span class="dim-wt">{{ row.weightTag }}</span>
                    </span>
                    <span class="dim-val tabular-nums">{{ row.score.toFixed(1) }}</span>
                  </div>
                  <div class="dim-track">
                    <div
                      class="dim-fill"
                      :class="`fill-${row.tone}`"
                      :style="{ width: `${Math.max(0, Math.min(100, row.score))}%` }"
                    ></div>
                    <span class="dim-mid" aria-hidden="true"></span>
                  </div>
                  <div class="dim-basis" :title="row.basis">{{ row.basis }}</div>
                </div>
              </div>

              <div class="ref-dim-list">
                <div v-for="row in refDimRows" :key="row.key" class="dim-row">
                  <div class="dim-top">
                    <span class="dim-name is-ref">
                      {{ row.label }}<span class="dim-wt-pill">{{ row.weightTag }}</span>
                    </span>
                    <span class="dim-val tabular-nums is-ref">{{ row.score.toFixed(1) }}</span>
                  </div>
                  <div class="dim-track is-ref-track">
                    <div
                      class="dim-fill"
                      :class="`fill-${row.tone}`"
                      :style="{ width: `${Math.max(0, Math.min(100, row.score))}%` }"
                    ></div>
                    <span class="dim-mid" aria-hidden="true"></span>
                  </div>
                  <div class="dim-basis" :title="row.basis">{{ row.basis }}</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- 右卡：短线情绪周期 -->
        <section class="sub-card" aria-label="短线情绪周期">
          <div class="card-kicker">
            <span>短线情绪周期</span>
            <span class="card-sub">四阶段 · 近6日涨停梯队 + 广度</span>
          </div>

          <div class="phase-hero">
            <div class="phase-name-wrap">
              <span class="phase-big" :class="`text-${phaseTone}`">
                {{ regime.sentiment_label ?? '暂缺' }}
              </span>
              <span class="badge" :class="`badge-${actionBadge.tone}`">
                {{ actionBadge.label }}
              </span>
            </div>
            <div v-if="regime.prev_cold || regime.weak_vetoed" class="phase-tags">
              <span v-if="regime.prev_cold" class="badge badge-info badge-sm">冰点守卫</span>
              <span v-if="regime.weak_vetoed" class="badge badge-warn badge-sm">弱档否决</span>
            </div>
          </div>

          <!-- 四阶段轨道图 -->
          <div class="stage-track" role="list" aria-label="情绪四阶段轨道">
            <div
              v-for="stage in STAGES"
              :key="stage.key"
              role="listitem"
              class="stage-node"
              :class="regime.sentiment_phase === stage.key ? `active-${stage.tone}` : ''"
            >
              <span class="stage-top">
                <span class="stage-idx tabular-nums">{{ stage.idx }}</span>
                <span class="stage-lbl">{{ stage.label }}</span>
              </span>
              <span class="stage-sub">{{ stage.sub }}</span>
            </div>
          </div>

          <!-- 算法中文解读 -->
          <div class="note-box" :class="`note-${phaseTone}`">
            {{ regime.breadth_note }}
          </div>

          <!-- 近 6 日涨停家数柱状图 -->
          <div class="chart-head">
            <span>近 6 日涨停家数 &amp; 连板高度</span>
            <div class="chart-head-pills">
              <span v-if="regime.limit_up_ma5 !== null" class="ma5-legend tabular-nums">
                <span class="ma5-dash" aria-hidden="true"></span>
                MA5 {{ regime.limit_up_ma5.toFixed(1) }}
              </span>
              <span class="mini-chip tabular-nums">{{ boardChangeText }}</span>
            </div>
          </div>

          <div v-if="barChart.bars.length > 0" class="bar-chart-box">
            <svg
              :viewBox="`0 0 ${barChart.width} ${barChart.height}`"
              class="bar-svg"
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label="近6日涨停家数柱状图"
            >
              <g v-for="g in barChart.gridLines" :key="`g-${g.value}`">
                <line
                  :x1="barChart.padLeft"
                  :y1="g.y"
                  :x2="barChart.width - barChart.padRight"
                  :y2="g.y"
                  stroke="var(--color-border-1)"
                  stroke-width="0.8"
                  :stroke-dasharray="g.value === 0 ? undefined : '2 3'"
                  opacity="0.65"
                />
                <text
                  :x="barChart.padLeft - 5"
                  :y="g.y + 3"
                  text-anchor="end"
                  font-size="9"
                  class="svg-mono"
                  fill="var(--color-text-tertiary)"
                >{{ g.value }}</text>
              </g>

              <line
                v-if="barChart.ma5Y !== null"
                :x1="barChart.padLeft"
                :y1="barChart.ma5Y"
                :x2="barChart.width - barChart.padRight"
                :y2="barChart.ma5Y"
                stroke="var(--color-accent)"
                stroke-width="1.4"
                stroke-dasharray="4 3"
                opacity="0.9"
              />

              <g v-for="bar in barChart.bars" :key="bar.dateLabel">
                <rect
                  :x="bar.x"
                  :y="bar.y"
                  :width="bar.width"
                  :height="bar.height"
                  rx="3"
                  :fill="bar.isToday ? todayBarColor : 'var(--color-text-tertiary)'"
                  :fill-opacity="bar.isToday ? 0.92 : 0.36"
                />
                <text
                  :x="bar.centerX"
                  :y="bar.y - 4"
                  text-anchor="middle"
                  font-size="10"
                  class="svg-mono svg-halo"
                  :font-weight="bar.isToday ? '700' : '500'"
                  :fill="bar.isToday ? todayBarColor : 'var(--color-text-secondary)'"
                >{{ bar.count }}</text>
                <text
                  :x="bar.centerX"
                  :y="barChart.height - 15"
                  text-anchor="middle"
                  font-size="9.5"
                  :font-weight="bar.isToday ? '600' : '400'"
                  :fill="bar.isToday ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)'"
                >{{ bar.dateLabel }}</text>
                <text
                  :x="bar.centerX"
                  :y="barChart.height - 3"
                  text-anchor="middle"
                  font-size="9"
                  class="svg-mono"
                  :fill="bar.isToday ? todayBarColor : 'var(--color-text-tertiary)'"
                >{{ bar.maxBoard }}板</text>
              </g>
            </svg>
          </div>
          <div v-else class="chart-empty">近 6 日涨停历史暂不可用</div>

          <!-- 判定守卫与交易许可状态 -->
          <div class="guard-list">
            <div v-for="g in guardRows" :key="g.label" class="guard-row">
              <span class="guard-k">{{ g.label }}</span>
              <span class="guard-v tabular-nums" :class="`text-${g.tone}`">{{ g.value }}</span>
            </div>
          </div>
        </section>
      </div>

      <!-- 底部 8 项核心接力与广度指标（宽屏单行 8 列，窄屏自适应 4×2） -->
      <div class="metrics-grid">
        <div
          v-for="tile in metricTiles"
          :key="tile.label"
          class="m-tile"
          :class="{ 'is-ref-tile': tile.isReference }"
        >
          <div class="m-lbl">
            <span>{{ tile.label }}</span>
            <span v-if="tile.isReference" class="ref-tag">接力</span>
          </div>
          <div class="m-val tabular-nums" :class="`text-${tile.tone}`">{{ tile.value }}</div>
          <div class="m-sub tabular-nums" :title="tile.sub">{{ tile.sub }}</div>
        </div>
      </div>

      <!-- 底部口径说明 -->
      <div class="dialog-foot">
        <span>算法对齐 stock-select · 沪深300 + 国证2000 趋势 · 东财涨跌停/炸板池实时口径</span>
        <span>带 * 为参考维（不计总分）；MA20 暂缺按 50 计；均涨/中位由分桶近似</span>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.regime-dialog {
  width: min(1020px, calc(100vw - 32px));
  max-height: calc(100vh - 28px);
  padding: 12px 16px;
  background: var(--color-surface-1);
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-md);
  font-family: var(--font-sans);
  color: var(--color-text-primary);
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
}

/* ── 头部 ── */
.dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-border-0);
  flex-shrink: 0;
}
.dialog-head-left {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.dialog-title {
  margin: 0;
  font-size: var(--text-md);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}
.snap-tag {
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  padding: 1px 8px;
  border-radius: var(--radius-full);
  background: var(--color-surface-2);
  border: 1px solid var(--color-border-0);
  color: var(--color-text-secondary);
}
.close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);
}
.close-btn:hover {
  background: var(--color-surface-2);
  color: var(--color-text-primary);
}
.close-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

/* ── 主体双列（横向展开，高度克制） ── */
.main-grid {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 10px;
  min-height: 0;
}
.sub-card {
  background: var(--color-surface-2);
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.card-kicker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-secondary);
}
.card-sub {
  font-weight: var(--font-weight-normal);
  font-size: 10px;
  color: var(--color-text-tertiary);
}

/* ── 语义文字与徽章 ── */
.text-up { color: var(--color-up); }
.text-down { color: var(--color-down); }
.text-warn { color: var(--color-warning); }
.text-info { color: var(--color-accent); }
.text-neutral { color: var(--color-text-primary); }

.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  border-radius: var(--radius-full);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  border: 1px solid transparent;
  white-space: nowrap;
}
.badge-sm {
  font-size: 10px;
  padding: 1px 6px;
}
.badge-up {
  background: var(--color-up-bg);
  border-color: color-mix(in srgb, var(--color-up) 35%, transparent);
  color: var(--color-up);
}
.badge-down {
  background: var(--color-down-bg);
  border-color: color-mix(in srgb, var(--color-down) 35%, transparent);
  color: var(--color-down);
}
.badge-warn {
  background: var(--color-warning-bg);
  border-color: var(--color-warning-border);
  color: var(--color-warning);
}
.badge-info {
  background: var(--color-accent-dim);
  border-color: color-mix(in srgb, var(--color-accent) 35%, transparent);
  color: var(--color-accent);
}
.badge-neutral {
  background: var(--color-surface-1);
  border-color: var(--color-border-1);
  color: var(--color-text-secondary);
}

/* ── 左卡：分数 + 标尺同行，下方左雷达右维度条 ── */
.score-band {
  display: flex;
  align-items: center;
  gap: 14px;
}
.score-hero {
  display: flex;
  align-items: baseline;
  gap: 5px;
  flex-shrink: 0;
}
.score-num {
  font-family: var(--font-mono);
  font-size: 24px;
  font-weight: var(--font-weight-bold);
  line-height: 1;
}
.score-denom {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

.tier-wrap {
  flex: 1;
  min-width: 120px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.tier-bar {
  position: relative;
  display: grid;
  grid-template-columns: 30fr 15fr 10fr 15fr 30fr;
  height: 6px;
  gap: 2px;
}
.t-seg {
  border-radius: var(--radius-full);
  opacity: 0.42;
}
.t-seg.active { opacity: 1; }
.t-weak { background: var(--color-down); }
.t-lweak { background: color-mix(in srgb, var(--color-down) 60%, var(--color-text-tertiary)); }
.t-range { background: var(--color-warning); }
.t-lwarm { background: color-mix(in srgb, var(--color-up) 65%, var(--color-warning)); }
.t-strong { background: var(--color-up); }

.tier-pin {
  position: absolute;
  top: -3px;
  width: 4px;
  height: 12px;
  border-radius: 2px;
  background: var(--color-text-primary);
  transform: translateX(-50%);
  box-shadow: 0 0 0 2px var(--color-surface-2);
}
.tier-labels {
  position: relative;
  height: 12px;
  font-size: 9px;
  font-family: var(--font-mono);
  color: var(--color-text-tertiary);
}
.tl-tick {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  white-space: nowrap;
}
.tl-tick.tl-start { left: 0; transform: none; }
.tl-tick.tl-end { right: 0; left: auto; transform: none; }

.env-split {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  flex: 1;
  min-height: 0;
}
.radar-box {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.radar-svg {
  width: 100%;
  max-width: 236px;
  height: auto;
  display: block;
}
.svg-mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.svg-halo {
  paint-order: stroke;
  stroke: var(--color-surface-2);
  stroke-width: 3px;
}

.dims-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.dim-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ref-dim-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 6px;
  border-top: 1px dashed var(--color-border-1);
}
.dim-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dim-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  line-height: 1.2;
}
.dim-name {
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dim-name.is-ref,
.dim-val.is-ref {
  color: var(--color-text-secondary);
}
.dim-wt {
  font-weight: var(--font-weight-normal);
  color: var(--color-text-tertiary);
  font-size: 9.5px;
}
.dim-wt-pill {
  font-size: 9px;
  font-weight: var(--font-weight-normal);
  padding: 0 4px;
  border-radius: 3px;
  background: var(--color-surface-1);
  border: 1px solid var(--color-border-1);
  color: var(--color-text-tertiary);
}
.dim-val {
  font-family: var(--font-mono);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-primary);
}
.dim-track {
  position: relative;
  height: 4px;
  border-radius: var(--radius-full);
  background: var(--color-surface-1);
  overflow: hidden;
}
.dim-track.is-ref-track {
  opacity: 0.85;
}
.dim-fill {
  height: 100%;
  border-radius: var(--radius-full);
  transition: width var(--transition-normal);
}
.fill-up { background: var(--color-up); }
.fill-warn { background: var(--color-warning); }
.fill-down { background: var(--color-down); }
.fill-info { background: var(--color-accent); }
.fill-neutral { background: var(--color-text-tertiary); }

.dim-mid {
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--color-text-tertiary);
  opacity: 0.5;
}
.dim-basis {
  font-size: 9.5px;
  line-height: 1.25;
  color: var(--color-text-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ── 右卡：情绪四阶段 + 6日柱图 + 守卫 ── */
.phase-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.phase-name-wrap {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.phase-big {
  font-size: 22px;
  font-weight: var(--font-weight-bold);
  line-height: 1.05;
}
.phase-tags {
  display: flex;
  align-items: center;
  gap: 5px;
}

.stage-track {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
}
.stage-node {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 5px 4px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-0);
  background: var(--color-surface-1);
  text-align: center;
}
.stage-top {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}
.stage-idx {
  font-size: 9px;
  font-family: var(--font-mono);
  color: var(--color-text-tertiary);
}
.stage-lbl {
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--color-text-secondary);
}
.stage-sub {
  font-size: 9px;
  color: var(--color-text-tertiary);
}
.stage-node.active-info {
  border-color: var(--color-accent);
  background: var(--color-accent-dim);
}
.stage-node.active-info .stage-lbl { color: var(--color-accent); }
.stage-node.active-up {
  border-color: var(--color-up);
  background: var(--color-up-bg);
}
.stage-node.active-up .stage-lbl { color: var(--color-up); }
.stage-node.active-warn {
  border-color: var(--color-warning);
  background: var(--color-warning-bg);
}
.stage-node.active-warn .stage-lbl { color: var(--color-warning); }
.stage-node.active-down {
  border-color: var(--color-down);
  background: var(--color-down-bg);
}
.stage-node.active-down .stage-lbl { color: var(--color-down); }

.note-box {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  border-left: 3px solid var(--color-border-1);
  background: var(--color-surface-1);
  font-size: var(--text-xs);
  line-height: 1.45;
  color: var(--color-text-primary);
}
.note-up { border-left-color: var(--color-up); }
.note-down { border-left-color: var(--color-down); }
.note-warn { border-left-color: var(--color-warning); }
.note-info { border-left-color: var(--color-accent); }

.chart-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
}
.chart-head-pills {
  display: flex;
  align-items: center;
  gap: 5px;
}
.ma5-legend {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-family: var(--font-mono);
  font-weight: var(--font-weight-semibold);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-1);
  border: 1px solid color-mix(in srgb, var(--color-accent) 40%, var(--color-border-0));
  color: var(--color-accent);
}
.ma5-dash {
  display: inline-block;
  width: 10px;
  border-top: 1.5px dashed var(--color-accent);
}
.mini-chip {
  font-size: 10px;
  font-family: var(--font-mono);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-1);
  border: 1px solid var(--color-border-0);
  color: var(--color-text-secondary);
}

.bar-chart-box {
  width: 100%;
  flex: 1;
  min-height: 112px;
  display: flex;
  align-items: center;
}
.bar-svg {
  width: 100%;
  height: 132px;
  display: block;
}
.chart-empty {
  height: 96px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
  background: var(--color-surface-1);
  border-radius: var(--radius-sm);
}

.guard-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 6px;
  border-top: 1px solid var(--color-border-0);
  margin-top: auto;
}
.guard-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: 11px;
  line-height: 1.3;
}
.guard-k { color: var(--color-text-secondary); }
.guard-v {
  font-family: var(--font-mono);
  font-weight: var(--font-weight-medium);
  text-align: right;
}

/* ── 底部 8 项核心指标：宽屏单行 8 列，高度极简 ── */
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 6px;
  flex-shrink: 0;
}
.m-tile {
  background: var(--color-surface-2);
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.m-tile.is-ref-tile {
  border-style: dashed;
}
.m-lbl {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 3px;
  font-size: 10px;
  color: var(--color-text-secondary);
  white-space: nowrap;
}
.ref-tag {
  font-size: 8.5px;
  padding: 0 3px;
  border-radius: 3px;
  background: var(--color-surface-1);
  border: 1px solid var(--color-border-1);
  color: var(--color-text-tertiary);
}
.m-val {
  font-family: var(--font-mono);
  font-size: 14px;
  font-weight: var(--font-weight-bold);
  line-height: 1.25;
}
.m-sub {
  font-size: 9.5px;
  color: var(--color-text-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ── 底部说明 ── */
.dialog-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  font-size: 10px;
  color: var(--color-text-tertiary);
  padding-top: 6px;
  border-top: 1px solid var(--color-border-0);
  flex-shrink: 0;
}

/* ── 响应式窗口自适应：不同宽高下自动收紧，尽量不出现滚动条 ── */
@media (max-width: 920px) {
  .env-split {
    grid-template-columns: 196px minmax(0, 1fr);
    gap: 8px;
  }
  .metrics-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

@media (max-height: 660px) {
  .regime-dialog {
    padding: 8px 12px;
    gap: 7px;
  }
  .sub-card {
    padding: 8px 10px;
    gap: 6px;
  }
  .bar-chart-box {
    min-height: 92px;
  }
  .bar-svg {
    height: 100px;
  }
  .dim-basis {
    display: none;
  }
  .dialog-foot {
    padding-top: 4px;
  }
}

@media (max-width: 760px) {
  .main-grid {
    grid-template-columns: 1fr;
  }
  .env-split {
    grid-template-columns: 200px minmax(0, 1fr);
  }
}

@media (max-width: 520px) {
  .env-split {
    grid-template-columns: 1fr;
  }
  .metrics-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
