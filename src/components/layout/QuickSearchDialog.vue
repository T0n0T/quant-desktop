<script setup lang="ts">
// 全局快捷搜索弹框（Ctrl+K / ⌘K）：
// 1. 本地秒级过滤自选股，回车直接跳转并打开详情抽屉；
// 2. 同步检索全市场标的，回车/点击整行仅看图（不加入自选），点「+ 加自选」或 Ctrl+Enter 加入当前分组并查看。
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { NModal, useMessage } from 'naive-ui';
import { invoke } from '@tauri-apps/api/core';
import { ArrowRight, ChartLine, CircleAlert, Plus, Search, X } from '@lucide/vue';
import type { StockBrief, WatchItem } from '@/types';
import { useWatchlistStore } from '@/stores/watchlist';
import { useQuoteStore } from '@/stores/quote';
import { cnCategory, formatCode, formatQuotePrice, getQuotePrecision } from '@/utils/format';
import { stockTargetKey } from '@/utils/stockTarget';
import MarketTag from '@/components/watchlist/MarketTag.vue';

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{
  'update:show': [val: boolean];
  'select-stock': [item: WatchItem];
  'preview-stock': [stock: StockBrief];
}>();

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
const addShortcut = isMac ? '⌘+Enter' : 'Ctrl+Enter';

const watchlist = useWatchlistStore();
const quoteStore = useQuoteStore();
const message = useMessage();

const keyword = ref('');
const remoteResults = ref<StockBrief[]>([]);
const searching = ref(false);
const searchError = ref('');
const activeIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let searchGeneration = 0;

/** 匹配本地自选股（空关键词时展示当前分组前 6 只方便快速直达） */
const localMatches = computed<WatchItem[]>(() => {
  const q = keyword.value.trim().toLowerCase();
  if (!q) {
    return watchlist.visibleItems.slice(0, 6);
  }
  return watchlist.items
    .filter((it) => {
      const codeLower = it.code.toLowerCase();
      const shortCode = formatCode(it.code).toLowerCase();
      return (
        it.name.toLowerCase().includes(q) ||
        codeLower.includes(q) ||
        shortCode.includes(q)
      );
    })
    .slice(0, 8);
});

const localKeySet = computed(
  () => new Set(watchlist.items.map((i) => stockTargetKey(i))),
);

/** 全市场结果中排除已在自选池里的标的（已在自选池的走上面直达） */
const remoteOnlyResults = computed<StockBrief[]>(() =>
  remoteResults.value.filter((s) => !localKeySet.value.has(stockTargetKey(s))).slice(0, 8),
);

type FlatEntry =
  | { kind: 'local'; item: WatchItem }
  | { kind: 'remote'; stock: StockBrief };

const flatEntries = computed<FlatEntry[]>(() => [
  ...localMatches.value.map((item): FlatEntry => ({ kind: 'local', item })),
  ...remoteOnlyResults.value.map((stock): FlatEntry => ({ kind: 'remote', stock })),
]);

watch(flatEntries, (list) => {
  if (activeIndex.value >= list.length) {
    activeIndex.value = Math.max(0, list.length - 1);
  }
});

watch(() => props.show, async (visible) => {
  searchGeneration++;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (!visible) {
    searching.value = false;
    return;
  }
  keyword.value = '';
  remoteResults.value = [];
  searchError.value = '';
  searching.value = false;
  activeIndex.value = 0;
  await nextTick();
  inputRef.value?.focus();
});

onUnmounted(() => {
  searchGeneration++;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
});

watch(keyword, (val) => {
  const gen = ++searchGeneration;
  if (debounceTimer) clearTimeout(debounceTimer);
  remoteResults.value = [];
  searchError.value = '';
  searching.value = false;
  activeIndex.value = 0;

  const trimmed = val.trim();
  if (!trimmed) return;

  debounceTimer = setTimeout(async () => {
    if (gen !== searchGeneration) return;
    searching.value = true;
    try {
      const found = await invoke<StockBrief[]>('search_stocks', { keyword: trimmed });
      if (gen === searchGeneration) remoteResults.value = found;
    } catch (e) {
      if (gen === searchGeneration) {
        searchError.value = `搜索失败: ${String(e).slice(0, 60)}`;
      }
    } finally {
      if (gen === searchGeneration) searching.value = false;
    }
  }, 240);
});

function close() {
  emit('update:show', false);
}

function handleSelectLocal(item: WatchItem) {
  emit('select-stock', item);
  close();
}

function handlePreviewRemote(stock: StockBrief) {
  emit('preview-stock', stock);
  close();
}

async function handleAddAndOpen(stock: StockBrief) {
  const targetGroupId = watchlist.groups.some((g) => g.id === watchlist.activeGroupId)
    ? watchlist.activeGroupId
    : watchlist.defaultGroupId;
  try {
    await watchlist.addStock(stock.code, stock.market, stock.name, [targetGroupId]);
    if (watchlist.error) {
      message.error(watchlist.error);
      return;
    }
    const added = watchlist.items.find(
      (i) => i.code === stock.code && i.market === stock.market,
    );
    message.success(`已添加「${stock.name}」`);
    if (added) {
      emit('select-stock', added);
    }
    close();
  } catch (e) {
    message.error(`添加失败: ${e}`);
  }
}

function handleKeydown(e: KeyboardEvent) {
  const total = flatEntries.value.length;
  if (e.key === 'ArrowDown') {
    if (total === 0) return;
    e.preventDefault();
    activeIndex.value = (activeIndex.value + 1) % total;
  } else if (e.key === 'ArrowUp') {
    if (total === 0) return;
    e.preventDefault();
    activeIndex.value = (activeIndex.value - 1 + total) % total;
  } else if (e.key === 'Enter') {
    const entry = flatEntries.value[activeIndex.value];
    if (!entry) return;
    e.preventDefault();
    if (entry.kind === 'local') {
      handleSelectLocal(entry.item);
    } else if (e.ctrlKey || e.metaKey) {
      void handleAddAndOpen(entry.stock);
    } else {
      handlePreviewRemote(entry.stock);
    }
  } else if (e.key === 'Escape') {
    e.preventDefault();
    close();
  }
}

function quoteMeta(item: WatchItem) {
  const q = quoteStore.getQuote(item.code, item.market);
  if (!q) return null;
  const pct = q.regular_change_pct ?? q.change_pct;
  return {
    priceText: formatQuotePrice(q.price, item.market, '--', getQuotePrecision(item.code, q.price)),
    pctText: `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`,
    up: pct >= 0,
  };
}

function groupBadge(item: WatchItem): string {
  const gs = watchlist.groupsOf(item.id);
  return gs[0]?.name ?? '';
}
</script>

<template>
  <NModal
    :show="props.show"
    :auto-focus="false"
    @update:show="emit('update:show', $event)"
  >
    <div
      class="quick-search"
      role="dialog"
      aria-modal="true"
      aria-label="快捷搜索股票"
      @keydown="handleKeydown"
    >
      <div class="qs-input-row">
        <Search :size="15" class="qs-search-icon" aria-hidden="true" />
        <input
          ref="inputRef"
          v-model="keyword"
          type="text"
          class="qs-input"
          placeholder="搜索代码或名称，回车看图（不加自选）..."
          spellcheck="false"
          autocomplete="off"
        />
        <button
          v-if="keyword"
          type="button"
          class="qs-clear-btn"
          aria-label="清空输入"
          @click="keyword = ''; inputRef?.focus()"
        >
          <X :size="13" aria-hidden="true" />
        </button>
        <kbd class="qs-esc-kbd">Esc</kbd>
      </div>

      <div class="qs-body">
        <!-- 本地自选 -->
        <template v-if="localMatches.length > 0">
          <div class="qs-section-title">
            <span>{{ keyword.trim() ? '自选股直达' : '当前分组自选' }}</span>
            <span class="qs-section-hint">回车打开详情</span>
          </div>
          <div class="qs-list">
            <button
              v-for="(item, idx) in localMatches"
              :key="`l:${item.id}`"
              type="button"
              class="qs-row"
              :class="{ active: activeIndex === idx }"
              @mouseenter="activeIndex = idx"
              @click="handleSelectLocal(item)"
            >
              <div class="qs-row-left">
                <MarketTag :code="item.code" :market="item.market" :category="cnCategory(item.code)" />
                <span class="qs-name">{{ item.name }}</span>
                <span class="qs-code tabular-nums">{{ formatCode(item.code) }}</span>
                <span v-if="groupBadge(item)" class="qs-group-pill">{{ groupBadge(item) }}</span>
              </div>
              <div class="qs-row-right">
                <template v-if="quoteMeta(item)">
                  <span
                    class="qs-price tabular-nums"
                    :class="quoteMeta(item)!.up ? 'up' : 'down'"
                  >{{ quoteMeta(item)!.priceText }}</span>
                  <span
                    class="qs-pct tabular-nums"
                    :class="quoteMeta(item)!.up ? 'up' : 'down'"
                  >{{ quoteMeta(item)!.pctText }}</span>
                </template>
                <ArrowRight :size="13" class="qs-arrow" aria-hidden="true" />
              </div>
            </button>
          </div>
        </template>

        <!-- 全市场在线结果 -->
        <template v-if="keyword.trim()">
          <div class="qs-section-title">
            <span>全市场标的</span>
            <span v-if="searching" class="qs-section-hint">搜索中...</span>
            <span v-else class="qs-section-hint">回车或点击仅看图 · 可点右侧加入自选</span>
          </div>

          <div v-if="searchError" class="qs-status warn" role="alert">
            <CircleAlert :size="13" aria-hidden="true" />
            <span>{{ searchError }}</span>
          </div>
          <div v-else-if="remoteOnlyResults.length > 0" class="qs-list" role="listbox" aria-label="全市场标的">
            <div
              v-for="(s, rIdx) in remoteOnlyResults"
              :key="`r:${s.market}:${s.code}`"
              role="option"
              :aria-selected="activeIndex === localMatches.length + rIdx"
              tabindex="-1"
              class="qs-row"
              :class="{ active: activeIndex === localMatches.length + rIdx }"
              @mouseenter="activeIndex = localMatches.length + rIdx"
              @click="handlePreviewRemote(s)"
            >
              <div class="qs-row-left">
                <MarketTag :code="s.code" :market="s.market" :category="s.category" />
                <span class="qs-name">{{ s.name }}</span>
                <span class="qs-code tabular-nums">{{ formatCode(s.code) }}</span>
              </div>
              <div class="qs-row-right">
                <span class="qs-view-pill">
                  <ChartLine :size="11" aria-hidden="true" />
                  看图
                </span>
                <button
                  type="button"
                  class="qs-add-btn"
                  :title="`加入当前分组并查看 (${addShortcut})`"
                  @click.stop="handleAddAndOpen(s)"
                >
                  <Plus :size="11" aria-hidden="true" />
                  加自选
                </button>
              </div>
            </div>
          </div>
          <div v-else-if="!searching && localMatches.length === 0" class="qs-status">
            未找到匹配「{{ keyword.trim() }}」的标的
          </div>
        </template>

        <div v-else-if="localMatches.length === 0" class="qs-status">
          输入代码或名称即可直接查看图表，或按需加入自选
        </div>
      </div>

      <div class="qs-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 看图</span>
        <span><kbd>{{ addShortcut }}</kbd> 加自选</span>
        <span><kbd>Esc</kbd> 关闭</span>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.quick-search {
  width: min(520px, calc(100vw - 32px));
  background: var(--color-surface-1);
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-md);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  font-family: var(--font-sans);
}

.qs-input-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 44px;
  padding: 0 14px;
  border-bottom: 1px solid var(--color-border-0);
  background: var(--color-surface-1);
}
.qs-search-icon {
  color: var(--color-text-tertiary);
  flex-shrink: 0;
}
.qs-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-md);
  outline: none;
}
.qs-input::placeholder {
  color: var(--color-text-tertiary);
}
.qs-clear-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
}
.qs-clear-btn:hover {
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
}
.qs-esc-kbd,
.qs-footer kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 3px;
  background: var(--color-surface-2);
  border: 1px solid var(--color-border-0);
  color: var(--color-text-tertiary);
}

.qs-body {
  max-height: 360px;
  overflow-y: auto;
  padding: 6px 0;
}

.qs-section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 14px 4px;
  font-size: var(--text-xs);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-tertiary);
}
.qs-section-hint {
  font-weight: var(--font-weight-normal);
  font-size: 10px;
}

.qs-list {
  display: flex;
  flex-direction: column;
  padding: 0 6px;
}
.qs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-base);
  text-align: left;
  cursor: pointer;
  transition: background var(--transition-fast);
}
.qs-row.active {
  background: var(--color-accent-dim);
}

.qs-row-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.qs-name {
  font-weight: var(--font-weight-medium);
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.qs-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
  flex-shrink: 0;
}
.qs-group-pill {
  font-size: 10px;
  padding: 0 5px;
  line-height: 16px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-2);
  color: var(--color-text-tertiary);
  white-space: nowrap;
  flex-shrink: 0;
}

.qs-row-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.qs-price {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
}
.qs-pct {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  min-width: 56px;
  text-align: right;
}
.qs-pct.up { background: var(--color-up-bg); color: var(--color-up); }
.qs-pct.down { background: var(--color-down-bg); color: var(--color-down); }
.up { color: var(--color-up); }
.down { color: var(--color-down); }

.qs-arrow {
  color: var(--color-text-tertiary);
  opacity: 0.6;
}
.qs-row.active .qs-arrow {
  color: var(--color-accent);
  opacity: 1;
}

.qs-view-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-0);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-medium);
  transition: color var(--transition-fast), border-color var(--transition-fast),
    background var(--transition-fast);
}
.qs-row.active .qs-view-pill {
  border-color: color-mix(in srgb, var(--color-accent) 40%, var(--color-border-0));
  background: var(--color-surface-1);
  color: var(--color-accent);
}

.qs-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid color-mix(in srgb, var(--color-accent) 40%, var(--color-border-0));
  background: var(--color-accent-dim);
  color: var(--color-accent);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-medium);
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
}
.qs-add-btn:hover {
  background: color-mix(in srgb, var(--color-accent) 22%, transparent);
  border-color: var(--color-accent);
}

.qs-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 20px 14px;
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}
.qs-status.warn {
  color: var(--color-warning);
}

.qs-footer {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 7px 14px;
  border-top: 1px solid var(--color-border-0);
  background: var(--color-surface-0);
  font-size: 11px;
  color: var(--color-text-tertiary);
}
.qs-footer span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
