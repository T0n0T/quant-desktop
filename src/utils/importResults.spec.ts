import { describe, expect, it } from 'vitest';
import type { ImportRowResult } from '@/types';
import { collapseDuplicateImportResults } from './importResults';

function row(
  status: ImportRowResult['status'],
  code: string | null = 'sh600519',
  market: string | null = 'CN',
): ImportRowResult {
  return { line: 1, status, input: code ?? '', code, name: '贵州茅台', market, message: null };
}

describe('collapseDuplicateImportResults', () => {
  it('同批重复写入降级为已存在，保留第一次结果', () => {
    const result = collapseDuplicateImportResults([
      row('added'),
      row('added'),
    ]);
    expect(result.map((r) => r.status)).toEqual(['added', 'exists']);
    expect(result[1].message).toBe('已在本次导入中添加');
  });

  it('不同市场同代码不互相归并', () => {
    const result = collapseDuplicateImportResults([
      row('added', '00700', 'HK'),
      row('added', '00700', 'US'),
    ]);
    expect(result.map((r) => r.status)).toEqual(['added', 'added']);
  });

  it('失败项不参与归并；没有代码/市场的行原样返回', () => {
    const result = collapseDuplicateImportResults([
      row('failed'),
      row('added'),
      row('failed', null, null),
      row('added'),
    ]);
    expect(result.map((r) => r.status)).toEqual(['failed', 'added', 'failed', 'exists']);
  });
});
