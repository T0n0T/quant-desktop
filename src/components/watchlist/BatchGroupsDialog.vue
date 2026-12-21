<script setup lang="ts">
// 多选批量编辑分组归属弹框（三态增量语义）。
//
// 为什么不用二态覆盖写：多选的两只股票可能分别在「科技」和「银行」，如果只想把
// 它们一起加入「新能源」，覆盖写会悄悄抹掉各自原有的「科技」/「银行」。这里每个
// 分组独立维护 keep / add / remove：未动过的「部分」分组会原样保留各自归属。
import { computed, nextTick, ref, useId, watch } from 'vue';
import { NModal } from 'naive-ui';
import { Check, CircleAlert, FolderKanban, Minus } from '@lucide/vue';
import { useWatchlistStore } from '@/stores/watchlist';
import {
  computeBatchGroupChanges,
  nextBatchGroupAction,
  summarizeBatchGroupMembership,
  type BatchGroupAction,
  type BatchGroupSummary,
} from '@/utils/watchGroups';
import type { WatchItem } from '@/types';

const props = defineProps<{
  show: boolean;
  /** 打开弹窗时快照下来的目标自选列表，避免勾选变化引起目标漂移 */
  items: WatchItem[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'saved', payload: { count: number; addCount: number; removeCount: number }): void;
}>();

const watchlist = useWatchlistStore();
const titleId = useId();
const descId = useId();

const actions = ref<Record<number, BatchGroupAction>>({});
const saving = ref(false);
const submitError = ref('');
const firstRowRef = ref<HTMLButtonElement | null>(null);

function setFirstRowRef(idx: number, el: Element | { $el?: Element } | null) {
  if (idx === 0) firstRowRef.value = el instanceof HTMLButtonElement ? el : null;
}

const targetIds = computed(() => props.items.map((item) => item.id));
const itemNameById = computed(() => {
  const m = new Map<number, string>();
  for (const item of props.items) m.set(item.id, item.name || item.code);
  return m;
});

const summaries = computed<BatchGroupSummary[]>(() =>
  summarizeBatchGroupMembership(watchlist.groups, targetIds.value),
);

const changes = computed(() =>
  computeBatchGroupChanges(watchlist.groups, targetIds.value, actions.value),
);

const orphanWarning = computed(() => {
  const ids = changes.value.orphanWatchIds;
  if (ids.length === 0) return '';
  const names = ids
    .slice(0, 3)
    .map((id) => `「${itemNameById.value.get(id) ?? id}」`)
    .join('');
  if (ids.length <= 3) {
    return `保存后${names}将不属于任何分组，请至少保留一个分组`;
  }
  return `保存后${names}等 ${ids.length} 只自选将不属于任何分组，请至少保留一个分组`;
});

const canSave = computed(() =>
  !saving.value
  && props.items.length > 0
  && changes.value.hasChanges
  && changes.value.orphanWatchIds.length === 0,
);

const previewSummary = computed(() => {
  const parts: string[] = [];
  if (changes.value.addGroupIds.length > 0) {
    parts.push(`加入 ${changes.value.addGroupIds.length} 个分组`);
  }
  if (changes.value.removeGroupIds.length > 0) {
    parts.push(`移出 ${changes.value.removeGroupIds.length} 个分组`);
  }
  if (parts.length === 0) return '未改动任何分组';
  return `将${parts.join('，')}（影响 ${changes.value.affectedWatchCount} 只）`;
});

watch(
  () => props.show,
  async (visible) => {
    if (!visible) return;
    actions.value = {};
    submitError.value = '';
    saving.value = false;
    await nextTick();
    firstRowRef.value?.focus();
  },
  { immediate: true },
);

function actionOf(groupId: number): BatchGroupAction {
  return actions.value[groupId] ?? 'keep';
}

function visualState(row: BatchGroupSummary): 'checked' | 'mixed' | 'unchecked' {
  const action = actionOf(row.groupId);
  if (action === 'add') return 'checked';
  if (action === 'remove') return 'unchecked';
  if (row.initialState === 'all') return 'checked';
  if (row.initialState === 'some') return 'mixed';
  return 'unchecked';
}

function ariaCheckedOf(row: BatchGroupSummary): 'true' | 'false' | 'mixed' {
  const state = visualState(row);
  if (state === 'checked') return 'true';
  if (state === 'mixed') return 'mixed';
  return 'false';
}

function statusText(row: BatchGroupSummary): string {
  const action = actionOf(row.groupId);
  if (action === 'add') {
    const missing = row.totalCount - row.memberCount;
    return missing > 0 ? `将加入 ${missing} 只` : '已全部在组';
  }
  if (action === 'remove') {
    return row.memberCount > 0 ? `将移出 ${row.memberCount} 只` : '原不在组';
  }
  if (row.initialState === 'all') return `全部 ${row.memberCount}/${row.totalCount}`;
  if (row.initialState === 'some') return `部分 ${row.memberCount}/${row.totalCount}`;
  return `0/${row.totalCount}`;
}

function statusTone(row: BatchGroupSummary): string {
  const action = actionOf(row.groupId);
  if (action === 'add') return 'is-add';
  if (action === 'remove') return 'is-remove';
  if (row.initialState === 'some') return 'is-mixed';
  return '';
}

function toggleGroup(row: BatchGroupSummary) {
  if (saving.value) return;
  submitError.value = '';
  const next = nextBatchGroupAction(row.initialState, actionOf(row.groupId));
  actions.value = {
    ...actions.value,
    [row.groupId]: next,
  };
}

function requestClose() {
  if (saving.value) return;
  emit('close');
}

async function handleSave() {
  if (!canSave.value) return;
  saving.value = true;
  submitError.value = '';
  const { addGroupIds, removeGroupIds, affectedWatchCount } = changes.value;
  try {
    await watchlist.updateWatchesGroupsBulk(targetIds.value, addGroupIds, removeGroupIds);
    emit('saved', {
      count: affectedWatchCount,
      addCount: addGroupIds.length,
      removeCount: removeGroupIds.length,
    });
  } catch (e) {
    submitError.value = `保存失败：${String(e)}`;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    :auto-focus="false"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="(v: boolean) => { if (!v) requestClose(); }"
  >
    <div
      class="batch-groups-card"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="titleId"
      :aria-describedby="descId"
    >
      <div class="dialog-head">
        <span class="head-mark" aria-hidden="true">
          <FolderKanban :size="15" />
        </span>
        <div class="head-text">
          <h2 :id="titleId" class="dialog-title">
            编辑分组（已选 <span class="tabular-nums">{{ items.length }}</span> 只）
          </h2>
          <p :id="descId" class="dialog-desc">
            点击分组切换归属：「部分」状态会保留各标的原有归属，不会被覆盖。
          </p>
        </div>
      </div>

      <div class="group-list" role="group" aria-label="目标分组列表">
        <button
          v-for="(row, idx) in summaries"
          :key="row.groupId"
          :ref="(el) => setFirstRowRef(idx, el)"
          type="button"
          role="checkbox"
          class="group-row"
          :class="[`state-${visualState(row)}`, statusTone(row)]"
          :aria-checked="ariaCheckedOf(row)"
          :disabled="saving"
          @click="toggleGroup(row)"
        >
          <span class="check-box" aria-hidden="true">
            <Check v-if="visualState(row) === 'checked'" :size="11" :stroke-width="2.5" />
            <Minus v-else-if="visualState(row) === 'mixed'" :size="11" :stroke-width="2.5" />
          </span>
          <span class="group-name">{{ row.name }}</span>
          <span v-if="row.groupId === watchlist.activeGroupId" class="current-tag">当前</span>
          <span class="group-status tabular-nums" :class="statusTone(row)">
            {{ statusText(row) }}
          </span>
        </button>
      </div>

      <div v-if="orphanWarning" class="warning-bar" role="alert">
        <CircleAlert :size="13" aria-hidden="true" />
        <span>{{ orphanWarning }}</span>
      </div>
      <div v-else-if="submitError" class="warning-bar" role="alert">
        <CircleAlert :size="13" aria-hidden="true" />
        <span>{{ submitError }}</span>
      </div>
      <p v-else class="summary-line">{{ previewSummary }}</p>

      <div class="dialog-foot">
        <button
          type="button"
          class="btn btn-ghost"
          :disabled="saving"
          @click="requestClose"
        >
          取消
        </button>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!canSave"
          @click="handleSave"
        >
          {{ saving ? '保存中...' : '保存' }}
        </button>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.batch-groups-card {
  width: 420px;
  max-width: calc(100vw - 48px);
  padding: var(--space-5) var(--space-5) var(--space-4);
  background: var(--color-surface-1);
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-md);
  font-family: var(--font-sans);
}

.dialog-head {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
}
.head-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-md);
  background: var(--color-surface-2);
  color: var(--color-text-secondary);
}
.head-text {
  min-width: 0;
}
.dialog-title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: var(--font-weight-semibold);
  line-height: 1.4;
  color: var(--color-text-primary);
}
.dialog-desc {
  margin: 3px 0 0;
  font-size: var(--text-xs);
  line-height: 1.55;
  color: var(--color-text-secondary);
}

.group-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: var(--space-4);
  padding: 4px;
  max-height: 248px;
  overflow-y: auto;
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  background: var(--color-surface-0);
}
.group-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast),
    color var(--transition-fast);
}
.group-row:hover:not(:disabled) {
  background: var(--color-surface-2);
}
.group-row:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -1px;
}
.group-row:disabled {
  opacity: 0.6;
  cursor: default;
}
.group-row.is-add {
  background: color-mix(in srgb, var(--color-accent) 9%, transparent);
}
.group-row.is-remove {
  background: color-mix(in srgb, var(--color-error) 8%, transparent);
}

.check-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  border: 1px solid var(--color-border-2);
  border-radius: 3px;
  background: transparent;
  color: transparent;
  transition: background var(--transition-fast), border-color var(--transition-fast),
    color var(--transition-fast);
}
.group-row.state-checked .check-box {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-surface-0);
}
.group-row.state-mixed .check-box {
  border-color: var(--color-accent);
  background: var(--color-accent-dim);
  color: var(--color-accent);
}
.group-row.is-remove .check-box {
  border-color: var(--color-error-border);
  background: transparent;
  color: transparent;
}

.group-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--font-weight-medium);
}
.group-row.is-remove .group-name {
  color: var(--color-text-secondary);
}

.current-tag {
  flex-shrink: 0;
  padding: 0 5px;
  height: 16px;
  line-height: 16px;
  border: 1px solid var(--color-border-1);
  border-radius: var(--radius-sm);
  color: var(--color-text-tertiary);
  font-size: 10px;
}

.group-status {
  margin-left: auto;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-tertiary);
  white-space: nowrap;
}
.group-status.is-add {
  color: var(--color-accent);
}
.group-status.is-remove {
  color: var(--color-error);
}
.group-status.is-mixed {
  color: var(--color-text-secondary);
}

.summary-line {
  margin: var(--space-3) 0 0;
  font-size: var(--text-xs);
  line-height: 1.5;
  color: var(--color-text-tertiary);
}
.warning-bar {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: var(--space-3);
  padding: 6px 8px;
  border: 1px solid var(--color-error-border);
  border-radius: var(--radius-md);
  background: var(--color-error-bg);
  color: var(--color-error);
  font-size: var(--text-xs);
  line-height: 1.45;
}
.warning-bar svg {
  flex-shrink: 0;
  margin-top: 2px;
}

.dialog-foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-4);
}
.btn-primary {
  border: 1px solid var(--color-cta-bg);
  background: var(--color-cta-bg);
  color: var(--color-cta-fg);
}
.btn-primary:hover:not(:disabled) {
  border-color: var(--color-cta-hover);
  background: var(--color-cta-hover);
}
.btn-primary:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
</style>
