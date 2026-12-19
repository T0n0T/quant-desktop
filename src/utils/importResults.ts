import type { ImportRowResult } from '@/types';

/**
 * 同一次导入里，同一只股票可能同时以代码和名称出现（例如分处两行，
 * 解析阶段无法在不联网查股票字典的情况下把它们识别成同一只）。
 * 后端逐行落库：第一条 added，后面的写入实际是 no-op，但会按导入前快照再报 added。
 * 这里按落库结果 (market, code) 归并：重复项降级为 exists，并保留逐行结果列表。
 * 失败项不参与归并，避免把前面失败、后面成功的情况误标成已存在。
 */
export function collapseDuplicateImportResults(results: readonly ImportRowResult[]): ImportRowResult[] {
  const seen = new Set<string>();
  return results.map((r) => {
    if (!r.code || !r.market || r.status === 'failed') return r;
    const key = `${r.market}:${r.code}`;
    if (seen.has(key)) {
      return {
        ...r,
        status: 'exists',
        message: r.message ?? '已在本次导入中添加',
      };
    }
    seen.add(key);
    return r;
  });
}
