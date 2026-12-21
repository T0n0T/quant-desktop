<script setup lang="ts">
// 当前标的 Hero KPI 摘要：嵌入右侧详情工作台顶部。
// 只展示真实行情数据与既有操作：播报开关映射 ticker_enabled，临时预览时提供「加自选」。
import { computed, ref } from 'vue';
import { useMessage } from 'naive-ui';
import { useWorkspaceStore } from '@/stores/workspace';
import { useWatchlistStore } from '@/stores/watchlist';
import {
  cnCategory,
  formatAmount,
  formatCode,
  formatIndexCode,
  formatMarketPhase,
  formatPrice,
  formatQuoteAmount,
  formatQuoteChange,
  formatQuotePrice,
  formatQuoteVolume,
  formatUsExtendedMove,
  formatVolume,
  getQuotePrecision,
} from '@/utils/format';
import { Plus, Star, X } from '@lucide/vue';
import MarketTag from '@/components/watchlist/MarketTag.vue';

interface HeroStat {
  label: string;
  value: string;
  tone?: 'up' | 'down';
  secondary?: boolean;
  optional?: boolean;
}

const workspace = useWorkspaceStore();
const watchlist = useWatchlistStore();
const message = useMessage();
const addingToWatchlist = ref(false);

const emit = defineEmits<{
  close: [];
}>();

const stock = computed(() => workspace.selectedStock);
const watchedItem = computed(() => workspace.watchedItem);
const quote = computed(() => workspace.stockQuote);
const index = computed(() => workspace.selectedIndex);

const displayName = computed(() =>
  watchedItem.value?.name || stock.value?.name || quote.value?.name || stock.value?.code || '',
);

const completeCode = computed(() => {
  const target = stock.value;
  if (!target) return '';
  const shown = formatCode(target.code);
  const market = target.market.toUpperCase();
  const raw = target.code.toLowerCase();
  if (market === 'CN') {
    if (raw.startsWith('sh')) return `${shown}.SH`;
    if (raw.startsWith('sz')) return `${shown}.SZ`;
    if (raw.startsWith('bj')) return `${shown}.BJ`;
    return shown;
  }
  if (market === 'HK') return `${shown}.HK`;
  return shown;
});

const changePct = computed(
  () => quote.value?.regular_change_pct ?? quote.value?.change_pct ?? null,
);
const isUp = computed(() =>
  quote.value ? (changePct.value ?? quote.value.change_pct) >= 0 : true,
);

const heroPrice = computed(() => {
  const q = quote.value;
  if (!q || !stock.value) return '--';
  return formatQuotePrice(
    q.price,
    stock.value.market,
    '--',
    getQuotePrecision(stock.value.code, q.price),
  );
});

const heroChange = computed(() => {
  const q = quote.value;
  if (!q || !stock.value) return '--';
  return formatQuoteChange(
    q.change,
    stock.value.market,
    '--',
    getQuotePrecision(stock.value.code, q.change),
  );
});

const heroPct = computed(() => {
  const pct = changePct.value;
  if (pct == null) return '--';
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
});

const extendedMove = computed(() => {
  const q = quote.value;
  if (!q) return null;
  return formatUsExtendedMove(
    q.market_phase,
    q.market,
    q.pre_market_change_pct,
    q.post_market_change_pct,
    q.overnight_change_pct,
  );
});

const stockStats = computed<HeroStat[]>(() => {
  const q = quote.value;
  const target = stock.value;
  if (!q || !target) return [];
  const precision = getQuotePrecision(target.code, q.price);
  const prevClose = q.price - q.change;
  const amplitude =
    prevClose > 0 && Number.isFinite(q.high) && Number.isFinite(q.low)
      ? `${(((q.high - q.low) / prevClose) * 100).toFixed(2)}%`
      : '--';
  const foreign = target.market === 'US' || target.market === 'HK';
  return [
    {
      label: '昨收',
      value: formatQuotePrice(
        prevClose,
        target.market,
        '--',
        getQuotePrecision(target.code, prevClose),
      ),
    },
    {
      label: '今开',
      value: formatQuotePrice(q.open, target.market, '--', precision),
    },
    {
      label: '最高',
      value: formatQuotePrice(q.high, target.market, '--', precision),
      tone: 'up' as const,
    },
    {
      label: '最低',
      value: formatQuotePrice(q.low, target.market, '--', precision),
      tone: 'down' as const,
    },
    { label: '振幅', value: amplitude, secondary: true },
    {
      label: '成交量',
      value: formatQuoteVolume(q.volume, target.market),
    },
    {
      label: '成交额',
      value: formatQuoteAmount(q.turnover, target.market),
      optional: true,
    },
    foreign
      ? { label: '时段', value: formatMarketPhase(q.market_phase, target.market) }
      : {
          label: '换手率',
          value: q.turnover_rate != null ? `${q.turnover_rate.toFixed(2)}%` : '--',
          secondary: true,
        },
  ];
});

const indexUp = computed(() => (index.value ? index.value.change_pct >= 0 : true));
const indexStats = computed<HeroStat[]>(() => {
  const idx = index.value;
  if (!idx) return [];
  const direction = idx.change_pct >= 0;
  return [
    {
      label: '涨跌额',
      value: `${idx.change >= 0 ? '+' : ''}${formatPrice(idx.change)}`,
      tone: idx.change >= 0 ? ('up' as const) : ('down' as const),
    },
    {
      label: '涨跌幅',
      value: `${direction ? '+' : ''}${idx.change_pct.toFixed(2)}%`,
      tone: direction ? ('up' as const) : ('down' as const),
    },
    { label: '成交量', value: formatVolume(idx.volume) },
    { label: '成交额', value: formatAmount(idx.turnover) },
  ];
});

function toggleTickerEnabled() {
  const item = watchedItem.value;
  if (!item) return;
  void watchlist.setTickerEnabled(item.id, !item.ticker_enabled);
}

async function handleAddToWatchlist() {
  const target = stock.value;
  if (!target || addingToWatchlist.value || watchedItem.value) return;
  const targetGroupId = watchlist.groups.some((g) => g.id === watchlist.activeGroupId)
    ? watchlist.activeGroupId
    : watchlist.defaultGroupId;
  addingToWatchlist.value = true;
  try {
    const name = displayName.value || target.name || target.code;
    await watchlist.addStock(target.code, target.market, name, [targetGroupId]);
    if (watchlist.error) {
      message.error(watchlist.error);
      return;
    }
    const groupName = watchlist.groupName(targetGroupId);
    message.success(
      groupName
        ? `已将「${name}」加入「${groupName}」`
        : `已添加「${name}」`,
    );
  } catch (e) {
    message.error(`添加失败: ${e}`);
  } finally {
    addingToWatchlist.value = false;
  }
}
</script>

<template>
  <section
    class="hero-bar hero-bar--embedded"
    aria-label="当前标的概览"
  >
    <!-- 指数选中态：只展示 IndexQuote 实际携带的字段 -->
    <template v-if="index">
      <div class="hero-identity">
        <div class="hero-names">
          <div class="hero-name-row">
            <span class="hero-name">{{ index.name }}</span>
            <span class="mkt-chip idx">宽基指数</span>
          </div>
          <span class="hero-code">{{ formatIndexCode(index.code) }}</span>
        </div>
      </div>

      <div class="hero-price-block" :class="indexUp ? 'up' : 'down'">
        <span class="hero-price tabular-nums">{{ formatPrice(index.price) }}</span>
        <div class="hero-delta-row tabular-nums">
          <span class="hero-change">{{ index.change >= 0 ? '+' : '' }}{{ formatPrice(index.change) }}</span>
          <span class="hero-pct">{{ indexUp ? '+' : '' }}{{ index.change_pct.toFixed(2) }}%</span>
        </div>
      </div>

      <div class="hero-stats">
        <div v-for="stat in indexStats" :key="stat.label" class="h-stat">
          <span class="h-stat-lbl">{{ stat.label }}</span>
          <span class="h-stat-val tabular-nums" :class="stat.tone ? `tone-${stat.tone}` : ''">{{ stat.value }}</span>
        </div>
      </div>

      <div class="hero-actions">
        <span class="hero-kind-chip">指数行情</span>
      </div>
    </template>

    <!-- 个股态（含快捷搜索出来的临时预览标的） -->
    <template v-else-if="stock">
      <div class="hero-identity">
        <div class="hero-names">
          <div class="hero-name-row">
            <span class="hero-name">{{ displayName }}</span>
            <MarketTag
              :code="stock.code"
              :market="stock.market"
              :category="cnCategory(stock.code)"
            />
            <span
              v-if="!watchedItem"
              class="preview-badge"
              title="当前仅为临时看图，未加入自选列表"
            >临时预览</span>
          </div>
          <span class="hero-code tabular-nums">{{ completeCode }}</span>
        </div>
      </div>

      <div class="hero-price-block" :class="quote ? (isUp ? 'up' : 'down') : ''">
        <span class="hero-price tabular-nums">{{ heroPrice }}</span>
        <div v-if="quote" class="hero-delta-row tabular-nums">
          <span class="hero-change">{{ heroChange }}</span>
          <span class="hero-pct">{{ heroPct }}</span>
        </div>
        <span
          v-if="extendedMove"
          class="hero-ext-move tabular-nums"
          :title="extendedMove.text"
        >{{ extendedMove.text }}</span>
      </div>

      <div class="hero-stats" :title="quote ? undefined : '等待报价...'">
        <div
          v-for="stat in stockStats"
          :key="stat.label"
          class="h-stat"
          :class="{ 'h-stat-secondary': stat.secondary, 'h-stat-optional': stat.optional }"
        >
          <span class="h-stat-lbl">{{ stat.label }}</span>
          <span class="h-stat-val tabular-nums" :class="stat.tone ? `tone-${stat.tone}` : ''">{{ stat.value }}</span>
        </div>
        <span v-if="!quote" class="hero-waiting">等待行情...</span>
      </div>

      <div class="hero-actions">
        <button
          v-if="watchedItem"
          type="button"
          class="hero-action-btn ticker-toggle"
          :class="{ 'ticker-active': watchedItem.ticker_enabled }"
          :aria-pressed="watchedItem.ticker_enabled"
          :title="watchedItem.ticker_enabled ? '已在行情条轮播中，点击移出' : '加入桌面行情条轮播'"
          @click="toggleTickerEnabled"
        >
          <Star
            :size="12"
            :fill="watchedItem.ticker_enabled ? 'currentColor' : 'none'"
            aria-hidden="true"
          />
          <span>{{ watchedItem.ticker_enabled ? '播报中' : '加入播报' }}</span>
        </button>

        <button
          v-else
          type="button"
          class="hero-action-btn cta-btn"
          :disabled="addingToWatchlist"
          title="将此标的加入当前自选分组"
          @click="handleAddToWatchlist"
        >
          <Plus :size="12" aria-hidden="true" />
          <span>{{ addingToWatchlist ? '添加中...' : '加自选' }}</span>
        </button>

        <button
          type="button"
          class="hero-close-btn"
          aria-label="关闭标的图表"
          title="关闭标的图表 (Esc)"
          @click="emit('close')"
        >
          <X :size="14" aria-hidden="true" />
        </button>
      </div>
    </template>

    <div v-else class="hero-placeholder">
      <span class="hero-placeholder-glyph" aria-hidden="true">∿</span>
      <span>选择一个自选标的或指数查看行情与图表</span>
    </div>
  </section>
</template>

<style scoped>
.hero-bar {
  height: var(--hero-bar-height, 52px);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 0 14px;
  background: var(--color-surface-0);
  border-bottom: 1px solid var(--color-border-1);
  overflow: hidden;
}

.hero-identity {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  min-width: 0;
}
.hero-names {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  line-height: 1.15;
}
.hero-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.hero-name {
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-primary);
  font-size: 15.5px;
  font-weight: 700;
  letter-spacing: -0.015em;
}
.hero-code {
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10.5px;
  white-space: nowrap;
}
.preview-badge {
  height: 15px;
  padding: 0 4px;
  border: 1px solid var(--color-border-2);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-tertiary);
  font-size: 9.5px;
  line-height: 13px;
  white-space: nowrap;
  flex-shrink: 0;
}
.mkt-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 15px;
  padding: 0 4px;
  border: 1px solid var(--color-border-2);
  border-radius: var(--radius-sm);
  background: var(--color-surface-3);
  color: var(--color-text-secondary);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 13px;
  white-space: nowrap;
  flex-shrink: 0;
}
.mkt-chip.idx {
  border-color: color-mix(in srgb, var(--color-star) 30%, transparent);
  background: var(--color-star-bg);
  color: var(--color-star);
}

.hero-price-block {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  gap: 1px;
  min-width: 126px;
  padding-right: 16px;
  border-right: 1px solid var(--color-border-1);
  flex-shrink: 0;
}
.hero-price-block.up .hero-price,
.hero-price-block.up .hero-delta-row { color: var(--color-up); }
.hero-price-block.down .hero-price,
.hero-price-block.down .hero-delta-row { color: var(--color-down); }
.hero-price {
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-size: 19px;
  font-weight: 700;
  line-height: 1.1;
  letter-spacing: -0.02em;
  white-space: nowrap;
}
.hero-delta-row {
  display: flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.15;
  white-space: nowrap;
}
.hero-pct { font-weight: 600; }
.hero-ext-move {
  max-width: 126px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-accent);
  font-family: var(--font-mono);
  font-size: 9.5px;
  line-height: 1.15;
}

.hero-stats {
  display: flex;
  align-items: center;
  gap: 22px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
}
.h-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex-shrink: 0;
  white-space: nowrap;
}
.h-stat-lbl {
  color: var(--color-text-tertiary);
  font-size: 10px;
  line-height: 1.1;
}
.h-stat-val {
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.15;
}
.h-stat-val.tone-up { color: var(--color-up); }
.h-stat-val.tone-down { color: var(--color-down); }
.hero-waiting {
  color: var(--color-text-tertiary);
  font-size: 11px;
  white-space: nowrap;
}

.hero-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.hero-close-btn {
  display: grid;
  place-items: center;
  width: 23px;
  height: 23px;
  flex: 0 0 auto;
  padding: 0;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast),
    border-color var(--transition-fast);
}
.hero-close-btn:hover {
  border-color: var(--color-border-2);
  background: var(--color-surface-3);
  color: var(--color-text-primary);
}
.hero-close-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.hero-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast),
    border-color var(--transition-fast);
}
.hero-action-btn:hover {
  border-color: var(--color-border-2);
  background: var(--color-surface-3);
  color: var(--color-text-primary);
}
.hero-action-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.hero-action-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.hero-action-btn.ticker-active {
  border-color: color-mix(in srgb, var(--color-star) 32%, transparent);
  background: var(--color-star-bg);
  color: var(--color-star);
}
.hero-action-btn.ticker-active:hover {
  color: var(--color-star);
  filter: brightness(1.12);
}
.hero-action-btn.cta-btn {
  border-color: var(--color-cta-bg);
  background: var(--color-cta-bg);
  color: var(--color-cta-fg);
  font-weight: 600;
}
.hero-action-btn.cta-btn:hover:not(:disabled) {
  border-color: var(--color-cta-hover);
  background: var(--color-cta-hover);
  color: var(--color-cta-fg);
}
.hero-kind-chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  color: var(--color-text-tertiary);
  font-size: 10.5px;
  white-space: nowrap;
}

.hero-placeholder {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--color-text-tertiary);
  font-size: 11.5px;
}
.hero-placeholder-glyph {
  font-family: var(--font-mono);
  color: var(--color-border-2);
  font-size: 18px;
}

@media (max-width: 1280px) {
  .hero-bar { gap: 14px; }
  .hero-stats { gap: 16px; }
  .hero-price-block { padding-right: 12px; }
}
@media (max-width: 1040px) {
  .hero-bar { gap: 10px; padding: 0 12px; }
  .hero-stats { gap: 10px; }
  .hero-price { font-size: 17px; }
  .hero-name { max-width: 104px; }
}
@media (max-width: 940px) {
  .h-stat-secondary { display: none; }
}
@media (max-width: 820px) {
  .hero-stats { gap: 8px; }
  .h-stat-optional { display: none; }
}

/* ── 嵌入右侧详情工作台：两行 Hero（身份/价格/操作 + 八项指标自适应网格） ── */
.hero-bar.hero-bar--embedded {
  height: auto;
  flex-shrink: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-areas:
    'identity price actions'
    'stats stats stats';
  align-items: center;
  gap: 4px 10px;
  padding: 6px 10px 7px 12px;
  border-bottom: 1px solid var(--color-border-1);
  overflow: visible;
}
.hero-bar--embedded .hero-identity {
  grid-area: identity;
}
.hero-bar--embedded .hero-name {
  max-width: 132px;
  font-size: 14.5px;
}
.hero-bar--embedded .hero-price-block {
  grid-area: price;
  justify-self: start;
  min-width: 0;
  padding-right: 0;
  border-right: none;
  gap: 1px;
}
.hero-bar--embedded .hero-price { font-size: 18px; }
.hero-bar--embedded .hero-ext-move { max-width: 160px; }
.hero-bar--embedded .hero-actions {
  grid-area: actions;
  justify-self: end;
  gap: 5px;
}
.hero-bar--embedded .hero-action-btn {
  height: 23px;
  padding: 0 8px;
  font-size: 10.5px;
}

.hero-bar--embedded .hero-stats {
  grid-area: stats;
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  align-items: start;
  column-gap: 0;
  row-gap: 0;
  overflow: visible;
  min-width: 0;
  padding-top: 4px;
  border-top: 1px solid var(--color-border-0);
}
.hero-bar--embedded .h-stat {
  min-width: 0;
  gap: 2px;
  padding: 1px 5px 0 6px;
  border-left: 1px solid var(--color-border-0);
}
.hero-bar--embedded .h-stat:first-child {
  padding-left: 0;
  border-left: none;
}
.hero-bar--embedded .h-stat-lbl {
  font-size: 9.5px;
}
.hero-bar--embedded .h-stat-val {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
}
/* 嵌入详情时所有指标都必须保留（外围窄窗口媒体查询不再隐藏次要项）。 */
.hero-bar--embedded .h-stat-secondary,
.hero-bar--embedded .h-stat-optional {
  display: flex;
}
.hero-bar--embedded .hero-waiting {
  grid-column: 1 / -1;
  padding-top: 2px;
}

@media (max-width: 1039px) {
  .hero-bar.hero-bar--embedded {
    gap: 4px 8px;
    padding: 5px 8px 6px 10px;
  }
  .hero-bar--embedded .hero-name {
    max-width: 110px;
    font-size: 14px;
  }
  .hero-bar--embedded .hero-price { font-size: 17px; }
  .hero-bar--embedded .hero-stats {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    row-gap: 4px;
  }
  .hero-bar--embedded .h-stat:nth-child(5) {
    padding-left: 0;
    border-left: none;
  }
  .hero-bar--embedded .h-stat:nth-child(n + 5) {
    padding-top: 3px;
    border-top: 1px solid var(--color-border-0);
  }
}
</style>
