// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SUB_INDICATORS,
  LEGACY_DUAL_SUB_PANE_STORAGE_KEY,
  SUB_INDICATORS_STORAGE_KEY,
  loadSubIndicators,
  parseSubIndicators,
  saveSubIndicators,
} from './subIndicators';

describe('parseSubIndicators', () => {
  it('normalizes array order and removes duplicates / unknowns', () => {
    expect(parseSubIndicators(['RSI', 'VOL', 'MACD', 'VOL', 'BOGUS'])).toEqual([
      'VOL',
      'MACD',
      'RSI',
    ]);
  });

  it('preserves explicit empty array so user can hide all sub panes', () => {
    expect(parseSubIndicators([])).toEqual([]);
  });

  it('accepts legacy single indicator string and falls back to defaults on invalid input', () => {
    expect(parseSubIndicators('KDJ')).toEqual(['KDJ']);
    expect(parseSubIndicators('RSI')).toEqual(['RSI']);
    expect(parseSubIndicators('UNKNOWN')).toEqual(DEFAULT_SUB_INDICATORS);
    expect(parseSubIndicators(null)).toEqual(DEFAULT_SUB_INDICATORS);
  });
});

describe('loadSubIndicators / saveSubIndicators', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('defaults to VOL + MACD and migrates legacy single-pane flag', () => {
    expect(loadSubIndicators()).toEqual(['VOL', 'MACD']);

    window.localStorage.setItem(LEGACY_DUAL_SUB_PANE_STORAGE_KEY, '0');
    expect(loadSubIndicators()).toEqual(['VOL']);
  });

  it('persists 0-4 sub-indicator combinations and takes precedence over legacy key', () => {
    window.localStorage.setItem(LEGACY_DUAL_SUB_PANE_STORAGE_KEY, '0');
    saveSubIndicators(['RSI', 'KDJ', 'VOL']);
    expect(window.localStorage.getItem(SUB_INDICATORS_STORAGE_KEY)).toBe('["VOL","KDJ","RSI"]');
    expect(loadSubIndicators()).toEqual(['VOL', 'KDJ', 'RSI']);

    saveSubIndicators([]);
    expect(loadSubIndicators()).toEqual([]);
  });
});
