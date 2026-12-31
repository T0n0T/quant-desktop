#!/usr/bin/env node
// 无代码 JSON 指标命令行自检脚本（与桌面端共用 src/utils/importedIndicators.ts 严格解析器）。
// 用法：node --experimental-strip-types scripts/validate-indicator.mjs <path/to/indicator.json>

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseImportedIndicatorText } from '../src/utils/importedIndicators.ts';

const target = process.argv[2];
if (!target) {
  console.error('用法：node --experimental-strip-types scripts/validate-indicator.mjs <indicator.json>');
  process.exit(1);
}

const fullPath = resolve(process.cwd(), target);
let text;
try {
  text = readFileSync(fullPath, 'utf8');
} catch (error) {
  console.error(`无法读取文件 ${fullPath}：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

try {
  const parsed = parseImportedIndicatorText(text);
  const def = parsed.definition;
  const inputs = Object.keys(def.defaultInputs);
  const plots = def.plotConfig.map((p) => p.title || p.id);
  const signals = def.shapeConfig.map((s) => s.title || s.id);
  const barColors = def.barColorConfig.map((b) => b.title || b.id);
  const priceLines = (parsed.spec.priceLines ?? []).map((p) => p.title);

  console.log(`OK: ${parsed.title}`);
  console.log(`id: ${parsed.id}`);
  console.log(`pane: ${parsed.overlay ? '主图叠加' : '独立副图'}`);
  console.log(`买点联动: ${parsed.supportsBuyContext ? '支持（已双态试算：无买点 + 有买点）' : '无（纯量价）'}`);
  console.log(`语义色: ${parsed.usesSemanticColors ? '支持（up / down 跟随涨跌配色）' : '无（固定颜色）'}`);
  if (inputs.length) console.log(`inputs: ${inputs.join(', ')}`);
  if (plots.length) console.log(`plots: ${plots.join(', ')}`);
  if (priceLines.length) console.log(`priceLines: ${priceLines.join(', ')}`);
  if (signals.length) console.log(`signals: ${signals.join(', ')}`);
  if (barColors.length) console.log(`barColors: ${barColors.join(', ')}`);
  console.log('状态: 可导入，公式已用 320 根合成 K 线试算');
} catch (error) {
  console.error(`FAIL: ${fullPath}`);
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
