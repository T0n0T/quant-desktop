// src/utils/quantIndicatorRunner.ts
// 统一无代码 JSON 指标运行器（基于 oakscriptjs@0.29.0 公开原语）：
// - 100% 向下兼容标准 oakscriptjs JSON（$schema/title/shortTitle/pane/inputs/values/plots/levels/fills/signals/background/barColors）
// - 可选 QuantDesktop 持仓买点扩展（全部可选，不写即标准 JSON）：
//   1. 自动注入只读买点上下文变量（仅日 K 且用户设了买点时激活）：
//      has_buy, is_buy_bar, buy_price, hold_age, peak_close, entry_trailing_mode
//   2. `values` 支持条件锁存对象：{ latch, when, resetWhen?, default? }（彻底消除 60 根分块查表）
//   3. 可选顶层 `position` 状态机：{ tPlusOne?, clearWhen, clearPrice?, reduceWhen?, reduceOnce? }
//      自动输出 pos_in, pos_holding_after, pos_clear, pos_reduce, pos_remaining 与运行摘要
//   4. 可选顶层 `priceLines` 动态水平参考线：[{ title, value, when?, color?, style? }]
//   5. 可选语义色令牌 `"up"` / `"down"`：随宿主涨跌配色（红涨绿跌 / 绿涨红跌）与深浅主题动态解析

import type { Bar } from 'oakscriptjs';
import {
  ScriptError,
  Series,
  alertcondition,
  barcolor,
  bgcolor,
  close,
  color,
  defineIndicator,
  evaluateFormula,
  fill,
  hline,
  indicator,
  input,
  plot,
  plotshape,
  seriesOf,
  type FormulaVariables,
  type IndicatorCalculation,
  type IndicatorDefinition,
  type JsonColorRule,
  type JsonFill,
  type JsonInput,
  type JsonLevel,
  type JsonPlot,
  type JsonSignal,
} from 'oakscriptjs/script';
import { formatWallSecDate } from './klineTime.ts';

export type TrailingStopMode = 'fixed' | 'atr' | 'hybrid';

export interface BuyPointContext {
  /** 买入日期 YYYY-MM-DD */
  buyDate: string;
  /** 买入价（前复权口径） */
  buyPrice: number;
  /** 止盈回撤距离口径（供公式通过 entry_trailing_mode 读取） */
  trailingMode: TrailingStopMode;
}

export interface QuantLatchSpec {
  latch: string;
  when: string;
  resetWhen?: string;
  default?: number;
}

export type QuantValueSpec = string | QuantLatchSpec;

export interface QuantPositionSpec {
  tPlusOne?: boolean;
  clearWhen: string;
  clearPrice?: string;
  reduceWhen?: string;
  reduceOnce?: boolean;
}

export interface QuantPriceLineSpec {
  title: string;
  value: string;
  when?: string;
  color?: string;
  style?: 'solid' | 'dashed' | 'dotted';
}

export interface QuantIndicatorJson {
  $schema?: string;
  title: string;
  shortTitle?: string;
  pane?: 'price' | 'separate' | 'auto';
  inputs?: Record<string, JsonInput>;
  values?: Record<string, QuantValueSpec>;
  position?: QuantPositionSpec;
  plots?: JsonPlot[];
  levels?: JsonLevel[];
  priceLines?: QuantPriceLineSpec[];
  fills?: JsonFill[];
  signals?: JsonSignal[];
  background?: JsonColorRule[];
  barColors?: JsonColorRule[];
}

export interface ResolvedPriceLine {
  title: string;
  price: number;
  color: string;
  style: 'solid' | 'dashed' | 'dotted';
}

export interface IndicatorPositionEvent {
  type: 'reduce' | 'clear';
  time: number;
  date: string;
  barIndex: number;
  price: number;
  labels: string[];
}

export type BuyMatchStatus = 'none' | 'before_loaded' | 'after_latest' | 'matched';

export interface BuyBarMatch {
  status: BuyMatchStatus;
  buyBarIndex: number | null;
  buyBarTime: number | null;
  matchedBuyDate: string | null;
}

export interface IndicatorRuntimeSummary {
  supportsBuyContext: boolean;
  matchStatus: BuyMatchStatus;
  buyBarIndex: number | null;
  matchedBuyDate: string | null;
  buyPrice: number | null;
  age: number;
  positionStatus: 'unmanaged' | 'holding' | 'reduced' | 'cleared';
  remainingPosition: 1 | 0.5 | 0 | null;
  pnlPct: number | null;
  peakClose: number | null;
  reduceEvent: IndicatorPositionEvent | null;
  clearEvent: IndicatorPositionEvent | null;
  priceLines: ResolvedPriceLine[];
}

export interface IndicatorSemanticColors {
  up: string;
  down: string;
}

export interface QuantIndicatorRunner {
  readonly definition: IndicatorDefinition;
  readonly overlay: boolean;
  readonly supportsBuyContext: boolean;
  readonly usesSemanticColors: boolean;
  calculate(
    bars: Bar[],
    inputs?: Record<string, unknown>,
    buyContext?: BuyPointContext | null,
    semanticColors?: IndicatorSemanticColors,
  ): {
    result: IndicatorCalculation;
    summary: IndicatorRuntimeSummary;
  };
}

/** 未传宿主色板时（如 CLI 校验脚本）的默认语义色：A 股深色主题红涨绿跌。 */
const DEFAULT_SEMANTIC_COLORS: IndicatorSemanticColors = {
  up: '#f6465d',
  down: '#0ecb81',
};

const COLOR_NAMES = [
  'aqua',
  'black',
  'blue',
  'fuchsia',
  'gray',
  'green',
  'lime',
  'maroon',
  'navy',
  'olive',
  'orange',
  'purple',
  'red',
  'silver',
  'teal',
  'white',
  'yellow',
] as const;

const COLOR_MAP: Record<string, string> = Object.fromEntries(
  COLOR_NAMES.map((name) => [name, (color as unknown as Record<string, string>)[name]]),
);

const SHAPES = [
  'triangleup',
  'triangledown',
  'arrowup',
  'arrowdown',
  'circle',
  'square',
  'diamond',
  'cross',
  'xcross',
  'flag',
  'labelup',
  'labeldown',
] as const;

const POSITIONS: Record<string, 'abovebar' | 'belowbar' | 'top' | 'bottom'> = {
  above: 'abovebar',
  below: 'belowbar',
  top: 'top',
  bottom: 'bottom',
};

const STYLES = ['line', 'histogram', 'columns', 'area', 'circles', 'stepline', 'cross'] as const;
const LINE_STYLES = ['solid', 'dashed', 'dotted'] as const;
const SOURCES = ['open', 'high', 'low', 'close', 'volume', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'] as const;

const RESERVED_CONTEXT_NAMES = new Set([
  'has_buy',
  'is_buy_bar',
  'buy_price',
  'hold_age',
  'peak_close',
  'entry_trailing_mode',
  'pos_in',
  'pos_holding_after',
  'pos_clear',
  'pos_reduce',
  'pos_remaining',
]);

const BUY_CONTEXT_REGEX = /\b(has_buy|is_buy_bar|buy_price|hold_age|peak_close|entry_trailing_mode)\b/;

const KEYS = {
  indicator: [
    '$schema',
    'title',
    'shortTitle',
    'pane',
    'inputs',
    'values',
    'position',
    'plots',
    'levels',
    'priceLines',
    'fills',
    'signals',
    'background',
    'barColors',
  ],
  input: ['default', 'title', 'type', 'min', 'max', 'step', 'options', 'tooltip', 'group'],
  latch: ['latch', 'when', 'resetWhen', 'default'],
  position: ['tPlusOne', 'clearWhen', 'clearPrice', 'reduceWhen', 'reduceOnce'],
  plot: ['title', 'value', 'color', 'colorWhen', 'width', 'style'],
  colorWhen: ['when', 'color', 'else'],
  level: ['title', 'value', 'color', 'style'],
  priceLine: ['title', 'value', 'when', 'color', 'style'],
  fill: ['between', 'color', 'opacity'],
  signal: ['title', 'when', 'shape', 'position', 'color', 'text', 'size', 'alert'],
  rule: ['title', 'when', 'color', 'opacity'],
} as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isColorString(v: string): boolean {
  const s = v.trim();
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) return true;
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(s)) {
    return true;
  }
  return false;
}

function isSemanticColorToken(v: unknown): v is 'up' | 'down' {
  if (typeof v !== 'string') return false;
  const lower = v.trim().toLowerCase();
  return lower === 'up' || lower === 'down';
}

export function resolveIndicatorColor(
  v: unknown,
  semanticColors: IndicatorSemanticColors = DEFAULT_SEMANTIC_COLORS,
): string | undefined {
  if (typeof v !== 'string') return undefined;
  const lower = v.trim().toLowerCase();
  if (lower === 'up') return semanticColors.up;
  if (lower === 'down') return semanticColors.down;
  if (lower in COLOR_MAP) return COLOR_MAP[lower];
  return isColorString(v) ? v.trim() : undefined;
}

export function specUsesSemanticColors(spec: QuantIndicatorJson): boolean {
  for (const v of Object.values(spec.inputs ?? {})) {
    if (isObject(v) && v.type === 'color' && isSemanticColorToken(v.default)) return true;
  }
  for (const p of spec.plots ?? []) {
    if (isSemanticColorToken(p.color)) return true;
    if (isSemanticColorToken(p.colorWhen?.color) || isSemanticColorToken(p.colorWhen?.else)) {
      return true;
    }
  }
  for (const l of spec.levels ?? []) {
    if (isSemanticColorToken(l.color)) return true;
  }
  for (const pl of spec.priceLines ?? []) {
    if (isSemanticColorToken(pl.color)) return true;
  }
  for (const f of spec.fills ?? []) {
    if (isSemanticColorToken(f.color)) return true;
  }
  for (const s of spec.signals ?? []) {
    if (isSemanticColorToken(s.color)) return true;
  }
  for (const r of spec.background ?? []) {
    if (isSemanticColorToken(r.color)) return true;
  }
  for (const r of spec.barColors ?? []) {
    if (isSemanticColorToken(r.color)) return true;
  }
  return false;
}

function isTruthy(v: number | undefined): boolean {
  return v !== undefined && Number.isFinite(v) && v !== 0;
}

/**
 * 将用户的买入日期 YYYY-MM-DD 匹配到已加载的日 K 序列。
 * 若日期落在节假日/停牌日，顺延匹配首个 >= buyDate 的交易日。
 */
export function matchBuyBar(
  bars: readonly { time: number }[],
  buyContext: BuyPointContext | null | undefined,
): BuyBarMatch {
  if (
    !buyContext ||
    bars.length === 0 ||
    !buyContext.buyDate ||
    !Number.isFinite(buyContext.buyPrice) ||
    buyContext.buyPrice <= 0
  ) {
    return { status: 'none', buyBarIndex: null, buyBarTime: null, matchedBuyDate: null };
  }
  const firstDate = formatWallSecDate(bars[0].time);
  const lastDate = formatWallSecDate(bars[bars.length - 1].time);
  if (buyContext.buyDate < firstDate) {
    return { status: 'before_loaded', buyBarIndex: null, buyBarTime: null, matchedBuyDate: null };
  }
  if (buyContext.buyDate > lastDate) {
    return { status: 'after_latest', buyBarIndex: null, buyBarTime: null, matchedBuyDate: null };
  }
  for (let i = 0; i < bars.length; i += 1) {
    const d = formatWallSecDate(bars[i].time);
    if (d >= buyContext.buyDate) {
      return {
        status: 'matched',
        buyBarIndex: i,
        buyBarTime: bars[i].time,
        matchedBuyDate: d,
      };
    }
  }
  return { status: 'after_latest', buyBarIndex: null, buyBarTime: null, matchedBuyDate: null };
}

export function specUsesBuyContext(spec: QuantIndicatorJson): boolean {
  if (spec.position) return true;
  const strings: string[] = [];
  for (const v of Object.values(spec.values ?? {})) {
    if (typeof v === 'string') strings.push(v);
    else if (isObject(v)) {
      if (typeof v.latch === 'string') strings.push(v.latch);
      if (typeof v.when === 'string') strings.push(v.when);
      if (typeof v.resetWhen === 'string') strings.push(v.resetWhen);
    }
  }
  for (const p of spec.plots ?? []) {
    strings.push(p.value);
    if (p.colorWhen?.when) strings.push(p.colorWhen.when);
  }
  for (const pl of spec.priceLines ?? []) {
    strings.push(pl.value);
    if (pl.when) strings.push(pl.when);
  }
  for (const s of spec.signals ?? []) strings.push(s.when);
  for (const r of spec.background ?? []) strings.push(r.when);
  for (const r of spec.barColors ?? []) strings.push(r.when);
  return strings.some((text) => BUY_CONTEXT_REGEX.test(text));
}

/**
 * 严格校验 QuantDesktop 无代码 JSON 指标（兼容标准 oakscriptjs JSON + 可选持仓扩展）。
 */
export function checkQuantIndicatorJson(spec: unknown): string[] {
  const errors: string[] = [];
  const err = (where: string, msg: string) => errors.push(`${where}: ${msg}`);

  if (!isObject(spec)) {
    return ['the indicator is a JSON object: { "title": "...", "plots": [...] }.'];
  }

  const checkKeys = (
    where: string,
    obj: Record<string, unknown>,
    kind: keyof typeof KEYS,
    required: readonly string[] = [],
  ) => {
    const allowed: readonly string[] = KEYS[kind];
    for (const k of Object.keys(obj)) {
      if (!allowed.includes(k)) {
        err(where, `there is no field "${k}". The fields are: ${allowed.join(', ')}.`);
      }
    }
    for (const req of required) {
      if (obj[req] === undefined) err(where, `"${req}" is missing.`);
    }
  };

  const checkText = (where: string, v: unknown, name: string) => {
    if (v !== undefined && (typeof v !== 'string' || !v.trim())) {
      err(where, `"${name}" must be a non-empty string.`);
    }
  };

  const checkOneOf = (where: string, v: unknown, name: string, allowed: readonly string[]) => {
    if (v !== undefined && (typeof v !== 'string' || !allowed.includes(v))) {
      err(where, `"${name}" must be one of ${allowed.map((x) => `"${x}"`).join(', ')}.`);
    }
  };

  const checkColor = (where: string, v: unknown, name: string) => {
    if (v !== undefined && resolveIndicatorColor(v) === undefined) {
      err(
        where,
        `"${name}" ${JSON.stringify(v)} is not a valid colour (named colour, "up", "down", "#rrggbb" or "rgba(...)").`,
      );
    }
  };

  const checkOpacity = (where: string, v: unknown) => {
    if (v !== undefined && !(typeof v === 'number' && v >= 0 && v <= 1)) {
      err(where, `"opacity" must be between 0 and 1.`);
    }
  };

  checkKeys('indicator', spec, 'indicator', ['title']);
  checkText('indicator', spec.title, 'title');
  checkText('indicator', spec.shortTitle, 'shortTitle');
  checkOneOf('indicator', spec.pane, 'pane', ['price', 'separate', 'auto']);

  const names = new Set<string>();
  const registerName = (where: string, id: string) => {
    if (!/^[A-Za-z_]\w*$/.test(id)) {
      err(where, `the name "${id}" must contain letters, digits and _ only and not start with a digit.`);
    }
    if (RESERVED_CONTEXT_NAMES.has(id.toLowerCase())) {
      err(where, `the name "${id}" is reserved for host buy-point/position context.`);
    }
    if (names.has(id)) {
      err(where, `the name "${id}" is used twice.`);
    }
    names.add(id);
  };

  if (spec.inputs !== undefined) {
    if (!isObject(spec.inputs)) {
      err('inputs', 'the settings must be an object: { "length": 14 }.');
    } else {
      for (const [id, v] of Object.entries(spec.inputs)) {
        const where = `inputs.${id}`;
        registerName(where, id);
        if (isObject(v)) {
          checkKeys(where, v, 'input', ['default']);
          checkOneOf(where, v.type, 'type', ['int', 'float', 'bool', 'text', 'source', 'color']);
          if (v.type === 'source' && !SOURCES.includes(v.default as (typeof SOURCES)[number])) {
            err(where, `a source must be one of ${SOURCES.join(', ')}.`);
          }
          if (v.type === 'color') checkColor(where, v.default, 'default');
          if (v.options !== undefined && (!Array.isArray(v.options) || !v.options.includes(v.default))) {
            err(where, '"options" must be a list containing default.');
          }
          for (const numKey of ['min', 'max', 'step'] as const) {
            if (v[numKey] !== undefined && typeof v[numKey] !== 'number') {
              err(where, `"${numKey}" must be a number.`);
            }
          }
        } else if (!['number', 'boolean', 'string'].includes(typeof v)) {
          err(where, 'a setting must be a number, boolean, string, or { "default": ... }.');
        }
      }
    }
  }

  if (spec.values !== undefined) {
    if (!isObject(spec.values)) {
      err('values', 'must be an object of formulas or latch descriptors.');
    } else {
      for (const [id, v] of Object.entries(spec.values)) {
        const where = `values.${id}`;
        registerName(where, id);
        if (typeof v === 'string') {
          checkText(where, v, 'formula');
        } else if (isObject(v)) {
          checkKeys(where, v, 'latch', ['latch', 'when']);
          checkText(where, v.latch, 'latch');
          checkText(where, v.when, 'when');
          checkText(where, v.resetWhen, 'resetWhen');
          if (v.default !== undefined && (typeof v.default !== 'number' || !Number.isFinite(v.default))) {
            err(where, '"default" must be a finite number.');
          }
        } else {
          err(where, 'must be a formula string or { "latch": "...", "when": "..." }.');
        }
      }
    }
  }

  if (spec.position !== undefined) {
    if (!isObject(spec.position)) {
      err('position', 'must be an object: { "clearWhen": "..." }.');
    } else {
      checkKeys('position', spec.position, 'position', ['clearWhen']);
      checkText('position', spec.position.clearWhen, 'clearWhen');
      checkText('position', spec.position.clearPrice, 'clearPrice');
      checkText('position', spec.position.reduceWhen, 'reduceWhen');
      if (spec.position.tPlusOne !== undefined && typeof spec.position.tPlusOne !== 'boolean') {
        err('position', '"tPlusOne" must be a boolean.');
      }
      if (spec.position.reduceOnce !== undefined && typeof spec.position.reduceOnce !== 'boolean') {
        err('position', '"reduceOnce" must be a boolean.');
      }
    }
  }

  const checkList = (key: string, fn: (where: string, item: Record<string, unknown>) => void) => {
    const v = spec[key];
    if (v === undefined) return;
    if (!Array.isArray(v)) {
      err(key, 'must be an array.');
      return;
    }
    v.forEach((item, idx) => {
      if (isObject(item)) fn(`${key}[${idx}]`, item);
      else err(`${key}[${idx}]`, 'must be an object.');
    });
  };

  checkList('plots', (w, o) => {
    checkKeys(w, o, 'plot', ['title', 'value']);
    checkText(w, o.title, 'title');
    checkText(w, o.value, 'value');
    checkColor(w, o.color, 'color');
    checkOneOf(w, o.style, 'style', STYLES);
    if (o.width !== undefined && !(typeof o.width === 'number' && o.width >= 1 && o.width <= 4)) {
      err(w, '"width" must be 1 to 4.');
    }
    if (o.colorWhen !== undefined) {
      if (!isObject(o.colorWhen)) {
        err(w, '"colorWhen" must be { "when": "...", "color": "...", "else": "..." }.');
      } else {
        checkKeys(`${w}.colorWhen`, o.colorWhen, 'colorWhen', ['when', 'color']);
        checkText(`${w}.colorWhen`, o.colorWhen.when, 'when');
        checkColor(`${w}.colorWhen`, o.colorWhen.color, 'color');
        checkColor(`${w}.colorWhen`, o.colorWhen.else, 'else');
      }
    }
  });

  checkList('levels', (w, o) => {
    checkKeys(w, o, 'level', ['value']);
    if (o.value !== undefined && typeof o.value !== 'number') err(w, '"value" must be a number.');
    checkColor(w, o.color, 'color');
    checkOneOf(w, o.style, 'style', LINE_STYLES);
  });

  checkList('priceLines', (w, o) => {
    checkKeys(w, o, 'priceLine', ['title', 'value']);
    checkText(w, o.title, 'title');
    checkText(w, o.value, 'value');
    checkText(w, o.when, 'when');
    checkColor(w, o.color, 'color');
    checkOneOf(w, o.style, 'style', LINE_STYLES);
  });

  checkList('fills', (w, o) => {
    checkKeys(w, o, 'fill', ['between', 'color']);
    if (
      o.between !== undefined &&
      !(Array.isArray(o.between) && o.between.length === 2 && o.between.every((x) => typeof x === 'string'))
    ) {
      err(w, '"between" must be two plot or level titles.');
    }
    checkColor(w, o.color, 'color');
    checkOpacity(w, o.opacity);
  });

  checkList('signals', (w, o) => {
    checkKeys(w, o, 'signal', ['title', 'when']);
    checkText(w, o.title, 'title');
    checkText(w, o.when, 'when');
    checkOneOf(w, o.shape, 'shape', SHAPES);
    checkOneOf(w, o.position, 'position', Object.keys(POSITIONS));
    checkOneOf(w, o.size, 'size', ['tiny', 'small', 'normal', 'large', 'huge']);
    checkColor(w, o.color, 'color');
    if (o.alert !== undefined && typeof o.alert !== 'boolean' && typeof o.alert !== 'string') {
      err(w, '"alert" must be boolean or string.');
    }
  });

  for (const key of ['background', 'barColors'] as const) {
    checkList(key, (w, o) => {
      checkKeys(w, o, 'rule', ['when', 'color']);
      checkText(w, o.when, 'when');
      checkColor(w, o.color, 'color');
      checkOpacity(w, o.opacity);
    });
  }

  return errors;
}

const faded = (c: string, opacity: number) => (opacity >= 1 ? c : color.fade(c, 1 - opacity));

const slugName = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, '_$1') || 'plot';

function withTexts(text: string, texts: Record<string, string>): string {
  return text.replace(/\b([A-Za-z_]\w*)\s*(==|!=|=)\s*"([^"]*)"/g, (all, id, op, value) => {
    if (!(id in texts)) return all;
    const same = texts[id] === value;
    return op === '!=' ? (same ? '0' : '1') : same ? '1' : '0';
  });
}

function asSeriesOf(v: Series | number): Series {
  return typeof v === 'number' ? Series.constant(close.barData, v) : v;
}

function toNumericArray(v: Series | number, length: number): number[] {
  if (typeof v === 'number') return new Array<number>(length).fill(v);
  return v.toArray();
}

function declareInput(
  id: string,
  raw: JsonInput,
  semanticColors: IndicatorSemanticColors,
): unknown {
  const o = isObject(raw) ? raw : { default: raw };
  const title = (typeof o.title === 'string' ? o.title : undefined) ?? id;
  const common = {
    id,
    ...(typeof o.tooltip === 'string' ? { tooltip: o.tooltip } : {}),
    ...(typeof o.group === 'string' ? { group: o.group } : {}),
  };
  const d = o.default;
  const type =
    (typeof o.type === 'string' ? o.type : undefined) ??
    (typeof d === 'boolean'
      ? 'bool'
      : typeof d === 'number'
        ? Number.isInteger(d) && !(typeof o.step === 'number' && !Number.isInteger(o.step))
          ? 'int'
          : 'float'
        : 'text');
  const numeric = {
    ...common,
    ...(typeof o.min === 'number' ? { minval: o.min } : {}),
    ...(typeof o.max === 'number' ? { maxval: o.max } : {}),
    ...(typeof o.step === 'number' ? { step: o.step } : {}),
    ...(Array.isArray(o.options) ? { options: o.options } : {}),
  };
  switch (type) {
    case 'int':
      return input.int(Number(d), title, numeric as Parameters<typeof input.int>[2]);
    case 'float':
      return input.float(Number(d), title, numeric as Parameters<typeof input.float>[2]);
    case 'bool':
      return input.bool(Boolean(d), title, common);
    case 'source':
      return input.source(d as Parameters<typeof input.source>[0], title, common);
    case 'color':
      return input.color(resolveIndicatorColor(d, semanticColors) ?? '#2962FF', title, common);
    default:
      return input.string(String(d), title, {
        ...common,
        ...(Array.isArray(o.options) ? { options: o.options.map(String) } : {}),
      });
  }
}

function createEmptySummary(supportsBuyContext: boolean): IndicatorRuntimeSummary {
  return {
    supportsBuyContext,
    matchStatus: 'none',
    buyBarIndex: null,
    matchedBuyDate: null,
    buyPrice: null,
    age: -1,
    positionStatus: 'unmanaged',
    remainingPosition: null,
    pnlPct: null,
    peakClose: null,
    reduceEvent: null,
    clearEvent: null,
    priceLines: [],
  };
}

/**
 * 构建统一无代码 JSON 指标运行器（支持宿主实时注入买点上下文与语义色板）。
 */
export function buildQuantIndicatorRunner(
  spec: QuantIndicatorJson,
  defaultSemanticColors?: IndicatorSemanticColors,
): QuantIndicatorRunner {
  const errors = checkQuantIndicatorJson(spec);
  if (errors.length > 0) {
    throw new ScriptError(`指标文件格式错误：\n${errors.join('\n')}`);
  }

  const supportsBuyContext = specUsesBuyContext(spec);
  const usesSemanticColors = specUsesSemanticColors(spec);
  const fallbackSemanticColors = defaultSemanticColors ?? DEFAULT_SEMANTIC_COLORS;
  let activeSemanticColors: IndicatorSemanticColors = fallbackSemanticColors;
  let activeBuyContext: BuyPointContext | null = null;
  let lastSummary: IndicatorRuntimeSummary = createEmptySummary(supportsBuyContext);

  const body = () => {
    indicator(spec.title, {
      ...(spec.shortTitle ? { shorttitle: spec.shortTitle } : {}),
      pane: spec.pane ?? 'auto',
    });

    const barList = close.barData.bars;
    const n = barList.length;
    const match = matchBuyBar(barList, activeBuyContext);
    const matched = match.status === 'matched' && match.buyBarIndex !== null && activeBuyContext !== null;
    const buyIdx = matched ? match.buyBarIndex! : -1;
    const buyPriceVal = matched ? activeBuyContext!.buyPrice : 0;

    // 1. 注入宿主买点上下文序列
    const hasBuyArr = new Array<number>(n).fill(matched ? 1 : 0);
    const isBuyBarArr = new Array<number>(n).fill(0);
    const buyPriceArr = new Array<number>(n).fill(buyPriceVal);
    const holdAgeArr = new Array<number>(n).fill(-1);
    const peakCloseArr = new Array<number>(n).fill(0);

    if (matched) {
      isBuyBarArr[buyIdx] = 1;
      let peak = barList[buyIdx].close;
      for (let i = buyIdx; i < n; i += 1) {
        holdAgeArr[i] = i - buyIdx;
        if (barList[i].close > peak) peak = barList[i].close;
        peakCloseArr[i] = peak;
      }
    }

    const vars: FormulaVariables = {
      has_buy: seriesOf(hasBuyArr),
      is_buy_bar: seriesOf(isBuyBarArr),
      buy_price: seriesOf(buyPriceArr),
      hold_age: seriesOf(holdAgeArr),
      peak_close: seriesOf(peakCloseArr),
    };
    const texts: Record<string, string> = {
      entry_trailing_mode: activeBuyContext?.trailingMode ?? 'fixed',
    };

    // 2. 声明 inputs
    for (const [id, rawInput] of Object.entries(spec.inputs ?? {})) {
      const value = declareInput(id, rawInput, activeSemanticColors);
      if (typeof value === 'string') {
        texts[id] = value;
      } else if (value !== undefined) {
        vars[id] = value as Series | number | boolean;
      }
    }

    const calc = (text: string, where: string): Series | number => {
      try {
        return evaluateFormula(withTexts(text, texts), vars);
      } catch (err) {
        if (err instanceof ScriptError) {
          throw new ScriptError(`${where}: ${err.message}`);
        }
        throw err;
      }
    };

    // 3. 按声明顺序求值 values（支持普通公式与条件锁存 latch）
    for (const [id, valSpec] of Object.entries(spec.values ?? {})) {
      if (typeof valSpec === 'string') {
        vars[id] = calc(valSpec, `values.${id}`);
      } else {
        const defaultVal = valSpec.default ?? 0;
        const valArr = toNumericArray(calc(valSpec.latch, `values.${id}.latch`), n);
        const whenArr = toNumericArray(calc(valSpec.when, `values.${id}.when`), n);
        const resetArr = valSpec.resetWhen
          ? toNumericArray(calc(valSpec.resetWhen, `values.${id}.resetWhen`), n)
          : null;
        const out = new Array<number>(n);
        let latched = defaultVal;
        for (let i = 0; i < n; i += 1) {
          if (resetArr && isTruthy(resetArr[i])) {
            latched = defaultVal;
          }
          if (isTruthy(whenArr[i])) {
            const candidate = valArr[i];
            if (Number.isFinite(candidate)) {
              latched = candidate;
            }
          }
          out[i] = latched;
        }
        vars[id] = seriesOf(out);
      }
    }

    // 4. 可选声明式持仓退出状态机（T+1、清仓优先、首次减半后继续监控剩余半仓）
    const posInArr = new Array<number>(n).fill(0);
    const posHoldingAfterArr = new Array<number>(n).fill(0);
    const posClearArr = new Array<number>(n).fill(0);
    const posReduceArr = new Array<number>(n).fill(0);
    const posRemainingArr = new Array<number>(n).fill(0);

    let positionStatus: IndicatorRuntimeSummary['positionStatus'] = 'unmanaged';
    let remainingFinal: 1 | 0.5 | 0 | null = null;
    let reduceEvent: IndicatorPositionEvent | null = null;
    let clearEvent: IndicatorPositionEvent | null = null;

    if (spec.position) {
      const tPlusOne = spec.position.tPlusOne !== false;
      const reduceOnce = spec.position.reduceOnce !== false;
      const clearArr = toNumericArray(calc(spec.position.clearWhen, 'position.clearWhen'), n);
      const clearPriceArr = spec.position.clearPrice
        ? toNumericArray(calc(spec.position.clearPrice, 'position.clearPrice'), n)
        : null;
      const reduceArr = spec.position.reduceWhen
        ? toNumericArray(calc(spec.position.reduceWhen, 'position.reduceWhen'), n)
        : null;

      if (matched) {
        let remaining: 1 | 0.5 | 0 = 1;
        for (let i = buyIdx; i < n; i += 1) {
          posInArr[i] = 1;
          const canExit = i > buyIdx || !tPlusOne;
          if (canExit && isTruthy(clearArr[i])) {
            posClearArr[i] = 1;
            remaining = 0;
            posHoldingAfterArr[i] = 0;
            posRemainingArr[i] = 0;
            const px =
              clearPriceArr && Number.isFinite(clearPriceArr[i]) && clearPriceArr[i] > 0
                ? clearPriceArr[i]
                : barList[i].close;
            clearEvent = {
              type: 'clear',
              time: barList[i].time,
              date: formatWallSecDate(barList[i].time),
              barIndex: i,
              price: px,
              labels: [],
            };
            break;
          }
          if (
            canExit &&
            reduceArr &&
            isTruthy(reduceArr[i]) &&
            (!reduceOnce || remaining === 1)
          ) {
            posReduceArr[i] = 1;
            remaining = 0.5;
            posHoldingAfterArr[i] = 1;
            posRemainingArr[i] = 0.5;
            reduceEvent = {
              type: 'reduce',
              time: barList[i].time,
              date: formatWallSecDate(barList[i].time),
              barIndex: i,
              price: barList[i].close,
              labels: [],
            };
            continue;
          }
          posHoldingAfterArr[i] = 1;
          posRemainingArr[i] = remaining;
        }
        remainingFinal = remaining;
        positionStatus =
          remaining === 0 ? 'cleared' : remaining === 0.5 ? 'reduced' : 'holding';
      }
    }

    vars.pos_in = seriesOf(posInArr);
    vars.pos_holding_after = seriesOf(posHoldingAfterArr);
    vars.pos_clear = seriesOf(posClearArr);
    vars.pos_reduce = seriesOf(posReduceArr);
    vars.pos_remaining = seriesOf(posRemainingArr);

    // 5. plots / levels / fills
    const colorOf = (v: unknown) => resolveIndicatorColor(v, activeSemanticColors);
    const handles = new Map<string, ReturnType<typeof plot> | ReturnType<typeof hline>>();
    (spec.plots ?? []).forEach((p, k) => {
      const value = calc(p.value, `plots[${k}]`);
      const fixed = p.color !== undefined ? colorOf(p.color) : undefined;
      const perBar = p.colorWhen
        ? color.when(
            asSeriesOf(calc(p.colorWhen.when, `plots[${k}].colorWhen`)),
            colorOf(p.colorWhen.color) ?? '#2962FF',
            p.colorWhen.else !== undefined ? colorOf(p.colorWhen.else) : undefined,
          )
        : undefined;
      handles.set(
        p.title,
        plot(value, p.title, {
          ...(perBar ? { color: perBar as string[] } : fixed ? { color: fixed } : {}),
          ...(p.width ? { linewidth: p.width } : {}),
          ...(p.style ? { style: p.style as Parameters<typeof plot>[2] extends infer O ? O extends { style?: infer S } ? S : never : never } : {}),
        }),
      );
      vars[slugName(p.title)] ??= value;
    });

    (spec.levels ?? []).forEach((l) => {
      const title = l.title ?? String(l.value);
      handles.set(
        title,
        hline(l.value, title, {
          ...(l.color ? { color: colorOf(l.color) } : {}),
          ...(l.style ? { linestyle: l.style } : {}),
        }),
      );
    });

    (spec.fills ?? []).forEach((f, k) => {
      const [a, b] = f.between.map((t) => {
        const h = handles.get(t);
        if (!h) {
          throw new ScriptError(`fills[${k}]: there is no plot or level titled "${t}".`);
        }
        return h;
      });
      if (a.kind !== b.kind) {
        throw new ScriptError(`fills[${k}]: a fill must be between two plots or two levels.`);
      }
      fill(a as Parameters<typeof fill>[0], b as Parameters<typeof fill>[1], {
        color: faded(colorOf(f.color) ?? '#2962FF', f.opacity ?? 0.15),
      });
    });

    // 6. signals（同时记录命中在 reduce / clear 所在 K 线的标签供弹窗摘要展示）
    (spec.signals ?? []).forEach((g, k) => {
      const whenSeries = asSeriesOf(calc(g.when, `signals[${k}]`));
      const position = POSITIONS[g.position ?? 'below'];
      const shape = g.shape ?? (position === 'abovebar' || position === 'top' ? 'triangledown' : 'triangleup');
      plotshape(whenSeries, g.title, {
        style: shape,
        location: position,
        ...(g.color ? { color: colorOf(g.color) } : {}),
        ...(g.text ? { text: g.text } : {}),
        ...(g.size ? { size: g.size } : {}),
      });
      if (g.alert) {
        alertcondition(whenSeries, g.title, typeof g.alert === 'string' ? g.alert : g.title);
      }

      if (clearEvent || reduceEvent) {
        const arr = whenSeries.toArray();
        const tag = g.text || g.title;
        if (clearEvent && isTruthy(arr[clearEvent.barIndex])) {
          clearEvent.labels.push(tag);
        }
        if (reduceEvent && isTruthy(arr[reduceEvent.barIndex])) {
          reduceEvent.labels.push(tag);
        }
      }
    });

    // 7. background / barColors
    (spec.background ?? []).forEach((r, k) => {
      bgcolor(
        color.when(
          asSeriesOf(calc(r.when, `background[${k}]`)),
          faded(colorOf(r.color) ?? '#2962FF', r.opacity ?? 0.15),
        ),
        { ...(r.title ? { title: r.title } : {}) },
      );
    });
    (spec.barColors ?? []).forEach((r, k) => {
      barcolor(
        color.when(
          asSeriesOf(calc(r.when, `barColors[${k}]`)),
          faded(colorOf(r.color) ?? '#2962FF', r.opacity ?? 1),
        ),
        { ...(r.title ? { title: r.title } : {}) },
      );
    });

    // 8. 可选动态参考水平线（取最新一根 K 线的生效价格）
    const resolvedPriceLines: ResolvedPriceLine[] = [];
    if (n > 0 && spec.priceLines && spec.priceLines.length > 0) {
      const lastIdx = n - 1;
      spec.priceLines.forEach((pl, k) => {
        const valArr = toNumericArray(calc(pl.value, `priceLines[${k}].value`), n);
        const whenArr = pl.when
          ? toNumericArray(calc(pl.when, `priceLines[${k}].when`), n)
          : null;
        if (whenArr && !isTruthy(whenArr[lastIdx])) return;
        const price = valArr[lastIdx];
        if (!Number.isFinite(price) || price <= 0) return;
        resolvedPriceLines.push({
          title: pl.title,
          price,
          color: colorOf(pl.color) ?? '#94a3b8',
          style: pl.style ?? 'dashed',
        });
      });
    }

    const lastIdx = n - 1;
    const endIdx = clearEvent ? clearEvent.barIndex : lastIdx;
    const refClose = clearEvent ? clearEvent.price : n > 0 ? barList[lastIdx].close : null;
    const pnlPct =
      matched && refClose !== null && buyPriceVal > 0
        ? ((refClose - buyPriceVal) / buyPriceVal) * 100
        : null;

    lastSummary = {
      supportsBuyContext,
      matchStatus: match.status,
      buyBarIndex: matched ? buyIdx : null,
      matchedBuyDate: match.matchedBuyDate,
      buyPrice: matched ? buyPriceVal : activeBuyContext?.buyPrice ?? null,
      age: matched && endIdx >= buyIdx ? endIdx - buyIdx : -1,
      positionStatus,
      remainingPosition: remainingFinal,
      pnlPct,
      peakClose: matched && endIdx >= buyIdx ? peakCloseArr[endIdx] : null,
      reduceEvent,
      clearEvent,
      priceLines: resolvedPriceLines,
    };
  };

  const definition = defineIndicator(body, {
    strict: true,
    onWarning: () => {},
  });

  // 触发一次探针以校验并缓存 overlay
  const overlay = definition.metadata.overlay;

  return {
    definition,
    overlay,
    supportsBuyContext,
    usesSemanticColors,
    calculate(bars, inputs, buyContext = null, semanticColors) {
      activeBuyContext = buyContext ?? null;
      activeSemanticColors = semanticColors ?? fallbackSemanticColors;
      lastSummary = createEmptySummary(supportsBuyContext);
      try {
        const result = definition.calculate(bars, inputs ?? definition.defaultInputs);
        return { result, summary: lastSummary };
      } finally {
        activeBuyContext = null;
        activeSemanticColors = fallbackSemanticColors;
      }
    },
  };
}
