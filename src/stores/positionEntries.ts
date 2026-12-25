// src/stores/positionEntries.ts
// 按个股隔离存储用户手动设定的买点（买入日、买入价、止盈回撤口径）。
// 仅负责买点输入持久化，具体退出规则与参考线完全交给统一无代码 JSON 指标体系消费。

import { defineStore } from 'pinia';
import { shallowRef } from 'vue';
import type { BuyPointContext, TrailingStopMode } from '@/utils/quantIndicatorRunner';

export const POSITION_ENTRIES_STORAGE_KEY = 'quant:position-entries:v1';

export interface StoredPositionEntry extends BuyPointContext {
  updatedAt: number;
}

export function positionEntryKey(market: string, code: string): string {
  return `${market.trim().toUpperCase()}:${code.trim()}`;
}

function parseTrailingMode(raw: unknown): TrailingStopMode {
  return raw === 'atr' || raw === 'hybrid' ? raw : 'fixed';
}

function isValidYmd(raw: unknown): raw is string {
  return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim());
}

export function readPositionEntriesState(raw: string | null): Record<string, StoredPositionEntry> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, StoredPositionEntry> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const obj = val as Partial<StoredPositionEntry>;
      if (
        !isValidYmd(obj.buyDate) ||
        typeof obj.buyPrice !== 'number' ||
        !Number.isFinite(obj.buyPrice) ||
        obj.buyPrice <= 0
      ) {
        continue;
      }
      out[key] = {
        buyDate: obj.buyDate.trim(),
        buyPrice: obj.buyPrice,
        trailingMode: parseTrailingMode(obj.trailingMode),
        updatedAt:
          typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
            ? obj.updatedAt
            : Date.now(),
      };
    }
    return out;
  } catch {
    return {};
  }
}

export const usePositionEntriesStore = defineStore('positionEntries', () => {
  const entries = shallowRef<Record<string, StoredPositionEntry>>({});
  let initialized = false;

  function persist() {
    try {
      window.localStorage.setItem(POSITION_ENTRIES_STORAGE_KEY, JSON.stringify(entries.value));
    } catch {
      // 存储不可用时保持内存态可用
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    try {
      entries.value = readPositionEntriesState(
        window.localStorage.getItem(POSITION_ENTRIES_STORAGE_KEY),
      );
    } catch {
      entries.value = {};
    }
  }

  function getEntry(market: string, code: string): StoredPositionEntry | null {
    return entries.value[positionEntryKey(market, code)] ?? null;
  }

  function setEntry(market: string, code: string, config: BuyPointContext) {
    if (!isValidYmd(config.buyDate) || !Number.isFinite(config.buyPrice) || config.buyPrice <= 0) {
      return;
    }
    const key = positionEntryKey(market, code);
    entries.value = {
      ...entries.value,
      [key]: {
        buyDate: config.buyDate.trim(),
        buyPrice: Number(config.buyPrice),
        trailingMode: parseTrailingMode(config.trailingMode),
        updatedAt: Date.now(),
      },
    };
    persist();
  }

  function clearEntry(market: string, code: string) {
    const key = positionEntryKey(market, code);
    if (!(key in entries.value)) return;
    const next = { ...entries.value };
    delete next[key];
    entries.value = next;
    persist();
  }

  return {
    entries,
    init,
    getEntry,
    setEntry,
    clearEntry,
  };
});
