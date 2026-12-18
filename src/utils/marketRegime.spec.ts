import { describe, expect, it } from 'vitest';
import type { MarketRegime } from '@/types';
import {
  buildDimBreakdownRows,
  buildGuardStatusRows,
  buildLimitBarChartGeometry,
  buildMetricTiles,
  buildSixDimRadarGeometry,
  envScoreTone,
  formatBoardChange,
  formatRatioPct,
  formatShortDate,
  formatSignedPct,
  sentimentActionBadge,
  sentimentPhaseTone,
} from './marketRegime';

function sampleRegime(overrides: Partial<MarketRegime> = {}): MarketRegime {
  return {
    trade_date: '2026-12-18',
    updated_at: '14:35',
    is_intraday: true,
    total_score: 68.4,
    profit_score: 74.0,
    speculation_score: 58.6,
    resilience_score: 78.8,
    trend_score: 60.5,
    state_5: 'lean_strong',
    state_label: '偏暖',
    compat_env: 'strong',
    volume_ratio: 1.12,
    volume_score: 64.6,
    relay_score: 54.4,
    sentiment_phase: 'diffuse',
    sentiment_label: '扩散',
    can_trade: true,
    weak_vetoed: false,
    prev_cold: false,
    breadth_note: '情绪温和轮动，赚钱效应扩散但未达一致高潮',
    limit_up_ma5: 56.0,
    above_ma5: true,
    board_chg: 0,
    trailing_limits: [
      { trade_date: '2026-12-11', limit_up_count: 52, max_board: 6 },
      { trade_date: '2026-12-14', limit_up_count: 58, max_board: 5 },
      { trade_date: '2026-12-15', limit_up_count: 49, max_board: 5 },
      { trade_date: '2026-12-16', limit_up_count: 64, max_board: 6 },
      { trade_date: '2026-12-17', limit_up_count: 57, max_board: 5 },
      { trade_date: '2026-12-18', limit_up_count: 62, max_board: 6 },
    ],
    facts: {
      total_count: 5380,
      up_count: 3412,
      down_count: 1782,
      up_ratio: 0.6342,
      avg_pct_chg: 0.62,
      median_pct_chg: 0.48,
      strong_up_pct: 11.2,
      strong_down_pct: 5.4,
      above_ma20_pct: null,
      limit_up_count: 62,
      limit_down_count: 6,
      broken_limit_count: 24,
      seal_rate: 0.7209,
      max_board: 6,
      promo_rate: 0.2456,
      prev_limit_up_count: 57,
      promoted_count: 14,
      prev_limit_up_premium: 2.18,
      csi300_index_score: 2.5,
      cn2000_index_score: 4.5,
    },
    ...overrides,
  };
}

describe('marketRegime 纯逻辑与几何算术', () => {
  it('按五档环境分与四阶段情绪返回语义色阶', () => {
    expect(envScoreTone('strong')).toBe('up');
    expect(envScoreTone('lean_strong')).toBe('up');
    expect(envScoreTone('range')).toBe('warn');
    expect(envScoreTone('lean_weak')).toBe('down');
    expect(envScoreTone('weak')).toBe('down');

    expect(sentimentPhaseTone('launch')).toBe('info');
    expect(sentimentPhaseTone('diffuse')).toBe('up');
    expect(sentimentPhaseTone('climax')).toBe('warn');
    expect(sentimentPhaseTone('ebb')).toBe('down');
    expect(sentimentPhaseTone(null)).toBe('neutral');
  });

  it('六维雷达输出 4 个加权核心轴 + 2 个带 * 的参考轴', () => {
    const geom = buildSixDimRadarGeometry(sampleRegime());
    expect(geom.axes).toHaveLength(6);
    expect(geom.rings.map((r) => r.level)).toEqual([100, 75, 50, 25]);

    const refs = geom.axes.filter((a) => a.isReference);
    expect(refs.map((a) => a.key)).toEqual(['relay', 'volume']);
    expect(refs.every((a) => a.label.endsWith('*') && a.weightLabel === null)).toBe(true);

    const core = geom.axes.filter((a) => !a.isReference);
    expect(core.map((a) => a.weightLabel)).toEqual(['35%', '25%', '20%', '20%']);
    // 顶部轴（盈利）应在圆心正上方
    expect(geom.axes[0].x).toBe(geom.cx);
    expect(geom.axes[0].y).toBeLessThan(geom.cy);
  });

  it('近 6 日涨停柱状图把最后一日标为今日并按 20 步进取整上限', () => {
    const r = sampleRegime();
    const chart = buildLimitBarChartGeometry(r.trailing_limits, r.limit_up_ma5);
    expect(chart.bars).toHaveLength(6);
    expect(chart.bars[0].dateLabel).toBe('12/11');
    expect(chart.bars[5].dateLabel).toBe('今日');
    expect(chart.bars[5].isToday).toBe(true);
    expect(chart.maxVal).toBe(80);
    expect(chart.ma5Y).not.toBeNull();
    expect(chart.gridLines).toHaveLength(3);
  });

  it('弱档否决与退潮状态正确生成操作徽章与守卫行', () => {
    const vetoed = sampleRegime({ total_score: 41.6, weak_vetoed: true, prev_cold: true });
    expect(sentimentActionBadge(vetoed)).toEqual({ label: '弱势降级谨慎', tone: 'warn' });
    const vetoGuards = buildGuardStatusRows(vetoed);
    expect(vetoGuards[0].value).toContain('已触发');
    expect(vetoGuards[1].value).toContain('已触发');

    const ebb = sampleRegime({ sentiment_phase: 'ebb', can_trade: false, total_score: 29.2 });
    expect(sentimentActionBadge(ebb)).toEqual({ label: '建议空仓观望', tone: 'down' });
    const ebbGuards = buildGuardStatusRows(ebb);
    expect(ebbGuards[1].value).toContain('退潮不否决');
    expect(ebbGuards[2].value).toContain('禁止');
  });

  it('维度明细与 8 项指标卡在缺失字段时干净降级而不出现 NaN', () => {
    const degraded = sampleRegime({
      volume_ratio: null,
      limit_up_ma5: null,
      board_chg: null,
      facts: {
        ...sampleRegime().facts,
        above_ma20_pct: null,
        promo_rate: null,
        prev_limit_up_count: null,
        promoted_count: null,
        prev_limit_up_premium: null,
        seal_rate: null,
      },
    });
    const rows = buildDimBreakdownRows(degraded);
    expect(rows).toHaveLength(6);
    expect(rows.find((r) => r.key === 'trend')?.basis).toContain('MA20 缺省(50)');
    expect(rows.find((r) => r.key === 'volume')?.basis).toContain('50 中性');

    const tiles = buildMetricTiles(degraded);
    expect(tiles).toHaveLength(8);
    expect(tiles.every((t) => !t.value.includes('NaN') && !t.sub.includes('NaN'))).toBe(true);
    expect(tiles[6].value).toBe('--');
    expect(tiles[7].value).toBe('--');
  });

  it('格式化辅助函数覆盖正负零与空值', () => {
    expect(formatSignedPct(2.18)).toBe('+2.18%');
    expect(formatSignedPct(-1.5)).toBe('-1.50%');
    expect(formatSignedPct(null)).toBe('--');
    expect(formatRatioPct(0.6342)).toBe('63.4%');
    expect(formatRatioPct(null)).toBe('--');
    expect(formatBoardChange(2)).toBe('高度 +2板');
    expect(formatBoardChange(0)).toBe('高度 持平');
    expect(formatBoardChange(-3)).toBe('高度 -3板');
    expect(formatBoardChange(null)).toBe('高度 --');
    expect(formatShortDate('2026-12-18')).toBe('12/18');
  });
});
