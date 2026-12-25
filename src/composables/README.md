## 图表数据流架构

### 整体分层

```
数据源 API (Rust Tencent / Sina / Yahoo+TDX)
  → Scheduler (tokio 自适应轮询)
    → Tauri events → Pinia Stores (主窗口 / Ticker)
    → Tauri invoke() → Vue Composables → Lightweight Charts v5 Canvas
```

### 核心模块职责拆分

```
utils/chartTheme.ts             ←─ 主题色板（dark/light × cn/us）、LWC v5 通用配置（attributionLogo: false）与精度适配
utils/klineTime.ts              ←─ 东八区壁钟伪 UTC 秒数解析与格式化（消除跨时区偏移）
utils/indicators.ts             ←─ 纯函数技术指标：MA/EMA、BOLL(20,2)、MACD(12,26,9)、KDJ(9,3,3)、RSI(6,12,24)
utils/subIndicators.ts          ←─ 多选副图（VOL/MACD/KDJ/RSI，0–4 格）解析与 localStorage 持久化
utils/importedIndicators.ts     ←─ oakscriptjs/script 无代码 JSON 校验、320 根合成 K 线试算与持久化解析

charts/importedIndicatorLayer.ts ←─ lightweight-charts-indicators/render 适配层（reuseSeries 增量渲染）
charts/visibleHighLowPrimitive.ts←─ 可视区间最高/最低价动态标注 primitive

stores/chartPrefs.ts            ←─ 多选副图、BOLL 开关、主图均线（与 settings.movingAveragePeriods 双向同步）
stores/importedIndicators.ts    ←─ 已导入 JSON 指标库（最多 16 个，≤128 KB）

composables/useChart.ts         ←─ K 线图（KLineChart.vue + KlineToolbar.vue）：前向翻页、增量刷新、多副图与主图公式
composables/useMinuteChart.ts   ←─ 分时图（MinuteChart.vue）：whitespace 固定交易日横轴、双 Y 轴同步、VWAP 与 5s 刷新
```
