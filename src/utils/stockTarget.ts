// src/utils/stockTarget.ts — 标的身份比对与按需报价轮询节奏
import type { StockTarget } from '@/types';

/** 归一化 `(market, code)` 唯一键，用于自选股与临时预览标的的跨态比对。 */
export function stockTargetKey(target: Pick<StockTarget, 'code' | 'market'>): string {
  return `${target.market.toUpperCase()}:${target.code.toLowerCase()}`;
}

/** 判断两个标的是否指向同一只证券（不依赖数据库 id，预览加自选后仍视为同一标的）。 */
export function isSameStockTarget(
  a: Pick<StockTarget, 'code' | 'market'> | null | undefined,
  b: Pick<StockTarget, 'code' | 'market'> | null | undefined,
): boolean {
  if (!a || !b) return false;
  return stockTargetKey(a) === stockTargetKey(b);
}

/**
 * 临时预览标的（不在自选池中）的按需报价轮询间隔（毫秒）。
 * A 股与五档盘口保持一致（3s）；港美股走 Yahoo 接口，放慢到 30s 避免触发限流。
 */
export function resolveQuotePollIntervalMs(market: string): number {
  return market.toUpperCase() === 'CN' ? 3000 : 30_000;
}
