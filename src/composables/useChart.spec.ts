// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';

/**
 * K 线并发与翻页护栏（lightweight-charts v5）：
 * - 切股/切周期后旧 forward 响应必须被 dataEpoch 丢弃，不能污染新标的；
 * - 同一标的的 forward 正常合入、去重并保持可见逻辑范围；
 * - 分钟 K 仅通达信 CN 支持按 YYYYMMDDHHmm 前向翻页；
 * - 加载失败后停止前向翻页，且立刻停掉上一标的的增量刷新定时器。
 */
const mocks = vi.hoisted(() => {
  const createMockSeries = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    applyOptions: vi.fn(),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    createPriceLine: vi.fn(() => ({})),
    removePriceLine: vi.fn(),
    priceScale: vi.fn(() => ({ applyOptions: vi.fn() })),
  });
  const createMockPane = (index: number) => ({
    paneIndex: vi.fn(() => index),
    setVisible: vi.fn(),
    setStretchFactor: vi.fn(),
    setPreserveEmptyPane: vi.fn(),
  });

  let nextPaneIndex = 1;
  const panes = [createMockPane(0)];
  let logicalRange: { from: number; to: number } | null = { from: 0, to: 100 };

  const timeScale = {
    applyOptions: vi.fn(),
    getVisibleLogicalRange: vi.fn(() => logicalRange),
    setVisibleLogicalRange: vi.fn((r: { from: number; to: number }) => {
      logicalRange = r;
    }),
    subscribeVisibleLogicalRangeChange: vi.fn(),
    unsubscribeVisibleLogicalRangeChange: vi.fn(),
  };

  const chart = {
    addSeries: vi.fn(() => createMockSeries()),
    removeSeries: vi.fn(),
    addPane: vi.fn(() => {
      const pane = createMockPane(nextPaneIndex++);
      panes.push(pane);
      return pane;
    }),
    panes: vi.fn(() => panes),
    applyOptions: vi.fn(),
    resize: vi.fn(),
    remove: vi.fn(),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    subscribeClick: vi.fn(),
    unsubscribeClick: vi.fn(),
    timeScale: vi.fn(() => timeScale),
  };

  const reset = () => {
    nextPaneIndex = 1;
    panes.splice(1);
    logicalRange = { from: 0, to: 100 };
  };

  return { chart, timeScale, reset };
});

vi.mock('lightweight-charts', () => ({
  createChart: vi.fn(() => mocks.chart),
  createSeriesMarkers: vi.fn(() => ({
    setMarkers: vi.fn(),
    detach: vi.fn(),
    markers: vi.fn(() => []),
  })),
  CandlestickSeries: 'CandlestickSeries',
  HistogramSeries: 'HistogramSeries',
  LineSeries: 'LineSeries',
  CrosshairMode: { Normal: 0 },
  LineStyle: { Solid: 0, Dotted: 1, Dashed: 2 },
}));

vi.mock('lightweight-charts-indicators/render', () => ({
  IndicatorRenderer: vi.fn().mockImplementation(() => ({
    render: vi.fn(),
    clear: vi.fn(),
  })),
}));

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { useChart } from './useChart';
import { useSettingsStore } from '@/stores/settings';
import { parseKLineDateToWallSec } from '@/utils/klineTime';

function bar(date: string, close: number) {
  return { date, open: close, high: close, low: close, close, volume: 100, turnover: 1000 };
}

const A_MAIN = [bar('2020-01-02', 10), bar('2026-01-02', 11)];
const A_HISTORY = [bar('2000-01-04', 5)];
const B_MAIN = [bar('2010-01-04', 20), bar('2026-01-02', 21)];

let teardown: (() => void) | null = null;

function mountChart() {
  const code = ref('sh600000');
  const market = ref('cn');
  const name = ref('A');
  const chartRef = ref<HTMLElement | null>(document.createElement('div'));
  let api!: ReturnType<typeof useChart>;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({
    setup() {
      api = useChart({
        chartRef,
        code,
        market,
        name,
      });
      return () => null;
    },
  });
  app.mount(host);
  teardown = () => {
    api?.disposeChart();
    app.unmount();
    host.remove();
  };
  return { api, code };
}

describe('useChart 并发与翻页护栏', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.reset();
    vi.clearAllMocks();
  });

  afterEach(() => {
    teardown?.();
    teardown = null;
  });

  it('切股后旧 forward 返回：丢弃结果，不污染新标的 allData', async () => {
    let resolveForward!: (bars: unknown[]) => void;
    const forwardPromise = new Promise<unknown[]>((resolve) => {
      resolveForward = resolve;
    });
    invokeMock.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd !== 'get_kline') return undefined;
      if (args?.count === 200) return forwardPromise;
      if (args?.code === 'sh600000') return A_MAIN;
      return B_MAIN;
    });

    const { api, code } = mountChart();
    api.initChart('daily');
    await api.loadData('daily');

    const pending = api.loadMoreHistory();

    // 切换到 2010 年才上市的另一只
    code.value = 'sh600001';
    await api.loadData('daily');

    // 上一只的 forward 这时才回来
    resolveForward(A_HISTORY);
    const forwarded = await pending;

    expect(forwarded).toEqual([]);
    expect(api.allData.value.map((d) => d.close)).toEqual([20, 21]);
  });

  it('同一只股票的 forward 正常合入并前移视口', async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd !== 'get_kline') return undefined;
      if (args?.count === 200) return A_HISTORY;
      return A_MAIN;
    });

    const { api } = mountChart();
    api.initChart('daily');
    await api.loadData('daily');

    mocks.timeScale.setVisibleLogicalRange({ from: 10, to: 60 });
    const forwarded = await api.loadMoreHistory();

    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({
      close: 5,
      time: parseKLineDateToWallSec('2000-01-04'),
    });
    expect(api.allData.value).toHaveLength(3);
    expect(api.allData.value[0].close).toBe(5);
    expect(mocks.timeScale.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 11, to: 61 });
  });

  it('forward 响应与已有数据重叠时只合入新增部分（去重）', async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd !== 'get_kline') return undefined;
      if (args?.count === 200) return [...A_MAIN, ...A_HISTORY];
      return A_MAIN;
    });

    const { api } = mountChart();
    api.initChart('daily');
    await api.loadData('daily');

    const forwarded = await api.loadMoreHistory();

    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({
      close: 5,
      time: parseKLineDateToWallSec('2000-01-04'),
    });
    expect(api.allData.value).toHaveLength(3);
  });

  it('腾讯源分钟 K 的 init 不声明还有更早数据（mkline 不支持翻页）', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== 'get_kline') return undefined;
      return A_MAIN;
    });

    const { api } = mountChart();
    api.initChart('30min');
    await api.loadData('30min');

    expect(api.hasMoreForward.value).toBe(false);
    expect(await api.loadMoreHistory()).toEqual([]);
  });

  it('通达信 CN 分钟 K 仍按 YYYYMMDDHHmm 格式的 endDate 前向翻页', async () => {
    useSettingsStore().activeDatasource = 'yahoo_tdx';
    invokeMock.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd !== 'get_kline') return undefined;
      if (args?.count === 200) return [bar('2026-01-02 09:35', 9.8)];
      return [bar('2026-01-02 10:05', 10), bar('2026-01-02 10:35', 10.5)];
    });

    const { api } = mountChart();
    api.initChart('30min');
    await api.loadData('30min');

    expect(api.hasMoreForward.value).toBe(true);
    const forwarded = await api.loadMoreHistory();
    expect(forwarded).toHaveLength(1);

    const forwardCall = invokeMock.mock.calls.find(
      ([cmd, args]) => cmd === 'get_kline' && (args as { count?: number }).count === 200,
    );
    expect((forwardCall?.[1] as { endDate?: string }).endDate).toBe('202601021005');
  });

  it('加载失败后不再前向翻页', async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd !== 'get_kline') return undefined;
      if (args?.code === 'sh600000') return A_MAIN;
      throw new Error('B failed');
    });

    const { api, code } = mountChart();
    api.initChart('daily');
    await api.loadData('daily');
    code.value = 'sh600001';
    await api.loadData('daily');
    vi.mocked(invokeMock).mockClear();

    expect(api.hasMoreForward.value).toBe(false);
    expect(await api.loadMoreHistory()).toEqual([]);
    expect(
      invokeMock.mock.calls.filter(
        ([, args]) => (args as { count?: number } | undefined)?.count === 200,
      ),
    ).toHaveLength(0);
  });

  it('新标的加载失败时，旧标的的自动刷新定时器必须停掉', async () => {
    vi.useFakeTimers();
    try {
      invokeMock.mockImplementation(async (cmd: string, args?: any) => {
        if (cmd !== 'get_kline') return undefined;
        if (args?.count === 10) return [];
        if (args?.code === 'sh600000') return A_MAIN;
        throw new Error('B failed');
      });

      const { api, code } = mountChart();
      api.initChart('daily');
      await api.loadData('daily'); // A 成功，启动 30s 定时器

      code.value = 'sh600001';
      await api.loadData('daily'); // B 失败，不应留下 A 的定时器

      vi.mocked(invokeMock).mockClear();
      await vi.advanceTimersByTimeAsync(31_000);

      const incremental = invokeMock.mock.calls.filter(
        ([, args]) => (args as { count?: number } | undefined)?.count === 10,
      );
      expect(incremental).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
