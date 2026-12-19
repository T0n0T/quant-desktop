// 粘贴文本批量导入的纯解析器。
//
// 用户从聊天记录、表格或行情软件里复制出来的往往不是规整 CSV：
//   - 每行只有 6 位代码，或只有名称；
//   - `600519 贵州茅台` / `贵州茅台（600519）` 这样成对出现；
//   - `今日关注：贵州茅台（600519）、宁德时代（300750）` 这样夹着说明文字；
//   - `600519,贵州茅台`、`600519 贵州茅台`、`sh600519`、`600519.SH` 混用。
// 这里只做「切词 + 代码识别 + 相邻配对 + 去重」，不访问网络也不查股票字典；
// 真正的名称匹配仍由后端 `import_watchlist` 按「代码优先、精确名称兜底」完成。
//
// 之所以抽成纯函数：识别错一个边界不会报错，只会悄悄漏导或导错一只，
// 必须能用单测把每种文字写法钉住。

import type { CsvImportRow } from './csv';

export interface PastedWatchlistResult {
  rows: CsvImportRow[];
  /** 空行、只有标点或无法识别成代码/名称的纯数字等被跳过的行数 */
  skipped: number;
  /** 重复代码/重复名称被合并的条数（避免同一只股票在结果里出现两次） */
  duplicates: number;
}

interface CodeToken {
  kind: 'code';
  /** 用于显示/提交的规范写法：带交易所时是 sh600519，否则是 600519 */
  code: string;
  /** 用于去重的无前缀 6 位数字（交易所由 code 区分） */
  digits: string;
}

interface NameToken {
  kind: 'name';
  text: string;
}

type Token = CodeToken | NameToken;

const CODE_HEADERS = new Set(['代码', '证券代码', '股票代码', 'code']);
const NAME_HEADERS = new Set(['名称', '证券名称', '股票名称', 'name']);
/** 金额/数量后面的单位，不当作名称去搜索 */
const NOISE_WORDS = new Set(['元', '块', '万元', '亿元', '万', '亿', '人民币', 'rmb', 'cny', '手', '股']);

/**
 * A 股代码识别：支持 600519 / sh600519 / SH.600519 / sh-600519 / 600519.SH / s_sh600519。
 * 前后不能紧贴字母数字或小数点 —— 避免把 12.3456、20261219 这类数字串误识别成代码。
 * 代码后可紧跟中文（如「600519贵州茅台」），不需要空格。
 */
const CODE_RE = /(?<![0-9A-Za-z_.])(?:s_)?(?:(sh|sz|bj)[\s._:-]*)?(\d{6})(?:[\s._:-]*(sh|sz|bj))?(?![0-9A-Za-z_]|\.[0-9])/gi;

/** 切词分隔符：空白、中英文逗号/顿号/分号/冒号、斜线、竖线、括号、引号、短横等 */
const SEPARATOR_RE = /[\s.,，、;；:：|/\\()（）[\]{}<>《》【】「」『』"“”'‘’!！?？。·•~～–—-]+/u;

function normalizeToken(raw: string): string {
  let s = raw.trim();
  // 「1. 贵州茅台」「2) 宁德时代」「- 贵州茅台」「• 贵州茅台」这类列表编号/项目符号
  s = s.replace(/^\d{1,3}[.)、]\s*/u, '');
  s = s.replace(/^[-–—]\s+/u, '');
  s = s.replace(/^[•·●▪◦※]\s*/u, '');
  return s.trim();
}

function isNoiseNumeric(s: string): boolean {
  // 6 位纯数字已被代码识别；其余纯数字（日期、序号、金额整数部分）不作为名称
  return /^\d+$/.test(s);
}

function canonicalCode(prefix: string | undefined, digits: string, suffix: string | undefined): string {
  const ex = (prefix || suffix || '').toLowerCase();
  return ex ? `${ex}${digits}` : digits;
}

function parseLine(line: string): { tokens: Token[]; hadHeader: boolean; blank: boolean } {
  const trimmed = line.trim();
  if (!trimmed) return { tokens: [], hadHeader: false, blank: true };

  const tokens: Token[] = [];
  let hadHeader = false;
  let last = 0;

  const pushText = (rawText: string) => {
    for (const piece of rawText.split(SEPARATOR_RE)) {
      const text = normalizeToken(piece);
      if (!text) continue;
      const lower = text.toLowerCase();
      if (CODE_HEADERS.has(lower) || NAME_HEADERS.has(lower)) {
        hadHeader = true;
        continue;
      }
      if (NOISE_WORDS.has(lower)) continue;
      if (isNoiseNumeric(text)) continue;
      tokens.push({ kind: 'name', text });
    }
  };

  CODE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CODE_RE.exec(line)) !== null) {
    pushText(line.slice(last, m.index));
    const digits = m[2];
    tokens.push({
      kind: 'code',
      code: canonicalCode(m[1], digits, m[3]),
      digits,
    });
    last = m.index + m[0].length;
  }
  pushText(line.slice(last));
  return { tokens, hadHeader, blank: false };
}

/**
 * 解析粘贴文本。
 *
 * 规则：
 * 1. 文本中任意位置出现的合法 A 股代码都会识别，夹在说明文字里也能取出；
 * 2. 一行内若有代码 + 相邻名称（前或后），自动配成一条 `{code, name}` 交给后端，
 *    便于 000001 这类同名/同码歧义用名称消歧；一行多个代码时各自配对相邻名称；
 * 3. 没有代码的行按分隔符切成名称列表；
 * 4. 相同代码或相同名称只保留第一次出现；代码优先使用带交易所前缀的写法。
 */
export function parsePastedWatchlist(text: string): PastedWatchlistResult {
  const rows: CsvImportRow[] = [];
  const codeIndex = new Map<string, number>();
  const nameIndex = new Map<string, number>();
  let skipped = 0;
  let duplicates = 0;

  const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
  while (rawLines.length > 0 && rawLines[rawLines.length - 1].trim() === '') rawLines.pop();

  const addCode = (lineNo: number, code: string, digits: string, name: string) => {
    // 同一代码但一个带交易所、一个不带时视为同一只：优先保留带交易所的写法。
    const exchange = /^(sh|sz|bj)/i.exec(code)?.[1].toLowerCase() ?? '';
    const nameKey = name.trim().toLowerCase();
    let existing = codeIndex.get(code.toLowerCase());

    if (existing === undefined) {
      for (const [key, idx] of codeIndex.entries()) {
        const row = rows[idx];
        if (row.code.slice(-6) !== digits) continue;
        const rowExchange = /^(sh|sz|bj)/i.exec(row.code)?.[1].toLowerCase() ?? '';
        // 同写法合并；带交易所的新写法遇到先前无交易所的写法时升级合并；
        // 已经是带交易所的写法时，不带交易所的重复写法归并到它。
        // sh000001 与 sz000001 必须保持分开。
        if (rowExchange === exchange) {
          existing = idx;
          break;
        }
        if (exchange && !rowExchange) {
          existing = idx;
          codeIndex.delete(key);
          row.code = code;
          codeIndex.set(code.toLowerCase(), idx);
          break;
        }
        if (!exchange && rowExchange) {
          existing = idx;
          break;
        }
      }
    }

    if (existing !== undefined) {
      const row = rows[existing];
      if (!row.name && name) {
        row.name = name;
        if (nameKey && !nameIndex.has(nameKey)) nameIndex.set(nameKey, existing);
      }
      duplicates++;
      return;
    }

    // 名称先单独出现过、后面又带着代码出现：合并回先出现的那一行。
    if (nameKey) {
      const byName = nameIndex.get(nameKey);
      if (byName !== undefined && !rows[byName].code) {
        const row = rows[byName];
        row.code = code;
        codeIndex.set(code.toLowerCase(), byName);
        duplicates++;
        return;
      }
    }

    const idx = rows.length;
    const key = code.toLowerCase();
    codeIndex.set(key, idx);
    rows.push({ line: lineNo, code, name });
    if (nameKey && !nameIndex.has(nameKey)) nameIndex.set(nameKey, idx);
  };

  const addName = (lineNo: number, name: string) => {
    const key = name.trim().toLowerCase();
    const existing = nameIndex.get(key);
    if (existing !== undefined) {
      duplicates++;
      return;
    }
    nameIndex.set(key, rows.length);
    rows.push({ line: lineNo, code: '', name });
  };

  rawLines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const parsed = parseLine(rawLine);
    if (parsed.blank) {
      skipped++;
      return;
    }
    if (parsed.tokens.length === 0) {
      if (!parsed.hadHeader) skipped++;
      return;
    }

    const hasCode = parsed.tokens.some((t) => t.kind === 'code');
    if (hasCode) {
      const usedNames = new Set<number>();
      parsed.tokens.forEach((tok, i) => {
        if (tok.kind !== 'code') return;
        let name = '';
        const prev = parsed.tokens[i - 1];
        if (prev?.kind === 'name' && !usedNames.has(i - 1)) {
          name = prev.text;
          usedNames.add(i - 1);
        } else {
          const next = parsed.tokens[i + 1];
          if (next?.kind === 'name' && !usedNames.has(i + 1)) {
            name = next.text;
            usedNames.add(i + 1);
          }
        }
        addCode(lineNo, tok.code, tok.digits, name);
      });
      // 同一行里未被代码配对的名称片段（说明文字等）忽略；若整行没有任何行级代码但
      // 名称片段独立成行（例如 `贵州茅台，宁德时代`）走下面的 name 分支。
      return;
    }

    for (const tok of parsed.tokens) {
      if (tok.kind === 'name') addName(lineNo, tok.text);
    }
  });

  return { rows, skipped, duplicates };
}
