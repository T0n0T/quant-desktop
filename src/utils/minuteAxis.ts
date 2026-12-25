// src/utils/minuteAxis.ts

/**
 * 分时图横轴与纵轴纯算术（与图表库解耦）。
 *
 * 分时图回答的是「今天走了多少」：横轴固定为一个完整交易日（CN 09:30–15:00 /
 * HK 09:30–16:00 / US 09:30–16:00），曲线自左端向右生长，还没走到的时段通过
 * lightweight-charts 的 whitespace 占位点留白。
 */

/** 一个 A 股交易日的分钟数：09:30–11:30 + 13:00–15:00 = 240 */
export const SESSION_MINUTES = 240;

export type MinuteMarket = 'CN' | 'HK' | 'US' | string;

interface SessionLayout {
  total: number;
  morningStart: number;
  morningEnd: number;
  afternoonStart: number;
  afternoonEnd: number;
  lunchLabel: string | null;
  ticks: readonly { minute: number; text: string }[];
}

/** A 股分时图横轴的固定刻度，与常见行情软件一致 */
export const SESSION_TICKS: readonly { minute: number; text: string }[] = [
  { minute: 0, text: '09:30' },
  { minute: 60, text: '10:30' },
  { minute: 120, text: '11:30/13:00' },
  { minute: 180, text: '14:00' },
  { minute: SESSION_MINUTES, text: '15:00' },
];

function sessionLayout(market: MinuteMarket): SessionLayout {
  switch (market.toUpperCase()) {
    case 'HK':
      return {
        total: 330,
        morningStart: 9 * 60 + 30,
        morningEnd: 12 * 60,
        afternoonStart: 13 * 60,
        afternoonEnd: 16 * 60,
        lunchLabel: '12:00/13:00',
        ticks: [
          { minute: 0, text: '09:30' },
          { minute: 90, text: '11:00' },
          { minute: 150, text: '12:00/13:00' },
          { minute: 240, text: '14:30' },
          { minute: 330, text: '16:00' },
        ],
      };
    case 'US':
      return {
        total: 390,
        morningStart: 9 * 60 + 30,
        morningEnd: 16 * 60,
        afternoonStart: 16 * 60,
        afternoonEnd: 16 * 60,
        lunchLabel: null,
        ticks: [
          { minute: 0, text: '09:30' },
          { minute: 90, text: '11:00' },
          { minute: 180, text: '12:30' },
          { minute: 270, text: '14:00' },
          { minute: 390, text: '16:00' },
        ],
      };
    default:
      return {
        total: SESSION_MINUTES,
        morningStart: 9 * 60 + 30,
        morningEnd: 11 * 60 + 30,
        afternoonStart: 13 * 60,
        afternoonEnd: 15 * 60,
        lunchLabel: '11:30/13:00',
        ticks: SESSION_TICKS,
      };
  }
}

/** 交易时刻 → 当日已开盘分钟数（午休不计），钳到 [0, session.total]。 */
export function tradingMinutesOfDay(date: Date, market: MinuteMarket = 'CN'): number {
  const session = sessionLayout(market);
  const minutes = date.getHours() * 60 + date.getMinutes();
  if (minutes <= session.morningStart) return 0;
  if (minutes <= session.morningEnd) return minutes - session.morningStart;
  if (minutes <= session.afternoonStart) return session.morningEnd - session.morningStart;
  if (minutes <= session.afternoonEnd) {
    return session.morningEnd - session.morningStart + (minutes - session.afternoonStart);
  }
  return session.total;
}

/**
 * 单根 bar 的分钟跨度。
 * 取相邻 bar 交易日分钟差的中位数，而不是首尾均值：停牌、缺数据造成的空洞不该把整条横轴拉宽。
 * 交易日分钟差里午休本来就被抹平，正常的 11:30→13:01 相邻差仍是 1 分钟。
 */
export function inferBarMinutes(
  bars: readonly { timestamp: number }[],
  market: MinuteMarket = 'CN',
): number {
  if (bars.length < 2) return 1;
  const diffs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const diff =
      tradingMinutesOfDay(new Date(bars[i].timestamp), market) -
      tradingMinutesOfDay(new Date(bars[i - 1].timestamp), market);
    if (diff > 0) diffs.push(diff);
  }
  if (diffs.length === 0) return 1;
  diffs.sort((a, b) => a - b);
  return diffs[diffs.length >> 1];
}

/**
 * 生成完整交易日的壁钟伪 UTC 秒数时间网格（用于 lightweight-charts whitespace 占位）。
 *
 * - 腾讯/通达信 1 分钟线：早盘 09:30–11:30 + 午盘 13:01–15:00（午休跳过）；
 * - 新浪 5 分钟线：早盘 09:35–11:30 + 午盘 13:05–15:00（48 格，与块终点标签对齐）；
 * - 港股：09:30–12:00 + 13:01–16:00（5 分钟线 09:35 起）；
 * - 美股：09:30–16:00 无午休。
 *
 * `extraWallSecs` 用于并入真实数据中已存在的特殊时间戳（例如部分源返回 13:00 或集合竞价点），
 * 保证每根实盘 bar 都能准确落在网格上，且输出严格升序去重。
 */
export function buildSessionSlots(
  sessionDate: string,
  barMinutes: number,
  market: MinuteMarket = 'CN',
  extraWallSecs: readonly number[] = [],
): number[] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(sessionDate.trim());
  if (!match) return [...new Set(extraWallSecs.filter(Number.isFinite))].sort((a, b) => a - b);

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const step = Math.max(1, Math.round(barMinutes));
  const session = sessionLayout(market);

  const slots = new Set<number>();
  const toWallSec = (minutesOfDay: number) =>
    Math.floor(Date.UTC(year, month, day, Math.floor(minutesOfDay / 60), minutesOfDay % 60, 0) / 1000);

  // 5 分钟源（如新浪）的第一根标签是 09:35（块终点）；1 分钟源包含开盘 09:30。
  const firstMorning = step > 1 ? session.morningStart + step : session.morningStart;
  for (let m = firstMorning; m <= session.morningEnd; m += step) {
    slots.add(toWallSec(m));
  }

  if (session.afternoonEnd > session.afternoonStart) {
    for (let m = session.afternoonStart + step; m <= session.afternoonEnd; m += step) {
      slots.add(toWallSec(m));
    }
  }

  for (const sec of extraWallSecs) {
    if (Number.isFinite(sec) && sec > 0) {
      slots.add(Math.floor(sec));
    }
  }

  return [...slots].sort((a, b) => a - b);
}

/**
 * 分时图横轴刻度格式化（供 lightweight-charts `timeScale.tickMarkFormatter` 使用）。
 * 午休边界（CN 11:30 / 13:00 / 13:01、HK 12:00 / 13:00 / 13:01）统一合并展示，其余时刻输出 `HH:mm`。
 * 注：1 分钟网格跳过午休后下午首根为 13:01，LWC 常将小时跃迁刻度落在 13:01，合并映射可消除 `13:01` 孤立标签。
 */
export function formatSessionTickMark(wallSec: number, market: MinuteMarket = 'CN'): string {
  if (!Number.isFinite(wallSec)) return '';
  const d = new Date(wallSec * 1000);
  const h = d.getUTCHours();
  const mi = d.getUTCMinutes();
  const minutes = h * 60 + mi;
  const session = sessionLayout(market);
  if (
    session.lunchLabel &&
    (minutes === session.morningEnd ||
      minutes === session.afternoonStart ||
      minutes === session.afternoonStart + 1)
  ) {
    return session.lunchLabel;
  }
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

/** 供横轴展示的交易时段说明文本（用于分时图底部提示条）。 */
export function sessionHoursLabel(market: MinuteMarket = 'CN'): string {
  switch (market.toUpperCase()) {
    case 'HK': return '09:30–12:00 / 13:00–16:00';
    case 'US': return '09:30–16:00 ET';
    default: return '09:30–11:30 / 13:00–15:00';
  }
}

// ---- 纵轴：自适应区间 ----

/**
 * 0% 两侧的保底幅度（昨收的 1%）。开盘头一分钟涨跌往往不到 0.05%，
 * 不兜底的话纵轴会被放大到看不出任何幅度；单边行情下也靠它把 0% 线留在图内。
 */
export const MIN_RANGE_RATE = 0.01;

/**
 * 分时图纵轴区间：覆盖价格线与均价线，但不强制以昨收为中心对称。
 *
 * - 上沿取数据相对昨收的最大正偏离，下沿取最大负偏离；
 * - 两侧各保底 MIN_RANGE_RATE（昨收的 1%）：0% 线仍有可见空间，全天走平时也不会被放大。
 */
export function adaptiveRange(
  bars: readonly { close: number; avgPrice?: unknown }[],
  prevClose: number,
  minSideRate = MIN_RANGE_RATE,
): { from: number; to: number } {
  let up = 0;
  let down = 0;
  const consider = (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    const diff = value - prevClose;
    if (diff > up) up = diff;
    if (-diff > down) down = -diff;
  };
  for (const bar of bars) {
    consider(bar.close);
    consider(bar.avgPrice);
  }
  const floor = Math.abs(prevClose) * minSideRate;
  up = Math.max(up, floor);
  down = Math.max(down, floor);
  return { from: prevClose - down, to: prevClose + up };
}

/** 价格相对昨收的涨跌幅文本，如 `+1.23%` / `-0.45%` */
export function percentText(price: number, prevClose: number, digits = 2): string {
  if (!(prevClose > 0)) return '';
  const rounded = (((price - prevClose) / prevClose) * 100).toFixed(digits);
  return `${Number(rounded) > 0 ? '+' : ''}${rounded}%`;
}
