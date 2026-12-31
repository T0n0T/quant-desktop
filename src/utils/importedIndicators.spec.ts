import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import { useImportedIndicatorsStore } from '@/stores/importedIndicators';
import { positionEntryKey, readPositionEntriesState } from '@/stores/positionEntries';
import { formatWallSecDate, parseKLineDateToWallSec } from './klineTime';
import {
  MAX_IMPORTED_INDICATOR_BYTES,
  MAX_IMPORTED_INDICATORS,
  buildImportedIndicatorRunner,
  importedIndicatorId,
  parseImportedIndicatorText,
  readImportedIndicatorState,
  type BuyPointContext,
} from './importedIndicators';

const VALID_SAMPLE = JSON.stringify({
  title: '均线交叉测试',
  pane: 'price',
  inputs: { fast: 5, slow: 10 },
  values: {
    fastMa: 'ema(close, fast)',
    slowMa: 'ema(close, slow)',
    golden: 'crossover(fastMa, slowMa)',
  },
  plots: [
    { title: 'Fast', value: 'fastMa', color: 'orange' },
    { title: 'Slow', value: 'slowMa', color: 'blue' },
  ],
  signals: [
    { title: '金叉', when: 'golden', shape: 'arrowup', position: 'below', color: 'red', text: '买' },
  ],
});

describe('parseImportedIndicatorText', () => {
  it('parses, validates and trial-runs a valid main-chart JSON indicator', () => {
    const parsed = parseImportedIndicatorText(VALID_SAMPLE);
    expect(parsed.title).toBe('均线交叉测试');
    expect(parsed.overlay).toBe(true);
    expect(parsed.supportsBuyContext).toBe(false);
    expect(parsed.id).toBe(importedIndicatorId('  均线交叉测试  '));
    expect(parsed.definition.plotConfig).toHaveLength(2);
  });

  it('rejects oversized, malformed, non-object, or unknown-field JSON', () => {
    const huge = ' '.repeat(MAX_IMPORTED_INDICATOR_BYTES + 10);
    expect(() => parseImportedIndicatorText(huge)).toThrow(/128 KB/);
    expect(() => parseImportedIndicatorText('{bad')).toThrow(/JSON 格式错误/);
    expect(() => parseImportedIndicatorText('[]')).toThrow(/JSON 对象/);
    expect(() =>
      parseImportedIndicatorText(
        JSON.stringify({ title: 'Bad Field', pane: 'price', unknownKey: 1 }),
      ),
    ).toThrow(/指标文件格式错误/);
  });

  it('rejects separate-pane indicators by default, while allowing future opt-in', () => {
    const separate = JSON.stringify({
      title: '独立RSI',
      pane: 'separate',
      values: { v: 'rsi(close, 14)' },
      plots: [{ title: 'RSI', value: 'v', color: 'purple' }],
    });
    expect(() => parseImportedIndicatorText(separate)).toThrow(/仅支持主图指标/);
    const allowed = parseImportedIndicatorText(separate, { allowSeparate: true });
    expect(allowed.overlay).toBe(false);
  });

  it('surfaces formula runtime errors during 320-bar trial calculation', () => {
    const badFormula = JSON.stringify({
      title: '非法函数',
      pane: 'price',
      values: { x: 'notARealFn(close, 5)' },
      plots: [{ title: 'X', value: 'x' }],
    });
    expect(() => parseImportedIndicatorText(badFormula)).toThrow(/公式无法计算|指标定义无效/);
  });

  it('validates every example JSON file under examples/indicators/', () => {
    const dir = resolve(process.cwd(), 'examples/indicators');
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const file of files) {
      const content = readFileSync(resolve(dir, file), 'utf8');
      const parsed = parseImportedIndicatorText(content);
      expect(parsed.overlay).toBe(true);
      expect(parsed.title.length).toBeGreaterThan(0);
    }
  });
});

describe('ashare-b2-signals.json 统一 JSON 双态校验（无买点纯量价 + 设定买点完整 6 条）', () => {
  const specText = readFileSync(
    resolve(process.cwd(), 'examples/indicators/ashare-b2-signals.json'),
    'utf8',
  );
  const parsed = parseImportedIndicatorText(specText);

  type BarInput = { open: number; high: number; low: number; close: number; volume: number };
  const START_SEC = parseKLineDateToWallSec('2026-01-01');

  function buildBars(baseCount: number, tail: BarInput[]) {
    const bars: Array<BarInput & { time: number }> = [];
    for (let i = 0; i < baseCount; i += 1) {
      const c = 15 + i * 0.1;
      bars.push({
        time: START_SEC + i * 86_400,
        open: c - 0.04,
        high: c + 0.08,
        low: c - 0.08,
        close: c,
        volume: 1000,
      });
    }
    for (const b of tail) {
      bars.push({ time: START_SEC + bars.length * 86_400, ...b });
    }
    return bars;
  }

  function runIndicator(
    bars: Array<BarInput & { time: number }>,
    buyContext: BuyPointContext | null = null,
    inputOverrides: Record<string, unknown> = {},
  ) {
    const { result, summary } = parsed.runner.calculate(
      bars,
      { ...parsed.definition.defaultInputs, ...inputOverrides },
      buyContext,
    );
    const byBar = new Map<number, string[]>();
    for (const m of result.markers ?? []) {
      const idx = Math.round((m.time - START_SEC) / 86_400);
      const list = byBar.get(idx) ?? [];
      list.push(m.text ?? '');
      byBar.set(idx, list);
    }
    return { byBar, summary };
  }

  it('无买点时自然走纯量价模式：仅输出「清仓」「减仓」，MA25 与放量半线独立生效且不画持仓参考线', () => {
    expect(parsed.supportsBuyContext).toBe(true);

    // MA25 趋势止损（无买点、无 B2）
    const maTail: BarInput[] = [
      { open: 18.8, high: 18.9, low: 17.3, close: 17.4, volume: 900 }, // 40 单日跌破不触发
      { open: 17.4, high: 17.5, low: 17.2, close: 17.3, volume: 900 }, // 41 MA25 仍上行不触发
    ];
    for (let i = 0; i < 14; i += 1) {
      const c = 16.2 - i * 0.02;
      maTail.push({ open: c + 0.05, high: c + 0.1, low: c - 0.05, close: c, volume: 800 });
    }
    const maRun = runIndicator(buildBars(40, maTail), null);
    expect(maRun.summary.priceLines).toHaveLength(0);
    expect(maRun.byBar.get(40) ?? []).not.toContain('清仓');
    expect(maRun.byBar.get(41) ?? []).not.toContain('清仓');
    const maHits = [...maRun.byBar.entries()].filter(([, labels]) => labels.includes('清仓'));
    expect(maHits).toHaveLength(1);

    // 放量阳线半线（无买点，通过 latch 覆盖旧值且每根只触发一次）
    const volBars = buildBars(40, [
      { open: 19.0, high: 19.7, low: 18.9, close: 19.6, volume: 2000 }, // 40 中点 19.3
      { open: 19.8, high: 20.7, low: 19.7, close: 20.6, volume: 2500 }, // 41 中点 20.2 覆盖 19.3
      { open: 20.5, high: 20.6, low: 19.9, close: 20.0, volume: 1000 }, // 42 跌破 20.2 -> 清仓
      { open: 20.0, high: 20.1, low: 19.7, close: 19.8, volume: 1000 }, // 43 不重复触发
      { open: 20.0, high: 21.1, low: 19.9, close: 21.0, volume: 3000 }, // 44 新中点 20.5
      { open: 20.9, high: 21.0, low: 20.3, close: 20.4, volume: 1000 }, // 45 跌破新中点 -> 再次清仓
    ]);
    const volRun = runIndicator(volBars, null);
    expect(volRun.byBar.get(42)).toContain('清仓');
    expect(volRun.byBar.get(43) ?? []).not.toContain('清仓');
    expect(volRun.byBar.get(45)).toContain('清仓');
    expect(volRun.summary.priceLines).toHaveLength(0);
  });

  it('设定买点后：T+1 禁卖，T+1 跳空低开破硬止损(-8%)按开盘价清仓；清仓后继续标记后续纯量价退出', () => {
    const bars = buildBars(30, [
      { open: 20.0, high: 20.1, low: 17.4, close: 17.5, volume: 1000 }, // 30 T日
      { open: 18.3, high: 19.3, low: 18.2, close: 19.2, volume: 1000 }, // 31 T+1 跳空破 18.4 -> 持仓清仓
      { open: 19.1, high: 19.4, low: 19.0, close: 19.3, volume: 1000 }, // 32 清仓后正常波动不重复触发
      // 33 清仓后新出现放量阳线（中点 = (19.3+20.3)/2 = 19.8）
      { open: 19.3, high: 20.4, low: 19.2, close: 20.3, volume: 2500 },
      // 34 清仓后跌破新放量阳线半线 19.8 -> 应继续标出纯量价「清仓」
      { open: 20.2, high: 20.3, low: 19.5, close: 19.6, volume: 1000 },
    ]);
    const buyDate = formatWallSecDate(bars[30].time);
    const { byBar, summary } = runIndicator(bars, {
      buyDate,
      buyPrice: 20.0,
      trailingMode: 'fixed',
    });

    expect(byBar.get(30) ?? []).not.toContain('清仓');
    expect(byBar.get(31)).toContain('清仓');
    expect(byBar.get(32) ?? []).not.toContain('清仓');
    expect(byBar.get(34)).toContain('清仓');
    expect(summary.positionStatus).toBe('cleared');
    expect(summary.clearEvent?.barIndex).toBe(31);
    expect(summary.clearEvent?.price).toBe(18.3);
    expect(summary.clearEvent?.labels).toEqual(['清仓']);
    expect(summary.priceLines).toHaveLength(0);
  });

  it('设定买点后：T+3 涨幅不足规则（恰好 +3% 通过，低于 +3% 清仓）', () => {
    const passBars = buildBars(30, [
      { open: 18.0, high: 18.2, low: 17.9, close: 18.1, volume: 1000 }, // 30 T
      { open: 18.1, high: 18.3, low: 18.0, close: 18.2, volume: 1000 }, // 31 T+1
      { open: 18.2, high: 18.5, low: 18.1, close: 18.4, volume: 1000 }, // 32 T+2
      { open: 18.4, high: 18.6, low: 18.3, close: 18.54, volume: 1000 }, // 33 T+3 (= +3.0%)
      { open: 18.5, high: 18.55, low: 18.1, close: 18.2, volume: 1000 }, // 34 T+4 (< +3%, 不再检)
    ]);
    const buyDate = formatWallSecDate(passBars[30].time);
    const passRun = runIndicator(passBars, { buyDate, buyPrice: 18.0, trailingMode: 'fixed' });
    expect(passRun.summary.positionStatus).toBe('holding');
    expect(passRun.byBar.get(33) ?? []).not.toContain('清仓');
    expect(passRun.byBar.get(34) ?? []).not.toContain('清仓');
    expect(passRun.summary.priceLines.some((l) => l.title.includes('硬止损'))).toBe(true);

    const failBars = passBars.map((b, idx) => (idx === 33 ? { ...b, close: 18.53 } : b));
    const failRun = runIndicator(failBars, { buyDate, buyPrice: 18.0, trailingMode: 'fixed' });
    expect(failRun.summary.positionStatus).toBe('cleared');
    expect(failRun.byBar.get(33)).toContain('清仓');
  });

  it('设定买点后：放量阳线半线在买入日重置并覆盖旧值，持仓期输出动态半线水平线', () => {
    const bars = buildBars(30, [
      { open: 17.9, high: 19.0, low: 17.8, close: 18.9, volume: 3000 }, // 30 买入前放量阳线（中点 18.4），买入日应重置忽略
      { open: 18.5, high: 18.7, low: 18.3, close: 18.6, volume: 1000 }, // 31 T日（缩量，无半线）
      { open: 18.6, high: 18.7, low: 18.1, close: 18.2, volume: 1000 }, // 32 T+1 收 18.2（低于买入前 18.4，不应触发清仓）
      { open: 18.3, high: 19.3, low: 18.2, close: 19.2, volume: 3000 }, // 33 T+2 新放量阳线，中点 = 18.75
    ]);
    const buyDate = formatWallSecDate(bars[31].time);
    const holdRun = runIndicator(bars, { buyDate, buyPrice: 18.5, trailingMode: 'fixed' });
    expect(holdRun.summary.positionStatus).toBe('holding');
    expect(holdRun.byBar.get(32) ?? []).not.toContain('清仓');
    const halfLine = holdRun.summary.priceLines.find((l) => l.title === '半线');
    expect(halfLine?.price).toBeCloseTo(18.75, 5);

    const breakBars = [
      ...bars,
      { time: START_SEC + 34 * 86_400, open: 19.1, high: 19.2, low: 18.6, close: 18.7, volume: 1000 }, // 34 T+3
    ];
    const breakRun = runIndicator(breakBars, { buyDate, buyPrice: 18.0, trailingMode: 'fixed' });
    expect(breakRun.summary.positionStatus).toBe('cleared');
    expect(breakRun.byBar.get(34)).toContain('清仓');
  });

  it('设定买点后：最高收盘回撤止盈支持 fixed / atr / hybrid，且 TDX 减仓与同日清仓优先精确生效', () => {
    const trailTail: BarInput[] = [
      { open: 20.0, high: 20.9, low: 19.9, close: 20.8, volume: 1000 }, // 30 T
      { open: 20.9, high: 22.1, low: 20.8, close: 22.0, volume: 1000 }, // 31 T+1 (+10% 启用)
      { open: 22.1, high: 23.1, low: 22.0, close: 23.0, volume: 1000 }, // 32 T+2 (peak=23.0, 10%=2.30)
      { open: 22.8, high: 22.9, low: 21.1, close: 21.2, volume: 1000 }, // 33 T+3 (回撤 1.80: <2.30, >2*ATR14)
      { open: 21.1, high: 21.2, low: 20.5, close: 20.6, volume: 1000 }, // 34 T+4 (回撤 2.40 >= 2.30)
    ];
    const trailBars = buildBars(30, trailTail);
    const buyDate = formatWallSecDate(trailBars[30].time);

    const armedRun = runIndicator(trailBars.slice(0, 33), {
      buyDate,
      buyPrice: 20.0,
      trailingMode: 'fixed',
    });
    expect(armedRun.summary.priceLines.find((l) => l.title === '止盈线')?.price).toBeCloseTo(20.7, 5);

    const fixedRun = runIndicator(trailBars, { buyDate, buyPrice: 20.0, trailingMode: 'fixed' });
    expect(fixedRun.byBar.get(33) ?? []).not.toContain('清仓');
    expect(fixedRun.byBar.get(34)).toContain('清仓');

    const atrRun = runIndicator(trailBars, { buyDate, buyPrice: 20.0, trailingMode: 'atr' });
    expect(atrRun.byBar.get(33)).toContain('清仓');

    const hybridRun = runIndicator(trailBars, { buyDate, buyPrice: 20.0, trailingMode: 'hybrid' });
    expect(hybridRun.byBar.get(33) ?? []).not.toContain('清仓');
    expect(hybridRun.byBar.get(34)).toContain('清仓');

    // TDX 先减仓、剩余半仓随后被止盈清仓 + 同日清仓优先
    const reduceTail: BarInput[] = [
      { open: 20.0, high: 21.2, low: 19.9, close: 21.1, volume: 1000 }, // 30 T
      { open: 21.2, high: 22.8, low: 21.1, close: 22.7, volume: 1000 }, // 31 T+1
      { open: 22.8, high: 24.5, low: 22.7, close: 24.4, volume: 1000 }, // 32 T+2
      { open: 24.5, high: 26.2, low: 24.4, close: 26.1, volume: 1000 }, // 33 T+3
      { open: 26.2, high: 27.5, low: 26.0, close: 27.4, volume: 1000 }, // 34 T+4
      { open: 27.4, high: 27.8, low: 27.0, close: 27.6, volume: 1000 }, // 35 T+5 (peak=27.6, 止盈线=24.84)
      { open: 27.5, high: 27.5, low: 25.4, close: 25.5, volume: 1000 }, // 36 T+6 -> 减仓
      { open: 25.4, high: 25.5, low: 24.4, close: 24.5, volume: 1000 }, // 37 T+7 -> 清仓
    ];
    const reduceBars = buildBars(30, reduceTail);
    const seqRun = runIndicator(reduceBars, { buyDate, buyPrice: 20.0, trailingMode: 'fixed' });
    expect(seqRun.byBar.get(36)).toContain('减仓');
    expect(seqRun.byBar.get(37)).toContain('清仓');
    expect(seqRun.summary.reduceEvent?.barIndex).toBe(36);
    expect(seqRun.summary.clearEvent?.barIndex).toBe(37);

    // 同日双触发：清仓优先，不发「减仓」
    const sameDayBars = buildBars(30, [
      ...reduceTail.slice(0, 6),
      { open: 27.5, high: 27.5, low: 24.4, close: 24.5, volume: 1000 },
    ]);
    const prioRun = runIndicator(sameDayBars, { buyDate, buyPrice: 20.0, trailingMode: 'fixed' });
    expect(prioRun.byBar.get(36)).toContain('清仓');
    expect(prioRun.byBar.get(36) ?? []).not.toContain('减仓');
    expect(prioRun.summary.reduceEvent).toBeNull();
  });

  it('语义色令牌 up/down 随涨跌配色动态解析（红涨绿跌 vs 绿涨红跌）', () => {
    expect(parsed.usesSemanticColors).toBe(true);

    // 构造第 30 根为触发清仓、同时覆盖 barColors / signals 的序列（也测独立最小 spec 覆盖静态 plot/level）
    const semanticSpec = {
      title: '语义色测试',
      pane: 'price' as const,
      values: {
        isUpBar: 'close > open',
        isDownBar: 'close < open',
      },
      plots: [{ title: '收盘', value: 'close', color: 'up' }],
      levels: [{ title: '基线', value: 15, color: 'down' }],
      barColors: [{ title: '强阳', when: 'isUpBar', color: 'up', opacity: 1 }],
      signals: [
        { title: '看涨', when: 'isUpBar', position: 'below' as const, color: 'up', text: '涨' },
        { title: '看跌', when: 'isDownBar', position: 'above' as const, color: 'down', text: '跌' },
      ],
    };
    const sampleBars = buildBars(5, [
      { open: 16, high: 17, low: 15.8, close: 16.8, volume: 1000 },
      { open: 16.8, high: 17, low: 15.5, close: 15.9, volume: 1000 },
    ]);

    const cnColors = { up: '#f6465d', down: '#0ecb81' };
    const usColors = { up: '#0ecb81', down: '#f6465d' };

    const cnRunner = buildImportedIndicatorRunner(semanticSpec, cnColors);
    expect(cnRunner.usesSemanticColors).toBe(true);
    expect(cnRunner.definition.plotConfig[0].color).toBe('#f6465d');
    expect(cnRunner.definition.hlineConfig[0].color).toBe('#0ecb81');
    const cnRes = cnRunner.calculate(sampleBars, {}, null, cnColors).result;
    expect(cnRes.barColors?.find((b) => b.time === sampleBars[5].time)?.color).toBe('#f6465d');
    expect(cnRes.markers?.find((m) => m.text === '涨')?.color).toBe('#f6465d');
    expect(cnRes.markers?.find((m) => m.text === '跌')?.color).toBe('#0ecb81');

    const usRunner = buildImportedIndicatorRunner(semanticSpec, usColors);
    expect(usRunner.definition.plotConfig[0].color).toBe('#0ecb81');
    expect(usRunner.definition.hlineConfig[0].color).toBe('#f6465d');
    const usRes = usRunner.calculate(sampleBars, {}, null, usColors).result;
    expect(usRes.barColors?.find((b) => b.time === sampleBars[5].time)?.color).toBe('#0ecb81');
    expect(usRes.markers?.find((m) => m.text === '涨')?.color).toBe('#0ecb81');
    expect(usRes.markers?.find((m) => m.text === '跌')?.color).toBe('#f6465d');

    // 构造真正触发 ashare-b2-signals.json 的 B2 + 清仓序列，验证 cn / us 双象限颜色完全随涨跌配色切换
    const ashareBars: Array<BarInput & { time: number }> = [];
    const pushBar = (open: number, high: number, low: number, close: number, volume: number) => {
      ashareBars.push({
        time: START_SEC + ashareBars.length * 86_400,
        open,
        high,
        low,
        close,
        volume,
      });
    };
    for (let i = 0; i < 125; i += 1) {
      const c = 10 + i * 0.08;
      pushBar(c - 0.05, c + 0.1, c - 0.1, c, 1000);
    }
    for (const c of [19.6, 19.2, 18.8, 18.4, 18.1]) {
      pushBar(c + 0.15, c + 0.25, c - 0.15, c, 900);
    }
    pushBar(18.15, 19.2, 18.1, 19.15, 1500); // 130: B2
    pushBar(20.0, 20.1, 17.4, 17.5, 1000); // 131: T 日买入
    pushBar(18.3, 19.3, 18.2, 19.2, 1000); // 132: T+1 跳空破硬止损 -> 清仓

    const b2Time = ashareBars[130].time;
    const clearBuyCtx = {
      buyDate: formatWallSecDate(ashareBars[131].time),
      buyPrice: 20.0,
      trailingMode: 'fixed' as const,
    };

    const ashareCn = parsed.runner.calculate(
      ashareBars,
      parsed.definition.defaultInputs,
      clearBuyCtx,
      cnColors,
    ).result;
    expect(ashareCn.barColors?.find((b) => b.time === b2Time)?.color).toContain('246, 70, 93');
    expect(ashareCn.markers?.find((m) => m.time === b2Time && m.text === 'B2')?.color).toBe('#f6465d');
    expect(ashareCn.markers?.find((m) => m.text === '清仓')?.color).toBe('#0ecb81');

    const ashareUs = parsed.runner.calculate(
      ashareBars,
      parsed.definition.defaultInputs,
      clearBuyCtx,
      usColors,
    ).result;
    expect(ashareUs.barColors?.find((b) => b.time === b2Time)?.color).toContain('14, 203, 129');
    expect(ashareUs.markers?.find((m) => m.time === b2Time && m.text === 'B2')?.color).toBe('#0ecb81');
    expect(ashareUs.markers?.find((m) => m.text === '清仓')?.color).toBe('#f6465d');
  });
});

describe('readImportedIndicatorState', () => {
  it('filters malformed records, enforces cap, and clears dangling activeId', () => {
    const records = Array.from({ length: MAX_IMPORTED_INDICATORS + 4 }, (_, i) => ({
      id: `id-${i}`,
      title: `Ind ${i}`,
      fileName: `ind-${i}.json`,
      spec: { title: `Ind ${i}`, pane: 'price' as const },
      importedAt: 1_700_000_000_000 + i,
    }));
    const state = readImportedIndicatorState(
      JSON.stringify({
        records: [{ broken: true }, ...records],
        activeId: 'missing-id',
      }),
    );
    expect(state.records).toHaveLength(MAX_IMPORTED_INDICATORS);
    expect(state.activeId).toBeNull();
  });

  it('retains multiple imported indicators, supports switching, deactivating, and deleting', () => {
    setActivePinia(createPinia());
    const store = useImportedIndicatorsStore();

    const first = store.importFile('a.json', VALID_SAMPLE);
    const secondSpec = JSON.stringify({
      title: '倍量测试',
      pane: 'price',
      values: { dbl: 'volume >= previous(volume) * 2' },
      barColors: [{ title: '倍量', when: 'dbl', color: 'orange' }],
    });
    const second = store.importFile('b.json', secondSpec);

    // 导入多个不同指标后全部保留
    expect(store.records.map((r) => r.title)).toEqual(['倍量测试', '均线交叉测试']);
    expect(store.activeId).toBe(second.record.id);

    // 下拉切换回第一个指标
    store.setActive(first.record.id);
    expect(store.activeRecord?.title).toBe('均线交叉测试');

    // 删除未选中的指标不影响当前激活项
    store.remove(second.record.id);
    expect(store.records).toHaveLength(1);
    expect(store.activeId).toBe(first.record.id);

    // 删除当前激活项自动恢复无指标状态
    store.remove(first.record.id);
    expect(store.records).toHaveLength(0);
    expect(store.activeId).toBeNull();
  });
});

describe('positionEntries 存储反序列化护栏', () => {
  it('按市场+代码归一化 key，并过滤非法买点记录', () => {
    expect(positionEntryKey('cn', ' 600519 ')).toBe('CN:600519');
    const parsed = readPositionEntriesState(
      JSON.stringify({
        'CN:600519': { buyDate: '2026-03-10', buyPrice: 1500.5, trailingMode: 'hybrid', updatedAt: 1 },
        'CN:000001': { buyDate: 'invalid', buyPrice: 10, trailingMode: 'fixed' },
        'CN:000002': { buyDate: '2026-03-10', buyPrice: -5, trailingMode: 'atr' },
      }),
    );
    expect(Object.keys(parsed)).toEqual(['CN:600519']);
    expect(parsed['CN:600519']).toMatchObject({
      buyDate: '2026-03-10',
      buyPrice: 1500.5,
      trailingMode: 'hybrid',
    });
  });
});
