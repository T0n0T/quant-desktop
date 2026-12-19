<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { NModal, NCard, NButton, useMessage } from 'naive-ui';
import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import type { ImportEntry, ImportRowResult } from '@/types';
import { useWatchlistStore } from '@/stores/watchlist';
import { decodeCsv, mapWatchlistRows, parseWatchlistCsv, type CsvImportRow } from '@/utils/csv';
import { parsePastedWatchlist } from '@/utils/watchlistText';
import { collapseDuplicateImportResults } from '@/utils/importResults';
import { formatCode } from '@/utils/format';
import { Check, CircleAlert, ClipboardPaste, Download, FileUp, Minus, X } from '@lucide/vue';
import GroupPicker from './GroupPicker.vue';

/** 与后端 `MAX_IMPORT_ROWS` 一致：前端先拦一道，省得传上去再被打回来 */
const MAX_ROWS = 500;

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ (e: 'update:show', val: boolean): void }>();
const message = useMessage();
const watchlist = useWatchlistStore();

const targetGroupIds = ref<number[]>([watchlist.activeGroupId]);
const fileInput = ref<HTMLInputElement | null>(null);
const pasteInput = ref<HTMLTextAreaElement | null>(null);

const fileName = ref('');
const pasteText = ref('');
const fileRows = ref<CsvImportRow[]>([]);
const submittedRows = ref<CsvImportRow[]>([]);
const fileSkipped = ref(0);
const parseError = ref('');
const dragging = ref(false);
const importing = ref(false);
const results = ref<ImportRowResult[]>([]);
const templatePath = ref('');

const pasted = computed(() => parsePastedWatchlist(pasteText.value));
/** 粘贴文本优先；文本框为空时才看最近选择的文件。 */
const rows = computed<CsvImportRow[]>(() =>
  pasteText.value.trim() ? pasted.value.rows : fileRows.value,
);
const skipped = computed(() => (pasteText.value.trim() ? pasted.value.skipped : fileSkipped.value));
const pasteTooMany = computed(() =>
  !!pasteText.value.trim() && pasted.value.rows.length > MAX_ROWS,
);
const inputError = computed(() =>
  parseError.value
  || (pasteTooMany.value
    ? `一次最多导入 ${MAX_ROWS} 条，当前 ${pasted.value.rows.length} 条，请删减后再试`
    : ''),
);

const counts = computed(() => {
  const c = { added: 0, exists: 0, failed: 0 };
  for (const r of results.value) c[r.status] += 1;
  return c;
});

const canImport = computed(() =>
  rows.value.length > 0
  && rows.value.length <= MAX_ROWS
  && !parseError.value
  && !importing.value,
);
/** 导入完成后同一个文件不该再点一次「开始导入」—— 换文件会清空结果。 */
const done = computed(() => results.value.length > 0);

function reset() {
  fileName.value = '';
  pasteText.value = '';
  fileRows.value = [];
  submittedRows.value = [];
  fileSkipped.value = 0;
  parseError.value = '';
  dragging.value = false;
  importing.value = false;
  results.value = [];
  templatePath.value = '';
  targetGroupIds.value = [
    watchlist.groups.some((g) => g.id === watchlist.activeGroupId)
      ? watchlist.activeGroupId
      : watchlist.defaultGroupId,
  ];
}

/**
 * 每次打开都重置：NModal 关闭后并不卸载内容，不重置的话上次的文件名、
 * 结果列表会残留到下一次。
 */
watch(() => props.show, async (visible) => {
  if (!visible) return;
  reset();
  await nextTick();
  pasteInput.value?.focus();
});

function close() {
  emit('update:show', false);
}

async function downloadTemplate() {
  try {
    // 原生「另存为」：目录由用户选，取消时返回 null
    const path = await save({
      title: '保存自选导入模板',
      defaultPath: 'QuantDesktop-自选导入模板.xlsx',
      filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
    });
    if (!path) return;
    templatePath.value = await invoke<string>('save_import_template', { path });
    message.success('模板已保存');
  } catch (e) {
    message.error(`保存模板失败: ${e}`);
    console.error('[ImportWatchlistDialog] save_import_template failed:', e);
  }
}

function pickFile() {
  if (importing.value || done.value) return;
  fileInput.value?.click();
}

async function readFile(file: File) {
  parseError.value = '';
  results.value = [];
  submittedRows.value = [];
  pasteText.value = '';
  fileRows.value = [];
  fileSkipped.value = 0;
  fileName.value = file.name;
  try {
    const buffer = await file.arrayBuffer();
    // .xlsx / .xls 由后端拆成单元格网格，CSV 在前端解（编码/引号都在那儿）。
    // 两者的表头识别与列映射走同一段 mapWatchlistRows。
    const isExcel = /\.(xlsx|xls)$/i.test(file.name);
    const parsed = isExcel
      ? mapWatchlistRows(
          await invoke<string[][]>('read_spreadsheet', {
            bytes: Array.from(new Uint8Array(buffer)),
          }),
        )
      : parseWatchlistCsv(decodeCsv(buffer));

    if (parsed.rows.length === 0) {
      fileRows.value = [];
      parseError.value = '这个文件里没有可导入的行 —— 需要「代码」或「名称」列';
      return;
    }
    if (parsed.rows.length > MAX_ROWS) {
      fileRows.value = [];
      parseError.value = `一次最多导入 ${MAX_ROWS} 条，当前 ${parsed.rows.length} 条，请拆分文件后再试`;
      return;
    }
    fileRows.value = parsed.rows;
    fileSkipped.value = parsed.skipped;
  } catch (e) {
    fileRows.value = [];
    parseError.value = `读取文件失败: ${e}`;
    console.error('[ImportWatchlistDialog] read file failed:', e);
  }
}

function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) void readFile(file);
  // 清空 value：同一个文件改完再选一次，也要能触发 change
  input.value = '';
}

function onDrop(e: DragEvent) {
  dragging.value = false;
  if (importing.value || done.value) return;
  const file = e.dataTransfer?.files?.[0];
  if (file) void readFile(file);
}

/** 用户开始编辑粘贴文本时，放弃之前的文件来源，避免两套输入同时生效。 */
function onPasteInput() {
  fileRows.value = [];
  fileSkipped.value = 0;
  fileName.value = '';
  submittedRows.value = [];
  parseError.value = '';
  results.value = [];
  templatePath.value = '';
}

function clearPaste() {
  if (importing.value || done.value) return;
  pasteText.value = '';
  parseError.value = '';
  results.value = [];
  submittedRows.value = [];
  pasteInput.value?.focus();
}

async function doImport() {
  if (!canImport.value) return;
  importing.value = true;
  parseError.value = '';
  try {
    const sourceRows = rows.value.slice();
    submittedRows.value = sourceRows;
    const entries: ImportEntry[] = sourceRows.map((r) => ({ code: r.code, name: r.name }));
    const rawResults = await invoke<ImportRowResult[]>('import_watchlist', {
      entries,
      groupIds: targetGroupIds.value,
    });
    // 同一只股票在粘贴文本里可能同时以代码、名称出现两次（分处两行）；
    // 解析阶段不联网查字典，落库后按结果归并重复项，避免把重复写入报成两条新增。
    results.value = collapseDuplicateImportResults(rawResults);
    // 后端只发一次 watchlist-changed；主窗口这边重拉一次快照即可
    await watchlist.fetchWatchlist();
  } catch (e) {
    parseError.value = `导入失败: ${e}`;
    console.error('[ImportWatchlistDialog] import_watchlist failed:', e);
  } finally {
    importing.value = false;
  }
}

/** 后端只知道提交顺序，展示时换回文件里的物理行号 */
function fileLineOf(result: ImportRowResult): number {
  return submittedRows.value[result.line - 1]?.line ?? result.line;
}

function statusText(r: ImportRowResult): string {
  if (r.status === 'added') return '已加入';
  if (r.status === 'exists') return '已在所选分组';
  return r.message ?? '导入失败';
}

function rowTitle(r: ImportRowResult): string {
  return r.name || r.input || '（空行）';
}
</script>

<template>
  <NModal
    :show="props.show"
    :auto-focus="false"
    :mask-closable="!importing"
    :close-on-esc="!importing"
    @update:show="emit('update:show', $event)"
  >
    <NCard
      title="导入自选"
      style="width: 560px;"
      :closable="!importing"
      :bordered="false"
      @close="close"
    >
      <div class="import-body">
        <!-- 1 分组 -->
        <section class="block">
          <h3 class="block-title"><span class="step">1</span>导入到分组</h3>
          <GroupPicker
            v-model="targetGroupIds"
            :groups="watchlist.groups"
            label="导入到分组"
            :hint="watchlist.groups.length > 1
              ? '可同时勾选多个分组；已在其它分组的标的不会被移出。'
              : ''"
          />
        </section>

        <!-- 2 粘贴文本（主入口）或表格文件（辅助入口） -->
        <section class="block">
          <h3 class="block-title"><span class="step">2</span>粘贴股票代码或名称</h3>

          <div
            class="paste-wrap"
            :class="{ 'is-dragging': dragging, 'is-disabled': importing || done }"
            @dragover.prevent="dragging = true"
            @dragleave="dragging = false"
            @drop.prevent="onDrop"
          >
            <ClipboardPaste :size="15" aria-hidden="true" class="paste-icon" />
            <textarea
              ref="pasteInput"
              v-model="pasteText"
              class="paste-area"
              rows="5"
              spellcheck="false"
              autocomplete="off"
              aria-label="粘贴股票代码或名称"
              placeholder="在这里粘贴股票代码或名称，例如：&#10;600519 贵州茅台&#10;300750&#10;宁德时代"
              :readonly="importing || done"
              @input="onPasteInput"
            ></textarea>
            <button
              v-if="pasteText && !importing && !done"
              type="button"
              class="paste-clear"
              title="清空粘贴内容"
              aria-label="清空粘贴内容"
              @click="clearPaste"
            >
              <X :size="13" aria-hidden="true" />
            </button>
          </div>
          <p class="paste-hint">
            每行一条，也可用空格、逗号、顿号、分号分隔；可粘贴带代码的聊天记录或表格行。
            支持「600519 贵州茅台」「贵州茅台（600519）」以及带 sh / sz / bj 前后缀的代码。
            单独的股票名称请用标点/空格隔开或每行一条。
          </p>

          <div v-if="rows.length > 0" class="recognition" role="status" aria-live="polite">
            <div class="recognition-head">
              <span class="recognition-title">
                已识别 <strong class="tabular-nums">{{ rows.length }}</strong> 条
                <template v-if="skipped > 0"> · 跳过 {{ skipped }} 行</template>
                <template v-if="pasteText.trim() && pasted.duplicates > 0">
                  · 合并重复 {{ pasted.duplicates }} 条
                </template>
              </span>
              <span v-if="fileName" class="file-chip" :title="fileName">
                <FileUp :size="11" aria-hidden="true" />
                {{ fileName }}
              </span>
            </div>
            <ul class="paste-preview" aria-label="识别结果预览">
              <li v-for="(row, idx) in rows.slice(0, 6)" :key="`${idx}:${row.code}:${row.name}`" class="preview-item">
                <span v-if="row.code" class="preview-code tabular-nums">{{ row.code }}</span>
                <span v-if="row.name" class="preview-name">{{ row.name }}</span>
                <span v-if="!row.code && !row.name" class="preview-name">--</span>
              </li>
              <li v-if="rows.length > 6" class="preview-more">+{{ rows.length - 6 }} 条</li>
            </ul>
          </div>
          <p v-else-if="pasteText.trim() && !inputError" class="paste-empty">
            暂未识别到股票代码或名称，请检查粘贴内容。
          </p>

          <div class="file-fallback">
            <button
              type="button"
              class="link-btn"
              :disabled="importing || done"
              @click="pickFile"
            >
              <FileUp :size="14" aria-hidden="true" />
              选择 CSV / Excel 文件
            </button>
            <button
              type="button"
              class="link-btn"
              :disabled="importing"
              @click="downloadTemplate"
            >
              <Download :size="14" aria-hidden="true" />
              下载模板
            </button>
            <span class="template-hint">
              也可直接拖入文件；.xlsx / .xls / .csv（UTF-8 或 GBK），一次最多 {{ MAX_ROWS }} 条
            </span>
          </div>
          <input
            ref="fileInput"
            class="file-input"
            type="file"
            accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            tabindex="-1"
            aria-hidden="true"
            @change="onFileChange"
          />

          <p v-if="inputError" class="error" role="alert">
            <CircleAlert :size="14" aria-hidden="true" class="error-icon" />
            <span>{{ inputError }}</span>
          </p>
          <p v-if="templatePath" class="template-path">
            模板已保存到 {{ templatePath }}
          </p>
        </section>

        <!-- 3 结果 -->
        <section v-if="done" class="block">
          <h3 class="block-title"><span class="step">3</span>导入结果</h3>
          <p class="summary" role="status" aria-live="polite">
            成功 {{ counts.added }} 条<template v-if="counts.exists > 0"> · 已存在 {{ counts.exists }} 条</template><template v-if="counts.failed > 0"> · 失败 {{ counts.failed }} 条</template>
          </p>
          <ul class="result-list">
            <li
              v-for="r in results"
              :key="r.line"
              class="result-row"
              :class="`is-${r.status}`"
            >
              <Check v-if="r.status === 'added'" :size="14" class="result-icon" aria-hidden="true" />
              <Minus v-else-if="r.status === 'exists'" :size="14" class="result-icon" aria-hidden="true" />
              <CircleAlert v-else :size="14" class="result-icon" aria-hidden="true" />
              <span class="result-main">
                <span class="result-title">
                  <span class="result-name">{{ rowTitle(r) }}</span>
                  <span v-if="r.code" class="result-code tabular-nums">{{ formatCode(r.code) }}</span>
                </span>
                <span class="result-sub">{{ statusText(r) }} · 第 {{ fileLineOf(r) }} 行</span>
              </span>
            </li>
          </ul>
        </section>
      </div>

      <template #footer>
        <div class="footer-actions">
          <button
            v-if="!done && !importing"
            type="button"
            class="btn btn-ghost"
            @click="close"
          >
            取消
          </button>
          <NButton
            v-if="!done"
            type="primary"
            size="small"
            :loading="importing"
            :disabled="!canImport"
            @click="doImport"
          >
            开始导入
          </NButton>
          <NButton v-else type="primary" size="small" @click="close">完成</NButton>
        </div>
      </template>
    </NCard>
  </NModal>
</template>

<style scoped>
.import-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.block {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.block-title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-text-secondary);
}
/* 序号不是装饰：三步是固定顺序，让「先选组、再选文件、最后看结果」一眼可见 */
.step {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: var(--radius-full);
  background: var(--color-surface-2);
  color: var(--color-text-tertiary);
  font-size: 11px;
  font-family: var(--font-mono);
}

.link-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 2px;
  border: none;
  background: none;
  color: var(--color-accent);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  cursor: pointer;
}
.link-btn:hover {
  text-decoration: underline;
}
.link-btn:disabled {
  opacity: 0.42;
  text-decoration: none;
  cursor: not-allowed;
}
.link-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}
.template-hint {
  font-size: 11px;
  color: var(--color-text-tertiary);
  line-height: 1.5;
}

.paste-wrap {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-height: 112px;
  padding: 8px 10px;
  border: 1px dashed var(--color-border-1);
  border-radius: var(--radius-md);
  background: var(--color-surface-0);
  transition: border-color var(--transition-fast), background var(--transition-fast),
    box-shadow var(--transition-fast);
}
.paste-wrap:focus-within {
  border-color: var(--color-accent);
  border-style: solid;
  box-shadow: 0 0 0 2px var(--color-accent-dim);
}
.paste-wrap.is-dragging {
  border-style: solid;
  border-color: var(--color-accent);
  background: var(--color-accent-dim);
}
.paste-wrap.is-disabled {
  background: var(--color-surface-1);
  opacity: 0.78;
}
.paste-icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--color-text-tertiary);
}
.paste-area {
  flex: 1;
  min-width: 0;
  min-height: 94px;
  max-height: 220px;
  padding: 0 22px 0 0;
  border: none;
  outline: none;
  resize: vertical;
  background: transparent;
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.65;
}
.paste-area::placeholder {
  color: var(--color-text-tertiary);
  font-family: var(--font-sans);
  font-size: 11.5px;
}
.paste-clear {
  position: absolute;
  top: 6px;
  right: 6px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition: color var(--transition-fast), background var(--transition-fast),
    border-color var(--transition-fast);
}
.paste-clear:hover {
  color: var(--color-text-primary);
  border-color: var(--color-border-1);
  background: var(--color-surface-2);
}
.paste-clear:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.paste-hint {
  margin: 0;
  color: var(--color-text-tertiary);
  font-size: 11px;
  line-height: 1.6;
}
.paste-empty {
  margin: 0;
  padding: 6px 9px;
  border: 1px dashed var(--color-border-0);
  border-radius: var(--radius-sm);
  color: var(--color-text-tertiary);
  font-size: 11px;
  line-height: 1.5;
}
.recognition {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 9px;
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-md);
  background: var(--color-surface-1);
}
.recognition-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.recognition-title {
  min-width: 0;
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.4;
}
.recognition-title strong {
  color: var(--color-text-primary);
  font-family: var(--font-mono);
  font-weight: 600;
}
.file-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  max-width: 210px;
  overflow: hidden;
  color: var(--color-text-tertiary);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.paste-preview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin: 0;
  padding: 0;
  max-height: 64px;
  overflow-y: auto;
  list-style: none;
}
.preview-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-height: 20px;
  padding: 1px 6px;
  border: 1px solid var(--color-border-0);
  border-radius: var(--radius-sm);
  background: var(--color-surface-0);
  font-size: 10.5px;
  line-height: 1.2;
}
.preview-code {
  flex-shrink: 0;
  color: var(--color-text-secondary);
  font-family: var(--font-mono);
  font-weight: 600;
  white-space: nowrap;
}
.preview-name {
  min-width: 0;
  overflow: hidden;
  color: var(--color-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview-more {
  padding: 1px 4px;
  color: var(--color-text-tertiary);
  font-size: 10.5px;
  font-family: var(--font-mono);
}
.file-fallback {
  display: flex;
  align-items: center;
  gap: 6px 12px;
  flex-wrap: wrap;
}
.file-input {
  display: none;
}

.error {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  font-size: var(--text-xs);
  line-height: 1.5;
  color: var(--color-warning);
}
.error-icon {
  flex-shrink: 0;
  margin-top: 2px;
}
.template-path {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--color-text-tertiary);
  word-break: break-all;
}

.summary {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
}
.result-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 220px;
  overflow-y: auto;
}
.result-row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-surface-1);
}
.result-icon {
  flex-shrink: 0;
  margin-top: 1px;
}
/* 状态不只用颜色表达：图标形状 + 文案都在说同一件事 */
.is-added .result-icon { color: var(--color-accent); }
.is-exists .result-icon { color: var(--color-text-tertiary); }
.is-failed .result-icon { color: var(--color-warning); }
.result-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.result-title {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
}
.result-name {
  font-size: var(--text-sm);
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.result-code {
  flex-shrink: 0;
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  color: var(--color-text-tertiary);
}
.result-sub {
  font-size: 11px;
  line-height: 1.5;
  color: var(--color-text-tertiary);
  word-break: break-all;
}
.is-failed .result-sub {
  color: var(--color-warning);
}

.footer-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--space-2);
}

/* naive 的 size 只管高度/内边距：small = 28px 高，但字号仍是 14px（只有 tiny
   才是 12px）。弹框正文和描边的「取消」都是 12px，这里把 NButton 压到同一档，
   两个按钮才像一套控件 —— 否则一高一低、字还一大一小。 */
.footer-actions :deep(.n-button) {
  font-size: var(--text-sm);
}
</style>
