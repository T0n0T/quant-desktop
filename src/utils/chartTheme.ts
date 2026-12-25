// src/utils/chartTheme.ts
// Lightweight Charts v5 主题色板、价格格式化与通用样式构造。
// 所有涨跌语义色统一从 variables.css 解析（dark/light × cn/us 四象限唯一真源）。

import {
  CrosshairMode,
  type DeepPartial,
  type ChartOptions,
} from 'lightweight-charts';
import type { ResolvedTheme } from '@/utils/theme';
import { hexToRgba } from '@/utils/color';
import { cnCategory, formatPrice, getPricePrecision } from '@/utils/format';

export interface ChartPalette {
  background: string;
  text: string;
  gridH: string;
  gridV: string;
  border: string;
  crosshairLine: string;
  crosshairLabelBg: string;
  crosshairLabelText: string;
  paneSeparator: string;
  paneSeparatorHover: string;
  rise: string;
  fall: string;
  noChange: string;
  riseVol: string;
  fallVol: string;
  riseHist: string;
  fallHist: string;
  minuteLine: string;
  minuteAreaTop: string;
  minuteAreaBottom: string;
  avgLine: string;
  prevCloseLine: string;
  highLowText: string;
  bollUpper: string;
  bollMid: string;
  bollLower: string;
  macdDif: string;
  macdDea: string;
  kdjK: string;
  kdjD: string;
  kdjJ: string;
  rsi6: string;
  rsi12: string;
  rsi24: string;
}

/**
 * 解析当前主题与涨跌配色下的图表色板。
 * 优先读取 `<html data-theme data-color-scheme>` 上的 CSS 令牌，缺省时按主题和方案回落。
 */
export function resolveChartPalette(
  theme: ResolvedTheme,
  colorScheme: 'cn' | 'us',
): ChartPalette {
  const isDark = theme === 'dark';
  let up = colorScheme === 'us'
    ? (isDark ? '#0ecb81' : '#009c64')
    : (isDark ? '#f6465d' : '#e22943');
  let down = colorScheme === 'us'
    ? (isDark ? '#f6465d' : '#e22943')
    : (isDark ? '#0ecb81' : '#009c64');

  if (typeof document !== 'undefined' && typeof getComputedStyle === 'function') {
    const style = getComputedStyle(document.documentElement);
    const cssUp = style.getPropertyValue('--color-up').trim();
    const cssDown = style.getPropertyValue('--color-down').trim();
    if (cssUp) up = cssUp;
    if (cssDown) down = cssDown;
  }

  const noChange = isDark ? '#7a828f' : '#6b7280';
  const minuteLine = isDark ? '#e9edf3' : '#111827';

  return {
    background: isDark ? '#000000' : '#ffffff',
    text: isDark ? '#7a828f' : '#6b7280',
    gridH: isDark ? 'rgba(255, 255, 255, 0.055)' : 'rgba(0, 0, 0, 0.055)',
    gridV: isDark ? 'rgba(255, 255, 255, 0.032)' : 'rgba(0, 0, 0, 0.032)',
    border: isDark ? '#222222' : '#e2e5e9',
    crosshairLine: isDark ? 'rgba(255, 255, 255, 0.30)' : 'rgba(17, 19, 24, 0.28)',
    crosshairLabelBg: isDark ? '#272727' : '#111318',
    crosshairLabelText: '#f3f5f8',
    paneSeparator: isDark ? '#222222' : '#e2e5e9',
    paneSeparatorHover: isDark ? 'rgba(245, 166, 35, 0.40)' : 'rgba(180, 83, 9, 0.35)',
    rise: up,
    fall: down,
    noChange,
    riseVol: hexToRgba(up, isDark ? 0.44 : 0.45),
    fallVol: hexToRgba(down, isDark ? 0.44 : 0.45),
    riseHist: hexToRgba(up, isDark ? 0.72 : 0.72),
    fallHist: hexToRgba(down, isDark ? 0.72 : 0.72),
    minuteLine,
    minuteAreaTop: hexToRgba(minuteLine, isDark ? 0.14 : 0.10),
    minuteAreaBottom: hexToRgba(minuteLine, 0.0),
    avgLine: isDark ? '#f5a623' : '#d97706',
    prevCloseLine: 'rgba(139, 148, 158, 0.55)',
    highLowText: isDark ? '#9aa3b2' : '#4b5563',
    bollUpper: isDark ? '#e5a93c' : '#c9830a',
    bollMid: isDark ? '#47b5d8' : '#0284c7',
    bollLower: isDark ? '#9b6ede' : '#7c3aed',
    macdDif: isDark ? '#e5a93c' : '#c9830a',
    macdDea: isDark ? '#47b5d8' : '#0284c7',
    kdjK: isDark ? '#e5a93c' : '#c9830a',
    kdjD: isDark ? '#47b5d8' : '#0284c7',
    kdjJ: isDark ? '#c084fc' : '#9333ea',
    rsi6: isDark ? '#e5a93c' : '#c9830a',
    rsi12: isDark ? '#47b5d8' : '#0284c7',
    rsi24: isDark ? '#c084fc' : '#9333ea',
  };
}

/**
 * 构建 lightweight-charts v5 通用主题配置。
 * `attributionLogo: false` 隐藏画布内部 TradingView 图标，由图表底部 Powered by 提示与
 * 设置页「关于」中的完整声明履行署名要求。
 */
export function buildChartThemeOptions(palette: ChartPalette): DeepPartial<ChartOptions> {
  return {
    layout: {
      attributionLogo: false,
      background: { color: palette.background },
      textColor: palette.text,
      fontSize: 10.5,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
      panes: {
        enableResize: true,
        separatorColor: palette.paneSeparator,
        separatorHoverColor: palette.paneSeparatorHover,
      },
    },
    grid: {
      vertLines: { color: palette.gridV },
      horzLines: { color: palette.gridH },
    },
    timeScale: {
      borderColor: palette.border,
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: {
        color: palette.crosshairLine,
        labelBackgroundColor: palette.crosshairLabelBg,
      },
      horzLine: {
        color: palette.crosshairLine,
        labelBackgroundColor: palette.crosshairLabelBg,
      },
    },
  };
}

/**
 * 根据标的类别与最近 10 根 OHLC 自适应价格精度（ETF/LOF 固定 3 位，其余按值自适配 2 或 3 位）。
 */
export function detectBarsPrecision(
  bars: readonly { open: number; high: number; low: number; close: number }[],
  code = '',
): number {
  const category = cnCategory(code);
  if (category === 'ETF' || category === 'LOF') return 3;
  const recent = bars.slice(-10);
  for (const bar of recent) {
    for (const val of [bar.open, bar.high, bar.low, bar.close]) {
      if (val != null && Number.isFinite(val) && val !== 0 && getPricePrecision(val) === 3) {
        return 3;
      }
    }
  }
  return 2;
}

export function buildPriceFormat(precision: number) {
  const digits = Math.max(0, Math.min(6, Math.round(precision)));
  const minMove = Number((1 / Math.pow(10, digits)).toFixed(digits));
  return {
    type: 'custom' as const,
    minMove,
    formatter: (value: number) => formatPrice(value, '--', digits),
  };
}
