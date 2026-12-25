import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MOVING_AVERAGE_PERIODS,
  MAX_MOVING_AVERAGE_COUNT,
  MAX_MOVING_AVERAGE_PERIOD,
  MIN_MOVING_AVERAGE_PERIOD,
  nextMovingAveragePeriod,
  parseMovingAveragePeriods,
  normalizeMovingAveragePeriods,
} from './movingAverage';

describe('moving average settings', () => {
  it('uses the existing four-line configuration for missing or invalid values', () => {
    expect(parseMovingAveragePeriods(undefined)).toEqual([5, 10, 20, 60]);
    expect(parseMovingAveragePeriods('{')).toEqual([5, 10, 20, 60]);
    expect(parseMovingAveragePeriods('{"periods":"5"}')).toEqual([5, 10, 20, 60]);
    expect(parseMovingAveragePeriods('{"periods":[5]}')).toEqual([5]);
    expect(parseMovingAveragePeriods('[7,14]')).toEqual([7, 14]);
  });

  it('keeps valid positive integer periods in order and limits the count to ten', () => {
    expect(normalizeMovingAveragePeriods([20, 5, 10.7, 0, -3, '30', 60])).toEqual([20, 5, 60]);
    expect(normalizeMovingAveragePeriods(Array.from({ length: 12 }, (_, i) => i + 1)))
      .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(normalizeMovingAveragePeriods([MAX_MOVING_AVERAGE_PERIOD + 1]))
      .toEqual([MAX_MOVING_AVERAGE_PERIOD]);
    expect(normalizeMovingAveragePeriods([])).toEqual(DEFAULT_MOVING_AVERAGE_PERIODS);
    expect(normalizeMovingAveragePeriods([MIN_MOVING_AVERAGE_PERIOD - 1]))
      .toEqual(DEFAULT_MOVING_AVERAGE_PERIODS);
    expect(MAX_MOVING_AVERAGE_COUNT).toBe(10);
  });

  it('chooses the next unused preset, then finds an unused period', () => {
    expect(nextMovingAveragePeriod([5, 10, 20, 60])).toBe(120);
    expect(nextMovingAveragePeriod([5, 10, 20, 60, 120, 250, 500, 750, 1000, 1500]))
      .toBe(1501);
  });
});
