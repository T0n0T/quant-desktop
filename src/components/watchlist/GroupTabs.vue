<script setup lang="ts">
// 自选分组标签栏（同花顺式）：点击切换 / 双击就地重命名 / 右键菜单 / ＋新建。
//
// 标签本身是按钮而不是链接：这里没有路由，切换分组只是换一份本地过滤结果，
// 用 <a> 会让人以为会跳页。
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { NDropdown } from 'naive-ui';
import { useWatchlistStore } from '@/stores/watchlist';
import { GROUP_NAME_MAX_LEN } from '@/utils/prefs';
import { computeGroupRemovalImpact, type GroupRemovalImpact } from '@/utils/watchGroups';
import { moveByStep, moveItem } from '@/utils/dragSort';
import {
  LONG_PRESS_MS,
  exceedsPressTolerance,
  horizontalAutoScrollDelta,
  resolveHorizontalDrop,
} from '@/utils/longPressDrag';
import { ChevronLeft, ChevronRight, GripVertical, Plus } from '@lucide/vue';
import DeleteGroupDialog from './DeleteGroupDialog.vue';
import type { WatchGroup, WatchItem } from '@/types';

const watchlist = useWatchlistStore();

/** 正在编辑的标签：重命名某个已有分组，或新建一个。 */
const editing = ref<{ mode: 'rename'; id: number } | { mode: 'create' } | null>(null);
const draftName = ref('');
const inputEl = ref<HTMLInputElement | null>(null);
const editError = ref('');

/**
 * 用函数 ref 而不是 `ref="inputEl"`：重命名输入框位于 `<template v-for>` 内部，
 * 对象式 ref 在那里会被收集成数组，两处复用同一个 ref 名时类型和取值都会变形。
 */
function setInputRef(el: Element | { $el?: Element } | null) {
  inputEl.value = (el instanceof HTMLInputElement ? el : null);
}

async function focusInput() {
  await nextTick();
  inputEl.value?.focus();
  inputEl.value?.select();
}

function startRename(g: WatchGroup) {
  editing.value = { mode: 'rename', id: g.id };
  draftName.value = g.name;
  editError.value = '';
  void focusInput();
}

function startCreate() {
  editing.value = { mode: 'create' };
  draftName.value = `分组 ${watchlist.groups.length + 1}`;
  editError.value = '';
  void focusInput();
}

function cancelEdit() {
  editing.value = null;
  draftName.value = '';
  editError.value = '';
}

async function commitEdit() {
  const current = editing.value;
  if (!current) return;
  const name = draftName.value.trim();

  if (!name) {
    editError.value = '分组名不能为空';
    return;
  }
  if (name.length > GROUP_NAME_MAX_LEN) {
    editError.value = `不能超过 ${GROUP_NAME_MAX_LEN} 个字符`;
    return;
  }
  // 新建时名称重复是常见误操作（默认名「分组 N」），本地先拦一道，
  // 省掉一次必然失败的 IPC 往返。重命名时后端同样会校验。
  const duplicated = watchlist.groups.some(
    (g) => g.name === name && !(current.mode === 'rename' && g.id === current.id),
  );
  if (duplicated) {
    editError.value = `已存在名为「${name}」的分组`;
    return;
  }

  if (current.mode === 'create') {
    const id = await watchlist.addGroup(name);
    if (id === null) {
      editError.value = watchlist.error ?? '新建失败';
      return;
    }
  } else {
    await watchlist.renameGroup(current.id, name);
    if (watchlist.error) {
      editError.value = watchlist.error;
      return;
    }
  }
  cancelEdit();
}

// ── 右键菜单 ──

const ctxX = ref(0);
const ctxY = ref(0);
const ctxGroup = ref<WatchGroup | null>(null);
const showCtx = ref(false);

function handleContextMenu(e: MouseEvent, g: WatchGroup) {
  e.preventDefault();
  if (tabPress || tabDrag.value || tabReorderPending.value) return;
  // 夹到视口内，靠右/靠下的标签右键时菜单不会跑到屏幕外
  ctxX.value = Math.min(e.clientX, window.innerWidth - 150);
  ctxY.value = Math.min(e.clientY, window.innerHeight - 160);
  ctxGroup.value = g;
  showCtx.value = true;
}

const canDelete = computed(() => watchlist.groups.length > 1);

const ctxOptions = computed(() => [
  { label: '重命名', key: 'rename' },
  { label: '删除分组', key: 'delete', disabled: !canDelete.value },
  { type: 'divider' as const, key: 'd1' },
  { label: '左移', key: 'left', disabled: ctxIndex.value <= 0 },
  { label: '右移', key: 'right', disabled: ctxIndex.value >= watchlist.groups.length - 1 },
]);

const ctxIndex = computed(() =>
  ctxGroup.value ? watchlist.groups.findIndex((g) => g.id === ctxGroup.value!.id) : -1,
);

function moveGroup(index: number, direction: -1 | 1) {
  const next = moveByStep(watchlist.groups.map((g) => g.id), index, direction);
  if (!next) return; // 已在最左 / 最右：跳过 IPC
  void watchlist.reorderGroups(next);
}

function handleCtxSelect(key: string) {
  const g = ctxGroup.value;
  showCtx.value = false;
  if (!g) return;
  switch (key) {
    case 'rename':
      startRename(g);
      break;
    case 'delete':
      requestDelete(g);
      break;
    case 'left':
      moveGroup(ctxIndex.value, -1);
      break;
    case 'right':
      moveGroup(ctxIndex.value, 1);
      break;
  }
}

/** 正在确认删除的分组；null 表示确认框关闭。 */
const deleteTarget = ref<WatchGroup | null>(null);

/**
 * 删除分组前如实说明影响面。
 *
 * 名单在本地算得出来（快照里已有每组的有序成员 id），不需要额外的预览 IPC：
 * `orphanIds` 是「只属于这一个分组」的股票，它们会被并入 `deleteFallbackName`；
 * `keptIds` 还留在别的分组里，不受影响。确认框要把两边都逐只列出来 —— 只给
 * 一个数字的话，「删了会不会丢东西」还是得靠猜。
 */
const deleteImpact = computed<GroupRemovalImpact>(() =>
  deleteTarget.value
    ? computeGroupRemovalImpact(watchlist.groups, deleteTarget.value.id)
    : { orphanIds: [], keptIds: [] },
);

/**
 * 把影响面里的 id 换成可展示的标的。
 * 池里找不到的（关联表残留的已删 watch_id）直接跳过 —— 与 `visibleItems`
 * 同一条兜底，一条坏数据不该让整份名单消失。
 */
function resolveStocks(ids: number[]): WatchItem[] {
  const byId = watchlist.itemsById;
  return ids.map((id) => byId.get(id)).filter((it): it is WatchItem => !!it);
}

const deleteOrphans = computed(() => resolveStocks(deleteImpact.value.orphanIds));
const deleteKept = computed(() => resolveStocks(deleteImpact.value.keptIds));

/**
 * 孤儿会并入哪个分组 —— 展示顺序里第一个**别的**分组，与后端
 * `delete_watch_group` 的 fallback 查询同一条规则（`id != ?1 ORDER BY
 * sort_order, id LIMIT 1`）。
 *
 * 不图省事取 `defaultGroupId`：被删的恰好是默认分组（展示顺序第一个）时，
 * 那个 id 指向的正是正在删的分组自己，文案会变成「移入「（它自己）」」。
 */
const deleteFallbackName = computed(() => {
  const target = deleteTarget.value;
  if (!target) return '';
  return watchlist.groups.find((g) => g.id !== target.id)?.name ?? '';
});

function requestDelete(g: WatchGroup) {
  deleteTarget.value = g;
}

function closeDeleteDialog() {
  deleteTarget.value = null;
}

async function confirmDelete() {
  const target = deleteTarget.value;
  // 先关框再落库：删除是一次 IPC + 重拉快照，等它回来才关会让按钮看起来发木。
  deleteTarget.value = null;
  if (target) await watchlist.deleteGroup(target.id);
}

// ── 横向溢出 ──
// 标签栏隐藏滚动条（保持头部干净），但必须给出可滚动的提示，否则分组一多，
// 鼠标用户根本不知道右边还有内容：纵向滚轮转成横向滚动 + 两侧渐隐 + 箭头按钮。

const tabsViewport = ref<HTMLElement | null>(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
let hintObserver: ResizeObserver | null = null;

function updateScrollHints() {
  const el = tabsViewport.value;
  if (!el) return;
  // 平滑滚动/缩放时 scrollLeft 可能是小数，留 1px 容差，箭头才不会在边缘抖动
  canScrollLeft.value = el.scrollLeft > 1;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// 滚轮滑行：滚轮事件频率高、每次 delta 不等，直接赋值 scrollLeft 会一格一格地跳。
// 改为时间基准的 ease-out（约 180ms）：同向连续滚动时在未完成的 wheelTo 上累加，
// 避免前几格滑行距离被吞掉；反向滚动则从当前 scrollLeft 重新起算，立刻响应。
const WHEEL_GLIDE_MS = 180;
const WHEEL_LINE_PX = 40;
const WHEEL_SPEED = 1.5;
let wheelRaf = 0;
let wheelFrom = 0;
let wheelTo = 0;
let wheelStart = 0;

function stopWheelGlide() {
  if (wheelRaf) cancelAnimationFrame(wheelRaf);
  wheelRaf = 0;
}

function wheelBaseLeft(el: HTMLElement, delta: number): number {
  if (wheelRaf && (wheelTo - el.scrollLeft) * delta > 0) return wheelTo;
  return el.scrollLeft;
}

function startWheelGlide(el: HTMLElement, delta: number) {
  const max = el.scrollWidth - el.clientWidth;
  const to = Math.max(0, Math.min(max, wheelBaseLeft(el, delta) + delta));
  if (Math.abs(to - el.scrollLeft) < 0.5) return;
  if (prefersReducedMotion()) {
    stopWheelGlide();
    el.scrollLeft = to;
    return;
  }
  // 已经在往同一个边缘终点滑行时不重置计时器，避免撞边后反复拖延收尾
  if (wheelRaf && Math.abs(to - wheelTo) < 0.5) return;

  stopWheelGlide();
  wheelFrom = el.scrollLeft;
  wheelTo = to;
  wheelStart = performance.now();
  const tick = (now: number) => {
    const t = Math.min(1, (now - wheelStart) / WHEEL_GLIDE_MS);
    const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
    el.scrollLeft = wheelFrom + (wheelTo - wheelFrom) * eased;
    if (t < 1) {
      wheelRaf = requestAnimationFrame(tick);
    } else {
      el.scrollLeft = wheelTo;
      wheelRaf = 0;
    }
  };
  wheelRaf = requestAnimationFrame(tick);
}

/** 「新建分组」已固定在滚动区外，这里只负责把当前分组滚进视野，不碰其它布局 */
function scrollActiveIntoView(behavior: ScrollBehavior = 'smooth') {
  const viewport = tabsViewport.value;
  if (!viewport) return;
  const active = viewport.querySelector<HTMLElement>('.group-tab.active');
  if (!active) return;

  stopWheelGlide();
  const motion = prefersReducedMotion() ? 'auto' : behavior;
  // 用 bounding rect 而不是 offsetLeft：活动标签的 offsetParent 不一定是滚动容器。
  // pad 要盖过边缘渐隐（24px）和箭头按钮的叠压，否则当前标签的计数会被挡住
  const pad = 28;
  const view = viewport.getBoundingClientRect();
  const tab = active.getBoundingClientRect();
  if (tab.left < view.left + pad) {
    viewport.scrollBy({ left: tab.left - view.left - pad, behavior: motion });
  } else if (tab.right > view.right - pad) {
    viewport.scrollBy({ left: tab.right - view.right + pad, behavior: motion });
  }
}

function scrollTabs(direction: -1 | 1) {
  const el = tabsViewport.value;
  if (!el) return;
  stopWheelGlide();
  const step = Math.max(80, Math.round(el.clientWidth * 0.6));
  el.scrollBy({
    left: direction * step,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

function handleTabsWheel(e: WheelEvent) {
  if (tabPress || tabDrag.value) return;
  const el = tabsViewport.value;
  if (!el) return;
  // 没溢出、或已经滚到这一侧的尽头时，把滚轮交还给外层，不要吞掉滚动
  if (el.scrollWidth <= el.clientWidth) return;
  const dominant = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
  if (dominant === 0) return;
  // deltaMode：像素（0）/ 行（1）/ 页（2）。鼠标滚轮常报「行」（常见 ±3 行），
  // 按 40px/行换算并乘以速度系数；按页滚动保持一页不额外放大。
  const delta = e.deltaMode === 2
    ? dominant * el.clientWidth
    : dominant * (e.deltaMode === 1 ? WHEEL_LINE_PX : 1) * WHEEL_SPEED;
  const max = el.scrollWidth - el.clientWidth;
  const target = Math.max(0, Math.min(max, wheelBaseLeft(el, delta) + delta));
  if (Math.abs(target - el.scrollLeft) < 0.5) return;
  e.preventDefault();
  startWheelGlide(el, delta);
}

// ── 长按横向拖动：调整分组标签顺序（只改分组 sort_order，不切当前分组） ──

interface TabPress {
  pointerId: number;
  startX: number;
  startY: number;
  fromIndex: number;
  groupId: number;
  tabEl: HTMLButtonElement;
}

interface TabDragState {
  pointerId: number;
  fromIndex: number;
  group: WatchGroup;
  tabEl: HTMLButtonElement;
  pointerX: number;
  ghostTop: number;
  ghostWidth: number;
  grabOffsetX: number;
  targetIndex: number | null;
  indicatorLeft: number | null;
  indicatorTop: number;
  indicatorHeight: number;
}

const tabDrag = ref<TabDragState | null>(null);
const tabReorderPending = ref(false);
let tabPress: TabPress | null = null;
let tabPressTimer: number | null = null;
let tabAutoScrollRaf: number | null = null;
let suppressTabClick = false;
let suppressTabClickTimer: number | null = null;
let suppressedTabClickPointerId: number | null = null;

function clearTabPressTimer() {
  if (tabPressTimer !== null) {
    window.clearTimeout(tabPressTimer);
    tabPressTimer = null;
  }
}

function clearSuppressTabClick() {
  suppressTabClick = false;
  suppressedTabClickPointerId = null;
  if (suppressTabClickTimer !== null) {
    window.clearTimeout(suppressTabClickTimer);
    suppressTabClickTimer = null;
  }
}

function armSuppressTabClick(ms = 160) {
  suppressTabClick = true;
  suppressedTabClickPointerId = null;
  if (suppressTabClickTimer !== null) window.clearTimeout(suppressTabClickTimer);
  suppressTabClickTimer = window.setTimeout(() => {
    suppressTabClick = false;
    suppressTabClickTimer = null;
  }, ms);
}

function consumeSuppressedTabClick(): boolean {
  if (!suppressTabClick) return false;
  clearSuppressTabClick();
  return true;
}

/** 取消拖动（Esc）但指针还按着：等它的 pointerup 后再放行点击，避免取消后误切分组。 */
function holdSuppressTabClick(pointerId: number) {
  suppressTabClick = true;
  suppressedTabClickPointerId = pointerId;
  if (suppressTabClickTimer !== null) {
    window.clearTimeout(suppressTabClickTimer);
    suppressTabClickTimer = null;
  }
}

function selectGroup(g: WatchGroup) {
  if (consumeSuppressedTabClick()) return;
  if (tabPress || tabDrag.value || tabReorderPending.value) return;
  watchlist.activeGroupId = g.id;
}

function setTabDragCursor(active: boolean) {
  document.body.style.cursor = active ? 'grabbing' : '';
  document.body.style.userSelect = active ? 'none' : '';
}

function releaseTabCapture(el: HTMLElement | null, pointerId: number) {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch {
    // 指针已释放或元素已卸载时忽略
  }
}

function clearTabPress(releaseCapture = false) {
  clearTabPressTimer();
  const press = tabPress;
  tabPress = null;
  if (releaseCapture && press) releaseTabCapture(press.tabEl, press.pointerId);
}

function getTabEls(): HTMLButtonElement[] {
  const viewport = tabsViewport.value;
  if (!viewport) return [];
  return Array.from(viewport.querySelectorAll<HTMLButtonElement>('.group-tab:not(.editing)'));
}

function updateTabDragPosition(clientX: number) {
  const drag = tabDrag.value;
  if (!drag) return;
  drag.pointerX = clientX;
  const spans = getTabEls().map((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
  const placement = resolveHorizontalDrop(drag.fromIndex, spans, clientX);
  drag.targetIndex = placement?.target ?? null;
  if (placement && placement.target !== drag.fromIndex) {
    const target = spans[placement.over];
    drag.indicatorLeft = (placement.after ? target.right : target.left) - 1;
    const lineHeight = 20;
    drag.indicatorTop = target.top + (target.bottom - target.top - lineHeight) / 2;
    drag.indicatorHeight = lineHeight;
  } else {
    drag.indicatorLeft = null;
  }
}

function stopTabAutoScroll() {
  if (tabAutoScrollRaf !== null) {
    window.cancelAnimationFrame(tabAutoScrollRaf);
    tabAutoScrollRaf = null;
  }
}

function startTabAutoScroll() {
  stopTabAutoScroll();
  const tick = () => {
    const drag = tabDrag.value;
    if (!drag) {
      tabAutoScrollRaf = null;
      return;
    }
    const viewport = tabsViewport.value;
    if (viewport && viewport.scrollWidth > viewport.clientWidth + 1) {
      const bounds = viewport.getBoundingClientRect();
      const delta = horizontalAutoScrollDelta(drag.pointerX, {
        left: bounds.left,
        right: bounds.right,
      });
      if (delta !== 0) {
        const before = viewport.scrollLeft;
        const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
        viewport.scrollLeft = Math.max(0, Math.min(max, before + delta));
        if (viewport.scrollLeft !== before) {
          updateTabDragPosition(drag.pointerX);
          updateScrollHints();
        }
      }
    }
    tabAutoScrollRaf = window.requestAnimationFrame(tick);
  };
  tabAutoScrollRaf = window.requestAnimationFrame(tick);
}

function activateTabDrag(press: TabPress) {
  if (tabPress !== press) return;
  tabPressTimer = null;
  if (tabReorderPending.value || tabDrag.value) {
    clearTabPress(true);
    return;
  }
  const idx = watchlist.groups.findIndex((g) => g.id === press.groupId);
  const group = idx >= 0 ? watchlist.groups[idx] : null;
  if (!group || idx !== press.fromIndex) {
    clearTabPress(true);
    return;
  }
  const rect = press.tabEl.getBoundingClientRect();
  const ghostHeight = 28;
  tabPress = null;
  suppressTabClick = true;
  tabDrag.value = {
    pointerId: press.pointerId,
    fromIndex: idx,
    group,
    tabEl: press.tabEl,
    pointerX: press.startX,
    ghostTop: rect.top + (rect.height - ghostHeight) / 2,
    ghostWidth: rect.width + 18,
    grabOffsetX: Math.min(rect.width, Math.max(0, press.startX - rect.left)),
    targetIndex: idx,
    indicatorLeft: null,
    indicatorTop: rect.top + (rect.height - 20) / 2,
    indicatorHeight: 20,
  };
  updateTabDragPosition(press.startX);
  setTabDragCursor(true);
  startTabAutoScroll();
}

function handleTabPointerDown(e: PointerEvent, g: WatchGroup) {
  if (e.button !== 0) return;
  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (editing.value || tabPress || tabDrag.value || tabReorderPending.value) return;
  if (watchlist.groups.length <= 1) return;
  const idx = watchlist.groups.findIndex((group) => group.id === g.id);
  if (idx < 0) return;
  const tabEl = e.currentTarget as HTMLButtonElement | null;
  if (!tabEl) return;
  try {
    tabEl.setPointerCapture(e.pointerId);
  } catch {
    // 合成事件或测试环境无活动指针时忽略；window 仍负责收尾
  }
  const press: TabPress = {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    fromIndex: idx,
    groupId: g.id,
    tabEl,
  };
  tabPress = press;
  clearTabPressTimer();
  tabPressTimer = window.setTimeout(() => activateTabDrag(press), LONG_PRESS_MS);
}

function handleTabWindowPointerMove(e: PointerEvent) {
  const press = tabPress;
  if (press && e.pointerId === press.pointerId) {
    if (exceedsPressTolerance(press.startX, press.startY, e.clientX, e.clientY)) {
      clearTabPress(true);
    }
    return;
  }
  const drag = tabDrag.value;
  if (drag && e.pointerId === drag.pointerId) {
    e.preventDefault();
    updateTabDragPosition(e.clientX);
  }
}

async function commitTabReorder(from: number, to: number) {
  if (to === from || tabReorderPending.value) return;
  const ids = watchlist.groups.map((g) => g.id);
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length) return;
  const next = moveItem(ids, from, to);
  if (next.every((id, i) => id === ids[i])) return;
  tabReorderPending.value = true;
  try {
    await watchlist.reorderGroups(next);
  } finally {
    tabReorderPending.value = false;
  }
}

function finishTabDrag(clientX: number) {
  const drag = tabDrag.value;
  if (!drag) return;
  updateTabDragPosition(clientX);
  const from = drag.fromIndex;
  const to = drag.targetIndex;
  tabDrag.value = null;
  stopTabAutoScroll();
  setTabDragCursor(false);
  releaseTabCapture(drag.tabEl, drag.pointerId);
  armSuppressTabClick();
  if (to === null || to === from) return;
  void commitTabReorder(from, to);
}

function handleTabWindowPointerUp(e: PointerEvent) {
  if (suppressedTabClickPointerId !== null && e.pointerId === suppressedTabClickPointerId) {
    e.preventDefault();
    armSuppressTabClick(140);
    return;
  }
  const press = tabPress;
  if (press && e.pointerId === press.pointerId) {
    clearTabPress(true);
    return;
  }
  const drag = tabDrag.value;
  if (drag && e.pointerId === drag.pointerId) {
    e.preventDefault();
    finishTabDrag(e.clientX);
  }
}

function cancelTabDrag(suppressAfter = true, waitForPointerUp = false) {
  if (tabPress) {
    const pointerId = tabPress.pointerId;
    clearTabPress(true);
    if (suppressAfter) {
      if (waitForPointerUp) holdSuppressTabClick(pointerId);
      else armSuppressTabClick(200);
    }
  }
  const drag = tabDrag.value;
  if (!drag) return;
  tabDrag.value = null;
  stopTabAutoScroll();
  setTabDragCursor(false);
  releaseTabCapture(drag.tabEl, drag.pointerId);
  if (suppressAfter) {
    if (waitForPointerUp) holdSuppressTabClick(drag.pointerId);
    else armSuppressTabClick(200);
  }
  else clearSuppressTabClick();
}

function handleTabWindowPointerCancel(e: PointerEvent) {
  if (suppressedTabClickPointerId !== null && e.pointerId === suppressedTabClickPointerId) {
    clearSuppressTabClick();
    return;
  }
  if (tabPress && e.pointerId === tabPress.pointerId) {
    clearTabPress(true);
    return;
  }
  if (tabDrag.value && e.pointerId === tabDrag.value.pointerId) {
    cancelTabDrag(false);
  }
}

function handleTabWindowKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && (tabPress || tabDrag.value)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    cancelTabDrag(true, true);
  }
}

function handleTabWindowBlur() {
  cancelTabDrag(true, false);
}

function isTabDragSource(g: WatchGroup): boolean {
  const drag = tabDrag.value;
  if (!drag) return false;
  const idx = watchlist.groups.findIndex((group) => group.id === g.id);
  return idx >= 0 && idx === drag.fromIndex;
}

onMounted(async () => {
  window.addEventListener('pointermove', handleTabWindowPointerMove);
  window.addEventListener('pointerup', handleTabWindowPointerUp);
  window.addEventListener('pointercancel', handleTabWindowPointerCancel);
  // 捕获阶段吃掉取消拖动的 Esc，不冒泡到详情页的 Esc 关闭监听。
  window.addEventListener('keydown', handleTabWindowKeydown, true);
  window.addEventListener('blur', handleTabWindowBlur);
  await nextTick();
  updateScrollHints();
  scrollActiveIntoView('auto');
  if (typeof ResizeObserver !== 'undefined' && tabsViewport.value) {
    hintObserver = new ResizeObserver(() => updateScrollHints());
    hintObserver.observe(tabsViewport.value);
  }
});

onUnmounted(() => {
  window.removeEventListener('pointermove', handleTabWindowPointerMove);
  window.removeEventListener('pointerup', handleTabWindowPointerUp);
  window.removeEventListener('pointercancel', handleTabWindowPointerCancel);
  window.removeEventListener('keydown', handleTabWindowKeydown, true);
  window.removeEventListener('blur', handleTabWindowBlur);
  cancelTabDrag(false);
  clearSuppressTabClick();
  hintObserver?.disconnect();
  hintObserver = null;
  stopWheelGlide();
});

// 分组增删/改名/排序、编辑态切换都会改变内容宽度；当前分组变化时要保证它可见。
// 深度监听是必要的：组内股票数变化会改变标签宽度。
watch(
  [() => watchlist.groups, () => watchlist.activeGroupId, editing],
  async () => {
    await nextTick();
    updateScrollHints();
    scrollActiveIntoView();
  },
  { deep: true },
);
</script>

<template>
  <div class="group-tabs-wrap" :class="{ 'is-tab-dragging': !!tabDrag }">
    <div class="group-tabs-row">
      <div class="group-tabs-scroller">
        <div
          ref="tabsViewport"
          class="group-tabs-viewport"
          :class="{ 'fade-left': canScrollLeft, 'fade-right': canScrollRight }"
          @scroll.passive="updateScrollHints"
          @wheel="handleTabsWheel"
        >
          <div class="group-tabs" role="tablist" aria-label="自选分组">
            <template v-for="g in watchlist.groups" :key="g.id">
              <!-- 编辑态：输入框取代标签，Enter 提交 / Esc 取消 / 失焦提交 -->
              <div
                v-if="editing?.mode === 'rename' && editing.id === g.id"
                class="group-tab editing"
              >
                <input
                  :ref="setInputRef"
                  v-model="draftName"
                  class="group-input"
                  spellcheck="false"
                  :maxlength="GROUP_NAME_MAX_LEN"
                  :aria-label="`重命名分组 ${g.name}`"
                  @keydown.enter.prevent="commitEdit"
                  @keydown.esc.prevent="cancelEdit"
                  @blur="commitEdit"
                />
              </div>
              <button
                v-else
                class="group-tab"
                type="button"
                role="tab"
                :aria-selected="watchlist.activeGroupId === g.id"
                :class="[{ active: watchlist.activeGroupId === g.id, 'tab-drag-source': isTabDragSource(g) }]"
                :title="`${g.name}（双击重命名，右键更多操作）`"
                @pointerdown="handleTabPointerDown($event, g)"
                @click="selectGroup(g)"
                @dblclick="startRename(g)"
                @contextmenu="handleContextMenu($event, g)"
              >
                {{ g.name }}
                <span class="cnt">{{ g.watch_ids.length }}</span>
              </button>
            </template>
          </div>
        </div>

        <button
          v-if="canScrollLeft"
          class="tabs-scroll-btn left"
          type="button"
          title="向左滚动"
          aria-label="向左滚动分组"
          @click="scrollTabs(-1)"
        >
          <ChevronLeft :size="14" aria-hidden="true" />
        </button>
        <button
          v-if="canScrollRight"
          class="tabs-scroll-btn right"
          type="button"
          title="向右滚动"
          aria-label="向右滚动分组"
          @click="scrollTabs(1)"
        >
          <ChevronRight :size="14" aria-hidden="true" />
        </button>
      </div>

      <!-- 新建入口固定在滚动区外：分组再多也不会被滚出视野 -->
      <div v-if="editing?.mode === 'create'" class="group-tab editing">
        <input
          :ref="setInputRef"
          v-model="draftName"
          class="group-input"
          spellcheck="false"
          :maxlength="GROUP_NAME_MAX_LEN"
          aria-label="新分组名称"
          @keydown.enter.prevent="commitEdit"
          @keydown.esc.prevent="cancelEdit"
          @blur="commitEdit"
        />
      </div>
      <button
        v-else
        class="group-add"
        type="button"
        aria-label="新建分组"
        title="新建分组"
        @click="startCreate"
      >
        <Plus :size="11" aria-hidden="true" />
        <span class="group-add-label">新建分组</span>
      </button>
    </div>

    <p v-if="editError" class="edit-error" role="alert">{{ editError }}</p>

    <NDropdown
      :show="showCtx"
      :x="ctxX"
      :y="ctxY"
      :options="ctxOptions"
      placement="bottom-start"
      trigger="manual"
      @select="handleCtxSelect"
      @clickoutside="showCtx = false"
    />

    <DeleteGroupDialog
      :group-name="deleteTarget?.name ?? null"
      :fallback-name="deleteFallbackName"
      :orphans="deleteOrphans"
      :kept="deleteKept"
      @close="closeDeleteDialog"
      @confirm="confirmDelete"
    />

    <Teleport to="body">
      <div
        v-if="tabDrag"
        class="tab-drag-ghost"
        :style="{
          left: `${tabDrag.pointerX - tabDrag.grabOffsetX}px`,
          top: `${tabDrag.ghostTop}px`,
          width: `${tabDrag.ghostWidth}px`,
        }"
        aria-hidden="true"
      >
        <GripVertical :size="12" class="tab-drag-ghost-grip" />
        <span class="tab-drag-ghost-name">{{ tabDrag.group.name }}</span>
        <span class="tab-drag-ghost-cnt tabular-nums">{{ tabDrag.group.watch_ids.length }}</span>
      </div>
      <div
        v-if="tabDrag && tabDrag.indicatorLeft !== null"
        class="tab-drag-drop-line"
        :style="{
          left: `${tabDrag.indicatorLeft}px`,
          top: `${tabDrag.indicatorTop}px`,
          height: `${tabDrag.indicatorHeight}px`,
        }"
        aria-hidden="true"
      ></div>
    </Teleport>
  </div>
</template>

<style scoped>
.group-tabs-wrap {
  position: relative;
  min-width: 0;
  flex: 1;
}
.group-tabs-wrap.is-tab-dragging {
  cursor: grabbing;
}

/* 长按拖动浮层：Teleport 到 body，避免被标签视口的 overflow 裁切 */
.tab-drag-ghost {
  position: fixed;
  z-index: 4000;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--color-border-2);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-primary);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.42);
  pointer-events: none;
  user-select: none;
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.tab-drag-ghost-grip {
  flex-shrink: 0;
  color: var(--color-text-tertiary);
}
.tab-drag-ghost-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tab-drag-ghost-cnt {
  flex-shrink: 0;
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 400;
}
.tab-drag-drop-line {
  position: fixed;
  z-index: 4001;
  width: 2px;
  border-radius: 1px;
  background: var(--color-text-primary);
  pointer-events: none;
}
.group-tabs-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 100%;
}
.group-tabs-scroller {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: stretch;
}
.group-tabs-viewport {
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  /* 横向滚到尽头时不要让滚动链传导给外层 */
  overscroll-behavior-x: contain;
}
.group-tabs-viewport::-webkit-scrollbar {
  display: none;
}

/* 可滚动一侧做渐隐。mask 不依赖背景色，深浅主题、透明行情条上都能用 */
.group-tabs-viewport.fade-left {
  -webkit-mask-image: linear-gradient(to right, transparent 0, #000 24px, #000 100%);
  mask-image: linear-gradient(to right, transparent 0, #000 24px, #000 100%);
}
.group-tabs-viewport.fade-right {
  -webkit-mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 24px), transparent 100%);
  mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 24px), transparent 100%);
}
.group-tabs-viewport.fade-left.fade-right {
  -webkit-mask-image: linear-gradient(
    to right,
    transparent 0,
    #000 24px,
    #000 calc(100% - 24px),
    transparent 100%
  );
  mask-image: linear-gradient(
    to right,
    transparent 0,
    #000 24px,
    #000 calc(100% - 24px),
    transparent 100%
  );
}

/* 悬在滚动区两端的圆形箭头：鼠标用户的可点击提示，键盘同样可达 */
.tabs-scroll-btn {
  position: absolute;
  top: 50%;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  cursor: pointer;
  box-shadow: var(--shadow-sm);
  transform: translateY(-50%);
  transition: color var(--transition-fast), border-color var(--transition-fast);
}
.tabs-scroll-btn.left {
  left: 0;
}
.tabs-scroll-btn.right {
  right: 0;
}
.tabs-scroll-btn:hover {
  color: var(--color-text-primary);
  border-color: var(--color-border-2);
  background: var(--color-surface-3);
}
.tabs-scroll-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.group-tabs {
  display: flex;
  align-items: stretch;
  gap: 2px;
  height: 100%;
  /* 明确让行宽等于内容宽：scrollWidth 才稳定包含溢出的标签 */
  width: max-content;
}

.group-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  padding: 0 8px;
  flex-shrink: 0;
  border: none;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--transition-fast), background var(--transition-fast);
}
.group-tab:hover {
  color: var(--color-text-secondary);
}
/* 当前分组：中性亮字 + 底部 2px 实线（不只靠颜色） */
.group-tab.active {
  color: var(--color-text-primary);
  font-weight: 600;
  border-bottom-color: var(--color-text-primary);
}
.group-tab:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
.group-tab .cnt {
  min-width: 0;
  height: auto;
  padding: 0;
  border-radius: 0;
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 400;
  line-height: 1;
  text-align: center;
}
.group-tab.active .cnt {
  background: transparent;
  color: var(--color-text-secondary);
}
.group-tab.tab-drag-source {
  opacity: 0.32;
}
.group-tab.tab-drag-source .cnt {
  color: var(--color-text-tertiary);
}

.group-tab.editing {
  padding: 0;
  border-bottom-color: transparent;
  align-self: center;
}
.group-input {
  width: 92px;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--color-accent);
  border-radius: var(--radius-sm);
  background: var(--color-surface-0);
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  outline: none;
}

.group-add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0;
  width: 24px;
  height: 24px;
  padding: 0;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 11px;
  cursor: pointer;
  transition: color var(--transition-fast), border-color var(--transition-fast);
}
.group-add-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.group-add:hover {
  border-color: var(--color-border-1);
  background: var(--color-surface-2);
  color: var(--color-text-primary);
}
.group-add:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.edit-error {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 20;
  margin: 0;
  padding: 3px 8px;
  border: 1px solid var(--color-error-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-1);
  font-size: 11px;
  color: var(--color-warning);
  white-space: nowrap;
}
</style>
