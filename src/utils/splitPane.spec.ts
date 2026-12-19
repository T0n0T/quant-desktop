import { describe, expect, it } from 'vitest';
import {
  SPLIT_MAX_DRAWER_WIDTH,
  SPLIT_MIN_DRAWER_WIDTH,
  clampDrawerWidth,
  computeDraggedWidth,
  defaultDrawerWidth,
  getDrawerBounds,
} from './splitPane';

describe('splitPane', () => {
  it('在常见宽屏（1388px）下给出合理上下界与默认宽度', () => {
    const bounds = getDrawerBounds(1388);
    expect(bounds.min).toBe(SPLIT_MIN_DRAWER_WIDTH);
    expect(bounds.max).toBe(SPLIT_MAX_DRAWER_WIDTH);
    expect(defaultDrawerWidth(1388)).toBe(663);
  });

  it('中等窗口（1080px）时受 65% 比例和左侧 360px 保底双重约束', () => {
    // 1080 * 0.65 = 702；1080 - 360 = 720 → 上界取较小值 702
    expect(getDrawerBounds(1080)).toEqual({ min: 380, max: 702 });
    // 800 * 0.65 = 520；800 - 360 = 440 → 上界取左侧保底后的 440
    expect(getDrawerBounds(800)).toEqual({ min: 380, max: 440 });
  });

  it('clampDrawerWidth 严格钳制越界值与非法值', () => {
    expect(clampDrawerWidth(100, 1388)).toBe(SPLIT_MIN_DRAWER_WIDTH);
    expect(clampDrawerWidth(1200, 1388)).toBe(SPLIT_MAX_DRAWER_WIDTH);
    expect(clampDrawerWidth(520.4, 1388)).toBe(520);
    expect(clampDrawerWidth(Number.NaN, 1388)).toBe(defaultDrawerWidth(1388));
  });

  it('向左拖增加右侧抽屉宽度，向右拖减小，并受边界约束', () => {
    // 向左拖 100px → 500 + 100 = 600
    expect(computeDraggedWidth(500, 800, 700, 1388)).toBe(600);
    // 向右拖 200px → 500 - 200 = 300 → 钳到 380
    expect(computeDraggedWidth(500, 800, 1000, 1388)).toBe(SPLIT_MIN_DRAWER_WIDTH);
    // 向左拖 500px → 500 + 500 = 1000 → 钳到 760
    expect(computeDraggedWidth(500, 800, 300, 1388)).toBe(SPLIT_MAX_DRAWER_WIDTH);
  });
});
