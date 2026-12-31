---
name: quant-desktop-indicator-dev
description: >-
  Authoring, translating (e.g., Tongdaxin / Pine Script to no-code JSON), debugging,
  and validating custom main-chart JSON indicators for QuantDesktop using oakscriptjs@0.29.0.
  Use whenever the user asks to create, convert, tweak, or validate a custom chart
  indicator JSON file for QuantDesktop.
---

# QuantDesktop 自定义主图指标编写指南

用于为 QuantDesktop 编写、修改或从通达信 / TradingView Pine Script 翻译 **无代码 JSON 主图指标**，并通过仓库自带校验脚本验证后交付给用户在桌面端「主图公式 → 导入 JSON」使用。

## 一、适用范围与安全边界

1. **格式契约**：必须严格符合 `oakscriptjs@0.29.0` 的无代码 JSON 指标格式（参见 [docs/chart-indicator-files.md](../../../docs/chart-indicator-files.md) 及校验逻辑 [src/utils/importedIndicators.ts](../../../src/utils/importedIndicators.ts)）。
2. **仅主图叠加**：当前版本只接受主图叠加指标（`overlay === true`），必须显式声明 `"pane": "price"`；`"pane": "separate"` 独立副图指标会被校验拦截。
3. **严格只读无代码**：
   - 不允许 JavaScript 代码、`eval`、外部依赖、网络请求；
   - 不支持 `strategy.*`、回测、下单或提醒执行；
   - 单文件上限 **128 KB**，桌面指标库最多保存 **16 个**（同名 `title` 忽略大小写和首尾空格时会覆盖旧版）。
4. **严禁未来函数**：禁止任何前瞻偏移或事后回填逻辑，只能依赖当前及历史 K 线（`previous(...)` / `[n]`，其中 `n >= 0`）。

---

## 二、JSON 完整结构与输出原语速查

顶层仅允许以下键（`checkIndicatorJson` 在严格模式下会拒绝任何未知字段）：

```json
{
  "$schema": "可选",
  "title": "必填，指标名称（同名导入覆盖）",
  "shortTitle": "可选，短名称",
  "pane": "price",
  "inputs": { ... },
  "values": { ... },
  "position": { ... },
  "plots": [ ... ],
  "levels": [ ... ],
  "priceLines": [ ... ],
  "fills": [ ... ],
  "signals": [ ... ],
  "background": [ ... ],
  "barColors": [ ... ]
}
```

### 1. `inputs`（参数）
- 简写：`"length": 20` / `"enabled": true` / `"src": "close"`
- 详写：
  ```json
  "ratio": {
    "default": 2,
    "title": "倍量倍数",
    "type": "float",
    "min": 1.1,
    "max": 10,
    "step": 0.1,
    "options": [1.5, 2, 3],
    "tooltip": "可选说明",
    "group": "可选分组"
  }
  ```
- 允许 `type`：`"int" | "float" | "bool" | "text" | "source" | "color"`（`source` 默认值须为 `open/high/low/close/volume/hl2/hlc3/ohlc4/hlcc4` 之一）。
- 参数名与 `values` 变量名只能含字母、数字、`_`，不能以数字开头，且二者不得重名。
- 注意：第一版桌面端暂未提供参数编辑表单，指标运行时使用各 input 的 `default` 值；若用户需要改参数，直接修改 `default` 后重新导入即可。

### 2. `values`（命名公式与条件锁存）
- 键为变量名，值为公式字符串，或 QuantDesktop 条件锁存对象：
  ```json
  "latestVolYangMid": { "latch": "volYangMid", "when": "isVolYang", "resetWhen": "is_buy_bar", "default": 0 }
  ```
  按声明顺序逐根求值（先判 `resetWhen` 重置、再判 `when` 更新锁存值），彻底消除固定 60 根分块查表限制。
- 条件表达式成立返回 `1`，不成立返回 `0`。

### 2b. QuantDesktop 可选持仓买点扩展（不写则与原生 `oakscriptjs` 100% 互通）
当用户在日 K 顶部「买点」弹窗为当前股票设定买入日/买入价后，宿主自动向公式注入以下只读上下文（未设买点或非日 K 时全为未持仓默认值，不得被 `inputs`/`values` 重名覆盖）：
- `has_buy`：当前标的已匹配到买入日为 `1`，否则 `0`；
- `is_buy_bar`：买入日当根为 `1`，其余为 `0`；
- `buy_price`：买入价（未设时 `0`）；
- `hold_age`：交易日计数（T 日 `0`，T+1 日 `1`…，买入前/未设时 `-1`）；
- `peak_close`：自买入日（含）起的精确持仓最高收盘价（不限天数，未设/买入前为 `0`）；
- `entry_trailing_mode`：文本上下文（`"fixed"` / `"atr"` / `"hybrid"`，支持 `entry_trailing_mode == "atr"` 比较）。

配合可选顶层字段：
- **`position`**（声明式持仓退出状态机）：
  ```json
  "position": {
    "tPlusOne": true,
    "clearWhen": "exitHardStop or exitMa25",
    "clearPrice": "exitHardStopGap ? open : close",
    "reduceWhen": "rawTdxReduce",
    "reduceOnce": true
  }
  ```
  自动注入 `pos_in`、`pos_holding_after`、`pos_clear`、`pos_reduce`、`pos_remaining` 供后续 `plots`、`priceLines`、`signals` 使用（同日 `clearWhen` 自动优先于 `reduceWhen`，且清仓后自动停手）。
- **`priceLines`**（动态水平参考线）：
  ```json
  "priceLines": [
    { "title": "硬止损 -8%", "value": "hardStopLevel", "when": "pos_holding_after", "color": "#e11d48", "style": "dashed" }
  ]
  ```
  按最新一根 K 线是否满足 `when` 自动绘制/隐藏横跨全图的右侧价签水平线；买点本身的 `买` 箭头与 `买入` 成本线由桌面端独立绘制，无需在 JSON 里重复画。

### 3. `plots`（主图绘图数组）
允许字段：`title`（必填）、`value`（必填，公式或 `values` 名称）、`color`、`colorWhen`（`{ "when": "...", "color": "...", "else": "..." }`）、`width`、`style`。
- 允许 `style`：`"line" | "histogram" | "columns" | "area" | "circles" | "stepline" | "cross"`。

### 4. `levels`（水平参考线数组）
允许字段：`title`、`value`（数字，必填）、`color`、`style`（`"solid" | "dashed" | "dotted"`）。

### 5. `fills`（区间填充数组）
允许字段：`between`（`[标题1, 标题2]`，须为两个 `plots` 或两个 `levels` 的 `title`）、`color`、`opacity`（`0..1`，默认 `0.15`）。

### 6. `signals`（条件图形与文字标记数组）
允许字段：`title`（必填）、`when`（必填，条件公式）、`shape`、`position`、`color`、`text`、`size`、`alert`。
- 允许 `shape`：`"triangleup" | "triangledown" | "arrowup" | "arrowdown" | "circle" | "square" | "diamond" | "cross" | "xcross" | "flag" | "labelup" | "labeldown"`
- 允许 `position`：`"above" | "below" | "top" | "bottom"`
- 允许 `size`：`"tiny" | "small" | "normal" | "large" | "huge"`

### 7. `background` / `barColors`（条件背景色 / 条件 K 线变色数组）
允许字段：`title`、`when`（必填）、`color`（必填）、`opacity`（`0..1`，`barColors` 默认 `1`，`background` 默认 `0.15`）。

### 8. 合法颜色格式
- 命名色（17 种）：`aqua`, `black`, `blue`, `fuchsia`, `gray`, `green`, `lime`, `maroon`, `navy`, `olive`, `orange`, `purple`, `red`, `silver`, `teal`, `white`, `yellow`
- 语义色令牌（QuantDesktop 扩展，大小写不敏感）：`"up"` / `"down"` —— 随用户「涨跌配色」（红涨绿跌 / 绿涨红跌）与深浅主题动态解析为 `--color-up` / `--color-down`。注意：使用该令牌后不再属于原生 `oakscriptjs` 命名色集合，拿回 `btc-select` 等原生校验器会报错。
- Hex / RGBA 字符串：`"#f5a623"`, `"rgba(246, 70, 93, 0.25)"`

---

## 三、`oakscriptjs@0.29.0` 实际内置序列、运算符与函数清单

> 以下清单逐项核对自本仓库 `node_modules/oakscriptjs/dist/esm/script/formula.js`，**禁止使用未列出的函数**（如 `barslast`、`ref`、`hhv`、`llv`、`count`、`ema2` 等均不存在）。

- **内置序列**：`open`, `high`, `low`, `close`, `volume`, `hl2`, `hlc3`, `ohlc4`, `hlcc4`, `bar_index`
- **字面量与运算符**：
  - 数值与布尔：`true` (`1`), `false` (`0`)
  - 算术与幂：`+`, `-`, `*`, `/`, `%`, `^`
  - 比较：`>`, `<`, `>=`, `<=`, `==`, `=`（等价 `==`）, `!=`, `<>`（等价 `!=`）
  - 逻辑：`and` / `&&`, `or` / `||`, `not` / `!`
  - 三元条件：`cond ? a : b`
  - 历史偏移：`expr[n]`（`n` 必须为非负整数常量，等价 `previous(expr, n)`）
- **内置函数**（大小写不敏感；带 `length`/`bars` 的周期参数必须是**固定正整数或 input 常量**，不能是动态序列）：

| 类别 | 函数与签名 | 说明 |
|---|---|---|
| 均线与平滑 | `sma(src, len)` / `average(src, len)`、`ema(src, len)`、`wma(src, len)`、`rma(src, len)`、`hma(src, len)`、`vwma(src, len)` | 简单/指数/加权/Wilder/Hull/量加权均线 |
| 统计与极值 | `sum(src, len)`、`highest(src, len)`、`lowest(src, len)`、`stdev(src, len)`、`linreg(src, len)` | 窗口求和、最高、最低、标准差、线性回归 |
| 波动与动量 | `atr(len)`、`tr()`、`rsi(src, len)`、`cci(src, len)`、`mfi(src, len)`、`change(src, bars=1)`、`roc(src, bars)` | 真实波幅、RSI、CCI、MFI、差分、变化率 |
| 历史与交叉 | `previous(src, bars=1)`、`crossover(a, b)` / `crossesAbove(a, b)`、`crossunder(a, b)` / `crossesBelow(a, b)`、`cross(a, b)`、`rising(src, bars)`、`falling(src, bars)` | 前值引用、上穿、下穿、双向穿越、连涨/连跌 |
| 数学函数 | `abs(x)`、`sqrt(x)`、`log(x)`、`exp(x)`、`round(x)`、`floor(x)`、`ceil(x)`、`sign(x)`、`pow(x, y)`、`max(a, b, ...)`、`min(a, b, ...)` | 标量或序列逐点数学运算（`max/min` 支持 2~10 个参数） |
| 缺失与分支 | `nz(x, replacement=0)`、`na(x)`、`iff(cond, a, b)` | 空值替换、空值判断、三元分支 |

---

## 四、通达信公式翻译指南与已知差异

| 通达信原写法 | `oakscriptjs` JSON 写法 | 注意事项 |
|---|---|---|
| `C` / `O` / `H` / `L` / `V` | `close` / `open` / `high` / `low` / `volume` | 全部小写 |
| `REF(X, N)` | `previous(X, N)` 或 `X[N]` | `N` 须为正整数常量或 input |
| `MA(X, N)` / `EMA(X, N)` | `sma(X, N)` / `ema(X, N)` | 周期参数必须为常量 |
| `HHV(X, N)` / `LLV(X, N)` | `highest(X, N)` / `lowest(X, N)` | 防止除零时加 `max(range, 1e-12)` |
| `COUNT(COND, N)` | `sum(COND, N)` | `COND` 为 0/1 序列 |
| `CROSS(A, B)` | `crossover(A, B)` | 死叉可写 `crossunder(A, B)` 或 `crossover(B, A)` |
| `IF(COND, A, B)` | `iff(COND, A, B)` 或 `COND ? A : B` | 均支持序列 |
| `SMA(X, N, M)`（通达信权重递推） | `M == 1` 可优先 `rma(X, N)`；常见 KDJ 亦可用 `ema(X, round(2*N/M - 1))` 近似 | **非逐点等价**：初值与前若干根略有偏差，务必向用户说明近似口径 |
| `BARSLAST(COND)` / 动态窗口 `COUNT(X, BARSLAST(...)+1)` | 改为固定回看窗口，如 `sum(rawSig, dedupeWindow) == 1` | **必须告知用户**：无代码公式不支持动态长度窗口 |
| `FINANCE(...)` / `HYBLOCK` / `GNBLOCK` / `BARSCOUNT(C)` / 跨周期 `#WEEK` | 移除或用当前周期 OHLCV 条件替代 | **必须告知用户**：数据源仅提供当前周期 OHLCV，无财务/行业/上市天数/跨周期字段 |
| `STICKLINE(...)` / `DRAWTEXT(...)` / `DRAWICON(...)` | 映射为 `barColors` / `signals`（`shape` + `text`）/ `plots` | 避免同根 K 线堆叠过多文字 |

**交付义务**：只要涉及通达信/Pine 公式翻译，回复用户时**必须显式列出每一处近似或裁剪口径**，不得静默忽略差异。

---

## 五、A 股场景最佳实践

1. **量价与均线习惯**：日 K 常用均线 `5 / 10 / 20 / 60 / 120 / 250`，均量常用 `5 / 10 / 20`，涨跌幅常用 `(close - previous(close)) / previous(close) * 100`。
2. **配色语义**：**不要**把方向性买点/卖点关键 K 线或箭头写死为 `red` / `lime` / `green`（用户切换「绿涨红跌」后会产生严重歧义）。优先使用 QuantDesktop 语义色令牌 `"up"`（强势/买点/上行）与 `"down"`（弱势/卖点/清仓），或使用中性高亮色（`orange` / `yellow` / `#f5a623` / `aqua`）；若需要 100% 兼容原生 `oakscriptjs` / `btc-select`，改用非红非绿的中性色并向用户说明。趋势辅助线避开与主图默认均线强冲突的高饱和色。
3. **防遮挡与防除零**：
   - 分母（如 `highest(high, N) - lowest(low, N)`、`previous(close)`）建议做 `max(..., 1e-12)` 保护，避免停牌/一字板造成 `NaN` 传播；
   - 信号文字尽量简短（2–4 字，如 `"B2"`、`"阳包阴"`、`"卖"`），不要在同一根 K 线的同侧叠加多个 `signals`；
   - `barColors` 只标最核心的关键 K 线，避免大面积覆盖正常红绿蜡烛语义。
4. **参数暴露**：将阈值、周期、去重窗口抽到 `inputs` 并写明中文 `title`、`min`/`max`/`step`，方便用户直接改 JSON 默认值调参。

---

## 六、强制自检流程

每次编写或修改指标 JSON 后，**必须**执行仓库校验脚本并看到 `OK:` 输出才可交付：

```sh
node --experimental-strip-types scripts/validate-indicator.mjs <path/to/indicator.json>
```

### 通过标准
- 命令退出码为 `0`；
- 输出包含 `OK: <指标名>`、`pane: 主图叠加`、`买点联动: ...` 与 `状态: 可导入，公式已用 320 根合成 K 线试算`（若使用买点扩展，会自动完成「无买点 + 有买点」双态试算）。

### 常见报错排查
- `there is no field "..."`：JSON 出现了规范外字段（例如误写了 `description` 或 `style` 拼错），按报错提示的合法字段列表修正。
- `there is no function "..."`：使用了 `oakscriptjs@0.29.0` 未导出的函数（常见如 `ref` / `hhv` / `count` / `barslast`），对照第三节替换为合法函数。
- `argument N is a fixed whole number above 0`：把动态序列传给了周期参数（如 `sum(x, dynamicLen)`），改用固定正整数或 `inputs` 中的整数参数。
- `当前仅支持主图指标`：检查并设置 `"pane": "price"`，且不要只输出纯 0–100 振荡线而不声明 `"pane": "price"`。
- 试算通过不代表实盘信号完全贴合某只股票——交付时提醒用户在桌面端「主图公式 → 导入 JSON」后对照真实日 K/分钟 K 复核。

---

## 七、仓库参考文件

- 规范与近似说明：[docs/chart-indicator-files.md](../../../docs/chart-indicator-files.md)
- 示例 1（倍量变色）：[examples/indicators/double-volume-color.json](../../../examples/indicators/double-volume-color.json)
- 示例 2（A 股阳包阴/B2/卖出）：[examples/indicators/ashare-b2-signals.json](../../../examples/indicators/ashare-b2-signals.json)
- 校验器实现：[src/utils/importedIndicators.ts](../../../src/utils/importedIndicators.ts)
- 校验脚本：[scripts/validate-indicator.mjs](../../../scripts/validate-indicator.mjs)
