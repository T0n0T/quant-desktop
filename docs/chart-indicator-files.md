# 主图自定义 JSON 指标文件

QuantDesktop 支持导入 **无代码 JSON 指标文件**。文件只描述数学公式与绘图输出；应用在本地完成结构校验、公式计算，并通过 TradingView Lightweight Charts 绘制到主图。公式运行完全离线、无需外部脚本引擎或大模型参与。

## 当前版本范围

- 一个 `.json` 文件描述一个指标；
- 当前仅接受主图叠加指标（`overlay=true`，一般显式设置 `"pane": "price"`）；
- 支持绘图输出：`plots`、`levels`、`fills`、`signals`、`background`、`barColors`；
- 禁止 JavaScript、`eval`、回测/下单（`strategy.*`）、网络访问或外部依赖；
- `pane: "separate"` 独立副图指标当前不通过校验，架构上已为后续版本保留扩展点。

底层格式基于 `oakscriptjs@0.29.0` 的无代码 JSON 指标，由 `lightweight-charts-indicators@0.30.0`（仅 `/render` 子入口）的 `IndicatorRenderer` 在 `lightweight-charts@5` 主图渲染。

## 示例文件

- 倍量 K 线变色：[examples/indicators/double-volume-color.json](../examples/indicators/double-volume-color.json)
- A 股适配 · 阳包阴 / B2 / 分级退出：[examples/indicators/ashare-b2-signals.json](../examples/indicators/ashare-b2-signals.json)
  - 退出提示统一精简为 **`清仓`** 与 **`减仓`** 两类，接入统一**买点上下文注入**体系：
    - **未设买点 / 持仓外区间（`not pos_in`，含买入前与持仓清仓之后）**：按纯量价条件继续标记 `清仓`（连续两日收盘低于 `MA25` 且 `MA25` 走平/下行，或首次跌破最新放量阳线半线）与 `减仓`（通达信 `KDJ(5,2,3)` 死叉 + `MA20` 动量回落）；
    - **已设买点且持仓期内（`pos_in`，日 K）**：由独立的买点层标注蓝色 `买` 箭头与 `买入` 成本线，并由同一份 JSON 自动运行完整 6 条分级退出规则（硬止损 `-8%` 含次日跳空低开按开盘价结算、MA25 趋势止损、T+3 `< +3%` 单次检查、买入日起放量阳线半线、持仓最高收盘达 `+10%` 后启用的固定 10% / `2×ATR14` / 混合回撤止盈、通达信 KDJ 首次减仓且同日清仓优先 + T+1），持仓期间自动画出 `硬止损 -8%` / `半线` / `止盈线` 横向参考线；清仓退出后，后续 K 线自动恢复纯量价 `清仓` / `减仓` 标记。

```json
{
  "title": "倍量K线变色",
  "shortTitle": "倍量变色",
  "pane": "price",
  "inputs": {
    "ratio": { "default": 2, "title": "倍量倍数", "min": 1.1, "step": 0.1 }
  },
  "values": {
    "isDoubleVolume": "volume >= previous(volume) * ratio"
  },
  "barColors": [
    { "title": "倍量", "when": "isDoubleVolume", "color": "orange", "opacity": 0.9 }
  ]
}
```

## 基本字段速查

| 字段 | 说明 |
|---|---|
| `title` | 必填。指标名称；同名再次导入（忽略大小写与首尾空格）覆盖旧版本 |
| `shortTitle` | 可选短名称 |
| `pane` | 当前须为 `"price"`（或最终推导 `overlay === true`） |
| `inputs` | 参数及其默认值/范围/步长；当前版本使用默认值参与计算 |
| `values` | 命名公式（按声明顺序计算）；除公式字符串外还支持 QuantDesktop 条件锁存 `{ "latch", "when", "resetWhen?", "default?" }` |
| `position` | 可选（QuantDesktop 扩展）。声明式持仓退出状态机 `{ "tPlusOne?", "clearWhen", "clearPrice?", "reduceWhen?", "reduceOnce?" }`，自动产出 `pos_in` / `pos_holding_after` / `pos_clear` / `pos_reduce` / `pos_remaining` |
| `plots` | 折线、柱状、面积、圆点、阶梯、十字等主图绘图，支持 `colorWhen` 条件变色 |
| `levels` | 固定水平参考线（`solid` / `dashed` / `dotted`） |
| `priceLines` | 可选（QuantDesktop 扩展）。动态水平参考线 `[{ "title", "value", "when?", "color?", "style?" }]`，按最新 K 线条件在主图画出横跨全图虚线与右侧价签 |
| `fills` | 两条 `plots` 或 `levels` 之间的区域填充 |
| `signals` | 条件标记与文字（箭头、三角、圆点、标签等，位置 `above`/`below`/`top`/`bottom`） |
| `background` | 条件背景竖条高亮 |
| `barColors` | 条件 K 线变色（如倍量变色、突破标红） |

内置序列：`open`、`high`、`low`、`close`、`volume`、`hl2`、`hlc3`、`ohlc4`、`hlcc4`、`bar_index`。  
宿主注入的日 K 买点上下文（可选，仅在日 K 且当前标的设定买点时生效；未设买点时全为未持仓默认值）：`has_buy`、`is_buy_bar`、`buy_price`、`hold_age`、`peak_close`、`entry_trailing_mode`（文本：`"fixed"` / `"atr"` / `"hybrid"`）。  
常用内置函数：`sma`、`ema`、`wma`、`rma`、`hma`、`vwma`、`rsi`、`stdev`、`cci`、`mfi`、`linreg`、`sum`、`highest`、`lowest`、`atr`、`tr`、`change`、`roc`、`previous`、`crossover`、`crossunder`、`cross`、`rising`、`falling`、`abs`、`sqrt`、`log`、`exp`、`round`、`floor`、`ceil`、`sign`、`pow`、`max`、`min`、`nz`、`na`、`iff`。

> 说明：未使用 `latch` / `position` / `priceLines` / `"up"`·`"down"` 语义色 / 买点上下文变量的 JSON 与标准 `oakscriptjs` / `btc-select` 格式 100% 互通；使用了 QuantDesktop 扩展的 JSON 专供 QuantDesktop 运行。

### 语义色令牌（QuantDesktop 扩展）

在 `plots`、`levels`、`priceLines`、`fills`、`signals`、`background`、`barColors` 的 `color`（及 `colorWhen` / `type: "color"` 的 `default`）中，可使用 `"up"` / `"down"` 替代写死的红/绿色值。应用会随「设置 → 涨跌配色」（红涨绿跌 / 绿涨红跌）与深浅主题自动映射为 `--color-up` / `--color-down` 并实时重绘。例如 [ashare-b2-signals.json](../examples/indicators/ashare-b2-signals.json) 已将 `B2` 关键 K 线/箭头设为 `"up"`、`清仓` 设为 `"down"`。

## 导入、保存与使用

1. 打开个股或指数详情，切换到任意 K 线周期（非分时）；
2. 点击图区上方工具栏的 **主图公式** → **导入 JSON**，选择 `.json` 文件；
3. 校验通过后自动启用并绘制，点击 **恢复默认** 停用公式，点击条目可快速切换；
4. 单个文件上限 **128 KB**，最多保存 **16 个**指标，保存在本地 `localStorage`（`quant:imported-indicators:v1`）。

## 命令行自检

修改或新写 JSON 指标后，使用与桌面端同一份解析器及 320 根合成 K 线校验：

```sh
node --experimental-strip-types scripts/validate-indicator.mjs examples/indicators/double-volume-color.json
```

输出 `OK: <指标名>` 即表示结构、严格字段检查与试算全部通过。

## 与原生通达信公式的近似口径说明

无代码 JSON 聚焦量价序列运算，翻译通达信公式时存在以下已知边界（[ashare-b2-signals.json](../examples/indicators/ashare-b2-signals.json) 已按此口径适配）：

1. **递推平滑 `SMA(X, N, M)`**：无代码公式不提供通用二参权重递推函数；`M=1` 时可用 `rma(X, N)`，常见 KDJ 平滑 `SMA(X, 3, 1)` / `SMA(X, 2, 1)` 可用等价衰减长度 `2N/M - 1` 的 `ema` 近似（如 `SMA(3,1) ≈ ema(..., 5)`、`SMA(2,1) ≈ ema(..., 3)`），前若干根因初值不同会有轻微差异，稳定后接近。
2. **动态状态窗口 `BARSLAST(...)`**：无代码公式不支持随条件动态变化的回看窗口长度，通常以固定去重窗口（如 `sum(rawSignal, 10) == 1`）替代 `COUNT(rawSignal, BARSLAST(...) + 1) == 1`。
3. **非量价与跨周期字段**：不包含行业/概念/市值/财务/上市天数（`BARSCOUNT`）及跨周期（`#DAY`/`#WEEK`）引用，翻译时需移除或改用当前周期的 OHLCV 替代条件。
4. **安全边界**：公式仅用于可视化展示，不会执行任意脚本，也不参与自动交易或外部请求。
