import { describe, expect, it } from 'vitest';
import {
  formatIndexCode,
  formatTurnoverDelta,
  formatPrice,
  formatQuoteAmount,
  formatQuoteChange,
  formatQuotePrice,
  formatQuoteVolume,
  formatMarketPhase,
  formatUsExtendedMove,
  getQuotePrecision,
  marketTag,
} from './format';

// 「较昨同期」的增量界面会按应用配色上色（放量=涨色、缩量=跌色，随 cn/us
// 翻转），但符号仍必须留在文字里 —— 颜色不是唯一信号。这里把「符号 + 取整到亿
// + 持平阈值」钉住。
describe('formatTurnoverDelta', () => {
  it('符号留在文字里', () => {
    expect(formatTurnoverDelta(1234e8)).toBe('+1234亿');
    expect(formatTurnoverDelta(-987.4e8)).toBe('-987亿');
    expect(formatTurnoverDelta(987.6e8)).toBe('+988亿');
  });

  it('不足一亿按持平，不出现 +0亿', () => {
    expect(formatTurnoverDelta(0)).toBe('持平');
    expect(formatTurnoverDelta(0.3e8)).toBe('持平');
    expect(formatTurnoverDelta(-0.4e8)).toBe('持平');
  });

  it('拿不到增量时给空串，调用方据此整块隐藏', () => {
    expect(formatTurnoverDelta(null)).toBe('');
    expect(formatTurnoverDelta(undefined)).toBe('');
    expect(formatTurnoverDelta(NaN)).toBe('');
  });
});

// 指数代码在详情页与设置页各显示一处，两处都得是同一个写法 —— 顺带防止
// 有人把 `s_` 当成交所前缀一起删掉（`s_sz399001` → `399001` 会丢掉深市标记）。
describe('formatIndexCode', () => {
  it('只去数据源的 s_ 前缀，交易所前缀保留', () => {
    expect(formatIndexCode('s_sh000001')).toBe('sh000001');
    expect(formatIndexCode('s_sz399001')).toBe('sz399001');
    expect(formatIndexCode('sh000001')).toBe('sh000001');
    expect(formatIndexCode('')).toBe('');
  });
});

describe('marketTag', () => {
  it('A 股按交易所细分并单独识别科创/创业', () => {
    expect(marketTag('sh600519', 'GP-A')).toBe('沪A');
    expect(marketTag('sh688981', 'GP-A')).toBe('科创');
    expect(marketTag('sh689009', 'GP-A')).toBe('科创');
    expect(marketTag('sz000001', 'GP-A')).toBe('深A');
    expect(marketTag('sz300750', 'GP-A')).toBe('创业');
    expect(marketTag('sz301308', 'GP-A')).toBe('创业');
    expect(marketTag('bj830799', 'GP-A')).toBe('北A');
  });

  it('指数/ETF/LOF/B 股标签保持不变', () => {
    expect(marketTag('sh000001', 'ZS')).toBe('沪指');
    expect(marketTag('sz399001', 'ZS')).toBe('深指');
    expect(marketTag('sh510300', 'ETF')).toBe('ETF');
    expect(marketTag('sz159929', 'ETF')).toBe('ETF');
    expect(marketTag('sz161725', 'LOF')).toBe('LOF');
    expect(marketTag('sh900901', 'GP-B')).toBe('沪B');
  });
});

// ETF/LOF 的最小变动价位是 0.001，精度必须按**类别**定：按数值判断会让 0.740
// 这类整分价格掉回 2 位，同一只 ETF 盘中精度来回跳。
describe('getQuotePrecision / formatPrice', () => {
  it('ETF/LOF 固定 3 位，整分价格也不降级', () => {
    expect(getQuotePrecision('sh588760', 0.74)).toBe(3);
    expect(getQuotePrecision('sz159929', 1.23)).toBe(3);
    expect(getQuotePrecision('sh510300', 4)).toBe(3);
    expect(formatPrice(0.74, '--', getQuotePrecision('sh588760', 0.74))).toBe('0.740');
    expect(formatPrice(0.01, '--', getQuotePrecision('sh588760', 0.01))).toBe('0.010');
    expect(formatPrice(-0.013, '--', getQuotePrecision('sh588760', -0.013))).toBe('-0.013');
  });

  it('股票 2 位，可转债仍按值自适配到 3 位', () => {
    expect(getQuotePrecision('sh600519', 1257.12)).toBe(2);
    expect(getQuotePrecision('sz000001', 0.01)).toBe(2);
    expect(getQuotePrecision('sh113001', 123.456)).toBe(3);
    expect(formatPrice(123.456, '--', getQuotePrecision('sh113001', 123.456))).toBe('123.456');
  });
});

describe('foreign quote formatting', () => {
  it('keeps HKD and USD visible in price and change values', () => {
    expect(formatQuotePrice(123.4, 'HK')).toBe('HK$123.40');
    expect(formatQuotePrice(123.4, 'US')).toBe('$123.40');
    expect(formatQuoteChange(-1.25, 'US')).toBe('-$1.25');
  });

  it('keeps foreign volume in shares and amount in the quote currency', () => {
    expect(formatQuoteVolume(1234, 'US')).toBe('1,234股');
    expect(formatQuoteVolume(123456, 'HK')).toBe('12.35万股');
    expect(formatQuoteAmount(1.25e8, 'US')).toBe('$1.25亿');
    expect(formatQuoteAmount(1.25e8, 'CN')).toBe('1.25亿');
  });
});

describe('market phase labels', () => {
  it('labels US pre-market and after-hours sessions', () => {
    expect(formatMarketPhase('pre', 'US')).toBe('盘前');
    expect(formatMarketPhase('pre_no_data', 'US')).toBe('盘前暂无报价');
    expect(formatMarketPhase('regular', 'US')).toBe('正常交易');
    expect(formatMarketPhase('post', 'US')).toBe('盘后');
    expect(formatMarketPhase('post_no_data', 'US')).toBe('盘后暂无报价');
    expect(formatMarketPhase('overnight', 'US')).toBe('夜盘');
    expect(formatMarketPhase('overnight_no_data', 'US')).toBe('夜盘暂无报价');
    expect(formatMarketPhase('closed', 'US')).toBe('已收盘');
  });

  it('formats only US pre-market, after-hours and overnight changes', () => {
    expect(formatUsExtendedMove('pre', 'US', 1.25, null)).toEqual({
      phase: 'pre', text: '盘前 +1.25%',
    });
    expect(formatUsExtendedMove('regular', 'US', -0.4, null)).toEqual({
      phase: 'pre', text: '盘前 -0.40%',
    });
    expect(formatUsExtendedMove('post_no_data', 'US', null, null)).toEqual({
      phase: 'post', text: '盘后暂无报价',
    });
    expect(formatUsExtendedMove('overnight', 'US', null, null, 0.5)).toEqual({
      phase: 'overnight', text: '夜盘 +0.50%',
    });
    expect(formatUsExtendedMove('overnight_no_data', 'US', null, null, null)).toEqual({
      phase: 'overnight', text: '夜盘暂无报价',
    });
    // 20:00–21:00 暂停期只有 phase、没有报价时，同样要给出明确提示。
    expect(formatUsExtendedMove('overnight', 'US', null, null, null)).toEqual({
      phase: 'overnight', text: '夜盘暂无报价',
    });
    expect(formatUsExtendedMove('pre', 'HK', 1.25, null)).toBeNull();
    expect(formatUsExtendedMove('closed', 'US', null, null)).toBeNull();
  });
});
