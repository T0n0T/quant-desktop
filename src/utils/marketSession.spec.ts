import { describe, expect, it } from 'vitest';
import { resolveMarketSession, sessionFromBackendName } from './marketSession';

/** 构造北京时间对应的真实 UTC 毫秒时间戳（避免测试机时区干扰）。 */
function bjTime(isoWithoutTz: string): number {
  return Date.parse(`${isoWithoutTz}+08:00`);
}

describe('resolveMarketSession', () => {
  it('工作日各时段准确映射', () => {
    // 2026-06-18 是周四
    expect(resolveMarketSession(bjTime('2026-06-18T09:15:00')).key).toBe('pre');
    expect(resolveMarketSession(bjTime('2026-06-18T09:30:00')).key).toBe('morning');
    expect(resolveMarketSession(bjTime('2026-06-18T09:30:00')).trading).toBe(true);
    expect(resolveMarketSession(bjTime('2026-06-18T11:29:59')).key).toBe('morning');
    expect(resolveMarketSession(bjTime('2026-06-18T11:30:00')).key).toBe('lunch');
    expect(resolveMarketSession(bjTime('2026-06-18T12:59:59')).key).toBe('lunch');
    expect(resolveMarketSession(bjTime('2026-06-18T13:00:00')).key).toBe('afternoon');
    expect(resolveMarketSession(bjTime('2026-06-18T14:59:59')).trading).toBe(true);
    expect(resolveMarketSession(bjTime('2026-06-18T15:00:00')).key).toBe('closed');
    expect(resolveMarketSession(bjTime('2026-06-18T15:00:00')).trading).toBe(false);
  });

  it('周末全天归为已休市', () => {
    // 2026-06-20 周六，2026-06-21 周日
    expect(resolveMarketSession(bjTime('2026-06-20T10:30:00')).key).toBe('closed');
    expect(resolveMarketSession(bjTime('2026-06-21T14:00:00')).key).toBe('closed');
  });
});

describe('sessionFromBackendName', () => {
  it('映射后端 market_clock::name 的全部 5 个时段', () => {
    expect(sessionFromBackendName('盘前')?.key).toBe('pre');
    expect(sessionFromBackendName('早盘')?.trading).toBe(true);
    expect(sessionFromBackendName('午休')?.key).toBe('lunch');
    expect(sessionFromBackendName('午盘')?.trading).toBe(true);
    expect(sessionFromBackendName('休市')?.key).toBe('closed');
    expect(sessionFromBackendName('未知')).toBeNull();
    expect(sessionFromBackendName(undefined)).toBeNull();
  });
});
