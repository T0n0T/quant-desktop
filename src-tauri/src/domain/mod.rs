// src-tauri/src/domain/mod.rs
use serde::{Deserialize, Serialize};

// Note: market is stored as a String (e.g. "CN", "HK", "US") in Quote/IndexQuote
// rather than using a typed enum, to keep the IPC boundary simple.

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Quote {
    pub code: String,
    pub market: String,
    pub name: String,
    pub price: f64,
    pub change: f64,
    pub change_pct: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub volume: u64,
    pub turnover: f64,
    pub turnover_rate: Option<f64>,
    pub timestamp: i64,
    /// Yahoo quote session: pre, pre_no_data, regular, post, post_no_data,
    /// overnight, overnight_no_data, or closed. Other sources use regular.
    #[serde(default)]
    pub market_phase: String,
    /// Regular-session percentage, kept separate from the active extended quote.
    #[serde(default)]
    pub regular_change_pct: Option<f64>,
    /// US extended-session moves are shown separately from the regular-session change.
    #[serde(default)]
    pub pre_market_change_pct: Option<f64>,
    #[serde(default)]
    pub post_market_change_pct: Option<f64>,
    /// 夜盘（23/5 新增的 Overnight Trading Session）涨跌幅，独立于常规收盘。
    #[serde(default)]
    pub overnight_change_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexQuote {
    pub code: String,
    pub name: String,
    pub price: f64,
    pub change: f64,
    pub change_pct: f64,
    pub volume: u64,
    pub turnover: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Depth {
    pub code: String,
    pub bids: Vec<Level>,
    pub asks: Vec<Level>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Level {
    pub price: f64,
    pub volume: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MinuteData {
    /// 分钟时间戳 `YYYY-MM-DD HH:mm`。日期不可省：分时接口返回的是「最近 N 根」
    /// 滚动窗口，盘中必然跨交易日，前端据此切出当日分时（见 src/utils/minuteBars.ts）。
    pub time: String,
    pub price: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub volume: u64,
    pub avg_price: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KLineData {
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: u64,
    pub turnover: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockBrief {
    pub code: String,
    pub market: String,
    pub name: String,
    /// Security category: "GP-A" (A股), "GP-B" (B股), "ETF", "LOF", "ZS" (指数).
    pub category: String,
}

/// 单个板块(行业/概念)的涨跌排名条目
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SectorItem {
    /// 板块代码(新浪行业为 `hangye_ZA01` 之类,东财概念为 `BKxxxx`)
    pub code: String,
    /// 板块名称
    pub name: String,
    /// 板块涨跌幅(%)
    pub change_pct: f64,
    /// 领涨股名称(可选)—— 板块内涨幅最高的成分股
    pub leader_name: Option<String>,
    /// 领涨股涨跌幅(%)(可选)
    pub leader_pct: Option<f64>,
    /// 领跌股名称(可选)—— 板块内跌幅最深的成分股。跌幅榜用它,见 `parse_clist`
    pub laggard_name: Option<String>,
    /// 领跌股涨跌幅(%)(可选)
    pub laggard_pct: Option<f64>,
}

/// 近 6 日涨停梯队单日节点（用于情绪周期柱状图）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DailyLimitPoint {
    /// 交易日 `YYYY-MM-DD`
    pub trade_date: String,
    /// 涨停家数
    pub limit_up_count: u32,
    /// 当日最高连板高度
    pub max_board: u32,
}

/// 市场环境与情绪的原始事实指标（用于详情弹层展示与解释）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MarketRegimeFacts {
    pub total_count: u32,
    pub up_count: u32,
    pub down_count: u32,
    /// 上涨占比（0.0–1.0）
    pub up_ratio: Option<f64>,
    /// 平均涨跌幅（%），由涨跌分桶近似
    pub avg_pct_chg: Option<f64>,
    /// 中位涨跌幅（%），由涨跌分桶线性插值近似
    pub median_pct_chg: Option<f64>,
    /// 涨超 3% 占比（0–100）
    pub strong_up_pct: Option<f64>,
    /// 跌超 3% 占比（0–100）
    pub strong_down_pct: Option<f64>,
    /// 站上 MA20 占比（0–100），当前无全市场个股 MA20 数据源时为 None（按 50 中性计）
    pub above_ma20_pct: Option<f64>,
    pub limit_up_count: u32,
    pub limit_down_count: u32,
    pub broken_limit_count: u32,
    /// 封板率（0.0–1.0）= 涨停 / (涨停 + 炸板)
    pub seal_rate: Option<f64>,
    pub max_board: u32,
    /// 晋级率（0.0–1.0）= 昨日涨停今日仍涨停 / 昨日涨停（昨日池 >= 10 才计算）
    pub promo_rate: Option<f64>,
    /// 昨日涨停池有效家数（用于解释晋级率分子分母）
    pub prev_limit_up_count: Option<u32>,
    /// 昨日涨停今日成功晋级家数
    pub promoted_count: Option<u32>,
    /// 昨日涨停溢价（%）：昨日涨停股今日实时平均涨跌幅
    pub prev_limit_up_premium: Option<f64>,
    /// 沪深300 中周期趋势原始分（约 -9.0 ~ +9.5）
    pub csi300_index_score: Option<f64>,
    /// 国证2000 中周期趋势原始分（约 -9.0 ~ +9.5）
    pub cn2000_index_score: Option<f64>,
}

/// 统一市场环境分（0–100）与短线情绪四阶段（严格对齐 stock-select，附带量能/接力两个参考维）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MarketRegime {
    /// 交易日 `YYYY-MM-DD`
    pub trade_date: String,
    /// 快照时间（北京时间 `HH:mm`）
    pub updated_at: String,
    /// 是否盘中快照（休市时段为 false）
    pub is_intraday: bool,

    // ── 市场环境分（严格四维加权：盈利35% + 投机25% + 韧性20% + 趋势20%） ──
    pub total_score: f64,
    pub profit_score: f64,
    pub speculation_score: f64,
    pub resilience_score: f64,
    pub trend_score: f64,
    /// 五档状态：`strong` / `lean_strong` / `range` / `lean_weak` / `weak`
    pub state_5: String,
    /// 五档中文标签：偏强 / 偏暖 / 震荡 / 偏谨慎 / 偏弱
    pub state_label: String,
    /// 兼容三档：`strong` / `neutral` / `weak`
    pub compat_env: String,

    // ── 六维雷达附加两个参考维（不参与 total_score 加权） ──
    /// 今日 / 昨日同时点成交额比值（盘前/休市/缺失为 None）
    pub volume_ratio: Option<f64>,
    /// 量能参考分（0–100，缺失为 50）
    pub volume_score: f64,
    /// 接力质量参考分（0–100，晋级率与昨涨停溢价等权线性映射，缺失为 50）
    pub relay_score: f64,

    // ── 短线情绪周期（stock-select 四阶段：launch/diffuse/climax/ebb） ──
    pub sentiment_phase: Option<String>,
    pub sentiment_label: Option<String>,
    pub can_trade: bool,
    pub weak_vetoed: bool,
    pub prev_cold: bool,
    pub breadth_note: String,
    pub limit_up_ma5: Option<f64>,
    pub above_ma5: Option<bool>,
    pub board_chg: Option<i32>,
    pub trailing_limits: Vec<DailyLimitPoint>,

    pub facts: MarketRegimeFacts,
}

/// 市场概览聚合数据(总成交额 + 涨跌家数 + 板块排名 + 环境与情绪)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketOverview {
    /// 沪深两市总成交额(元),来自 cache 指数 turnover 相加
    pub turnover: f64,
    /// 较上一交易日**同一时点**的两市成交额增量(元):正=放量,负=缩量。
    /// 盘前、休市、数据缺失时为 None —— 界面据此隐藏,而不是显示成 0(那会被读成持平)。
    pub turnover_delta: Option<f64>,
    /// 上涨家数(沪深京三市)
    pub up: u32,
    /// 下跌家数(沪深京三市)
    pub down: u32,
    /// 平盘家数(沪深京三市)
    pub flat: u32,
    /// 行业板块排名(按涨/跌方向排序后的前 N)
    pub industry: Vec<SectorItem>,
    /// 概念板块排名(按涨/跌方向排序后的前 N)
    pub concept: Vec<SectorItem>,
    /// 市场环境分与情绪周期（核心广度与池均不可用时为 None；部分子源失败时按中性分降级）
    #[serde(default)]
    pub regime: Option<MarketRegime>,
}

// ── Structured Error Type ──

/// Unified application error type replacing ad-hoc String errors.
/// Implements `Display` via `thiserror` so `.to_string()` produces
/// user-facing messages suitable for the Tauri IPC boundary.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("数据库错误: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("网络请求失败 ({origin}): {message}")]
    Network {
        origin: String,
        message: String,
    },

    #[error("数据源不可用: {0}")]
    DataSourceUnavailable(String),

    #[error("不支持的操作: {0}")]
    Unsupported(String),

    #[error("未找到: {0}")]
    NotFound(String),

    #[error("数据解析失败 ({origin}): {message}")]
    Parse {
        origin: String,
        message: String,
    },
}

impl AppError {
    /// Convenience: create a network error with origin label
    pub fn network(origin: impl Into<String>, message: impl Into<String>) -> Self {
        Self::Network {
            origin: origin.into(),
            message: message.into(),
        }
    }

    /// Convenience: create a parse error with origin label
    pub fn parse(origin: impl Into<String>, message: impl Into<String>) -> Self {
        Self::Parse {
            origin: origin.into(),
            message: message.into(),
        }
    }
}

/// Update check result returned to frontend
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub release_date: String,
    pub notes: String,
    pub release_url: String,
    pub download_size: Option<u64>,
}
