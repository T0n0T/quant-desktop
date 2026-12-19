// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  DUAL_SUB_PANE_STORAGE_KEY,
  dualSubPaneHeights,
  loadDualSubPaneEnabled,
  saveDualSubPaneEnabled,
  subPaneHeight,
} from './paneSize';

describe('subPaneHeight', () => {
  it('按图区高度的 28% 取，夹在 48–80px', () => {
    expect(subPaneHeight(200)).toBe(56);
    expect(subPaneHeight(1000)).toBe(80);
    expect(subPaneHeight(100)).toBe(48);
  });

  it('图区高度未知时给兜底值，不产生 NaN', () => {
    expect(subPaneHeight(0)).toBe(72);
    expect(subPaneHeight(NaN)).toBe(72);
  });
});

describe('dualSubPaneHeights', () => {
  it('常规高度下两格夹在各自区间，主图吃到余量并保底约 58%', () => {
    expect(dualSubPaneHeights(300)).toEqual({ mainHeight: 198, volumeHeight: 48, subHeight: 54 });
    expect(dualSubPaneHeights(360)).toEqual({ mainHeight: 237, volumeHeight: 58, subHeight: 65 });
    expect(dualSubPaneHeights(540)).toEqual({ mainHeight: 404, volumeHeight: 64, subHeight: 72 });
    expect(dualSubPaneHeights(1000)).toEqual({ mainHeight: 864, volumeHeight: 64, subHeight: 72 });
  });

  it('矮图区按比例收紧两格，主图仍至少 58% 且副图不低于 30px', () => {
    const at200 = dualSubPaneHeights(200);
    expect(at200).toEqual({ mainHeight: 116, volumeHeight: 40, subHeight: 44 });
    expect(at200.mainHeight / 200).toBeGreaterThanOrEqual(0.58);

    const at160 = dualSubPaneHeights(160);
    expect(at160.mainHeight).toBeGreaterThanOrEqual(Math.ceil(160 * 0.58));
    expect(at160.volumeHeight).toBeGreaterThanOrEqual(30);
    expect(at160.subHeight).toBeGreaterThanOrEqual(30);
    expect(at160.mainHeight + at160.volumeHeight + at160.subHeight).toBe(160);
  });

  it('非法高度用 360 参考值兜底，三格之和恒等于总高', () => {
    expect(dualSubPaneHeights(0)).toEqual(dualSubPaneHeights(360));
    expect(dualSubPaneHeights(Number.NaN)).toEqual(dualSubPaneHeights(360));
    for (const h of [120, 160, 241, 300, 360, 540, 888]) {
      const panes = dualSubPaneHeights(h);
      expect(panes.mainHeight + panes.volumeHeight + panes.subHeight).toBe(h);
      expect(Object.values(panes).every(Number.isInteger)).toBe(true);
    }
  });

  it('双副图偏好默认开启，可持久化关闭并恢复', () => {
    window.localStorage.removeItem(DUAL_SUB_PANE_STORAGE_KEY);
    expect(loadDualSubPaneEnabled()).toBe(true);
    saveDualSubPaneEnabled(false);
    expect(loadDualSubPaneEnabled()).toBe(false);
    saveDualSubPaneEnabled(true);
    expect(loadDualSubPaneEnabled()).toBe(true);
  });
});
