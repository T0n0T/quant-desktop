<script setup lang="ts">
import { computed, defineAsyncComponent, defineComponent, h, onMounted, onUnmounted, ref, watch } from 'vue';
import { NButton, NDataTable, NDropdown, useMessage } from 'naive-ui';
import type { DataTableColumns, DataTableSortState, DropdownOption } from 'naive-ui';
import { useWatchlistStore } from '@/stores/watchlist';
import { useQuoteStore } from '@/stores/quote';
import { useMarketStore } from '@/stores/market';
import { useSettingsStore } from '@/stores/settings';
import { useWorkspaceStore } from '@/stores/workspace';
import type { StockTarget, WatchItem } from '@/types';
import { isSameStockTarget } from '@/utils/stockTarget';
import { ArrowUpDown, ChartLine, GripVertical, Inbox, Plus, Star, Upload } from '@lucide/vue';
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
  compareWatchItemsRaw,
  defaultWatchSortOrder,
  sortWatchItems,
  type WatchSortState,
} from '@/utils/watchlistSort';
import {
  clampDrawerWidth,
  computeDraggedWidth,
  defaultDrawerWidth,
  getDrawerBounds,
  loadSavedDrawerWidth,
  saveDrawerWidth,
} from '@/utils/splitPane';
import AddStockDialog from './AddStockDialog.vue';
import BatchGroupsDialog from './BatchGroupsDialog.vue';
import ImportWatchlistDialog from './ImportWatchlistDialog.vue';
import DeleteStockDialog from './DeleteStockDialog.vue';
import ConfirmDialog from '@/components/common/ConfirmDialog.vue';
import GroupTabs from './GroupTabs.vue';
import MarketTag from './MarketTag.vue';
import TickerSparkline from '@/components/ticker/TickerSparkline.vue';
import DetailLoading from '@/components/detail/DetailLoading.vue';
import { prefetchWhenIdle } from '@/utils/prefetch';
import { moveItem } from '@/utils/dragSort';
import {
  LONG_PRESS_MS,
  exceedsPressTolerance,
  resolveVerticalDrop,
  verticalAutoScrollDelta,
} from '@/utils/longPressDrag';

const loadStockDetail = () => import('@/components/detail/StockDetail.vue');

const StockDetail = defineAsyncComponent({
  loader: loadStockDetail,
  loadingComponent: defineComponent({
    render: () => h(DetailLoading, { variant: 'stock' }),
  }),
  delay: 120,
});

/**
 * 指数详情同样懒加载（与 StockDetail 两个入口同时 async，klinecharts 才只留在
 * 异步 chunk 中）。它接管右侧工作台并隐藏盘口条。
 */
const loadIndexDetail = () => import('@/components/detail/IndexDetail.vue');

const IndexDetail = defineAsyncComponent({
  loader: loadIndexDetail,
  loadingComponent: defineComponent({
    render: () => h(DetailLoading, { variant: 'index' }),
  }),
  delay: 120,
});

const watchlist = useWatchlistStore();
const quoteStore = useQuoteStore();
const market = useMarketStore();
const settings = useSettingsStore();
const workspace = useWorkspaceStore();
const message = useMessage();
const showAddDialog = ref(false);
const showImportDialog = ref(false);

/** 当前选中股票统一在 workspace store（HeroBar/标题/表格共用）：null = 无个股选中 */
const selectedRow = computed(() => workspace.selectedStock);

// ── 排序（受控） ──
// 首次值来自设置页的「默认排序字段」；表头点击和顶部排序按钮都改这份本地状态。
const sortMenuOpen = ref(false);
const initialSort = settings.watchlistDefaultSort;
const sortState = ref<WatchSortState | null>(
  initialSort && settings.watchlistColumns.includes(initialSort.key)
    ? { ...initialSort }
    : null,
);
watch(
  () => settings.watchlistDefaultSort,
  (next) => {
    // 与旧行为一致：默认排序字段被隐藏后，不在表里按看不见的列悄悄排序。
    sortState.value = next && settings.watchlistColumns.includes(next.key)
      ? { ...next }
      : null;
  },
);
const quoteLookup = (code: string, market: string) => quoteStore.getQuote(code, market);
const displayedItems = computed(() =>
  sortWatchItems(watchlist.visibleItems, sortState.value, quoteLookup),
);

const sortButtonText = computed(() => {
  const sort = sortState.value;
  if (!sort) return '排序';
  return `${columnLabel(sort.key)} ${sort.order === 'descend' ? '↓' : '↑'}`;
});

const sortMenuOptions = computed<DropdownOption[]>(() => {
  const active = sortState.value;
  return [
    { key: 'sort:none', label: `${active ? '' : '✓ '}自选顺序` },
    { type: 'divider', key: 'sort:d1' },
    ...settings.watchlistColumns.map((key) => {
      const isActive = active?.key === key;
      const arrow = isActive ? (active!.order === 'descend' ? ' ↓' : ' ↑') : '';
      return {
        key: `sort:${key}`,
        label: `${isActive ? '✓ ' : ''}${columnLabel(key)}${arrow}`,
      };
    }),
  ];
});

function handleSortSelect(key: string) {
  sortMenuOpen.value = false;
  if (key === 'sort:none') {
    sortState.value = null;
    return;
  }
  const columnKey = key.slice(5) as ColumnKey;
  if (!settings.watchlistColumns.includes(columnKey)) return;
  const current = sortState.value;
  sortState.value = current?.key === columnKey
    ? {
        key: columnKey,
        order: current.order === 'descend' ? 'ascend' : 'descend',
      }
    : { key: columnKey, order: defaultWatchSortOrder(columnKey) };
}

function handleSorterChange(sorter: DataTableSortState | DataTableSortState[] | null) {
  const state = Array.isArray(sorter) ? sorter[0] : sorter;
  if (!state || !state.order || typeof state.columnKey !== 'string') {
    sortState.value = null;
    return;
  }
  const columnKey = state.columnKey as ColumnKey;
  if (!settings.watchlistColumns.includes(columnKey)) {
    sortState.value = null;
    return;
  }
  sortState.value = {
    key: columnKey,
    order: state.order === 'ascend' ? 'ascend' : 'descend',
  };
}

// ── 多选 ──
const checkedRowKeys = ref<number[]>([]);
const selectionAnchorId = ref<number | null>(null);
const selectedIdSet = computed(() => new Set(checkedRowKeys.value));
const selectedItems = computed(() =>
  watchlist.visibleItems.filter((item) => selectedIdSet.value.has(item.id)),
);
const selectedIds = computed(() => selectedItems.value.map((item) => item.id));
const selectedCount = computed(() => selectedIds.value.length);
const selectedAllTickerEnabled = computed(() =>
  selectedItems.value.length > 0 && selectedItems.value.every((item) => item.ticker_enabled),
);
const selectedAnyTickerEnabled = computed(() =>
  selectedItems.value.some((item) => item.ticker_enabled),
);

function clearCheckedSelection() {
  checkedRowKeys.value = [];
  selectionAnchorId.value = null;
}

function onCheckedRowKeysChange(
  keys: Array<string | number>,
  _rows?: unknown[],
  meta?: { row?: unknown; action?: string },
) {
  checkedRowKeys.value = keys
    .map((key) => Number(key))
    .filter((id) => Number.isFinite(id));
  const row = meta?.row as WatchItem | undefined;
  selectionAnchorId.value = row?.id ?? null;
}

function toggleRowChecked(id: number) {
  const next = new Set(checkedRowKeys.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  checkedRowKeys.value = Array.from(next);
  selectionAnchorId.value = id;
}

function selectRowRange(id: number) {
  const anchor = selectionAnchorId.value;
  const ids = displayedItems.value.map((item) => item.id);
  const from = anchor === null ? -1 : ids.indexOf(anchor);
  const to = ids.indexOf(id);
  if (from === -1 || to === -1) {
    toggleRowChecked(id);
    return;
  }
  const [start, end] = from <= to ? [from, to] : [to, from];
  checkedRowKeys.value = Array.from(
    new Set([...checkedRowKeys.value, ...ids.slice(start, end + 1)]),
  );
}

function isSelectionClickTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest('.n-data-table-td--selection, .n-checkbox, input, label');
}

function handleRowClick(e: MouseEvent, row: WatchItem) {
  if (consumeSuppressedRowClick()) {
    e.preventDefault();
    return;
  }
  if (rowPress || rowDrag.value || rowReorderPending.value) {
    e.preventDefault();
    return;
  }
  if (isSelectionClickTarget(e.target)) return;
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    toggleRowChecked(row.id);
    return;
  }
  if (e.shiftKey) {
    e.preventDefault();
    selectRowRange(row.id);
    return;
  }
  if (isSameStockTarget(selectedRow.value, row)) {
    workspace.clearStock();
  } else {
    selectStock(row);
  }
}

function rowClassName(row: WatchItem): string {
  const classes: string[] = [];
  if (isSameStockTarget(selectedRow.value, row)) classes.push('watchlist-row-selected');
  if (selectedIdSet.value.has(row.id)) classes.push('watchlist-row-checked');
  if (rowDrag.value) {
    const idx = displayedItems.value.findIndex((item) => item.id === row.id);
    if (idx === rowDrag.value.fromIndex) classes.push('watchlist-row-dragging');
  }
  return classes.join(' ');
}

// ── 长按拖动：同组内手工排序（只在「自选顺序」下生效） ──
interface RowPress {
  pointerId: number;
  startX: number;
  startY: number;
  fromIndex: number;
  rowId: number;
  rowEl: HTMLElement;
  blocked: boolean;
}

interface RowDragState {
  pointerId: number;
  fromIndex: number;
  row: WatchItem;
  rowEl: HTMLElement;
  pointerX: number;
  pointerY: number;
  ghostLeft: number;
  ghostWidth: number;
  grabOffsetY: number;
  targetIndex: number | null;
  scrollEl: HTMLElement | null;
  indicatorTop: number | null;
  indicatorLeft: number;
  indicatorWidth: number;
}

const rowDrag = ref<RowDragState | null>(null);
const rowReorderPending = ref(false);
let rowPress: RowPress | null = null;
let rowPressTimer: number | null = null;
let rowAutoScrollRaf: number | null = null;
let suppressRowClick = false;
let suppressRowClickTimer: number | null = null;
let suppressedRowClickPointerId: number | null = null;
let lastBlockedDragHintAt = 0;

function armSuppressRowClick(ms = 160) {
  suppressRowClick = true;
  suppressedRowClickPointerId = null;
  if (suppressRowClickTimer !== null) window.clearTimeout(suppressRowClickTimer);
  suppressRowClickTimer = window.setTimeout(() => {
    suppressRowClick = false;
    suppressRowClickTimer = null;
  }, ms);
}

function consumeSuppressedRowClick(): boolean {
  if (!suppressRowClick) return false;
  suppressRowClick = false;
  suppressedRowClickPointerId = null;
  if (suppressRowClickTimer !== null) {
    window.clearTimeout(suppressRowClickTimer);
    suppressRowClickTimer = null;
  }
  return true;
}

function clearSuppressRowClick() {
  suppressRowClick = false;
  suppressedRowClickPointerId = null;
  if (suppressRowClickTimer !== null) {
    window.clearTimeout(suppressRowClickTimer);
    suppressRowClickTimer = null;
  }
}

/** 取消拖动（Esc）但指针还按着：等它的 pointerup 后再放行点击，避免取消后误选一行。 */
function holdSuppressRowClick(pointerId: number) {
  suppressRowClick = true;
  suppressedRowClickPointerId = pointerId;
  if (suppressRowClickTimer !== null) {
    window.clearTimeout(suppressRowClickTimer);
    suppressRowClickTimer = null;
  }
}

function setRowDragCursor(active: boolean) {
  document.body.style.cursor = active ? 'grabbing' : '';
  document.body.style.userSelect = active ? 'none' : '';
}

function releaseRowCapture(el: HTMLElement | null, pointerId: number) {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch {
    // 指针已释放或元素已卸载时忽略
  }
}

function clearRowPressTimer() {
  if (rowPressTimer !== null) {
    window.clearTimeout(rowPressTimer);
    rowPressTimer = null;
  }
}

function clearRowPress(releaseCapture = false) {
  clearRowPressTimer();
  const press = rowPress;
  rowPress = null;
  if (releaseCapture && press) releaseRowCapture(press.rowEl, press.pointerId);
}

function getDisplayedRowEls(): HTMLElement[] {
  const root = workspaceEl.value?.querySelector('.watchlist-table');
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>('.n-data-table-tr'))
    .filter((tr) => !!tr.querySelector('td'));
}

function findScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function updateRowDragPosition(clientX: number, clientY: number) {
  const drag = rowDrag.value;
  if (!drag) return;
  drag.pointerX = clientX;
  drag.pointerY = clientY;
  const rowEls = getDisplayedRowEls();
  const rects = rowEls.map((tr) => {
    const r = tr.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  });
  const placement = resolveVerticalDrop(drag.fromIndex, rects, clientY);
  drag.targetIndex = placement?.target ?? null;
  if (placement && placement.target !== drag.fromIndex) {
    const target = rects[placement.over];
    drag.indicatorTop = placement.after ? target.bottom : target.top;
    drag.indicatorLeft = target.left;
    drag.indicatorWidth = target.right - target.left;
  } else {
    drag.indicatorTop = null;
  }
}

function stopRowAutoScroll() {
  if (rowAutoScrollRaf !== null) {
    window.cancelAnimationFrame(rowAutoScrollRaf);
    rowAutoScrollRaf = null;
  }
}

function startRowAutoScroll() {
  stopRowAutoScroll();
  const tick = () => {
    const drag = rowDrag.value;
    if (!drag) {
      rowAutoScrollRaf = null;
      return;
    }
    const scroller = drag.scrollEl;
    if (scroller) {
      const bounds = scroller.getBoundingClientRect();
      const delta = verticalAutoScrollDelta(drag.pointerY, {
        top: bounds.top,
        bottom: bounds.bottom,
      });
      if (delta !== 0) {
        const before = scroller.scrollTop;
        const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.scrollTop = Math.max(0, Math.min(max, before + delta));
        if (scroller.scrollTop !== before) updateRowDragPosition(drag.pointerX, drag.pointerY);
      }
    }
    rowAutoScrollRaf = window.requestAnimationFrame(tick);
  };
  rowAutoScrollRaf = window.requestAnimationFrame(tick);
}

function showBlockedDragHint() {
  const now = Date.now();
  if (now - lastBlockedDragHintAt < 1500) return;
  lastBlockedDragHintAt = now;
  message.info('当前按字段排序，切回「自选顺序」后可长按拖动排序');
}

function activateRowDrag(press: RowPress) {
  if (rowPress !== press) return;
  rowPressTimer = null;
  if (sortState.value !== null) {
    // 自动排序时显示顺序来自行情字段，不是组内 sort_order；不静默清排序。
    press.blocked = true;
    suppressRowClick = true;
    showBlockedDragHint();
    return;
  }
  if (rowReorderPending.value || rowDrag.value) {
    clearRowPress(true);
    return;
  }
  const idx = displayedItems.value.findIndex((item) => item.id === press.rowId);
  const row = idx >= 0 ? displayedItems.value[idx] : null;
  if (!row || idx !== press.fromIndex) {
    clearRowPress(true);
    return;
  }
  const rect = press.rowEl.getBoundingClientRect();
  rowPress = null;
  suppressRowClick = true;
  rowDrag.value = {
    pointerId: press.pointerId,
    fromIndex: idx,
    row,
    rowEl: press.rowEl,
    pointerX: press.startX,
    pointerY: press.startY,
    ghostLeft: rect.left,
    ghostWidth: rect.width,
    grabOffsetY: Math.min(rect.height, Math.max(0, press.startY - rect.top)),
    targetIndex: idx,
    scrollEl: findScrollableAncestor(press.rowEl),
    indicatorTop: null,
    indicatorLeft: rect.left,
    indicatorWidth: rect.width,
  };
  updateRowDragPosition(press.startX, press.startY);
  setRowDragCursor(true);
  startRowAutoScroll();
}

function handleRowPointerDown(e: PointerEvent, row: WatchItem) {
  if (e.button !== 0) return;
  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (rowPress || rowDrag.value || rowReorderPending.value) return;
  if (isSelectionClickTarget(e.target)) return;
  if ((e.target as HTMLElement | null)?.closest('button, a, input, label, .n-checkbox, .ticker-star-btn')) {
    return;
  }
  if (displayedItems.value.length <= 1) return;
  const idx = displayedItems.value.findIndex((item) => item.id === row.id);
  if (idx < 0) return;
  const rowEl = e.currentTarget as HTMLElement | null;
  if (!rowEl) return;
  try {
    rowEl.setPointerCapture(e.pointerId);
  } catch {
    // 没有活动指针的合成事件 / 测试环境下忽略，window 监听仍能收尾
  }
  const press: RowPress = {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    fromIndex: idx,
    rowId: row.id,
    rowEl,
    blocked: false,
  };
  rowPress = press;
  clearRowPressTimer();
  rowPressTimer = window.setTimeout(() => activateRowDrag(press), LONG_PRESS_MS);
}

function handleWindowPointerMove(e: PointerEvent) {
  const press = rowPress;
  if (press && e.pointerId === press.pointerId) {
    if (press.blocked) return;
    if (exceedsPressTolerance(press.startX, press.startY, e.clientX, e.clientY)) {
      clearRowPress(true);
    }
    return;
  }
  const drag = rowDrag.value;
  if (drag && e.pointerId === drag.pointerId) {
    e.preventDefault();
    updateRowDragPosition(e.clientX, e.clientY);
  }
}

async function commitRowReorder(from: number, to: number) {
  if (to === from || rowReorderPending.value) return;
  const ids = displayedItems.value.map((item) => item.id);
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length) return;
  const next = moveItem(ids, from, to);
  if (next.every((id, i) => id === ids[i])) return;
  rowReorderPending.value = true;
  try {
    await watchlist.reorderGroupMembers(next);
  } finally {
    rowReorderPending.value = false;
  }
}

function finishRowDrag(clientX: number, clientY: number) {
  const drag = rowDrag.value;
  if (!drag) return;
  updateRowDragPosition(clientX, clientY);
  const from = drag.fromIndex;
  const to = drag.targetIndex;
  rowDrag.value = null;
  stopRowAutoScroll();
  setRowDragCursor(false);
  releaseRowCapture(drag.rowEl, drag.pointerId);
  armSuppressRowClick();
  if (to === null || to === from) return;
  void commitRowReorder(from, to);
}

function handleWindowPointerUp(e: PointerEvent) {
  if (suppressedRowClickPointerId !== null && e.pointerId === suppressedRowClickPointerId) {
    e.preventDefault();
    armSuppressRowClick(140);
    return;
  }
  const press = rowPress;
  if (press && e.pointerId === press.pointerId) {
    const blocked = press.blocked;
    clearRowPress(true);
    if (blocked) armSuppressRowClick(140);
    return;
  }
  const drag = rowDrag.value;
  if (drag && e.pointerId === drag.pointerId) {
    e.preventDefault();
    finishRowDrag(e.clientX, e.clientY);
  }
}

function cancelRowDrag(suppressAfter = true, waitForPointerUp = false) {
  if (rowPress) {
    const pointerId = rowPress.pointerId;
    clearRowPress(true);
    if (suppressAfter) {
      if (waitForPointerUp) holdSuppressRowClick(pointerId);
      else armSuppressRowClick(200);
    }
  }
  const drag = rowDrag.value;
  if (!drag) return;
  rowDrag.value = null;
  stopRowAutoScroll();
  setRowDragCursor(false);
  releaseRowCapture(drag.rowEl, drag.pointerId);
  if (suppressAfter) {
    if (waitForPointerUp) holdSuppressRowClick(drag.pointerId);
    else armSuppressRowClick(200);
  }
  else clearSuppressRowClick();
}

function handleWindowPointerCancel(e: PointerEvent) {
  if (suppressedRowClickPointerId !== null && e.pointerId === suppressedRowClickPointerId) {
    clearSuppressRowClick();
    return;
  }
  if (rowPress && e.pointerId === rowPress.pointerId) {
    if (rowPress.blocked) clearSuppressRowClick();
    clearRowPress(true);
    return;
  }
  if (rowDrag.value && e.pointerId === rowDrag.value.pointerId) {
    cancelRowDrag(false);
  }
}

function handleWindowBlur() {
  cancelRowDrag(true, false);
}

function ghostPriceText(row: WatchItem): string {
  const q = quoteStore.getQuote(row.code, row.market);
  if (!q) return '--';
  return formatQuotePrice(q.price, row.market, '--', getQuotePrecision(row.code, q.price));
}

function ghostPctText(row: WatchItem): string {
  const q = quoteStore.getQuote(row.code, row.market);
  const pct = q ? (q.regular_change_pct ?? q.change_pct) : null;
  if (pct == null) return '';
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
}

function ghostTone(row: WatchItem): 'up' | 'down' {
  const q = quoteStore.getQuote(row.code, row.market);
  const pct = q ? (q.regular_change_pct ?? q.change_pct) : 0;
  return (pct ?? 0) >= 0 ? 'up' : 'down';
}

function rowProps(row: WatchItem) {
  return {
    style: 'height: 28px; cursor: pointer;',
    onPointerdown: (e: PointerEvent) => handleRowPointerDown(e, row),
    onContextmenu: (e: MouseEvent) => handleContextMenu(e, row),
    onClick: (e: MouseEvent) => handleRowClick(e, row),
  };
}

watch(
  () => watchlist.activeGroupId,
  () => {
    clearCheckedSelection();
  },
);

watch(
  () => displayedItems.value.map((item) => item.id).join(','),
  () => {
    const valid = new Set(displayedItems.value.map((item) => item.id));
    const next = checkedRowKeys.value.filter((id) => valid.has(id));
    if (next.length !== checkedRowKeys.value.length) checkedRowKeys.value = next;
    if (selectionAnchorId.value !== null && !valid.has(selectionAnchorId.value)) {
      selectionAnchorId.value = null;
    }
  },
);

function batchSetTicker(enabled: boolean) {
  if (selectedIds.value.length === 0) return;
  void watchlist.setTickerEnabledBulk(selectedIds.value, enabled);
}

const pendingBatchDelete = ref<WatchItem[] | null>(null);
const pendingBatchGroups = ref<WatchItem[] | null>(null);

function requestBatchGroups(items: WatchItem[] = selectedItems.value) {
  if (items.length === 0) return;
  showCtxMenu.value = false;
  pendingBatchGroups.value = items.slice();
}

function handleBatchGroupsSaved(payload: { count: number; addCount: number; removeCount: number }) {
  pendingBatchGroups.value = null;
  if (payload.count === 0) {
    message.info('所选标的已在目标分组中，无需变更');
    return;
  }
  message.success(`已更新 ${payload.count} 只自选的分组归属`);
}

function requestBatchDelete(items: WatchItem[] = selectedItems.value) {
  if (items.length === 0) return;
  showCtxMenu.value = false;
  pendingBatchDelete.value = items.slice();
}

async function confirmBatchDelete() {
  const targets = pendingBatchDelete.value ?? [];
  pendingBatchDelete.value = null;
  if (targets.length === 0) return;
  const clearsSelected = targets.some((target) => isSameStockTarget(selectedRow.value, target));
  try {
    await watchlist.removeManyStocks(targets);
    if (clearsSelected) workspace.clearStock();
    const deletedIds = new Set(targets.map((item) => item.id));
    checkedRowKeys.value = checkedRowKeys.value.filter((id) => !deletedIds.has(id));
    message.success(`已删除 ${targets.length} 只自选`);
  } catch (e) {
    message.error(`批量删除失败: ${String(e)}`);
  }
}

// ── 左右分栏：左侧自选表 / 右侧盘口 + 图表（纯算术见 utils/splitPane） ──
// 右侧详情固定贴右，默认约占 47.8%、可向左/右拖到 380–760px；偏好只写 localStorage。
const workspaceEl = ref<HTMLElement | null>(null);
const workspaceWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1388);
const savedDrawerWidth = ref<number | null>(loadSavedDrawerWidth());
const isDraggingPane = ref(false);
let paneDragStartX = 0;
let paneDragStartWidth = 0;
let workspaceResizeObserver: ResizeObserver | null = null;

const drawerBounds = computed(() => getDrawerBounds(workspaceWidth.value));
const drawerMin = computed(() => drawerBounds.value.min);
const drawerMax = computed(() => drawerBounds.value.max);
const drawerWidth = computed(() =>
  savedDrawerWidth.value !== null
    ? clampDrawerWidth(savedDrawerWidth.value, workspaceWidth.value)
    : defaultDrawerWidth(workspaceWidth.value),
);

function setBodyPaneDraggingCursor(active: boolean) {
  document.body.style.cursor = active ? 'col-resize' : '';
  document.body.style.userSelect = active ? 'none' : '';
}

function syncWorkspaceWidth() {
  const measured = workspaceEl.value?.getBoundingClientRect().width;
  if (measured && measured > 0) workspaceWidth.value = measured;
}

function handleWorkspaceResize() {
  syncWorkspaceWidth();
}

function onPanePointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  e.preventDefault();
  syncWorkspaceWidth();
  paneDragStartX = e.clientX;
  paneDragStartWidth = drawerWidth.value;
  isDraggingPane.value = true;
  setBodyPaneDraggingCursor(true);
  el.setPointerCapture(e.pointerId);
}

function onPanePointerMove(e: PointerEvent) {
  if (!isDraggingPane.value) return;
  savedDrawerWidth.value = computeDraggedWidth(
    paneDragStartWidth,
    paneDragStartX,
    e.clientX,
    workspaceWidth.value,
  );
}

function onPanePointerUp(e: PointerEvent) {
  if (!isDraggingPane.value) return;
  isDraggingPane.value = false;
  setBodyPaneDraggingCursor(false);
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

function onPaneKeydown(e: KeyboardEvent) {
  const step = e.shiftKey ? 48 : 24;
  let next: number | null = null;
  // 分隔条向左拖 = 右栏变宽；向右拖 = 右栏变窄。
  if (e.key === 'ArrowLeft') next = drawerWidth.value + step;
  else if (e.key === 'ArrowRight') next = drawerWidth.value - step;
  else if (e.key === 'Home') next = drawerBounds.value.max;
  else if (e.key === 'End') next = drawerBounds.value.min;
  if (next === null) return;
  e.preventDefault();
  syncWorkspaceWidth();
  const clamped = clampDrawerWidth(next, workspaceWidth.value);
  savedDrawerWidth.value = clamped;
  saveDrawerWidth(clamped);
}

function selectStock(row: StockTarget) {
  // 窄窗口下选中个股时收起悬浮市场概览（沿用既有交互，避免浮层遮挡图表）
  if (typeof window !== 'undefined' && window.innerWidth < 1040) {
    market.setExpanded(false);
  }
  workspace.selectStock(row);
}

/** 详情打开期间支持 ↑ / ↓ 方向键快速切换上下自选股 */
function handleArrowNav(e: KeyboardEvent) {
  if (rowPress || rowDrag.value || rowReorderPending.value) return;
  if (!selectedRow.value) return;
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  if (
    showAddDialog.value
    || showImportDialog.value
    || pendingDelete.value
    || pendingBatchDelete.value !== null
    || pendingBatchGroups.value !== null
    || showCtxMenu.value
    || sortMenuOpen.value
  ) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable) return;

  const list = displayedItems.value;
  if (list.length <= 1) return;
  const idx = list.findIndex((i) => isSameStockTarget(i, selectedRow.value));
  if (idx === -1) return;

  const delta = e.key === 'ArrowDown' ? 1 : -1;
  const nextIdx = (idx + delta + list.length) % list.length;
  e.preventDefault();
  workspace.selectStock(list[nextIdx]);
}

function handleWindowKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && (rowPress || rowDrag.value)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    cancelRowDrag(true, true);
    return;
  }
  if (e.key === 'Escape' && showCtxMenu.value) {
    e.preventDefault();
    showCtxMenu.value = false;
    return;
  }
  handleArrowNav(e);
}

onMounted(() => {
  // 捕获阶段先处理拖动取消：Esc 只放弃本次拖动，不能让详情页的 Esc 监听顺手关闭当前标的。
  window.addEventListener('keydown', handleWindowKeydown, true);
  window.addEventListener('resize', handleWorkspaceResize);
  window.addEventListener('pointermove', handleWindowPointerMove);
  window.addEventListener('pointerup', handleWindowPointerUp);
  window.addEventListener('pointercancel', handleWindowPointerCancel);
  window.addEventListener('blur', handleWindowBlur);
  syncWorkspaceWidth();
  if (workspaceEl.value && typeof ResizeObserver !== 'undefined') {
    workspaceResizeObserver = new ResizeObserver(() => syncWorkspaceWidth());
    workspaceResizeObserver.observe(workspaceEl.value);
  }
  prefetchWhenIdle(loadStockDetail);
  prefetchWhenIdle(loadIndexDetail);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleWindowKeydown, true);
  window.removeEventListener('resize', handleWorkspaceResize);
  window.removeEventListener('pointermove', handleWindowPointerMove);
  window.removeEventListener('pointerup', handleWindowPointerUp);
  window.removeEventListener('pointercancel', handleWindowPointerCancel);
  window.removeEventListener('blur', handleWindowBlur);
  cancelRowDrag(false);
  clearSuppressRowClick();
  workspaceResizeObserver?.disconnect();
  workspaceResizeObserver = null;
  if (isDraggingPane.value) {
    isDraggingPane.value = false;
    setBodyPaneDraggingCursor(false);
  }
});

// ── 列定义 ──
// 金融数据列统一右对齐 + tabular-nums，保证小数点纵向成列对齐。

const COLUMN_WIDTHS: Record<ColumnKey, number> = {
  code: 54,
  name: 98,
  price: 64,
  change_pct: 64,
  change: 56,
  volume: 58,
  turnover: 62,
  turnover_rate: 52,
};
/** 纯前端固定附加列：自选播报星标（映射 ticker_enabled）与走势迷你分时。 */
const SELECTION_WIDTH = 28;
const TICKER_WIDTH = 30;
const TREND_WIDTH = 40;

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

function sorterOf(key: ColumnKey) {
  // Naive UI 会对返回值再乘一次升降序系数；缺失值在原始比较器里已按方向处理，
  // 乘完方向后仍沉底。具体口径见 utils/watchlistSort。
  return (a: WatchItem, b: WatchItem) =>
    compareWatchItemsRaw(a, b, key, sortState.value?.order ?? 'ascend', quoteLookup);
}

function buildColumn(key: ColumnKey): DataTableColumns<WatchItem>[number] {
  const width = COLUMN_WIDTHS[key];
  const title = columnLabel(key);
  const activeSort = sortState.value?.key === key;
  const base = {
    title,
    key,
    width,
    sorter: sorterOf(key),
    sortOrder: activeSort ? sortState.value!.order : false as const,
    className: activeSort ? 'watchlist-th-active' : undefined,
  };

  switch (key) {
    case 'code':
      return {
        ...base,
        render: (row) => h('span', { class: 'code-text tabular-nums' }, formatCode(row.code)),
      };
    case 'name':
      return {
        ...base,
        render: (row) => h('div', { class: 'name-cell' }, [
          h(MarketTag, { code: row.code, market: row.market, category: cnCategory(row.code) }),
          h('span', { class: 'name-text' }, row.name),
        ]),
      };
    case 'price':
      return {
        ...base, align: 'right',
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q) return h('span', { class: 'num-na tabular-nums' }, '--');
          return coloredPct(row, formatQuotePrice(q.price, row.market, '--', getQuotePrecision(row.code, q.price)));
        },
      };
    case 'change_pct':
      return {
        ...base, align: 'right',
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
        ...base, align: 'right',
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q) return h('span', { class: 'num-na tabular-nums' }, '--');
          return coloredPct(row, formatQuoteChange(q.change, row.market, '--', getQuotePrecision(row.code, q.change)));
        },
      };
    case 'volume':
      return {
        ...base, align: 'right',
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q || q.volume == null) return h('span', { class: 'num-na tabular-nums' }, '--');
          return h('span', { class: 'num-muted tabular-nums' }, formatQuoteVolume(q.volume, row.market));
        },
      };
    case 'turnover':
      return {
        ...base, align: 'right',
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q || q.turnover == null) return h('span', { class: 'num-na tabular-nums' }, '--');
          return h('span', { class: 'num-muted tabular-nums' }, formatQuoteAmount(q.turnover, row.market, '0'));
        },
      };
    case 'turnover_rate':
      return {
        ...base, align: 'right',
        render: (row) => {
          const q = quoteStore.getQuote(row.code, row.market);
          if (!q || q.turnover_rate == null) return h('span', { class: 'num-na tabular-nums' }, '--');
          return h('span', { class: 'num-muted tabular-nums' }, `${q.turnover_rate.toFixed(2)}%`);
        },
      };
  }
}

function buildTickerColumn(): DataTableColumns<WatchItem>[number] {
  return {
    title: '播报',
    key: '__ticker_star',
    width: TICKER_WIDTH,
    align: 'center',
    render: (row) =>
      h(
        'button',
        {
          type: 'button',
          class: ['ticker-star-btn', { 'is-on': row.ticker_enabled }],
          title: row.ticker_enabled ? '已在行情条轮播中，点击移出' : '加入行情条轮播',
          'aria-label': row.ticker_enabled
            ? `将 ${row.name} 移出行情条`
            : `将 ${row.name} 加入行情条`,
          'aria-pressed': row.ticker_enabled,
          onClick: (e: MouseEvent) => {
            e.stopPropagation();
            void watchlist.setTickerEnabled(row.id, !row.ticker_enabled);
          },
        },
        [
          h(Star, {
            size: 12,
            fill: row.ticker_enabled ? 'currentColor' : 'none',
            'aria-hidden': 'true',
          }),
        ],
      ),
  };
}

function buildTrendColumn(): DataTableColumns<WatchItem>[number] {
  return {
    title: '走势',
    key: '__trend',
    width: TREND_WIDTH,
    align: 'center',
    render: (row) => {
      const q = quoteStore.getQuote(row.code, row.market);
      return h(TickerSparkline, {
        code: row.code,
        market: row.market,
        chartStyle: 'plain',
        width: 32,
        height: 16,
        prevClose: q ? q.price - q.change : undefined,
        price: q?.price ?? null,
        quoteTime: q?.timestamp,
      });
    },
  };
}

const columns = computed<DataTableColumns<WatchItem>>(() => {
  const cols: DataTableColumns<WatchItem> = [
    { type: 'selection', width: SELECTION_WIDTH, fixed: 'left' },
    buildTickerColumn(),
  ];
  for (const key of settings.watchlistColumns) {
    cols.push(buildColumn(key));
    // 走势列纯前端固定附带在名称之后；不进入 settings.watchlistColumns 或 SQLite 键表。
    if (key === 'name') cols.push(buildTrendColumn());
  }
  return cols;
});

/** 窄于表格最小宽度时允许横向滚动，保证所有指标列不被挤压变形 */
const tableScrollX = computed(() =>
  SELECTION_WIDTH + TICKER_WIDTH + TREND_WIDTH
    + settings.watchlistColumns.reduce((sum, key) => sum + COLUMN_WIDTHS[key], 0),
);

// ── 右键菜单 ──

const ctxX = ref(0);
const ctxY = ref(0);
const ctxItem = ref<WatchItem | null>(null);
const showCtxMenu = ref(false);

function handleContextMenu(e: MouseEvent, row: WatchItem) {
  e.preventDefault();
  if (rowPress || rowDrag.value || rowReorderPending.value) return;
  const menuW = 224;
  const isBatch = selectedIdSet.value.has(row.id) && selectedCount.value > 1;
  const menuH = isBatch ? 146 : 260;
  ctxX.value = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW));
  ctxY.value = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH));
  ctxItem.value = row;
  showCtxMenu.value = true;
}

const ctxIndex = computed(() =>
  ctxItem.value ? displayedItems.value.findIndex((i) => i.id === ctxItem.value!.id) : -1,
);

/** 右键点在已选中的行上时批量作用于整个多选集合；否则只作用于当前这一只。 */
const ctxBatch = computed(() =>
  !!ctxItem.value
  && selectedIdSet.value.has(ctxItem.value.id)
  && selectedCount.value > 1,
);

const ctxItems = computed<WatchItem[]>(() => {
  const item = ctxItem.value;
  if (!item) return [];
  return ctxBatch.value ? selectedItems.value : [item];
});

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

const ctxOptions = computed<DropdownOption[]>(() => {
  if (ctxBatch.value) {
    const count = ctxItems.value.length;
    return [
      { label: `编辑分组（${count} 只）`, key: 'batch:groups', icon: iconFolder },
      { label: `删除所选 ${count} 只自选`, key: 'batch:delete', icon: iconDelete },
      { type: 'divider', key: 'bd2' },
      { label: '取消选择', key: 'clear-selection', icon: checkMark },
    ];
  }

  const manualSortDisabled = sortState.value !== null;
  return [
    {
      label: '置顶',
      key: 'top',
      icon: iconTop,
      disabled: manualSortDisabled || ctxIndex.value <= 0,
    },
    {
      label: '上移',
      key: 'up',
      icon: iconUp,
      disabled: manualSortDisabled || ctxIndex.value <= 0,
    },
    {
      label: '下移',
      key: 'down',
      icon: iconDown,
      disabled: manualSortDisabled || ctxIndex.value >= displayedItems.value.length - 1,
    },
    { type: 'divider', key: 'd1' },
    { label: '添加到分组', key: 'groups', icon: iconFolder, children: groupOptions.value },
    { type: 'divider', key: 'd2' },
    ...(isOnlyGroup.value
      ? []
      : [{ label: '从本组移除', key: 'remove', icon: iconRemove }]),
    { label: '删除自选', key: 'delete', icon: iconDelete },
  ];
});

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
    if (isSameStockTarget(selectedRow.value, item)) workspace.clearStock();
    checkedRowKeys.value = checkedRowKeys.value.filter((id) => id !== item.id);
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
    case 'batch:groups':
      requestBatchGroups(selectedItems.value);
      break;
    case 'batch:delete':
      requestBatchDelete(selectedItems.value);
      break;
    case 'clear-selection':
      clearCheckedSelection();
      break;
    case 'top': await watchlist.moveTop(item.id); break;
    case 'up': await watchlist.moveUp(item.id); break;
    case 'down': await watchlist.moveDown(item.id); break;
    case 'remove':
      if (isSameStockTarget(selectedRow.value, item)) workspace.clearStock();
      await watchlist.removeFromActiveGroup(item.id);
      break;
    case 'delete':
      pendingDelete.value = item;
      break;
  }
}

const emptyGroupName = computed(() => watchlist.groupName(watchlist.activeGroupId));

defineExpose({
  clearSelection: () => { workspace.clearStock(); },
  selectStock,
});
</script>

<template>
  <div
    ref="workspaceEl"
    class="watchlist-workspace"
    :class="{ 'is-row-dragging': !!rowDrag }"
    :style="{ '--detail-pane-width': `${drawerWidth}px` }"
  >
    <!-- 左侧：自选分组标签 + 操作 + 高密度自选表 -->
    <section class="watchlist-pane" aria-label="自选列表">
      <div class="watchlist-header">
        <GroupTabs />
        <div class="header-actions">
          <n-dropdown
            trigger="click"
            :show="sortMenuOpen"
            :options="sortMenuOptions"
            @update:show="(value: boolean) => sortMenuOpen = value"
            @select="handleSortSelect"
          >
            <button
              type="button"
              class="sort-btn"
              :class="{ active: sortState !== null }"
              :title="`当前排序：${sortButtonText}；点击选择字段或切换升降序`"
              aria-label="自选排序方式"
            >
              <ArrowUpDown :size="12" aria-hidden="true" />
              <span class="sort-btn-text">{{ sortButtonText }}</span>
            </button>
          </n-dropdown>
          <button
            class="import-btn"
            type="button"
            title="从 CSV / Excel 导入自选"
            @click="showImportDialog = true"
            aria-label="导入自选"
          >
            <Upload :size="12" aria-hidden="true" />
            导入
          </button>
          <button
            class="add-btn"
            type="button"
            title="添加自选股票"
            @click="showAddDialog = true"
            aria-label="添加自选股票"
          >
            <Plus :size="12" aria-hidden="true" />
            添加自选
          </button>
        </div>
      </div>

      <div
        v-if="selectedCount > 0 && !watchlist.error"
        class="selection-bar"
        role="region"
        aria-label="自选批量操作"
      >
        <span class="selection-count">
          已选 <strong class="tabular-nums">{{ selectedCount }}</strong> 只
        </span>
        <span class="selection-divider" aria-hidden="true"></span>
        <button
          type="button"
          class="selection-action"
          :disabled="selectedAllTickerEnabled"
          @click="batchSetTicker(true)"
        >
          加入行情条
        </button>
        <button
          type="button"
          class="selection-action"
          :disabled="!selectedAnyTickerEnabled"
          @click="batchSetTicker(false)"
        >
          移出行情条
        </button>
        <button
          type="button"
          class="selection-action"
          @click="requestBatchGroups()"
        >
          编辑分组
        </button>
        <button
          type="button"
          class="selection-action danger"
          @click="requestBatchDelete()"
        >
          删除
        </button>
        <span class="selection-spacer"></span>
        <span class="selection-hint">Ctrl/⌘ 点选，Shift 连选</span>
        <button
          type="button"
          class="selection-clear"
          @click="clearCheckedSelection"
        >
          取消选择
        </button>
      </div>

      <div v-if="watchlist.error" class="error-state" role="alert">
        <p class="error-text">{{ watchlist.error }}</p>
        <NButton size="tiny" @click="watchlist.fetchWatchlist()">重试</NButton>
      </div>
      <div v-else-if="watchlist.visibleItems.length === 0" class="empty-state">
        <Inbox class="empty-icon" :size="26" aria-hidden="true" />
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
        :data="displayedItems"
        :row-key="(row: WatchItem) => row.id"
        :checked-row-keys="checkedRowKeys"
        :bordered="false"
        :single-line="true"
        :scroll-x="tableScrollX"
        size="small"
        :row-class-name="rowClassName"
        :row-props="rowProps"
        @update:checked-row-keys="onCheckedRowKeysChange"
        @update:sorter="handleSorterChange"
        flex-height
        class="watchlist-table"
      />
    </section>

    <!-- 左右分隔手柄：拖动调整左侧自选表 / 右侧盘口图表宽度 -->
    <div
      class="pane-resizer"
      :class="{ dragging: isDraggingPane }"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整自选列表与右侧图表宽度"
      :aria-valuemin="drawerMin"
      :aria-valuemax="drawerMax"
      :aria-valuenow="drawerWidth"
      tabindex="0"
      title="左右拖动调整宽度，双击恢复默认"
      @pointerdown="onPanePointerDown"
      @pointermove="onPanePointerMove"
      @pointerup="onPanePointerUp"
      @pointercancel="onPanePointerUp"
      @dblclick="resetDrawerWidth"
      @keydown="onPaneKeydown"
    >
      <span class="pane-resizer-handle" aria-hidden="true"></span>
    </div>

    <!-- 右侧：盘口/信息条 + 图表全程占满右侧剩余高度 -->
    <section class="workbench-pane" aria-label="当前标的盘口与图表">
      <div v-if="workspace.selectedIndex" class="terminal-index-host">
        <IndexDetail
          :index="workspace.selectedIndex"
          @close="workspace.clearIndex()"
        />
      </div>
      <StockDetail
        v-else-if="selectedRow"
        :item="selectedRow"
        @close="workspace.clearStock()"
      />
      <div v-else class="terminal-empty" role="status">
        <ChartLine class="terminal-empty-icon" :size="24" aria-hidden="true" />
        <p class="terminal-empty-title">选择自选标的或顶部指数查看行情</p>
        <p class="terminal-empty-hint">Ctrl/⌘ + K 可临时预览任意标的，确认后加入自选</p>
      </div>
    </section>

    <AddStockDialog v-model:show="showAddDialog" @preview-stock="selectStock" />
    <ImportWatchlistDialog v-model:show="showImportDialog" />
    <BatchGroupsDialog
      :show="pendingBatchGroups !== null"
      :items="pendingBatchGroups ?? []"
      @close="pendingBatchGroups = null"
      @saved="handleBatchGroupsSaved"
    />
    <DeleteStockDialog
      :stock-name="pendingDelete?.name ?? null"
      :groups="pendingGroups"
      @close="pendingDelete = null"
      @confirm="confirmDelete"
    />
    <ConfirmDialog
      :show="pendingBatchDelete !== null"
      :title="`删除所选 ${pendingBatchDelete?.length ?? 0} 只自选？`"
      description="删除后不可撤销，所选标的同时从所有分组移除。"
      confirm-text="删除自选"
      @close="pendingBatchDelete = null"
      @confirm="confirmBatchDelete"
    >
      <ul class="batch-delete-list">
        <li v-for="item in pendingBatchDelete ?? []" :key="item.id">
          <span class="batch-delete-name">{{ item.name }}</span>
          <span class="batch-delete-code tabular-nums">{{ formatCode(item.code) }}</span>
        </li>
      </ul>
    </ConfirmDialog>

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

    <Teleport to="body">
      <div
        v-if="rowDrag"
        class="row-drag-ghost"
        :style="{
          left: `${rowDrag.ghostLeft}px`,
          top: `${rowDrag.pointerY - rowDrag.grabOffsetY}px`,
          width: `${rowDrag.ghostWidth}px`,
        }"
        aria-hidden="true"
      >
        <GripVertical :size="13" class="row-drag-ghost-grip" />
        <span class="row-drag-ghost-name">{{ rowDrag.row.name || rowDrag.row.code }}</span>
        <span class="row-drag-ghost-code tabular-nums">{{ formatCode(rowDrag.row.code) }}</span>
        <span class="row-drag-ghost-price tabular-nums" :class="ghostTone(rowDrag.row)">
          {{ ghostPriceText(rowDrag.row) }}
        </span>
        <span class="row-drag-ghost-pct tabular-nums" :class="ghostTone(rowDrag.row)">
          {{ ghostPctText(rowDrag.row) }}
        </span>
      </div>
      <div
        v-if="rowDrag && rowDrag.indicatorTop !== null"
        class="row-drag-drop-line"
        :style="{
          left: `${rowDrag.indicatorLeft}px`,
          top: `${rowDrag.indicatorTop - 1}px`,
          width: `${rowDrag.indicatorWidth}px`,
        }"
        aria-hidden="true"
      ></div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ================================================================
   主工作区：左侧自选分组表 + 右侧盘口/盘面信息 + 全宽图表
   纯黑画布 / 1px 中性分割线 / 单色中性激活 / 零卡片堆叠
   ================================================================ */
.watchlist-workspace {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: row;
  overflow: hidden;
  background: var(--color-surface-0);
}
.watchlist-workspace.is-row-dragging {
  cursor: grabbing;
}

/* 长按拖动浮层（Teleport 到 body，不随表格滚动容器裁切） */
.row-drag-ghost {
  position: fixed;
  z-index: 4000;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--color-border-2);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-primary);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.42);
  pointer-events: none;
  user-select: none;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}
.row-drag-ghost-grip {
  flex-shrink: 0;
  color: var(--color-text-tertiary);
}
.row-drag-ghost-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
}
.row-drag-ghost-code {
  flex-shrink: 0;
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10.5px;
}
.row-drag-ghost-price,
.row-drag-ghost-pct {
  flex-shrink: 0;
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
}
.row-drag-ghost-pct {
  min-width: 48px;
  margin-left: 0;
  text-align: right;
}
.row-drag-ghost-price.up,
.row-drag-ghost-pct.up { color: var(--color-up); }
.row-drag-ghost-price.down,
.row-drag-ghost-pct.down { color: var(--color-down); }
.row-drag-drop-line {
  position: fixed;
  z-index: 4001;
  height: 2px;
  border-radius: 1px;
  background: var(--color-text-primary);
  pointer-events: none;
}

.watchlist-pane {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-surface-0);
}
.workbench-pane {
  flex: 0 0 var(--detail-pane-width, 663px);
  width: var(--detail-pane-width, 663px);
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
  background: var(--color-surface-0);
}
.terminal-index-host {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.terminal-empty {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 16px;
  background: var(--color-surface-0);
  text-align: center;
}
.terminal-empty-icon {
  color: var(--color-border-2);
  margin-bottom: 2px;
}
.terminal-empty-title {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
}
.terminal-empty-hint {
  margin: 0;
  color: var(--color-text-tertiary);
  font-size: 11px;
}

/* ── 横向可调分隔条（自选表与图表之间） ── */
.pane-resizer {
  position: relative;
  flex: 0 0 5px;
  width: 5px;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
  outline: none;
  background: linear-gradient(var(--color-border-1), var(--color-border-1)) center / 1px 100% no-repeat;
  transition: background-color var(--transition-fast);
}
.pane-resizer-handle {
  width: 3px;
  height: 28px;
  border-radius: 1px;
  background: var(--color-border-2);
  opacity: 0;
  transition: opacity var(--transition-fast), background var(--transition-fast);
}
.pane-resizer:hover .pane-resizer-handle,
.pane-resizer:focus-visible .pane-resizer-handle,
.pane-resizer.dragging .pane-resizer-handle {
  opacity: 1;
  background: var(--color-text-secondary);
}
.pane-resizer:hover,
.pane-resizer.dragging {
  background-color: var(--color-bg-elevated);
}

.watchlist-header {
  height: 35px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px;
  border-bottom: 1px solid var(--color-border-1);
  background: var(--color-surface-0);
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.import-btn,
.sort-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 11px;
  font-family: var(--font-sans);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color var(--transition-fast), color var(--transition-fast),
    background var(--transition-fast);
}
.import-btn:hover,
.sort-btn:hover {
  border-color: var(--color-border-2);
  color: var(--color-text-primary);
  background: var(--color-surface-2);
}
.import-btn:focus-visible,
.sort-btn:focus-visible,
.add-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.sort-btn.active {
  border-color: var(--color-border-2);
  background: var(--color-surface-3);
  color: var(--color-text-primary);
}
.sort-btn-text {
  max-width: 76px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.add-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--color-cta-bg);
  border-radius: var(--radius-sm);
  background: var(--color-cta-bg);
  color: var(--color-cta-fg);
  font-size: 11px;
  font-family: var(--font-sans);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--transition-fast), border-color var(--transition-fast),
    color var(--transition-fast);
}
.add-btn:hover {
  border-color: var(--color-cta-hover);
  background: var(--color-cta-hover);
  color: var(--color-cta-fg);
}
.add-btn:active {
  filter: brightness(0.92);
}

.empty-state {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  color: var(--color-text-tertiary);
}
.empty-icon { color: var(--color-border-2); }
.empty-text {
  margin: 0;
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
}
.empty-hint {
  margin: 0;
  font-size: 11px;
  color: var(--color-text-tertiary);
}
.error-state {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
}
.error-text {
  font-size: var(--text-xs);
  color: var(--color-warning);
  text-align: center;
  max-width: 300px;
}

/* ── 多选批量操作条：中性底，仅危险动作保留语义红 ── */
.selection-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 30px;
  flex-shrink: 0;
  padding: 3px 12px;
  border-bottom: 1px solid var(--color-border-1);
  background: var(--color-surface-1);
  color: var(--color-text-secondary);
  font-size: 11px;
}
.selection-count,
.selection-action,
.selection-clear,
.selection-hint {
  white-space: nowrap;
}
.selection-count strong {
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-weight: 600;
}
.selection-divider {
  width: 1px;
  height: 13px;
  background: var(--color-border-2);
  flex-shrink: 0;
}
.selection-action,
.selection-clear {
  height: 22px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-secondary);
  font-family: var(--font-sans);
  font-size: 11px;
  cursor: pointer;
  transition: color var(--transition-fast), background var(--transition-fast),
    border-color var(--transition-fast);
}
.selection-action:hover:not(:disabled),
.selection-clear:hover {
  color: var(--color-text-primary);
  background: var(--color-surface-3);
  border-color: var(--color-border-2);
}
.selection-action:focus-visible,
.selection-clear:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.selection-action:disabled {
  opacity: 0.38;
  cursor: default;
}
.selection-action.danger {
  color: var(--color-error);
}
.selection-action.danger:hover:not(:disabled) {
  color: var(--color-error);
  border-color: var(--color-error-border);
  background: var(--color-error-bg);
}
.selection-spacer {
  flex: 1;
  min-width: 4px;
}
.selection-hint {
  color: var(--color-text-tertiary);
  font-size: 10px;
}
.selection-clear {
  color: var(--color-text-secondary);
}

/* ── 自选表：纯黑表面由 App.vue 的 themeOverrides.DataTable 单独覆盖。
      这里只加金融数值的等宽对齐、状态行与纯前端列样式 ── */
:deep(.watchlist-table) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  margin-top: 0;
  background: var(--color-surface-0);
}
:deep(.watchlist-table .n-data-table-wrapper),
:deep(.watchlist-table .n-data-table-base-table),
:deep(.watchlist-table .n-data-table-base-table-body) {
  background: var(--color-surface-0);
}
:deep(.watchlist-table th) {
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.01em;
}
:deep(.watchlist-table .n-data-table-th),
:deep(.watchlist-table .n-data-table-td) {
  padding-left: 4px;
  padding-right: 4px;
}
:deep(.watchlist-table .n-data-table-sorter) {
  display: none;
}
:deep(.watchlist-table .watchlist-th-active) {
  color: var(--color-text-primary) !important;
}
:deep(.watchlist-table td) {
  font-size: 11px;
  white-space: nowrap;
}
:deep(.watchlist-table .n-data-table-tr) {
  /* 鼠标/触控笔长按拖动；纵向触摸仍交给原生滚动，不把列表滚动手势吞掉 */
  touch-action: pan-y;
}
:deep(.watchlist-table .watchlist-row-dragging) {
  cursor: grabbing !important;
}
:deep(.watchlist-table .watchlist-row-dragging td) {
  opacity: 0.32;
}
/* 多选行：中性微抬升；详情选中态在其后，优先级更高 */
:deep(.watchlist-row-checked td) {
  background: color-mix(in srgb, var(--color-text-primary) 5%, var(--color-surface-0)) !important;
}

/* 选中行：中性底 + 左侧 2px 竖线锚点，不再用全局蓝色 */
:deep(.watchlist-row-selected td) {
  background: var(--color-surface-selected) !important;
}
:deep(.watchlist-row-selected td:first-child) {
  box-shadow: inset 2px 0 0 var(--color-text-primary);
}

:deep(.code-text) {
  color: var(--color-text-secondary);
  font-family: var(--font-mono);
  font-size: 11px;
}
:deep(.name-cell) {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
:deep(.name-text) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-primary);
  font-weight: 600;
}

/* 金融数值列统一等宽与语义配色 */
:deep(.pct-col) {
  font-family: var(--font-mono);
  font-weight: 600;
}
:deep(.pct-col.up) { color: var(--color-up); }
:deep(.pct-col.down) { color: var(--color-down); }

:deep(.pct-pill) {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 58px;
  padding: 1px 4px;
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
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
  font-size: 10.5px;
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
:deep(.quote-session-label.phase-overnight) { color: var(--color-info); }

/* 播报星标：映射 ticker_enabled，纯前端固定列 */
:deep(.ticker-star-btn) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  vertical-align: middle;
  cursor: pointer;
  transition: color var(--transition-fast), background var(--transition-fast),
    border-color var(--transition-fast);
}
:deep(.ticker-star-btn:hover) {
  background: var(--color-surface-3);
  color: var(--color-text-secondary);
}
:deep(.ticker-star-btn.is-on) {
  color: var(--color-star);
  background: var(--color-star-bg);
  border-color: color-mix(in srgb, var(--color-star) 28%, transparent);
}
:deep(.ticker-star-btn:focus-visible) {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

/* 批量删除确认框内名单 */
.batch-delete-list {
  list-style: none;
  margin: var(--space-3) 0 0;
  padding: 0;
  max-height: 180px;
  overflow-y: auto;
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  background: var(--color-surface-0);
}
.batch-delete-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 5px 9px;
  border-bottom: 1px solid var(--color-border-0);
  font-size: var(--text-xs);
}
.batch-delete-list li:last-child {
  border-bottom: none;
}
.batch-delete-name {
  min-width: 0;
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.batch-delete-code {
  flex-shrink: 0;
  font-family: var(--font-mono);
  color: var(--color-text-tertiary);
}

/* 窄窗口 <1040：左右分栏保底，右栏贴近最小宽度；自选表横向滚动兜底 */
@media (max-width: 1039px) {
  .watchlist-header {
    padding: 0 8px;
    gap: 6px;
  }
  .header-actions {
    gap: 3px;
  }
}
@media (max-width: 820px) {
  .sort-btn-text {
    max-width: 54px;
  }
}
</style>
