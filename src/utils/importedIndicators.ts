// src/utils/importedIndicators.ts
// 无代码 JSON 指标解析、严格校验与合成 K 线试算（基于统一 QuantIndicatorRunner + oakscriptjs/script）。
// 当前版本聚焦主图叠加（pane: "price" / overlay: true），并通过 `allowSeparate`
// 为后续开放独立副图指标保留清晰扩展点。

import type { Bar } from 'oakscriptjs';
import type { IndicatorDefinition } from 'oakscriptjs/script';
import { formatWallSecDate } from './klineTime.ts';
import {
  buildQuantIndicatorRunner,
  checkQuantIndicatorJson,
  type BuyPointContext,
  type IndicatorRuntimeSummary,
  type IndicatorSemanticColors,
  type QuantIndicatorJson,
  type QuantIndicatorRunner,
  type ResolvedPriceLine,
  type TrailingStopMode,
} from './quantIndicatorRunner.ts';

export type {
  BuyPointContext,
  IndicatorRuntimeSummary,
  IndicatorSemanticColors,
  QuantIndicatorJson,
  QuantIndicatorRunner,
  ResolvedPriceLine,
  TrailingStopMode,
};

export const IMPORTED_INDICATORS_STORAGE_KEY = 'quant:imported-indicators:v1';
export const MAX_IMPORTED_INDICATOR_BYTES = 128 * 1024;
export const MAX_IMPORTED_INDICATORS = 16;

export interface ImportedIndicatorRecord {
  id: string;
  title: string;
  fileName: string;
  spec: QuantIndicatorJson;
  importedAt: number;
}

export interface ImportedIndicatorState {
  records: ImportedIndicatorRecord[];
  activeId: string | null;
}

export interface ParsedImportedIndicator {
  id: string;
  title: string;
  spec: QuantIndicatorJson;
  definition: IndicatorDefinition;
  runner: QuantIndicatorRunner;
  overlay: boolean;
  supportsBuyContext: boolean;
  usesSemanticColors: boolean;
}

export interface ParseImportedIndicatorOptions {
  /** 未来开放独立副图公式时可设为 true；当前默认仅允许主图叠加。 */
  allowSeparate?: boolean;
}

function stableStringHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/** 按标题（忽略大小写与首尾空格）生成稳定 ID，同名再次导入自动覆盖旧版。 */
export function importedIndicatorId(title: string): string {
  return `quant-imported-${stableStringHash(title.trim().toLowerCase())}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 单点构建统一指标运行器：校验器与图表渲染层共用同一严格解析器。
 */
export function buildImportedIndicatorRunner(
  spec: QuantIndicatorJson,
  semanticColors?: IndicatorSemanticColors,
): QuantIndicatorRunner {
  return buildQuantIndicatorRunner(spec, semanticColors);
}

/**
 * 320 根确定性合成日 K，用于在导入与 CLI 自检时提前暴露公式运行时错误
 * （例如拼错函数名、参数类型错误、非法引用等）。
 */
export function createValidationBars(): Bar[] {
  const bars: Bar[] = [];
  for (let index = 0; index < 320; index += 1) {
    const close = 20 + Math.sin(index / 7) * 1.4 + Math.cos(index / 17) * 0.7 + index * 0.012;
    const previousClose = bars[index - 1]?.close ?? close - 0.1;
    const open = previousClose;
    const spread = 0.25 + Math.abs(Math.sin(index / 3)) * 0.2;
    bars.push({
      time: 1_700_000_000 + index * 86_400,
      open,
      high: Math.max(open, close) + spread,
      low: Math.min(open, close) - spread,
      close,
      volume: 100_000 + (index % 7) * 25_000 + (index % 11 === 0 ? 350_000 : 0),
    });
  }
  return bars;
}

/**
 * 解析、校验并试算单个无代码 JSON 指标文件。
 * 若指标支持买点上下文，将自动分别在「无买点」与「有买点」双状态下试算。
 */
export function parseImportedIndicatorText(
  text: string,
  options: ParseImportedIndicatorOptions = {},
): ParsedImportedIndicator {
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > MAX_IMPORTED_INDICATOR_BYTES) {
    throw new Error(`指标文件超过 ${Math.round(MAX_IMPORTED_INDICATOR_BYTES / 1024)} KB 上限`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`JSON 格式错误：${errorMessage(error)}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('指标文件顶层必须是 JSON 对象');
  }

  const issues = checkQuantIndicatorJson(raw);
  if (issues.length > 0) {
    throw new Error(`指标文件格式错误：\n${issues.join('\n')}`);
  }

  let runner: QuantIndicatorRunner;
  try {
    runner = buildImportedIndicatorRunner(raw as QuantIndicatorJson);
  } catch (error) {
    throw new Error(`指标定义无效：${errorMessage(error)}`);
  }

  if (!runner.overlay && !options.allowSeparate) {
    throw new Error(
      '当前仅支持主图指标，请将 JSON 的 pane 设为 "price"（或输出主图价格类序列并让 overlay 为 true）',
    );
  }

  const validationBars = createValidationBars();
  try {
    // 1. 无买点纯量价态试算
    runner.calculate(validationBars, runner.definition.defaultInputs, null);
    // 2. 若支持买点联动，额外校验有买点态（覆盖 fixed / atr / hybrid 分支）
    if (runner.supportsBuyContext) {
      const sample = validationBars[150];
      const buyDate = formatWallSecDate(sample.time);
      for (const trailingMode of ['fixed', 'atr', 'hybrid'] as const) {
        runner.calculate(validationBars, runner.definition.defaultInputs, {
          buyDate,
          buyPrice: sample.open,
          trailingMode,
        });
      }
    }
  } catch (error) {
    throw new Error(`公式无法计算：${errorMessage(error)}`);
  }

  const spec = raw as QuantIndicatorJson;
  const title = String(spec.title).trim();
  return {
    id: importedIndicatorId(title),
    title,
    spec,
    definition: runner.definition,
    runner,
    overlay: runner.overlay,
    supportsBuyContext: runner.supportsBuyContext,
    usesSemanticColors: runner.usesSemanticColors,
  };
}

function isImportedIndicatorRecord(value: unknown): value is ImportedIndicatorRecord {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ImportedIndicatorRecord>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.title === 'string' &&
    candidate.title.trim().length > 0 &&
    typeof candidate.fileName === 'string' &&
    typeof candidate.importedAt === 'number' &&
    Number.isFinite(candidate.importedAt) &&
    Boolean(candidate.spec) &&
    typeof candidate.spec === 'object' &&
    !Array.isArray(candidate.spec)
  );
}

export function readImportedIndicatorState(raw: string | null): ImportedIndicatorState {
  const empty: ImportedIndicatorState = { records: [], activeId: null };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as { records?: unknown; activeId?: unknown };
    if (!parsed || typeof parsed !== 'object') return empty;
    const records = Array.isArray(parsed.records)
      ? parsed.records.filter(isImportedIndicatorRecord).slice(0, MAX_IMPORTED_INDICATORS)
      : [];
    const activeId =
      typeof parsed.activeId === 'string' && records.some((record) => record.id === parsed.activeId)
        ? parsed.activeId
        : null;
    return { records, activeId };
  } catch {
    return empty;
  }
}
