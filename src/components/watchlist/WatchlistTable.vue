<script setup lang="ts">
import { computed, defineAsyncComponent, defineComponent, h, inject, onMounted, onUnmounted, ref } from 'vue';
import { NButton, NDataTable, NDropdown, useMessage } from 'naive-ui';
import type { DataTableColumns, DropdownOption } from 'naive-ui';
import { useWatchlistStore } from '@/stores/watchlist';
import { useQuoteStore } from '@/stores/quote';
import { useMarketStore } from '@/stores/market';
import { useSettingsStore } from '@/stores/settings';
import type { StockTarget, WatchItem } from '@/types';
import { isSameStockTarget } from '@/utils/stockTarget';
import { Inbox, Plus, Upload } from '@lucide/vue';
import {
  formatQuoteAmount,
  formatQuoteChange,
  formatQuotePrice,
  formatQuoteVolume,
  formatUsExtendedMove,
  formatCode,
  cnCategory,
  getQuotePrecision,
} from '@/utils/format';
import { columnLabel, type ColumnKey } from '@/utils/prefs';
import {
  clampDrawerWidth,
  computeDraggedWidth,
  defaultDrawerWidth,
  getDrawerBounds,
  loadSavedDrawerWidth,
  saveDrawerWidth,
} from '@/utils/splitPane';
import AddStockDialog from './AddStockDialog.vue';
import ImportWatchlistDialog from './ImportWatchlistDialog.vue';
import DeleteStockDialog from './DeleteStockDialog.vue';
import GroupTabs from './GroupTabs.vue';
import MarketTag from './MarketTag.vue';
import DetailLoading from '@/components/detail/DetailLoading.vue';
import { prefetchWhenIdle } from '@/utils/prefetch';
import { CLEAR_INDEX_DETAIL_KEY } from '@/utils/keys';

const loadStockDetail = () => import('@/components/detail/StockDetail.vue');

const StockDetail = defineAsyncComponent({
  loader: loadStockDetail,
  loadingComponent: defineComponent({
    render: () => h(DetailLoading, { variant: 'stock' }),
  }),
  delay: 120,
});

const watchlist = useWatchlistStore();
const quoteStore = useQuoteStore();
const market = useMarketStore();
const settings = useSettingsStore();
const message = useMessage();
const showAddDialog = ref(false);
const showImportDialog = ref(false);

const indexDetailCoord = inject<{
  clearIndexDetail: () => void;
  registerClearStockFn?: (fn: () => void) => void;
} | undefined>(CLEAR_INDEX_DETAIL_KEY);

const selectedRow = ref<StockTarget | null>(null);

// ── 左右分屏自由调宽（仅宽屏右侧抽屉态生效） ──
const workspaceRef = ref<HTMLElement | null>(null);
const workspaceWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1388);
const savedDrawerWidth = ref<number | null>(loadSavedDrawerWidth());
const isDraggingSplit = ref(false);
let splitDragStartX = 0;
let splitDragStartWidth = 0;
let workspaceObserver: ResizeObserver | null = null;

const drawerBounds = computed(() => getDrawerBounds(workspaceWidth.value));
const drawerWidth = computed(() =>
  savedDrawerWidth.value !== null
    ? clampDrawerWidth(savedDrawerWidth.value, workspaceWidth.value)
    : defaultDrawerWidth(workspaceWidth.value),
);

function setBodyDraggingCursor(active: boolean) {
  document.body.style.cursor = active ? 'col-resize' : '';
  document.body.style.userSelect = active ? 'none' : '';
}

function onSplitPointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  e.preventDefault();
  workspaceWidth.value = workspaceRef.value?.clientWidth || window.innerWidth;
  splitDragStartX = e.clientX;
  splitDragStartWidth = drawerWidth.value;
  isDraggingSplit.value = true;
  setBodyDraggingCursor(true);
  el.setPointerCapture(e.pointerId);
}

function onSplitPointerMove(e: PointerEvent) {
  if (!isDraggingSplit.value) return;
  savedDrawerWidth.value = computeDraggedWidth(
    splitDragStartWidth,
    splitDragStartX,
    e.clientX,
    workspaceWidth.value,
  );
}

function onSplitPointerUp(e: PointerEvent) {
  if (!isDraggingSplit.value) return;
  isDraggingSplit.value = false;
  setBodyDraggingCursor(false);
  const el = e.currentTarget as HTMLElement | null;
  if (el && el.hasPointerCapture(e.pointerId)) {
    el.releasePointerCapture(e.pointerId);
  }
  saveDrawerWidth(drawerWidth.value);
}

function resetDrawerWidth() {
  savedDrawerWidth.value = null;
  saveDrawerWidth(null);
}

function onSplitKeydown(e: KeyboardEvent) {
  const step = e.shiftKey ? 48 : 24;
  let next: number | null = null;
  if (e.key === 'ArrowLeft') next = drawerWidth.value + step;
  else if (e.key === 'ArrowRight') next = drawerWidth.value - step;
  else if (e.key === 'Home') next = drawerBounds.value.min;
  else if (e.key === 'End') next = drawerBounds.value.max;
  if (next === null) return;
  e.preventDefault();
  const clamped = clampDrawerWidth(next, workspaceWidth.value);
  savedDrawerWidth.value = clamped;
  saveDrawerWidth(clamped);
}

function selectStock(row: StockTarget) {
  indexDetailCoord?.clearIndexDetail();
  // 仅在窄窗口（底部弹窗分栏）下收起市场概览；宽屏右侧抽屉不争纵向高度
  if (typeof window !== 'undefined' && window.innerWidth < 1040) {
    market.setExpanded(false);
  }
  selectedRow.value = row;
}

/** 详情打开期间支持 ↑ / ↓ 方向键快速切换上下自选股 */
function handleArrowNav(e: KeyboardEvent) {
  if (!selectedRow.value) return;
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  if (showAddDialog.value || showImportDialog.value || pendingDelete.value || showCtxMenu.value) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable) return;

  const list = watchlist.visibleItems;
  if (list.length <= 1) return;
  const idx = list.findIndex((i) => isSameStockTarget(i, selectedRow.value));
  if (idx === -1) return;

  const delta = e.key === 'ArrowDown' ? 1 : -1;
  const nextIdx = (idx + delta + list.length) % list.length;
  e.preventDefault();
  selectedRow.value = list[nextIdx];
}

onMounted(() => {
  indexDetailCoord?.registerClearStockFn?.(() => {
    selectedRow.value = null;
  });
  window.addEventListener('keydown', handleArrowNav);
  if (typeof ResizeObserver !== 'undefined' && workspaceRef.value) {
    workspaceWidth.value = workspaceRef.value.clientWidth || window.innerWidth;
    workspaceObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) workspaceWidth.value = Math.round(w);
    });
    workspaceObserver.observe(workspaceRef.value);
  }
  prefetchWhenIdle(loadStockDetail);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleArrowNav);
  workspaceObserver?.disconnect();
  workspaceObserver = null;
  if (isDraggingSplit.value) {
    isDraggingSplit.value = false;
    setBodyDraggingCursor(false);
  }
});

// ── 列定义 ──
// 金融数据列统一右对齐 + tabular-nums，保证小数点纵向成列对齐。

const COLUMN_WIDTHS: Record<ColumnKey, number> = {
  code: 74,
  name: 176,
  price: 92,
  change_pct: 98,
  change: 82,
  volume: 88,
  turnover: 90,
  turnover_rate: 76,
};

function coloredPct(row: WatchItem, text: string, changePct?: number) {
  const q = quoteStore.getQuote(row.code, row.market);
  if (!q) return h('span', { class: 'num-na tabular-nums' }, '--');
  const direction = changePct ?? q.change_pct;
  return h('span', { class: `pct-col tabular-nums ${direction >= 0 ? 'up' : 'down'}` }, text);
}

/** 涨跌幅采用低饱和语义药丸徽章，美股扩展时段副标收在其下方 */
function quoteChangeCell(row: WatchItem, text: string, changePct?: number) {
  const quote = quoteStore.getQuote(row.code, row.market);
  const move = quote && formatUsExtendedMove(
    quote.market_phase,
    quote.market,
    quote.pre_market_change_pct,
    quote.post_market_change_pct,
    quote.overnight_change_pct,
  );
  const direction = changePct ?? quote?.change_pct ?? 0;
  return h('span', { class: 'quote-change-cell' }, [
    quote
      ? h('span', { class: `pct-pill tabular-nums ${direction >= 0 ? 'up' : 'down'}` }, text)
      : h('span', { class: 'num-na tabular-nums' }, '--'),
    move
      ? h('span', {
        class: ['quote-session-label', `phase-${move.phase}`],
        title: move.text,
      }, move.text)
      : null,
  ]);
}

function displayChangePct(row: WatchItem) {
  const quote = quoteStore.getQuote(row.code, row.market);
  return quote?.regular_change_pct ?? quote?.change_pct ?? 0;
}

type NumericColumnKey = 'price' | 'change_pct' | 'change' | 'volume' | 'turnover' | 'turnover_rate';

function sorterOf(key: NumericColumnKey) {
  if (key === 'change_pct') {
    return (a: WatchItem, b: WatchItem) => displayChangePct(a) - displayChangePct(b);
  }
  return (a: WatchItem, b: WatchItem) => {
    const qa = quoteStore.getQuote(a.code, a.market);
    const qb = quoteStore.getQuote(b.code, b.market);
    return (qa?.[key] ?? 0) - (qb?.[key] ?? 0);
  };
}

function buildColumn(key: ColumnKey): DataTableColumns<WatchItem>[number] {
  const width = COLUMN_WIDTHS[key];
  const title = columnLabel(key);

  switch (key) {
    case 'code':
      return {
        title, key, width,
        render: (row) => h('span', { class: 'code-text tabular-nums' }, formatCode(row.code)),
      };
    case 'name':
      return {
        title, key, width,
        render: (row) => h('div', { class: 'name-cell' }, [
          h(MarketTag, { code: row.code, market: row.market, category: cnCategory(row.code) }),
          h('span', { class: 'name-text' }, row.name),
        ]),
      };
    case 'price':
      return {
        title, key, width, align: 'right', sorter: sorterOf('price'),
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q) return h('span', { class: 'num-na tabular-nums' }, '--');
          return coloredPct(row, formatQuotePrice(q.price, row.market, '--', getQuotePrecision(row.code, q.price)));
        },
      };
    case 'change_pct':
      return {
        title, key, width, align: 'right', sorter: sorterOf('change_pct'),
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          const changePct = q?.regular_change_pct ?? q?.change_pct;
          return quoteChangeCell(
            row,
            changePct == null ? '--' : `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%`,
            changePct,
          );
        },
      };
    case 'change':
      return {
        title, key, width, align: 'right', sorter: sorterOf('change'),
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q) return h('span', { class: 'num-na tabular-nums' }, '--');
          return coloredPct(row, formatQuoteChange(q.change, row.market, '--', getQuotePrecision(row.code, q.change)));
        },
      };
    case 'volume':
      return {
        title, key, width, align: 'right', sorter: sorterOf('volume'),
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q || q.volume == null) return h('span', { class: 'num-na tabular-nums' }, '--');
          return h('span', { class: 'num-muted tabular-nums' }, formatQuoteVolume(q.volume, row.market));
        },
      };
    case 'turnover':
      return {
        title, key, width, align: 'right', sorter: sorterOf('turnover'),
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q || q.turnover == null) return h('span', { class: 'num-na tabular-nums' }, '--');
          return h('span', { class: 'num-muted tabular-nums' }, formatQuoteAmount(q.turnover, row.market, '0'));
        },
      };
    case 'turnover_rate':
      return {
        title, key, width, align: 'right', sorter: sorterOf('turnover_rate'),
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q || q.turnover_rate == null) return h('span', { class: 'num-na tabular-nums' }, '--');
          return h('span', { class: 'num-muted tabular-nums' }, `${q.turnover_rate.toFixed(2)}%`);
        },
      };
  }
}

const columns = computed<DataTableColumns<WatchItem>>(() => {
  const def = settings.watchlistDefaultSort;
  return settings.watchlistColumns.map((key) => {
    const col = buildColumn(key);
    if (def && def.key === key) {
      return { ...col, defaultSortOrder: def.order };
    }
    return col;
  });
});

/** 侧抽屉展开导致左列偏窄时保证各数值列不挤压变形，平滑允许横向滚动 */
const tableScrollX = computed(() =>
  settings.watchlistColumns.reduce((sum, key) => sum + COLUMN_WIDTHS[key], 0),
);

// ── 右键菜单 ──

const ctxX = ref(0);
const ctxY = ref(0);
const ctxItem = ref<WatchItem | null>(null);
const showCtxMenu = ref(false);

function handleContextMenu(e: MouseEvent, row: WatchItem) {
  e.preventDefault();
  const menuW = 176;
  const menuH = 230;
  ctxX.value = Math.min(e.clientX, window.innerWidth - menuW);
  ctxY.value = Math.min(e.clientY, window.innerHeight - menuH);
  ctxItem.value = row;
  showCtxMenu.value = true;
}

const ctxIndex = computed(() =>
  ctxItem.value ? watchlist.visibleItems.findIndex((i) => i.id === ctxItem.value!.id) : -1,
);

const isOnlyGroup = computed(() => {
  if (!ctxItem.value) return false;
  return watchlist.groupsOf(ctxItem.value.id).length <= 1;
});

const iconTop = () => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 2, style: 'vertical-align:middle;margin-right:6px' }, [
  h('path', { d: 'M8 2V14' }),
  h('polyline', { points: '4 6 8 2 12 6' }),
  h('line', { x1: 2, y1: 14, x2: 14, y2: 14 }),
]);
const iconUp = () => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 2, style: 'vertical-align:middle;margin-right:6px' }, [
  h('polyline', { points: '4 9 8 5 12 9' }),
]);
const iconDown = () => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 2, style: 'vertical-align:middle;margin-right:6px' }, [
  h('polyline', { points: '4 5 8 9 12 5' }),
]);
const iconFolder = () => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, style: 'vertical-align:middle;margin-right:6px' }, [
  h('rect', { x: 2, y: 3.5, width: 9, height: 9, rx: 1.5 }),
  h('path', { d: 'M13.5 5.5v6a2 2 0 0 1-2 2h-6' }),
]);
const iconRemove = () => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, style: 'vertical-align:middle;margin-right:6px' }, [
  h('path', { d: 'M3 8h10' }),
  h('path', { d: 'M8 3l5 5-5 5' }),
]);
const iconDelete = () => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: '#f85149', strokeWidth: 1.5, style: 'vertical-align:middle;margin-right:6px' }, [
  h('path', { d: 'M3 4h10' }),
  h('path', { d: 'M5 4V3a1 1 0 011-1h4a1 1 0 011 1v1' }),
  h('path', { d: 'M6 7v4' }),
  h('path', { d: 'M10 7v4' }),
  h('path', { d: 'M4 4l1 9h6l1-9' }),
]);
const checkMark = () => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 2, style: 'vertical-align:middle;margin-right:6px' }, [
  h('polyline', { points: '3 8.5 6.5 12 13 4' }),
]);

const groupOptions = computed<DropdownOption[]>(() => {
  const item = ctxItem.value;
  if (!item) return [];
  const memberOf = new Set(watchlist.groupsOf(item.id).map((g) => g.id));
  return watchlist.groups.map((g) => ({
    key: `grp:${g.id}`,
    label: g.name,
    icon: memberOf.has(g.id) ? checkMark : undefined,
  }));
});

const ctxOptions = computed<DropdownOption[]>(() => [
  { label: '置顶', key: 'top', icon: iconTop, disabled: ctxIndex.value <= 0 },
  { label: '上移', key: 'up', icon: iconUp, disabled: ctxIndex.value <= 0 },
  { label: '下移', key: 'down', icon: iconDown, disabled: ctxIndex.value >= watchlist.visibleItems.length - 1 },
  { type: 'divider', key: 'd1' },
  { label: '添加到分组', key: 'groups', icon: iconFolder, children: groupOptions.value },
  { type: 'divider', key: 'd2' },
  ...(isOnlyGroup.value
    ? []
    : [{ label: '从本组移除', key: 'remove', icon: iconRemove }]),
  { label: '删除自选', key: 'delete', icon: iconDelete },
]);

function toggleMembership(groupId: number, checked: boolean) {
  const item = ctxItem.value;
  if (!item) return;
  const current = watchlist.groupsOf(item.id).map((g) => g.id);
  const next = checked
    ? [...current, groupId]
    : current.filter((id) => id !== groupId);
  if (next.length === 0) {
    message.warning('至少要属于一个分组。如果确实不需要了，请用「删除自选」。');
    return;
  }
  void watchlist.setWatchGroups(item.id, next);
}

const pendingDelete = ref<WatchItem | null>(null);

const pendingGroups = computed(() =>
  pendingDelete.value ? watchlist.groupsOf(pendingDelete.value.id) : [],
);

async function confirmDelete() {
  const item = pendingDelete.value;
  pendingDelete.value = null;
  if (item) {
    if (isSameStockTarget(selectedRow.value, item)) selectedRow.value = null;
    await watchlist.removeStock(item.code, item.market);
  }
}

async function handleCtxSelect(key: string) {
  const item = ctxItem.value;
  showCtxMenu.value = false;
  if (!item) return;

  if (key.startsWith('grp:')) {
    const gid = Number(key.slice(4));
    const wasMember = watchlist.groupsOf(item.id).some((g) => g.id === gid);
    toggleMembership(gid, !wasMember);
    return;
  }

  switch (key) {
    case 'top': await watchlist.moveTop(item.id); break;
    case 'up': await watchlist.moveUp(item.id); break;
    case 'down': await watchlist.moveDown(item.id); break;
    case 'remove':
      if (isSameStockTarget(selectedRow.value, item)) selectedRow.value = null;
      await watchlist.removeFromActiveGroup(item.id);
      break;
    case 'delete':
      pendingDelete.value = item;
      break;
  }
}

const emptyGroupName = computed(() => watchlist.groupName(watchlist.activeGroupId));

defineExpose({
  clearSelection: () => { selectedRow.value = null; },
  selectStock,
});
</script>

<template>
  <div
    ref="workspaceRef"
    class="watchlist-workspace"
    :style="{ '--detail-drawer-width': `${drawerWidth}px` }"
  >
    <div class="watchlist-container">
      <div class="watchlist-header">
        <GroupTabs />
        <div class="header-actions">
          <button
            class="import-btn"
            @click="showImportDialog = true"
            aria-label="导入自选"
          >
            <Upload :size="13" aria-hidden="true" />
            导入自选
          </button>
          <button class="add-btn" @click="showAddDialog = true" aria-label="添加自选股票">
            <Plus :size="13" aria-hidden="true" />
            添加自选
          </button>
        </div>
      </div>

      <div v-if="watchlist.error" class="error-state" role="alert">
        <p class="error-text">{{ watchlist.error }}</p>
        <NButton size="tiny" @click="watchlist.fetchWatchlist()">重试</NButton>
      </div>
      <div v-else-if="watchlist.visibleItems.length === 0" class="empty-state">
        <Inbox class="empty-icon" :size="32" aria-hidden="true" />
        <template v-if="watchlist.items.length === 0">
          <p class="empty-text">暂无自选股票</p>
          <p class="empty-hint">点击「添加自选」或按 Ctrl+K 搜索并添加股票</p>
        </template>
        <template v-else>
          <p class="empty-text">「{{ emptyGroupName }}」分组下暂无自选</p>
          <p class="empty-hint">切换到其它分组，或点上方「添加自选」加入本组</p>
        </template>
      </div>

      <NDataTable
        v-else
        :columns="columns"
        :data="watchlist.visibleItems"
        :bordered="false"
        :single-line="true"
        :scroll-x="tableScrollX"
        size="small"
        :row-class-name="(row: WatchItem) => (isSameStockTarget(selectedRow, row) ? 'watchlist-row-selected' : '')"
        :row-props="(row: WatchItem) => ({
          style: 'height: 38px; cursor: pointer;',
          onContextmenu: (e: MouseEvent) => handleContextMenu(e, row),
          onClick: () => {
            if (isSameStockTarget(selectedRow, row)) {
              selectedRow = null;
            } else {
              selectStock(row);
            }
          }
        })"
        flex-height
        class="watchlist-table"
      />
    </div>

    <div
      v-if="selectedRow"
      class="split-handle"
      :class="{ dragging: isDraggingSplit }"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整自选列表与个股详情宽度"
      :aria-valuemin="drawerBounds.min"
      :aria-valuemax="drawerBounds.max"
      :aria-valuenow="drawerWidth"
      tabindex="0"
      title="拖动调整宽度，双击恢复默认"
      @pointerdown="onSplitPointerDown"
      @pointermove="onSplitPointerMove"
      @pointerup="onSplitPointerUp"
      @pointercancel="onSplitPointerUp"
      @dblclick="resetDrawerWidth"
      @keydown="onSplitKeydown"
    >
      <span class="split-line" aria-hidden="true"></span>
    </div>

    <StockDetail
      v-if="selectedRow"
      :item="selectedRow"
      @close="selectedRow = null"
    />

    <AddStockDialog v-model:show="showAddDialog" @preview-stock="selectStock" />
    <ImportWatchlistDialog v-model:show="showImportDialog" />
    <DeleteStockDialog
      :stock-name="pendingDelete?.name ?? null"
      :groups="pendingGroups"
      @close="pendingDelete = null"
      @confirm="confirmDelete"
    />

    <NDropdown
      :show="showCtxMenu"
      :x="ctxX"
      :y="ctxY"
      :options="ctxOptions"
      placement="bottom-start"
      trigger="manual"
      @select="handleCtxSelect"
      @clickoutside="showCtxMenu = false"
    />
  </div>
</template>

<style scoped>
/* 宽屏左右工作区：左侧自选表 + 右侧滑出详情抽屉 */
.watchlist-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: row;
  overflow: hidden;
}

.watchlist-container {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0 var(--space-4);
}

/* 左右分屏拖拽手柄（VS Code 式 6px 隐形热区 + 居中 1px 线，悬停/拖拽亮起强调色） */
.split-handle {
  position: relative;
  flex: 0 0 7px;
  margin: 0 -3px;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
  outline: none;
}
.split-line {
  width: 1px;
  height: 100%;
  background: var(--color-border-0);
  transition: width var(--transition-fast), background var(--transition-fast);
}
.split-handle:hover .split-line,
.split-handle:focus-visible .split-line,
.split-handle.dragging .split-line {
  width: 2px;
  background: var(--color-accent);
}

@media (max-width: 1039px) {
  .watchlist-workspace {
    flex-direction: column;
  }
  .split-handle {
    display: none;
  }
}

.watchlist-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  flex-shrink: 0;
  border-bottom: 1px solid var(--color-border-0);
}
.header-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: 2px;
  flex-shrink: 0;
}
.import-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 10px;
  height: 28px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
  font-family: var(--font-sans);
  font-weight: var(--font-weight-medium);
  cursor: pointer;
  transition: border-color var(--transition-fast), color var(--transition-fast),
    background var(--transition-fast);
}
.import-btn:hover {
  border-color: var(--color-accent);
  color: var(--color-accent);
  background: var(--color-accent-dim);
}
.import-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.add-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 12px;
  height: 28px;
  border: none;
  border-radius: var(--radius-sm);
  background: var(--color-accent);
  color: #fff;
  font-size: var(--text-xs);
  font-family: var(--font-sans);
  font-weight: var(--font-weight-medium);
  cursor: pointer;
  flex-shrink: 0;
  transition: filter var(--transition-fast);
}
.add-btn:hover { filter: brightness(1.15); }
.add-btn:active { filter: brightness(0.9); }

.empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  color: var(--color-text-tertiary);
}
.empty-icon { color: var(--color-text-tertiary); opacity: 0.4; }
.empty-text { font-size: var(--text-md); font-weight: var(--font-weight-medium); color: var(--color-text-secondary); }
.empty-hint { font-size: var(--text-xs); }
.error-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
}
.error-text {
  font-size: var(--text-sm);
  color: var(--color-warning);
  text-align: center;
  max-width: 300px;
}

:deep(.watchlist-table) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  margin-top: var(--space-1);
}

/* 选中行：清晰强调色底 + 左侧 3px 竖条锚点 */
:deep(.watchlist-row-selected td) {
  background: var(--color-accent-dim) !important;
}
:deep(.watchlist-row-selected td:first-child) {
  box-shadow: inset 3px 0 0 var(--color-accent);
}

/* 金融数值列统一等宽与语义配色 */
:deep(.pct-col) {
  font-family: var(--font-mono);
  font-weight: var(--font-weight-semibold);
}
:deep(.pct-col.up) { color: var(--color-up); }
:deep(.pct-col.down) { color: var(--color-down); }

:deep(.pct-pill) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 68px;
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  line-height: 1.2;
}
:deep(.pct-pill.up) {
  background: var(--color-up-bg);
  color: var(--color-up);
}
:deep(.pct-pill.down) {
  background: var(--color-down-bg);
  color: var(--color-down);
}

:deep(.num-muted) {
  font-family: var(--font-mono);
  color: var(--color-text-secondary);
}
:deep(.num-na) {
  font-family: var(--font-mono);
  color: var(--color-text-tertiary);
}

:deep(.quote-change-cell) {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  gap: 2px;
  line-height: 1;
}
:deep(.quote-session-label) {
  font-size: 9px;
  font-family: var(--font-mono);
  color: var(--color-text-tertiary);
  white-space: nowrap;
  line-height: 10px;
}
:deep(.quote-session-label.phase-pre),
:deep(.quote-session-label.phase-post),
:deep(.quote-session-label.phase-overnight) { color: var(--color-accent); }

:deep(.code-text) {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
  white-space: nowrap;
}
:deep(.name-cell) {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
:deep(.name-text) {
  font-weight: var(--font-weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
