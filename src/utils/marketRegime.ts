import type { DailyLimitPoint, MarketEnvState5, MarketRegime, SentimentPhase } from '@/types';

/** 视觉语义色阶 —— 对应 variables.css 的 --color-up / --color-down / --color-warning / --color-accent。
 *  A 股红暖绿冷，且当用户在设置里切换「红跌绿涨」时随 --color-up / --color-down 自动翻转。 */
export type RegimeTone = 'up' | 'warn' | 'down' | 'info' | 'neutral';

export function envScoreTone(state5: MarketEnvState5 | string): RegimeTone {
  switch (state5) {
    case 'strong':
    case 'lean_strong':
      return 'up';
    case 'range':
      return 'warn';
    case 'lean_weak':
    case 'weak':
      return 'down';
    default:
      return 'neutral';
  }
}

export function sentimentPhaseTone(phase: SentimentPhase | string | null): RegimeTone {
  switch (phase) {
    case 'launch':
      return 'info';
    case 'diffuse':
      return 'up';
    case 'climax':
      return 'warn';
    case 'ebb':
      return 'down';
    default:
      return 'neutral';
  }
}

export function sentimentActionBadge(regime: MarketRegime): { label: string; tone: RegimeTone } {
  switch (regime.sentiment_phase) {
    case 'ebb':
      return { label: '建议空仓观望', tone: 'down' };
    case 'climax':
      return { label: '高位防追高', tone: 'warn' };
    case 'launch':
      return { label: '可积极试错', tone: 'info' };
    case 'diffuse':
      return regime.weak_vetoed
        ? { label: '弱势降级谨慎', tone: 'warn' }
        : { label: '温和轮动可做', tone: 'up' };
    default:
      return { label: '梯队数据暂缺', tone: 'neutral' };
  }
}

export function formatSignedPct(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return '--';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(digits)}%`;
}

export function formatRatioPct(v: number | null, digits = 1): string {
  if (v === null || !Number.isFinite(v)) return '--';
  return `${(v * 100).toFixed(digits)}%`;
}

export function formatSignedNumber(v: number | null, digits = 1): string {
  if (v === null || !Number.isFinite(v)) return '--';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(digits)}`;
}

export function formatBoardChange(chg: number | null): string {
  if (chg === null) return '高度 --';
  if (chg > 0) return `高度 +${chg}板`;
  if (chg < 0) return `高度 ${chg}板`;
  return '高度 持平';
}

export function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length === 3) return `${parts[1]}/${parts[2]}`;
  return isoDate;
}

export interface RadarAxisPoint {
  key: 'profit' | 'speculation' | 'relay' | 'trend' | 'volume' | 'resilience';
  label: string;
  score: number;
  weightLabel: string | null;
  isReference: boolean;
  x: number;
  y: number;
  outerX: number;
  outerY: number;
  labelX: number;
  labelY: number;
  textAnchor: 'start' | 'middle' | 'end';
}

export interface SixDimRadarGeometry {
  cx: number;
  cy: number;
  radius: number;
  rings: { level: number; points: string }[];
  axes: RadarAxisPoint[];
  dataPolygon: string;
  baselineLabelX: number;
  baselineLabelY: number;
}

/** 六维雷达图几何计算（四核心加权维 + 量能* + 接力* 两个辅助参考维）。 */
export function buildSixDimRadarGeometry(
  regime: MarketRegime,
  cx = 118,
  cy = 92,
  radius = 54,
): SixDimRadarGeometry {
  const specs: Array<{
    key: RadarAxisPoint['key'];
    label: string;
    score: number;
    weightLabel: string | null;
    isReference: boolean;
    angleDeg: number;
    labelOffsetX: number;
    labelOffsetY: number;
    textAnchor: 'start' | 'middle' | 'end';
  }> = [
    {
      key: 'profit',
      label: '盈利',
      score: clampScore(regime.profit_score),
      weightLabel: '35%',
      isReference: false,
      angleDeg: -90,
      labelOffsetX: 0,
      labelOffsetY: -10,
      textAnchor: 'middle',
    },
    {
      key: 'speculation',
      label: '投机',
      score: clampScore(regime.speculation_score),
      weightLabel: '25%',
      isReference: false,
      angleDeg: -30,
      labelOffsetX: 7,
      labelOffsetY: -1,
      textAnchor: 'start',
    },
    {
      key: 'relay',
      label: '接力*',
      score: clampScore(regime.relay_score),
      weightLabel: null,
      isReference: true,
      angleDeg: 30,
      labelOffsetX: 7,
      labelOffsetY: 5,
      textAnchor: 'start',
    },
    {
      key: 'trend',
      label: '趋势',
      score: clampScore(regime.trend_score),
      weightLabel: '20%',
      isReference: false,
      angleDeg: 90,
      labelOffsetX: 0,
      labelOffsetY: 14,
      textAnchor: 'middle',
    },
    {
      key: 'volume',
      label: '量能*',
      score: clampScore(regime.volume_score),
      weightLabel: null,
      isReference: true,
      angleDeg: 150,
      labelOffsetX: -7,
      labelOffsetY: 5,
      textAnchor: 'end',
    },
    {
      key: 'resilience',
      label: '韧性',
      score: clampScore(regime.resilience_score),
      weightLabel: '20%',
      isReference: false,
      angleDeg: 210,
      labelOffsetX: -7,
      labelOffsetY: -1,
      textAnchor: 'end',
    },
  ];

  const coord = (pct: number, angleDeg: number): [number, number] => {
    const rad = (angleDeg * Math.PI) / 180;
    const dist = (pct / 100) * radius;
    return [cx + dist * Math.cos(rad), cy + dist * Math.sin(rad)];
  };

  const rings = [100, 75, 50, 25].map((level) => ({
    level,
    points: specs
      .map((s) => coord(level, s.angleDeg).map((v) => v.toFixed(1)).join(','))
      .join(' '),
  }));

  const axes: RadarAxisPoint[] = specs.map((s) => {
    const [x, y] = coord(s.score, s.angleDeg);
    const [outerX, outerY] = coord(100, s.angleDeg);
    return {
      key: s.key,
      label: s.label,
      score: s.score,
      weightLabel: s.weightLabel,
      isReference: s.isReference,
      x: round1(x),
      y: round1(y),
      outerX: round1(outerX),
      outerY: round1(outerY),
      labelX: round1(outerX + s.labelOffsetX),
      labelY: round1(outerY + s.labelOffsetY),
      textAnchor: s.textAnchor,
    };
  });

  const dataPolygon = axes.map((a) => `${a.x.toFixed(1)},${a.y.toFixed(1)}`).join(' ');
  const [bx, by] = coord(50, 60);

  return {
    cx,
    cy,
    radius,
    rings,
    axes,
    dataPolygon,
    baselineLabelX: round1(bx + 2),
    baselineLabelY: round1(by + 3),
  };
}

export interface LimitBarItem {
  dateLabel: string;
  count: number;
  maxBoard: number;
  isToday: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
}

export interface LimitBarChartGeometry {
  width: number;
  height: number;
  padLeft: number;
  padRight: number;
  maxVal: number;
  gridLines: { value: number; y: number }[];
  ma5Y: number | null;
  bars: LimitBarItem[];
}

export function buildLimitBarChartGeometry(
  points: DailyLimitPoint[],
  ma5: number | null,
  width = 360,
  height = 132,
): LimitBarChartGeometry {
  const padLeft = 26;
  const padRight = 8;
  const padTop = 18;
  const padBottom = 30;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;

  const peak = Math.max(
    ...points.map((p) => p.limit_up_count),
    ma5 ?? 0,
    1,
  );
  const maxVal = Math.max(60, Math.ceil(peak / 20) * 20);
  const yOf = (v: number) => padTop + chartH - (Math.max(0, v) / maxVal) * chartH;

  const gridLines = [0, 0.5, 1].map((frac) => {
    const value = Math.round(maxVal * frac);
    return { value, y: round1(yOf(value)) };
  });

  const ma5Y = ma5 !== null && Number.isFinite(ma5) ? round1(yOf(ma5)) : null;

  const slotW = points.length > 0 ? chartW / points.length : chartW;
  const barW = Math.min(24, slotW * 0.54);

  const bars: LimitBarItem[] = points.map((pt, idx) => {
    const isToday = idx === points.length - 1;
    const x = padLeft + idx * slotW + (slotW - barW) / 2;
    const centerX = padLeft + idx * slotW + slotW / 2;
    const y = yOf(pt.limit_up_count);
    const barH = Math.max(2, padTop + chartH - y);
    return {
      dateLabel: isToday ? '今日' : formatShortDate(pt.trade_date),
      count: pt.limit_up_count,
      maxBoard: pt.max_board,
      isToday,
      x: round1(x),
      y: round1(y),
      width: round1(barW),
      height: round1(barH),
      centerX: round1(centerX),
    };
  });

  return {
    width,
    height,
    padLeft,
    padRight,
    maxVal,
    gridLines,
    ma5Y,
    bars,
  };
}

export interface DimBreakdownRow {
  key: string;
  label: string;
  weightTag: string;
  score: number;
  tone: RegimeTone;
  isReference: boolean;
  basis: string;
}

export function buildDimBreakdownRows(regime: MarketRegime): DimBreakdownRow[] {
  const f = regime.facts;
  const barTone = (v: number): RegimeTone => (v >= 55 ? 'up' : v >= 45 ? 'warn' : 'down');

  const ma20Part = f.above_ma20_pct !== null ? `MA20 ${f.above_ma20_pct.toFixed(1)}%` : 'MA20 缺省(50)';
  const idxPart = `沪深300 ${formatSignedNumber(f.csi300_index_score)} · 国证2000 ${formatSignedNumber(f.cn2000_index_score)}`;

  const volBasis =
    regime.volume_ratio !== null
      ? `较昨同期量比 ${regime.volume_ratio.toFixed(2)}x（0.70–1.35x 映射）`
      : '盘前/休市量比暂缺，按 50 中性计';

  const relayBasis = `晋级率 ${formatRatioPct(f.promo_rate)} · 昨涨停溢价 ${formatSignedPct(f.prev_limit_up_premium)}`;

  return [
    {
      key: 'profit',
      label: '盈利',
      weightTag: '35%',
      score: regime.profit_score,
      tone: barTone(regime.profit_score),
      isReference: false,
      basis: `上涨 ${formatRatioPct(f.up_ratio)} · 均涨 ${formatSignedPct(f.avg_pct_chg)} · 中位 ${formatSignedPct(f.median_pct_chg)}`,
    },
    {
      key: 'speculation',
      label: '投机',
      weightTag: '25%',
      score: regime.speculation_score,
      tone: barTone(regime.speculation_score),
      isReference: false,
      basis: `涨停 ${f.limit_up_count} 家 · 封板率 ${formatRatioPct(f.seal_rate)} · 最高 ${f.max_board} 板`,
    },
    {
      key: 'resilience',
      label: '韧性',
      weightTag: '20%',
      score: regime.resilience_score,
      tone: barTone(regime.resilience_score),
      isReference: false,
      basis:
        f.strong_down_pct !== null
          ? `跌超 3% 占比 ${f.strong_down_pct.toFixed(1)}%（反向计分）`
          : '跌超 3% 占比暂缺，按 50 中性计',
    },
    {
      key: 'trend',
      label: '趋势',
      weightTag: '20%',
      score: regime.trend_score,
      tone: barTone(regime.trend_score),
      isReference: false,
      basis: `${idxPart} · ${ma20Part}`,
    },
    {
      key: 'volume',
      label: '量能*',
      weightTag: '参考',
      score: regime.volume_score,
      tone: barTone(regime.volume_score),
      isReference: true,
      basis: volBasis,
    },
    {
      key: 'relay',
      label: '接力*',
      weightTag: '参考',
      score: regime.relay_score,
      tone: barTone(regime.relay_score),
      isReference: true,
      basis: relayBasis,
    },
  ];
}

export interface GuardStatusRow {
  label: string;
  value: string;
  tone: RegimeTone;
}

export function buildGuardStatusRows(regime: MarketRegime): GuardStatusRow[] {
  const ma5Text = regime.limit_up_ma5 !== null ? `MA5 ${regime.limit_up_ma5.toFixed(1)}` : 'MA5 --';
  const coldRow: GuardStatusRow = regime.prev_cold
    ? { label: '冰点守卫 (prev_cold)', value: `已触发 · ${ma5Text}`, tone: 'info' }
    : { label: '冰点守卫 (prev_cold)', value: `未触发 · ${ma5Text}`, tone: 'neutral' };

  const vetoRow: GuardStatusRow =
    regime.sentiment_phase === 'ebb'
      ? { label: '弱档否决 (总分 < 45)', value: '退潮不否决 · 立即生效', tone: 'down' }
      : regime.weak_vetoed
        ? { label: '弱档否决 (总分 < 45)', value: `已触发 · 水位 ${regime.total_score.toFixed(1)} 降级`, tone: 'warn' }
        : { label: '弱档否决 (总分 < 45)', value: `未触发 · 水位 ${regime.total_score.toFixed(1)}`, tone: 'neutral' };

  const tradeRow: GuardStatusRow = !regime.can_trade
    ? { label: '交易许可 (can_trade)', value: '禁止 · 退潮空仓观望', tone: 'down' }
    : regime.sentiment_phase === 'climax'
      ? { label: '交易许可 (can_trade)', value: '允许但防追高 · 一致高潮', tone: 'warn' }
      : regime.sentiment_phase === 'launch'
        ? { label: '交易许可 (can_trade)', value: '允许 · 情绪启动修复', tone: 'info' }
        : { label: '交易许可 (can_trade)', value: '允许 · 温和轮动期', tone: 'up' };

  return [coldRow, vetoRow, tradeRow];
}

export interface MetricTile {
  label: string;
  value: string;
  sub: string;
  tone: RegimeTone;
  isReference?: boolean;
}

export function buildMetricTiles(regime: MarketRegime): MetricTile[] {
  const f = regime.facts;
  const ma5Delta =
    regime.limit_up_ma5 !== null && regime.limit_up_ma5 > 0
      ? ((f.limit_up_count - regime.limit_up_ma5) / regime.limit_up_ma5) * 100
      : null;
  const ma5Sub =
    ma5Delta !== null
      ? `${ma5Delta >= 0 ? '高于' : '低于'} MA5 (${formatSignedPct(ma5Delta, 1)})`
      : '前5日均值待补齐';

  const touches = f.limit_up_count + f.broken_limit_count;
  const promoSub =
    f.prev_limit_up_count !== null && f.promoted_count !== null
      ? `昨日${f.prev_limit_up_count}家晋级${f.promoted_count}家`
      : '昨日池不足10家不计';

  const premTone: RegimeTone =
    f.prev_limit_up_premium === null
      ? 'neutral'
      : f.prev_limit_up_premium > 0
        ? 'up'
        : f.prev_limit_up_premium < 0
          ? 'down'
          : 'neutral';

  const upRatioTone: RegimeTone =
    f.up_ratio === null ? 'neutral' : f.up_ratio >= 0.55 ? 'up' : f.up_ratio <= 0.35 ? 'down' : 'neutral';

  const sealTone: RegimeTone =
    f.seal_rate === null ? 'neutral' : f.seal_rate >= 0.7 ? 'up' : f.seal_rate < 0.58 ? 'down' : 'warn';

  return [
    {
      label: '涨停家数',
      value: `${f.limit_up_count}`,
      sub: ma5Sub,
      tone: f.limit_up_count >= 60 ? 'up' : f.limit_up_count <= 30 ? 'down' : 'neutral',
    },
    {
      label: '跌停家数',
      value: `${f.limit_down_count}`,
      sub: f.limit_down_count >= 30 ? '亏钱效应蔓延' : '风险可控',
      tone: f.limit_down_count >= 20 ? 'down' : 'neutral',
    },
    {
      label: '炸板家数',
      value: `${f.broken_limit_count}`,
      sub: `触板 ${touches} 家`,
      tone: 'neutral',
    },
    {
      label: '封板率',
      value: formatRatioPct(f.seal_rate),
      sub: f.seal_rate !== null ? (f.seal_rate >= 0.7 ? '接力承接良好' : f.seal_rate < 0.58 ? '分歧承压' : '承接中性') : '暂无触板',
      tone: sealTone,
    },
    {
      label: '最高连板',
      value: `${f.max_board} 板`,
      sub: formatBoardChange(regime.board_chg),
      tone: f.max_board >= 5 ? 'up' : 'neutral',
    },
    {
      label: '上涨占比',
      value: formatRatioPct(f.up_ratio),
      sub: `涨 ${f.up_count} / 跌 ${f.down_count}`,
      tone: upRatioTone,
    },
    {
      label: '晋级率',
      value: formatRatioPct(f.promo_rate),
      sub: promoSub,
      tone: f.promo_rate !== null && f.promo_rate >= 0.25 ? 'up' : f.promo_rate !== null && f.promo_rate < 0.12 ? 'down' : 'neutral',
      isReference: true,
    },
    {
      label: '昨涨停溢价',
      value: formatSignedPct(f.prev_limit_up_premium),
      sub: f.prev_limit_up_premium !== null ? (f.prev_limit_up_premium >= 0 ? '次日正反馈' : '负反馈偏弱') : '昨日池暂缺',
      tone: premTone,
      isReference: true,
    },
  ];
}

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 50;
  return Math.max(0, Math.min(100, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
