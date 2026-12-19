import { describe, expect, it } from 'vitest';
import { parsePastedWatchlist } from './watchlistText';

describe('parsePastedWatchlist', () => {
  it('每行只有代码或只有名称时都识别，且保留原始行号', () => {
    const result = parsePastedWatchlist('600519\n000001\n贵州茅台\n宁德时代');
    expect(result.rows).toEqual([
      { line: 1, code: '600519', name: '' },
      { line: 2, code: '000001', name: '' },
      { line: 3, code: '', name: '贵州茅台' },
      { line: 4, code: '', name: '宁德时代' },
    ]);
    expect(result.duplicates).toBe(0);
  });

  it('同一行的代码与相邻名称配对，带说明文字也别丢代码', () => {
    const result = parsePastedWatchlist([
      '600519 贵州茅台',
      '宁德时代，300750',
      '今日关注：贵州茅台（600519）、宁德时代（300750）',
    ].join('\n'));
    expect(result.rows).toEqual([
      { line: 1, code: '600519', name: '贵州茅台' },
      { line: 2, code: '300750', name: '宁德时代' },
    ]);
    expect(result.duplicates).toBe(2); // 后两行分别与第一、第二行重复
  });

  it('代码与名称在同一行并列且顺序互换都配得上', () => {
    const result = parsePastedWatchlist('sh600519 贵州茅台\n宁德时代 sz300750');
    expect(result.rows).toEqual([
      { line: 1, code: 'sh600519', name: '贵州茅台' },
      { line: 2, code: 'sz300750', name: '宁德时代' },
    ]);
  });

  it('代码可嵌在中文里，也能识别常见前缀/后缀写法', () => {
    const result = parsePastedWatchlist([
      '600519贵州茅台 300750宁德时代',
      'SH.601318',
      '600036-sh 招商银行',
      's_sh000001',
    ].join('\n'));
    expect(result.rows).toEqual([
      { line: 1, code: '600519', name: '贵州茅台' },
      { line: 1, code: '300750', name: '宁德时代' },
      { line: 2, code: 'sh601318', name: '' },
      { line: 3, code: 'sh600036', name: '招商银行' },
      { line: 4, code: 'sh000001', name: '' },
    ]);
  });

  it('名称列表支持空格、逗号、顿号、分号与括号项目分隔', () => {
    const result = parsePastedWatchlist([
      '贵州茅台、宁德时代, 比亚迪',
      '- 平安银行；招商银行',
      '（中国神华）',
      '"中芯国际" 中国平安',
    ].join('\n'));
    expect(result.rows.map((r) => r.name)).toEqual([
      '贵州茅台',
      '宁德时代',
      '比亚迪',
      '平安银行',
      '招商银行',
      '中国神华',
      '中芯国际',
      '中国平安',
    ]);
    expect(result.rows.every((r) => r.code === '')).toBe(true);
  });

  it('代码和名称各自去重，带交易所的写法优先', () => {
    const result = parsePastedWatchlist([
      '600519 贵州茅台',
      '600519.SH',
      '贵州茅台',
      'sz000001 平安银行',
      '000001',
    ].join('\n'));
    expect(result.rows).toEqual([
      { line: 1, code: 'sh600519', name: '贵州茅台' },
      { line: 4, code: 'sz000001', name: '平安银行' },
    ]);
    expect(result.duplicates).toBe(3);
  });

  it('跳空行、纯数字噪声、日期与无法识别的标点，不误当代码', () => {
    const result = parsePastedWatchlist([
      '代码 名称',
      '',
      '123456.78 元',
      '2026-12-19',
      '—— ...',
      '600519',
    ].join('\n'));
    expect(result.rows).toEqual([{ line: 6, code: '600519', name: '' }]);
    expect(result.skipped).toBe(4);
  });

  it('同一只股票一次导入出现多次时只保留一条', () => {
    const result = parsePastedWatchlist('600519\n600519\n贵州茅台\n贵州茅台');
    expect(result.rows).toEqual([
      { line: 1, code: '600519', name: '' },
      { line: 3, code: '', name: '贵州茅台' },
    ]);
    expect(result.duplicates).toBe(2);
  });
});
