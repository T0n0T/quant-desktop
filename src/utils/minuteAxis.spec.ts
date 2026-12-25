import { describe, expect, it } from 'vitest';
import {
  SESSION_MINUTES,
  adaptiveRange,
  buildSessionSlots,
  formatSessionTickMark,
  inferBarMinutes,
  percentText,
  sessionHoursLabel,
  tradingMinutesOfDay,
} from './minuteAxis';
import { formatWallSecTime } from './klineTime';

function bars(times: string[]): { timestamp: number }[] {
  return times.map((t) => {
    const [h, m] = t.split(':').map(Number);
    return { timestamp: new Date(2026, 8, 24, h, m).getTime() };
  });
}

/** 09:30 起、每根 1 分钟的 n 根 bar */
function minuteBars(n: number): { timestamp: number }[] {
  return Array.from({ length: n }, (_, i) => {
    const t = 9 * 60 + 30 + i;
    return { timestamp: new Date(2026, 8, 24, Math.floor(t / 60), t % 60).getTime() };
  });
}

/** 09:35 起、每根 5 分钟（新浪分时）的 n 根 bar */
function fiveMinuteBars(n: number): { timestamp: number }[] {
  return Array.from({ length: n }, (_, i) => {
    const t = 9 * 60 + 35 + i * 5;
    return { timestamp: new Date(2026, 8, 24, Math.floor(t / 60), t % 60).getTime() };
  });
}

describe('tradingMinutesOfDay', () => {
  it('按交易时段计数，午休不计', () => {
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 9, 0))).toBe(0);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 9, 30))).toBe(0);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 10, 30))).toBe(60);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 11, 30))).toBe(120);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 12, 30))).toBe(120);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 13, 0))).toBe(120);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 14, 0))).toBe(180);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 15, 0))).toBe(SESSION_MINUTES);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 16, 0))).toBe(SESSION_MINUTES);
  });

  it('按港股和美股的本地交易时段计数', () => {
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 12, 30), 'HK')).toBe(150);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 13, 0), 'HK')).toBe(150);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 16, 0), 'HK')).toBe(330);
    expect(tradingMinutesOfDay(new Date(2026, 8, 24, 16, 0), 'US')).toBe(390);
  });
});

describe('inferBarMinutes', () => {
  it('1 分钟线推 1，5 分钟线推 5', () => {
    expect(inferBarMinutes(minuteBars(30))).toBe(1);
    expect(inferBarMinutes(fiveMinuteBars(12))).toBe(5);
  });

  it('午休不算断层：11:30 与 13:01 的相邻差仍是 1 分钟', () => {
    const acrossLunch = bars(['11:29', '11:30', '13:01', '13:02']);
    expect(inferBarMinutes(acrossLunch)).toBe(1);
  });

  it('停牌造成的空洞不拉宽整条横轴（取中位数而非均值）', () => {
    const halted = bars(['09:58', '09:59', '10:00', '11:00', '11:01', '11:02']);
    expect(inferBarMinutes(halted)).toBe(1);
  });

  it('数据不足时退回 1 分钟', () => {
    expect(inferBarMinutes([])).toBe(1);
    expect(inferBarMinutes(minuteBars(1))).toBe(1);
    expect(inferBarMinutes(bars(['09:30', '09:30']))).toBe(1);
  });
});

describe('buildSessionSlots', () => {
  it('A 股 1 分钟网格覆盖 09:30–11:30 与 13:01–15:00（跳过午休，共 241 格）', () => {
    const slots = buildSessionSlots('2026-09-24', 1, 'CN');
    expect(slots).toHaveLength(241);
    expect(formatWallSecTime(slots[0])).toBe('09:30');
    expect(formatWallSecTime(slots[120])).toBe('11:30');
    expect(formatWallSecTime(slots[121])).toBe('13:01');
    expect(formatWallSecTime(slots[slots.length - 1])).toBe('15:00');
  });

  it('A 股 5 分钟网格（新浪）从 09:35 起共 48 格，跳过午休', () => {
    const slots = buildSessionSlots('2026-09-24', 5, 'CN');
    expect(slots).toHaveLength(48);
    expect(formatWallSecTime(slots[0])).toBe('09:35');
    expect(formatWallSecTime(slots[23])).toBe('11:30');
    expect(formatWallSecTime(slots[24])).toBe('13:05');
    expect(formatWallSecTime(slots[slots.length - 1])).toBe('15:00');
  });

  it('港股与美股网格使用各自交易时段', () => {
    const hk = buildSessionSlots('2026-09-24', 1, 'HK');
    expect(hk).toHaveLength(331);
    expect(formatWallSecTime(hk[0])).toBe('09:30');
    expect(formatWallSecTime(hk[150])).toBe('12:00');
    expect(formatWallSecTime(hk[151])).toBe('13:01');
    expect(formatWallSecTime(hk[hk.length - 1])).toBe('16:00');

    const us = buildSessionSlots('2026-09-24', 1, 'US');
    expect(us).toHaveLength(391);
    expect(formatWallSecTime(us[0])).toBe('09:30');
    expect(formatWallSecTime(us[us.length - 1])).toBe('16:00');
  });

  it('并入真实数据中的特殊时间戳（如 13:00）并保持严格升序去重', () => {
    const t1300 = Math.floor(Date.UTC(2026, 8, 24, 13, 0) / 1000);
    const t0930 = Math.floor(Date.UTC(2026, 8, 24, 9, 30) / 1000);
    const slots = buildSessionSlots('2026-09-24', 1, 'CN', [t1300, t0930]);
    expect(slots).toHaveLength(242);
    expect(slots.includes(t1300)).toBe(true);
    for (let i = 1; i < slots.length; i += 1) {
      expect(slots[i]).toBeGreaterThan(slots[i - 1]);
    }
  });
});

describe('formatSessionTickMark & sessionHoursLabel', () => {
  const sec = (h: number, mi: number) => Math.floor(Date.UTC(2026, 8, 24, h, mi) / 1000);

  it('A 股午休边界（含 13:01）显示 11:30/13:00，其余显示 HH:mm', () => {
    expect(formatSessionTickMark(sec(9, 30), 'CN')).toBe('09:30');
    expect(formatSessionTickMark(sec(11, 30), 'CN')).toBe('11:30/13:00');
    expect(formatSessionTickMark(sec(13, 0), 'CN')).toBe('11:30/13:00');
    expect(formatSessionTickMark(sec(13, 1), 'CN')).toBe('11:30/13:00');
    expect(formatSessionTickMark(sec(15, 0), 'CN')).toBe('15:00');
  });

  it('港股午休边界（含 13:01）显示 12:00/13:00，美股无午休', () => {
    expect(formatSessionTickMark(sec(12, 0), 'HK')).toBe('12:00/13:00');
    expect(formatSessionTickMark(sec(13, 0), 'HK')).toBe('12:00/13:00');
    expect(formatSessionTickMark(sec(13, 1), 'HK')).toBe('12:00/13:00');
    expect(formatSessionTickMark(sec(12, 0), 'US')).toBe('12:00');
    expect(sessionHoursLabel('CN')).toContain('11:30');
    expect(sessionHoursLabel('HK')).toContain('12:00');
    expect(sessionHoursLabel('US')).toContain('16:00');
  });
});

describe('adaptiveRange', () => {
  it('上涨日：下沿只留 1% 保底，上沿跟到最高价', () => {
    expect(adaptiveRange([{ close: 100 }, { close: 103 }, { close: 106 }], 100))
      .toEqual({ from: 99, to: 106 });
  });

  it('下跌日：上沿留 1%，下沿跟到最低价', () => {
    expect(adaptiveRange([{ close: 100 }, { close: 97 }, { close: 94 }], 100))
      .toEqual({ from: 94, to: 101 });
  });

  it('全天走平时两侧各留 1%', () => {
    expect(adaptiveRange([{ close: 100.1 }, { close: 100.05 }], 100))
      .toEqual({ from: 99, to: 101 });
  });

  it('均价线也参与取幅', () => {
    expect(adaptiveRange([{ close: 100, avgPrice: 106 }], 100))
      .toEqual({ from: 99, to: 106 });
  });

  it('均价缺失或非数字时只看收盘价', () => {
    expect(adaptiveRange([{ close: 103, avgPrice: undefined }, { close: 97, avgPrice: NaN }], 100))
      .toEqual({ from: 97, to: 103 });
  });
});

describe('percentText', () => {
  it('按昨收换算，正数带 + 号', () => {
    expect(percentText(110, 100)).toBe('+10.00%');
    expect(percentText(90, 100)).toBe('-10.00%');
    expect(percentText(100, 100)).toBe('0.00%');
  });

  it('昨收无效时给空串，不写出 Infinity%', () => {
    expect(percentText(110, 0)).toBe('');
    expect(percentText(110, NaN)).toBe('');
  });
});
