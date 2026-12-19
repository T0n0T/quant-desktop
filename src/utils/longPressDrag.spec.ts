import { describe, expect, it } from 'vitest';
import {
  DRAG_AUTOSCROLL_EDGE,
  DRAG_AUTOSCROLL_MAX_STEP,
  LONG_PRESS_TOLERANCE,
  exceedsPressTolerance,
  horizontalAutoScrollDelta,
  resolveHorizontalDrop,
  resolveVerticalDrop,
  verticalAutoScrollDelta,
} from './longPressDrag';

const rows = [
  { top: 0, bottom: 28 },
  { top: 28, bottom: 56 },
  { top: 56, bottom: 84 },
];

describe('长按拖动纯算术', () => {
  it('按住不动允许抖动，超过容差立即取消长按', () => {
    expect(LONG_PRESS_TOLERANCE).toBe(6);
    expect(exceedsPressTolerance(10, 10, 13, 13)).toBe(false); // 平方距离 18 ≤ 36
    expect(exceedsPressTolerance(10, 10, 14, 14)).toBe(false); // 32 ≤ 36
    expect(exceedsPressTolerance(10, 10, 15, 14)).toBe(true); // 41 > 36
    expect(exceedsPressTolerance(10, 10, 10, 16, 5)).toBe(true);
  });

  it('纵向落点按行的上半/下半决定插前或插后', () => {
    expect(resolveVerticalDrop(2, rows, 10)).toMatchObject({ over: 0, after: false, target: 0 });
    expect(resolveVerticalDrop(2, rows, 38)).toMatchObject({ over: 1, after: false, target: 1 });
    expect(resolveVerticalDrop(0, rows, 50)).toMatchObject({ over: 1, after: true, target: 1 });
    expect(resolveVerticalDrop(0, rows, 100)).toMatchObject({ over: 2, after: true, target: 2 });
    // 行间空隙：落在下一行上半段 → 插到下一行之前；源项就在它前面，移除后原位不动
    expect(resolveVerticalDrop(0, rows, 28)).toMatchObject({ over: 1, after: false, target: 0 });
    expect(resolveVerticalDrop(2, rows, 28)).toMatchObject({ over: 1, after: false, target: 1 });
  });

  it('拖到自身原点或相邻边界不产生顺序变化', () => {
    expect(resolveVerticalDrop(1, rows, 30)).toMatchObject({ over: 1, target: 1 });
    expect(resolveVerticalDrop(1, rows, 55)).toMatchObject({ over: 1, after: true, target: 1 });
    expect(resolveVerticalDrop(0, rows, 20)).toMatchObject({ over: 0, target: 0 });
    expect(resolveVerticalDrop(-1, rows, 20)).toBeNull();
    expect(resolveVerticalDrop(0, [], 20)).toBeNull();
    expect(resolveVerticalDrop(0, rows, Number.NaN)).toBeNull();
  });

  it('横向标签落点按左右半区判定', () => {
    const tabs = [
      { left: 0, right: 80 },
      { left: 80, right: 160 },
      { left: 160, right: 240 },
    ];
    expect(resolveHorizontalDrop(2, tabs, 20)).toMatchObject({ over: 0, after: false, target: 0 });
    expect(resolveHorizontalDrop(0, tabs, 130)).toMatchObject({ over: 1, after: true, target: 1 });
    expect(resolveHorizontalDrop(0, tabs, 600)).toMatchObject({ over: 2, after: true, target: 2 });
    expect(resolveHorizontalDrop(1, tabs, 10)).toMatchObject({ target: 0 });
    expect(resolveHorizontalDrop(1, tabs, 100)).toMatchObject({ target: 1 });
  });

  it('自动滚动只在边缘触发，越靠边越快，中间为 0', () => {
    expect(DRAG_AUTOSCROLL_EDGE).toBe(32);
    expect(DRAG_AUTOSCROLL_MAX_STEP).toBe(14);
    const bounds = { top: 100, bottom: 500 };
    expect(verticalAutoScrollDelta(250, bounds)).toBe(0);
    expect(verticalAutoScrollDelta(100, bounds)).toBe(-14);
    expect(verticalAutoScrollDelta(130, bounds)).toBe(-ceil((2 / 32) * 14));
    expect(verticalAutoScrollDelta(500, bounds)).toBe(14);
    expect(verticalAutoScrollDelta(480, bounds)).toBe(ceil((12 / 32) * 14));
    expect(verticalAutoScrollDelta(50, bounds)).toBe(-14);
    // 窗口很矮时滚动区收缩到容器 1/3，避免整条列表都在滚动触发区
    expect(verticalAutoScrollDelta(105, { top: 100, bottom: 130 })).toBe(-7);
  });

  it('横向自动滚动同样只在两侧生效', () => {
    const bounds = { left: 400, right: 900 };
    expect(horizontalAutoScrollDelta(650, bounds)).toBe(0);
    expect(horizontalAutoScrollDelta(410, bounds)).toBe(-10); // ceil((22/32)*14)
    expect(horizontalAutoScrollDelta(890, bounds)).toBe(10);
    expect(horizontalAutoScrollDelta(1000, bounds)).toBe(14);
    expect(horizontalAutoScrollDelta(Number.NaN, bounds)).toBe(0);
  });
});

function ceil(n: number): number {
  return Math.ceil(n);
}
