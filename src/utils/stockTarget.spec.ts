import { describe, expect, it } from 'vitest';
import {
  isSameStockTarget,
  resolveQuotePollIntervalMs,
  stockTargetKey,
} from './stockTarget';

describe('stockTarget', () => {
  it('按市场+代码做大小写无关的同一标的比对，不依赖自选 id', () => {
    const preview = { code: 'sh600519', market: 'CN', name: '贵州茅台' };
    const watched = { id: 42, code: 'SH600519', market: 'cn', name: '贵州茅台' };
    const other = { id: 43, code: 'sz000001', market: 'CN', name: '平安银行' };

    expect(stockTargetKey(preview)).toBe('CN:sh600519');
    expect(isSameStockTarget(preview, watched)).toBe(true);
    expect(isSameStockTarget(preview, other)).toBe(false);
    expect(isSameStockTarget(null, watched)).toBe(false);
    expect(isSameStockTarget(preview, undefined)).toBe(false);
  });

  it('A 股预览 3s 轮询，港美股放慢到 30s', () => {
    expect(resolveQuotePollIntervalMs('CN')).toBe(3000);
    expect(resolveQuotePollIntervalMs('cn')).toBe(3000);
    expect(resolveQuotePollIntervalMs('HK')).toBe(30_000);
    expect(resolveQuotePollIntervalMs('US')).toBe(30_000);
  });
});
