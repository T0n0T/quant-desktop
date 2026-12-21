use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex};
use std::time::{Duration as StdDuration, Instant};

use chrono::{Datelike, Duration, FixedOffset, NaiveDate, Timelike, Utc, Weekday};
use encoding_rs::GBK;
use crate::domain::{AppError, SectorItem};
use crate::market_regime::{
    BreadthBucketStats, DailyLimitStats, DailyMarketFacts, MarketBreadth, MarketRegimeInputs,
    compute_promo_rate, latest_index_score, summarize_fenbu_buckets,
};
use super::headers;

/// 市场概览聚合客户端 —— 专门负责「全市场聚合数据」,与报价数据源(腾讯/新浪)解耦。
///
/// 注意:它**不实现 `DataSource` trait** —— 它不提供个股/指数报价,只提供
/// 成交额 + 涨跌家数 + 板块排名。
///
/// 数据源实测依据(2026-08-26,本机验证):
/// - 成交额:新浪 `hq.sinajs.cn/list=sh000001,sz399106`,第 9 字段=成交额(元)。
///   注意用深证综指 `sz399106`(覆盖深市全市场),不用成指 `sz399001`。
/// - 涨跌家数:东财 `push2ex.eastmoney.com/getTopicZDFenBu`,返回涨跌分布自算。
/// - 板块排名:东财 `push2delay.eastmoney.com/api/qt/clist/get`,
///   行业 `m:90+t:2`、概念 `m:90+t:3`。
/// - 较昨日同期的成交额增量:腾讯分时 `ifzq.gtimg.cn/appstock/app/{minute,day}/query`
///   —— 每行是「时间 点位 累计成交量 累计成交额」,五日那份直接给出前一交易日的曲线。
///
/// ⚠️ 域名坑:`push2.eastmoney.com` 在本环境被拦截(clist 返回 HTTP 000),
/// 必须用 `push2delay` / `push2ex` 这两个可用域名。
pub struct MarketOverviewClient {
    /// 前一交易日的分时曲线。它是**静态**的(昨天不会变),每天只值得拉一次;
    /// 当日那条每次轮询都要新值,走 `MINUTE_QUERY` 的小响应。
    prev_day: Mutex<Option<Arc<PrevDayCurves>>>,
    /// 市场环境与情绪周期的按日缓存底座（前5日涨停梯队、昨日涨停池代码、
    /// 沪深300 / 国证2000 历史日K）。仅关键字段全部齐备时整日锁死；
    /// 缺失任意字段时保留已拿到的部分数据并按短退避补拉缺失项。
    regime_baseline: Mutex<Option<RegimeBaselineCache>>,
    /// 串行化底座拉取/补拉，避免并发概览请求同时击穿缓存重复打东财/腾讯。
    regime_baseline_fetch_lock: tokio::sync::Mutex<()>,
}

/// 成交额较昨日同期对比结果：增量（元）与量比（今日 / 昨日同期）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TurnoverComparison {
    pub delta: f64,
    pub ratio: Option<f64>,
}

/// 东财涨跌分布完整快照（交易日 + 分桶统计）。
#[derive(Debug, Clone, PartialEq)]
pub struct MarketBreadthSnapshot {
    pub trade_date: Option<NaiveDate>,
    pub stats: BreadthBucketStats,
}

/// 涨停池里的单只股票（6 位代码 + 腾讯带交易所前缀代码）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PoolStock {
    pub code: String,
    pub tencent_code: String,
}

/// 单个交易日的涨停池摘要。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LimitUpPool {
    pub trade_date: NaiveDate,
    pub total_count: usize,
    pub max_board: u32,
    pub stocks: Vec<PoolStock>,
}

/// 按交易日缓存的环境/情绪历史底座（不随盘中轮询变化）。
#[derive(Debug, Clone)]
struct RegimeDailyBaseline {
    for_trade_date: NaiveDate,
    prev5_limits: Vec<DailyLimitStats>,
    prev_day_limit_stocks: Vec<PoolStock>,
    csi300_history: Vec<(NaiveDate, f64)>,
    cn2000_history: Vec<(NaiveDate, f64)>,
}

impl RegimeDailyBaseline {
    fn empty(for_trade_date: NaiveDate) -> Self {
        Self {
            for_trade_date,
            prev5_limits: Vec::new(),
            prev_day_limit_stocks: Vec::new(),
            csi300_history: Vec::new(),
            cn2000_history: Vec::new(),
        }
    }

    fn has_prev5_limits(&self) -> bool {
        self.prev5_limits.len() >= 5
    }

    fn has_prev_day_stocks(&self) -> bool {
        !self.prev_day_limit_stocks.is_empty()
    }

    fn has_csi300(&self) -> bool {
        !self.csi300_history.is_empty()
    }

    fn has_cn2000(&self) -> bool {
        !self.cn2000_history.is_empty()
    }

    /// 关键底座全部齐备（前 5 日涨停梯队、昨日涨停池代码、沪深300/国证2000 日K）
    /// 时才认为完整；任一缺失都允许下轮按短退避补拉。
    fn is_complete(&self) -> bool {
        self.has_prev5_limits()
            && self.has_prev_day_stocks()
            && self.has_csi300()
            && self.has_cn2000()
    }
}

/// 历史底座的内存缓存条目：
/// - 全部关键字段齐备且历史涨停池无更近日期缺口时整日锁死；
/// - 任一字段缺失或更近日期探测失败时，保留已拿到的数据并按短退避补拉缺失项。
#[derive(Debug, Clone)]
struct RegimeBaselineCache {
    baseline: Arc<RegimeDailyBaseline>,
    /// 已确认的非交易日（接口正常返回 `tc == 0` 或 `rc == 0 && data == null`），
    /// 补拉时直接跳过，避免对节假日反复请求。
    confirmed_holidays: BTreeSet<NaiveDate>,
    /// 是否存在比当前 `prev5_limits` 最老一天更新、且既非已查交易日也非已确认休市日的日期
    /// （如昨日限流失败但前第 2~6 日成功）；为 true 时不允许锁死前 5 日底座。
    prev5_has_newer_gap: bool,
    /// `prev_day_limit_stocks` 对应的交易日；若后续补拉到更新的昨日需刷新股票池。
    prev_day_stocks_date: Option<NaiveDate>,
    last_attempt: Instant,
    stalled_attempts: u32,
}

impl RegimeBaselineCache {
    fn is_prev5_locked(&self) -> bool {
        self.baseline.has_prev5_limits() && !self.prev5_has_newer_gap
    }

    fn is_prev_day_stocks_locked(&self) -> bool {
        let latest_prev_date = self.baseline.prev5_limits.last().map(|d| d.trade_date);
        self.baseline.has_prev_day_stocks()
            && latest_prev_date.is_some()
            && self.prev_day_stocks_date == latest_prev_date
    }

    fn is_locked_for_day(&self) -> bool {
        self.baseline.is_complete()
            && self.is_prev5_locked()
            && self.is_prev_day_stocks_locked()
    }

    fn should_use_cached(&self, trade_date: NaiveDate, now: Instant) -> bool {
        if self.baseline.for_trade_date != trade_date {
            return false;
        }
        if self.is_locked_for_day() {
            return true;
        }
        now.saturating_duration_since(self.last_attempt)
            < regime_baseline_retry_backoff(self.stalled_attempts)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum LimitPoolProbeOutcome {
    TradingDay(DailyLimitStats),
    NonTradingDay,
    Failed(String),
}

#[derive(Debug, Clone)]
struct Prev5ProbeResult {
    prev5_limits: Vec<DailyLimitStats>,
    confirmed_holidays: BTreeSet<NaiveDate>,
    prev5_has_newer_gap: bool,
    yesterday_confirmed: bool,
}

#[derive(Debug, Clone)]
struct Prev5LimitFetchResult {
    prev5_limits: Vec<DailyLimitStats>,
    prev_day_limit_stocks: Vec<PoolStock>,
    prev_day_stocks_date: Option<NaiveDate>,
    confirmed_holidays: BTreeSet<NaiveDate>,
    prev5_has_newer_gap: bool,
}

/// 腾讯极简 `s_` 实时报价片段（用于沪深300/国证2000 盘中价与昨日涨停溢价）。
#[derive(Debug, Clone, Copy, PartialEq)]
struct CompactQuote {
    price: f64,
    change_pct: f64,
}

/// 后端拉取完的市场环境原始包，供命令层叠入历史广度与成交额量比后计算最终结论。
#[derive(Debug, Clone)]
pub struct RegimeFetchBundle {
    pub trade_date: NaiveDate,
    pub facts: DailyMarketFacts,
    pub limit_data_available: bool,
    pub trailing_limit_stats: Vec<DailyLimitStats>,
}

/// 新浪指数接口(GBK) —— 成交额用
const SINA_INDEX_URL: &str = "https://hq.sinajs.cn/list=sh000001,sz399106";

/// 东财涨跌分布接口
const EASTMONEY_PUSH2EX: &str = "https://push2ex.eastmoney.com";
/// 东财板块列表接口(可用的延迟域名)
const EASTMONEY_PUSH2DELAY: &str = "https://push2delay.eastmoney.com";

/// 腾讯当日分时(~12KB):`data.<code>.data = {date, data: [...]}`
const TENCENT_MINUTE_QUERY: &str = "http://ifzq.gtimg.cn/appstock/app/minute/query?code=";
/// 腾讯五日分时(~50KB):`data.<code>.data = [{date, data: [...]}, ...]`
const TENCENT_DAY_QUERY: &str = "http://ifzq.gtimg.cn/appstock/app/day/query?code=";
/// 腾讯日 K 接口（120 根，供沪深300 / 国证2000 中周期趋势评分）
const TENCENT_DAILY_KLINE_URL: &str = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=";
/// 腾讯极简 `s_` 批量行情接口（单批 60 只 ~3KB）
const TENCENT_COMPACT_QUOTE_URL: &str = "http://qt.gtimg.cn/q=";

/// 两市成交额口径的两个指数 —— 与 `SINA_INDEX_URL` 一致,增量和上面那个数才可比。
const TURNOVER_CODES: [&str; 2] = ["sh000001", "sz399106"];
/// 市场环境趋势维度双指数：沪深300 + 国证2000（对齐 stock-select market_regime）
const REGIME_CSI300_CODE: &str = "sh000300";
const REGIME_CN2000_CODE: &str = "sz399303";

/// getTopicZDFenBu 的 ut token
const BREADTH_UT: &str = "7eea3edcaed734bea9cbfc24409ed989";

/// 东财历史涨停池探测的最大并发度。
/// `fetch_regime_bundle` 同刻还会并发拉今日涨停/跌停/炸板三池，
/// 历史探测限制在 2 并发，减少对 `push2ex.eastmoney.com` 的瞬时冲击。
const PREV5_LIMIT_PROBE_CONCURRENCY: usize = 2;
/// 单次补拉历史涨停池累计报错上限，达到后提前结束本轮并等待短退避。
const PREV5_LIMIT_MAX_ATTEMPT_ERRORS: usize = 3;

/// 历史底座未补齐时的渐进短退避：
/// 首次缺数等 30s（下一次 60s 概览轮询立即补拉），连续无进展拉长至 90s / 180s / 300s，
/// 避免持续限流或断网时每轮高频重试。
fn regime_baseline_retry_backoff(stalled_attempts: u32) -> StdDuration {
    let secs = match stalled_attempts {
        0 | 1 => 30,
        2 => 90,
        3 => 180,
        _ => 300,
    };
    StdDuration::from_secs(secs)
}

/// 板块榜单条数的合法区间。设置页的「自定义」输入框与后端共用这一对边界 ——
/// 前端限位只是为了不让人填出离谱的值，真正的兜底在 `clamp_top_n`:
/// IPC 参数是前端传来的，不能假设它已经被校验过。
pub const SECTOR_TOP_N_MIN: usize = 1;
pub const SECTOR_TOP_N_MAX: usize = 50;

/// 把请求的榜单条数夹到合法区间。上限 50 同时是概念板块预拉量(200 条)的约束来源。
pub fn clamp_top_n(n: usize) -> usize {
    n.clamp(SECTOR_TOP_N_MIN, SECTOR_TOP_N_MAX)
}

/// 概念板块排名的预拉条数。
///
/// 不能直接按 `top_n` 拉:东财「概念」(`m:90+t:3`) 里混着风格因子、指数成分、
/// 资金持仓这些非主题板块(见 `is_non_concept_board`),若榜首恰好是这类,按 `top_n`
/// 拉完再过滤就会列数不足。按 10 倍留余量,再封顶 200 控制响应体大小 ——
/// `top_n` 上限 50,而 200 条在最坏情况(涨停潮,被剔比例远超平日)下过滤完仍够 50。
pub fn concept_prefetch_size(top_n: usize) -> usize {
    (clamp_top_n(top_n) * 10).clamp(50, 200)
}

/// 行业板块的预拉条数 —— 与 `concept_prefetch_size` 同一个理由:东财「行业」(`m:90+t:2`)
/// 把同一个板块在申万两级里各列一行(白酒Ⅱ / 白酒Ⅲ),按 `top_n` 拉完再合并会缺行。
/// 实测 496 个行业板块里有 41 组同名(占 8%),2 倍余量足够;封顶 100 是控制响应体 ——
/// `top_n` 上限 50,合并后仍余下一半。
pub fn industry_prefetch_size(top_n: usize) -> usize {
    (clamp_top_n(top_n) * 2 + 10).clamp(20, 100)
}

impl MarketOverviewClient {
    pub fn new() -> Self {
        Self {
            prev_day: Mutex::new(None),
            regime_baseline: Mutex::new(None),
            regime_baseline_fetch_lock: tokio::sync::Mutex::new(()),
        }
    }

    /// 沪深两市总成交额(元)。
    /// 取 上证指数(sh000001) + 深证综指(sz399106) 的成交额相加。
    pub async fn fetch_total_turnover(&self) -> Result<f64, AppError> {
        let resp = headers::with_browser_headers(
            super::shared_client().get(SINA_INDEX_URL),
            "https://finance.sina.com.cn",
        )
            .send()
            .await
            .map_err(|e| AppError::network("sina", format!("成交额请求失败: {:#}", e)))?;

        if !resp.status().is_success() {
            return Err(AppError::network("sina", format!("成交额 HTTP {}", resp.status())));
        }

        let body_bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::network("sina", format!("成交额读取失败: {:#}", e)))?;
        let (body, _, _) = GBK.decode(&body_bytes);

        Ok(parse_sina_turnover(&body))
    }

    /// 两市成交额较**上一交易日同一时点**的对比（增量 + 量比）。
    ///
    /// 为什么两边都取腾讯分时、而不是拿上面那个新浪成交额直接减:
    /// 「增量」是个差值,两边必须同源同时刻才成立 —— 混用两家口径,差值里就混进了
    /// 换源误差,而那个误差和真实的增减量同一个量级，看起来完全像真的。
    ///
    /// 盘前、非交易日、接口异常一律返回 `None`(面板据此隐藏这块),不返回 0 ——
    /// 0 会被读成「与昨日持平」。
    pub async fn fetch_turnover_comparison(&self) -> Option<TurnoverComparison> {
        let now = beijing_now();
        let today = now.format("%Y%m%d").to_string();
        let hhmm = now.hour() * 100 + now.minute();

        let (today_curves, prev) = tokio::join!(
            async {
                let (sh, sz) = tokio::join!(
                    self.fetch_today_curve(TURNOVER_CODES[0], &today),
                    self.fetch_today_curve(TURNOVER_CODES[1], &today),
                );
                (sh, sz)
            },
            self.prev_day_curves(&today),
        );

        let (Some(sh_today), Some(sz_today)) = today_curves else {
            return None;
        };
        let prev = prev?;

        let today_total =
            cumulative_at(&sh_today, hhmm)? + cumulative_at(&sz_today, hhmm)?;
        let prev_total = cumulative_at(&prev.sh, hhmm)? + cumulative_at(&prev.sz, hhmm)?;
        let ratio = (prev_total > 0.0).then(|| today_total / prev_total);
        Some(TurnoverComparison {
            delta: today_total - prev_total,
            ratio,
        })
    }

    pub async fn fetch_turnover_delta(&self) -> Option<f64> {
        self.fetch_turnover_comparison().await.map(|c| c.delta)
    }

    /// 当日分时曲线。接口在盘前/休市时给的是**上一交易日**的整天数据 ——
    /// 用 `date` 对一下,不是今天就当没有,免得把昨天的曲线当成今天。
    async fn fetch_today_curve(&self, code: &str, today: &str) -> Option<AmountCurve> {
        let body = self
            .get_json(&format!("{}{}", TENCENT_MINUTE_QUERY, code), "分时")
            .await?;
        let day = parse_minute_query(&body, code)?;
        (day.date == today).then_some(day.curve)
    }

    /// 前一交易日的两条分时曲线(沪、深),按 UTC+8 日期缓存 —— 昨天不会变,
    /// 没必要每 60s 重拉 100KB。
    async fn prev_day_curves(&self, today: &str) -> Option<Arc<PrevDayCurves>> {
        if let Some(cached) = self.prev_day.lock().ok().and_then(|g| g.clone()) {
            if cached.for_date == today {
                return Some(cached);
            }
        }

        let (sh, sz) = tokio::join!(
            self.fetch_prev_curve(TURNOVER_CODES[0], today),
            self.fetch_prev_curve(TURNOVER_CODES[1], today),
        );
        let curves = Arc::new(PrevDayCurves {
            for_date: today.to_string(),
            sh: sh?,
            sz: sz?,
        });
        if let Ok(mut guard) = self.prev_day.lock() {
            *guard = Some(curves.clone());
        }
        Some(curves)
    }

    async fn fetch_prev_curve(&self, code: &str, today: &str) -> Option<AmountCurve> {
        let body = self
            .get_json(&format!("{}{}", TENCENT_DAY_QUERY, code), "五日分时")
            .await?;
        pick_prev_day(&parse_day_query(&body, code), today).map(|d| d.curve.clone())
    }

    async fn get_json(&self, url: &str, what: &str) -> Option<serde_json::Value> {
        let resp = headers::with_browser_headers(super::shared_client().get(url), "https://gu.qq.com")
            .send()
            .await
            .map_err(|e| log::debug!("[market] {}请求失败: {:#}", what, e))
            .ok()?;

        if !resp.status().is_success() {
            log::debug!("[market] {} HTTP {}", what, resp.status());
            return None;
        }

        resp.json()
            .await
            .map_err(|e| log::debug!("[market] {}解析失败: {}", what, e))
            .ok()
    }

    /// 涨跌家数与完整分桶快照（全市场）。一次请求同时服务概览涨跌条与市场环境分。
    pub async fn fetch_market_breadth_snapshot(&self) -> Result<MarketBreadthSnapshot, AppError> {
        let url = format!("{}/getTopicZDFenBu?ut={}&dpt=wz.ztzt", EASTMONEY_PUSH2EX, BREADTH_UT);
        let resp = headers::with_browser_headers(
            super::shared_client().get(&url),
            "https://quote.eastmoney.com/",
        )
            .send()
            .await
            .map_err(|e| AppError::network("eastmoney", format!("涨跌家数请求失败: {:#}", e)))?;

        if !resp.status().is_success() {
            return Err(AppError::network("eastmoney", format!("涨跌家数 HTTP {}", resp.status())));
        }

        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| AppError::network("eastmoney", format!("涨跌家数解析失败: {}", e)))?;

        // JSON 合法但结构不符(缺 data.fenbu / 非数组)要当错误向上抛:
        // 兜成 (0,0,0) 会让命令层的降级告警永远不触发,UI 静默显示 -- 且日志无痕。
        parse_breadth_snapshot(&body)
            .ok_or_else(|| AppError::parse("eastmoney", "涨跌家数响应缺少 data.fenbu"))
    }

    /// 涨跌家数(全市场)。返回 (上涨, 下跌, 平盘)。
    pub async fn fetch_market_breadth(&self) -> Result<(u32, u32, u32), AppError> {
        let snap = self.fetch_market_breadth_snapshot().await?;
        Ok((snap.stats.up, snap.stats.down, snap.stats.flat))
    }

    /// 拉取市场环境分与情绪周期所需的池数据、历史梯队、双指数日 K 及昨日涨停实时溢价。
    /// 任一子源失败均独立降级；仅当核心广度、涨停池与指数均拿不到时返回 `None`。
    pub async fn fetch_regime_bundle(
        &self,
        breadth: Option<&MarketBreadthSnapshot>,
    ) -> Option<RegimeFetchBundle> {
        let trade_date = breadth
            .and_then(|b| b.trade_date)
            .unwrap_or_else(|| beijing_now().date_naive());

        let (today_zt, today_dt, today_zb, baseline) = tokio::join!(
            self.fetch_limit_up_pool(trade_date, true),
            self.fetch_limit_down_count(trade_date),
            self.fetch_broken_limit_count(trade_date),
            self.regime_daily_baseline(trade_date),
        );

        let has_any_signal = breadth.is_some()
            || today_zt.is_some()
            || !baseline.csi300_history.is_empty()
            || !baseline.cn2000_history.is_empty();
        if !has_any_signal {
            return None;
        }

        // 单次（或分片并发）拉取沪深300、国证2000 盘中实时价 + 昨日涨停股今日涨跌幅
        let mut batch_codes = Vec::with_capacity(2 + baseline.prev_day_limit_stocks.len());
        batch_codes.push(REGIME_CSI300_CODE.to_string());
        batch_codes.push(REGIME_CN2000_CODE.to_string());
        for s in &baseline.prev_day_limit_stocks {
            batch_codes.push(s.tencent_code.clone());
        }
        let compact_quotes = self.fetch_tencent_compact_quotes(&batch_codes).await;

        let csi300_live = compact_quotes
            .get(REGIME_CSI300_CODE)
            .filter(|q| q.price > 0.0)
            .map(|q| q.price);
        let cn2000_live = compact_quotes
            .get(REGIME_CN2000_CODE)
            .filter(|q| q.price > 0.0)
            .map(|q| q.price);

        let csi300_index_score =
            compute_index_score_with_live(&baseline.csi300_history, trade_date, csi300_live);
        let cn2000_index_score =
            compute_index_score_with_live(&baseline.cn2000_history, trade_date, cn2000_live);

        // 昨日涨停溢价：过滤停牌（price <= 0）个股，取今日实时涨跌幅均值
        let prev_limit_up_premium = if baseline.prev_day_limit_stocks.is_empty() {
            None
        } else {
            let mut sum = 0.0f64;
            let mut cnt = 0usize;
            for s in &baseline.prev_day_limit_stocks {
                if let Some(q) = compact_quotes.get(&s.tencent_code) {
                    if q.price > 0.0 && q.change_pct.is_finite() {
                        sum += q.change_pct;
                        cnt += 1;
                    }
                }
            }
            (cnt > 0).then(|| sum / cnt as f64)
        };

        let limit_data_available = today_zt.is_some();
        let limit_up_count = today_zt.as_ref().map_or(0, |p| p.total_count);
        let max_board = today_zt.as_ref().map_or(0, |p| p.max_board);
        let limit_down_count = today_dt
            .map(|c| c as usize)
            .or_else(|| breadth.map(|b| b.stats.limit_down_bucket as usize))
            .unwrap_or(0);
        let broken_limit_count = today_zb.map_or(0, |c| c as usize);
        let seal_rate = if limit_data_available && today_zb.is_some() {
            let touches = limit_up_count + broken_limit_count;
            (touches > 0).then(|| limit_up_count as f64 / touches as f64)
        } else {
            None
        };

        // 跨日晋级率：昨日涨停 6 位代码集合 ∩ 今日涨停 6 位代码集合
        let prev_codes: BTreeSet<String> = baseline
            .prev_day_limit_stocks
            .iter()
            .map(|s| s.code.clone())
            .collect();
        let today_codes: BTreeSet<String> = today_zt
            .as_ref()
            .map(|p| p.stocks.iter().map(|s| s.code.clone()).collect())
            .unwrap_or_default();
        let (promo_rate, promoted_count) = if limit_data_available {
            compute_promo_rate(&prev_codes, &today_codes)
        } else {
            (None, None)
        };
        let prev_limit_up_count = (!prev_codes.is_empty()).then_some(prev_codes.len());

        let mut trailing_limit_stats = baseline.prev5_limits.clone();
        if limit_data_available {
            trailing_limit_stats.retain(|item| item.trade_date < trade_date);
            trailing_limit_stats.push(DailyLimitStats {
                trade_date,
                limit_up_count,
                max_board,
            });
        }

        let bstats = breadth.map(|b| &b.stats);
        let facts = DailyMarketFacts {
            trade_date,
            total_count: bstats.map_or(0, |s| s.total as usize),
            up_count: bstats.map_or(0, |s| s.up as usize),
            down_count: bstats.map_or(0, |s| s.down as usize),
            up_ratio: bstats.and_then(|s| s.up_ratio),
            avg_pct_chg: bstats.and_then(|s| s.avg_pct_chg),
            median_pct_chg: bstats.and_then(|s| s.median_pct_chg),
            strong_up_pct: bstats.and_then(|s| s.strong_up_pct),
            strong_down_pct: bstats.and_then(|s| s.strong_down_pct),
            above_ma20_pct: None,
            limit_up_count,
            limit_down_count,
            broken_limit_count,
            seal_rate,
            max_board,
            promo_rate,
            prev_limit_up_count,
            promoted_count,
            prev_limit_up_premium,
            csi300_index_score,
            cn2000_index_score,
        };

        Some(RegimeFetchBundle {
            trade_date,
            facts,
            limit_data_available,
            trailing_limit_stats,
        })
    }

    async fn get_eastmoney_json(&self, url: &str, what: &str) -> Option<serde_json::Value> {
        match fetch_eastmoney_json_with_reason(url).await {
            Ok(body) => Some(body),
            Err(reason) => {
                log::debug!("[market] {}{}", what, reason);
                None
            }
        }
    }

    async fn fetch_limit_up_pool(&self, date: NaiveDate, full: bool) -> Option<LimitUpPool> {
        let d = date.format("%Y%m%d");
        let pz = if full { 500 } else { 1 };
        let url = format!(
            "{}/getTopicZTPool?ut={}&dpt=wz.ztzt&Pageindex=0&pagesize={}&sort=lbc:desc&date={}",
            EASTMONEY_PUSH2EX, BREADTH_UT, pz, d
        );
        let body = self.get_eastmoney_json(&url, "涨停池").await?;
        parse_zt_pool(&body, date)
    }

    async fn fetch_prev_day_limit_stocks(&self, date: NaiveDate) -> Option<Vec<PoolStock>> {
        let d = date.format("%Y%m%d");
        let url = format!(
            "{}/getTopicZTPool?ut={}&dpt=wz.ztzt&Pageindex=0&pagesize=500&sort=lbc:desc&date={}",
            EASTMONEY_PUSH2EX, BREADTH_UT, d
        );
        match fetch_eastmoney_json_with_reason(&url).await {
            Ok(body) => match parse_zt_pool(&body, date) {
                Some(pool) if !pool.stocks.is_empty() => Some(pool.stocks),
                Some(pool) => {
                    crate::logging::warn_throttled("market.regime.prev_day_zt_pool", || {
                        format!(
                            "[market] 昨日涨停池({})股票列表为空 (tc={})",
                            d, pool.total_count
                        )
                    });
                    None
                }
                None => {
                    let rc = body.get("rc").and_then(|v| v.as_i64());
                    crate::logging::warn_throttled("market.regime.prev_day_zt_pool", || {
                        format!("[market] 昨日涨停池({})响应结构异常 (rc={:?})", d, rc)
                    });
                    None
                }
            },
            Err(reason) => {
                crate::logging::warn_throttled("market.regime.prev_day_zt_pool", || {
                    format!("[market] 昨日涨停池({})获取失败: {}", d, reason)
                });
                None
            }
        }
    }

    async fn fetch_limit_down_count(&self, date: NaiveDate) -> Option<u32> {
        let d = date.format("%Y%m%d");
        let url = format!(
            "{}/getTopicDTPool?ut={}&dpt=wz.ztzt&Pageindex=0&pagesize=1&sort=fund:asc&date={}",
            EASTMONEY_PUSH2EX, BREADTH_UT, d
        );
        let body = self.get_eastmoney_json(&url, "跌停池").await?;
        parse_pool_tc(&body)
    }

    async fn fetch_broken_limit_count(&self, date: NaiveDate) -> Option<u32> {
        let d = date.format("%Y%m%d");
        let url = format!(
            "{}/getTopicZBPool?ut={}&dpt=wz.ztzt&Pageindex=0&pagesize=1&sort=zbc:desc&date={}",
            EASTMONEY_PUSH2EX, BREADTH_UT, d
        );
        let body = self.get_eastmoney_json(&url, "炸板池").await?;
        parse_pool_tc(&body)
    }

    async fn fetch_index_daily_kline(&self, code: &str) -> Vec<(NaiveDate, f64)> {
        let url = format!("{}{},day,,,120,qfq", TENCENT_DAILY_KLINE_URL, code);
        let Some(body) = self.get_json(&url, "指数日K").await else {
            return Vec::new();
        };
        parse_tencent_index_kline(&body, code)
    }

    fn cached_regime_baseline_if_fresh(
        &self,
        trade_date: NaiveDate,
        now: Instant,
    ) -> Option<Arc<RegimeDailyBaseline>> {
        self.regime_baseline.lock().ok().and_then(|guard| {
            guard
                .as_ref()
                .filter(|c| c.should_use_cached(trade_date, now))
                .map(|c| c.baseline.clone())
        })
    }

    /// 按 `trade_date` 缓存的历史底座：前 5 个交易日涨停梯队 + 昨日涨停股完整池 + 沪深300/国证2000 日 K。
    /// 只有四个关键字段全部齐备且前 5 日无更近缺口时才锁死整日缓存；任一缺失保留已有部分并按短退避补拉缺失项。
    async fn regime_daily_baseline(&self, trade_date: NaiveDate) -> Arc<RegimeDailyBaseline> {
        if let Some(cached) = self.cached_regime_baseline_if_fresh(trade_date, Instant::now()) {
            return cached;
        }

        let _fetch_guard = self.regime_baseline_fetch_lock.lock().await;
        if let Some(cached) = self.cached_regime_baseline_if_fresh(trade_date, Instant::now()) {
            return cached;
        }

        let prev_cache = self
            .regime_baseline
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|c| c.baseline.for_trade_date == trade_date);

        let existing_baseline = prev_cache
            .as_ref()
            .map(|c| c.baseline.as_ref().clone())
            .unwrap_or_else(|| RegimeDailyBaseline::empty(trade_date));

        let need_csi300 = !existing_baseline.has_csi300();
        let need_cn2000 = !existing_baseline.has_cn2000();
        let need_prev5 = prev_cache.as_ref().map_or(true, |c| !c.is_prev5_locked());
        let need_prev_day_stocks = prev_cache
            .as_ref()
            .map_or(true, |c| !c.is_prev_day_stocks_locked());

        let existing_prev5: BTreeMap<NaiveDate, DailyLimitStats> = existing_baseline
            .prev5_limits
            .iter()
            .cloned()
            .map(|s| (s.trade_date, s))
            .collect();
        let existing_holidays = prev_cache
            .as_ref()
            .map(|c| c.confirmed_holidays.clone())
            .unwrap_or_default();
        let existing_stocks_date = prev_cache.as_ref().and_then(|c| c.prev_day_stocks_date);
        let existing_stocks = existing_baseline.prev_day_limit_stocks.clone();

        let (csi300_history, cn2000_history, limits_res) = tokio::join!(
            async {
                if need_csi300 {
                    self.fetch_index_daily_kline(REGIME_CSI300_CODE).await
                } else {
                    existing_baseline.csi300_history.clone()
                }
            },
            async {
                if need_cn2000 {
                    self.fetch_index_daily_kline(REGIME_CN2000_CODE).await
                } else {
                    existing_baseline.cn2000_history.clone()
                }
            },
            async {
                if need_prev5 {
                    self.fetch_prev5_limit_history(
                        trade_date,
                        &existing_prev5,
                        &existing_holidays,
                        existing_stocks_date,
                        &existing_stocks,
                    )
                    .await
                } else if need_prev_day_stocks {
                    let latest_prev_date =
                        existing_baseline.prev5_limits.last().map(|d| d.trade_date);
                    let prev_day_limit_stocks = match latest_prev_date {
                        Some(yesterday) => self
                            .fetch_prev_day_limit_stocks(yesterday)
                            .await
                            .unwrap_or_default(),
                        None => Vec::new(),
                    };
                    let prev_day_stocks_date =
                        (!prev_day_limit_stocks.is_empty()).then_some(latest_prev_date).flatten();
                    Prev5LimitFetchResult {
                        prev5_limits: existing_baseline.prev5_limits.clone(),
                        prev_day_limit_stocks,
                        prev_day_stocks_date,
                        confirmed_holidays: existing_holidays,
                        prev5_has_newer_gap: false,
                    }
                } else {
                    Prev5LimitFetchResult {
                        prev5_limits: existing_baseline.prev5_limits.clone(),
                        prev_day_limit_stocks: existing_stocks,
                        prev_day_stocks_date: existing_stocks_date,
                        confirmed_holidays: existing_holidays,
                        prev5_has_newer_gap: false,
                    }
                }
            },
        );

        let updated = build_updated_baseline_cache(
            trade_date,
            prev_cache.as_ref(),
            csi300_history,
            cn2000_history,
            limits_res,
            Instant::now(),
        );
        let baseline = updated.baseline.clone();
        if let Ok(mut guard) = self.regime_baseline.lock() {
            *guard = Some(updated);
        }
        baseline
    }

    /// 向前探测最近 5 个有涨停记录的交易日（限制低并发、自动跳过周末与已确认休市日），
    /// 并对已确认的最近一个交易日（昨日）补拉完整涨停股代码用于晋级率与溢价计算。
    async fn fetch_prev5_limit_history(
        &self,
        trade_date: NaiveDate,
        existing_found: &BTreeMap<NaiveDate, DailyLimitStats>,
        existing_holidays: &BTreeSet<NaiveDate>,
        existing_stocks_date: Option<NaiveDate>,
        existing_stocks: &[PoolStock],
    ) -> Prev5LimitFetchResult {
        let candidate_weekdays = previous_weekdays(trade_date, 16);
        let probe_res = probe_prev5_with(
            &candidate_weekdays,
            existing_found,
            existing_holidays,
            PREV5_LIMIT_PROBE_CONCURRENCY,
            probe_historical_zt_day,
        )
        .await;

        let (prev_day_limit_stocks, prev_day_stocks_date) = match probe_res.prev5_limits.last() {
            Some(yesterday) if probe_res.yesterday_confirmed => {
                if existing_stocks_date == Some(yesterday.trade_date) && !existing_stocks.is_empty()
                {
                    (existing_stocks.to_vec(), existing_stocks_date)
                } else if let Some(stocks) =
                    self.fetch_prev_day_limit_stocks(yesterday.trade_date).await
                {
                    (stocks, Some(yesterday.trade_date))
                } else {
                    (Vec::new(), None)
                }
            }
            _ => (existing_stocks.to_vec(), existing_stocks_date),
        };

        Prev5LimitFetchResult {
            prev5_limits: probe_res.prev5_limits,
            prev_day_limit_stocks,
            prev_day_stocks_date,
            confirmed_holidays: probe_res.confirmed_holidays,
            prev5_has_newer_gap: probe_res.prev5_has_newer_gap,
        }
    }

    /// 批量拉取腾讯极简 `s_` 实时报价（自动按 60 只分片并行）。
    async fn fetch_tencent_compact_quotes(
        &self,
        tencent_codes: &[String],
    ) -> HashMap<String, CompactQuote> {
        let mut unique: Vec<String> = Vec::with_capacity(tencent_codes.len());
        let mut seen = BTreeSet::new();
        for c in tencent_codes {
            if !c.is_empty() && seen.insert(c.as_str()) {
                unique.push(c.clone());
            }
        }
        if unique.is_empty() {
            return HashMap::new();
        }

        let mut set = tokio::task::JoinSet::new();
        for chunk in unique.chunks(60) {
            let query = chunk
                .iter()
                .map(|c| format!("s_{}", c))
                .collect::<Vec<_>>()
                .join(",");
            let url = format!("{}{}", TENCENT_COMPACT_QUOTE_URL, query);
            set.spawn(async move {
                let resp = headers::with_browser_headers(
                    super::shared_client().get(&url),
                    "https://gu.qq.com",
                )
                .send()
                .await
                .ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let bytes = resp.bytes().await.ok()?;
                let (body, _, _) = GBK.decode(&bytes);
                Some(parse_tencent_compact_quotes(&body))
            });
        }

        let mut merged = HashMap::new();
        while let Some(res) = set.join_next().await {
            if let Ok(Some(part)) = res {
                merged.extend(part);
            }
        }
        merged
    }

    /// 板块排名(行业或概念)。`fs` 为东财筛选串(`m:90+t:2` 行业 / `m:90+t:3` 概念)。
    /// 按 `direction` 排序取前 `top_n` 条返回(条数由设置页配置)。
    ///
    /// 先按 `industry_prefetch_size` 多拉一批,再合并同名板块(见 `merge_duplicate_boards`)
    /// 才截取 —— 直接按 `top_n` 拉,榜首那对「白酒Ⅱ / 白酒Ⅲ」就会吃掉两个名额。
    pub async fn fetch_sector_ranking(
        &self,
        fs: &str,
        direction: &str,
        top_n: usize,
    ) -> Result<Vec<SectorItem>, AppError> {
        let n = clamp_top_n(top_n);
        let items = self
            .fetch_sector_ranking_paged(fs, direction, industry_prefetch_size(n))
            .await?;
        let mut merged = merge_duplicate_boards(items, direction);
        merged.truncate(n);
        Ok(merged)
    }

    /// 概念板块排名 —— 与 `fetch_sector_ranking` 相同,但先多拉一些再剔除
    /// 风格/指数/资金/业绩等「非主题概念」板块,最后截取前 `top_n`。
    ///
    /// 为什么不能 `pz=top_n` 直接过滤:东财 `m:90+t:3` 的「概念」实为主题概念 +
    /// 风格因子(历史新高、微盘股…) + 指数成分(中证500、茅指数…) + 资金持仓的
    /// 大杂烩,若榜首就是这类板块,直接过滤会导致列数不足。
    ///
    /// 预拉倍率的取值理由见 `concept_prefetch_size`。
    pub async fn fetch_concept_ranking(
        &self,
        direction: &str,
        top_n: usize,
    ) -> Result<Vec<SectorItem>, AppError> {
        let n = clamp_top_n(top_n);
        let mut items = self
            .fetch_sector_ranking_paged("m:90+t:3", direction, concept_prefetch_size(n))
            .await?;
        items.retain(|s| !is_non_concept_board(&s.code, &s.name));
        // 概念榜没有申万那套 Ⅱ/Ⅲ 同名板块,但接口偶尔会把同一个板块吐两遍
        // (实测行业榜里 `BK1032 风电设备` 连出两条),合并一下省得榜上出现两行一样的。
        let mut merged = merge_duplicate_boards(items, direction);
        merged.truncate(n);
        Ok(merged)
    }

    async fn fetch_sector_ranking_paged(
        &self,
        fs: &str,
        direction: &str,
        pz: usize,
    ) -> Result<Vec<SectorItem>, AppError> {
        // po=1 降序(涨幅榜:涨跌幅从高到低), po=0 升序(跌幅榜:从低到高)。
        let po = if direction == "down" { "0" } else { "1" };

        let url = format!(
            "{}/api/qt/clist/get?pn=1&pz={}&po={}&np=1&fltt=2&invt=2&fid=f3&fs={}&fields=f12,f14,f3,f128,f136,f207,f222",
            EASTMONEY_PUSH2DELAY, pz, po, fs
        );
        let resp = headers::with_browser_headers(
            super::shared_client().get(&url),
            "https://quote.eastmoney.com/",
        )
            .send()
            .await
            .map_err(|e| AppError::network("eastmoney", format!("板块排名请求失败: {:#}", e)))?;

        if !resp.status().is_success() {
            return Err(AppError::network("eastmoney", format!("板块排名 HTTP {}", resp.status())));
        }

        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| AppError::network("eastmoney", format!("板块排名解析失败: {}", e)))?;

        Ok(parse_clist(&body))
    }
}

/// 概念板块黑名单 —— 东财 `m:90+t:3` 的「概念」实为主题概念 + 风格因子 + 指数成分 +
/// 资金持仓 + 业绩预披露的大杂烩。这里列出非「主题概念」的板块代码(取自 `f12`,如
/// `BK1675` 历史新高),在概念排名中剔除,只保留真正的主题概念(5G/AI/芯片/新能源…)。
///
/// 接口层面无法拆分:`t:1` 地域 / `t:2` 行业 / `t:3` 概念是仅有的合法筛选串,`t:4`+
/// 均返回空。故只能用黑名单兜底。
///
/// 名单只覆盖**已经出现过的那几批**;业绩预告与持仓变化是每期新开一批板块、代码跟着增加
/// (2026一季报预增 → 中报预增 → 三季报预增…),靠代码表必然每期漏掉新的几个 ——
/// 那一半交给 `is_recurring_non_concept` 按名字认。
mod concept_blacklist {
    /// 宽基/成分指数(HS300_、中证500、茅指数…)
    /// + 股份类别/交易机制(AB股、AH股、B股、GDR、科创板做市商/做市股…)
    /// —— 后一类同样是「非主题的机械分类」,和风格因子一样不该出现在概念榜里。
    pub const INDEX: &[&str] = &[
        "BK0498", "BK0499", "BK0500", "BK0568", "BK0610", "BK0611", "BK0612",
        "BK0636", "BK0638", "BK0701", "BK0705", "BK0742", "BK0743", "BK0821",
        "BK0867", "BK0868", "BK0879", "BK0999", "BK1000", "BK1107", "BK1108",
    ];

    /// 风格/因子(历史新高、微盘股、破净、大小盘成长价值、昨日涨停系列…)
    pub const STYLE: &[&str] = &[
        "BK0501", "BK0505", "BK0511",
        "BK0815", "BK0816", "BK0817",
        "BK1050", "BK1051", "BK1053", "BK1059",
        "BK1112", "BK1158",
        "BK1630", "BK1631", "BK1632", "BK1633", "BK1635", "BK1636", "BK1637",
        "BK1638", "BK1639", "BK1640", "BK1641", "BK1642", "BK1643", "BK1644",
        "BK1645", "BK1661", "BK1662", "BK1663", "BK1664", "BK1665", "BK1666",
        "BK1667", "BK1668", "BK1669", "BK1670", "BK1671", "BK1672", "BK1673",
        "BK1674", "BK1675", "BK1676", "BK1693", "BK1698", "BK1699", "BK1700",
        "BK1710", "BK1711", "BK1712", "BK1713", "BK1714", "BK1715", "BK1716",
        "BK1717", "BK1721", "BK1722", "BK1723", "BK1743",
    ];

    /// 资金/持仓/互联互通(基金重仓、沪股通、融资融券…)
    pub const FUND: &[&str] = &[
        "BK0520", "BK0528", "BK0535", "BK0536", "BK0552", "BK0596", "BK0707",
        "BK0718", "BK0804", "BK0823",
    ];

    /// 业绩预披露(预增/预减/扭亏/首亏…) —— 历史各期。之后新开的期次(如 2026 三季报)
    /// 代码还没进表,由 `is_recurring_non_concept` 的年份规则兜住。
    pub const EARNINGS: &[&str] = &[
        "BK1198", "BK1199", "BK1628", "BK1680", "BK1681", "BK1682", "BK1749",
        "BK1750", "BK1751", "BK1752",
    ];
}

/// 判断板块是否属于「非主题概念」(风格/指数/资金/业绩),应从概念排名中剔除。
fn is_non_concept_board(code: &str, name: &str) -> bool {
    concept_blacklist::INDEX.contains(&code)
        || concept_blacklist::STYLE.contains(&code)
        || concept_blacklist::FUND.contains(&code)
        || concept_blacklist::EARNINGS.contains(&code)
        || is_recurring_non_concept(name)
}

/// 「每期新开一批」的非主题板块 —— 代码表跟不住,按名字认。
///
/// 东财给每一期业绩预告、每一类持仓变化、每一种市场风格都单开板块,代码随增量发放:
/// 2026 年内的 `一季报预增 → 中报预增 → 三季报预增` 就是三批不同的 `BK` 号,
/// 而三季报那四个(实测 2026-10:`2026三季报预增/预减/首亏/扭亏`)当时都不在黑名单里,
/// 业绩预告季恰好是它们最可能冲上榜首的时候。这几类名字的构词是稳定的:
///
/// - 业绩:四位年份开头 + 含「报」(`2026三季报预增`、`2025年报预减` …)
/// - 持仓:以 重仓 / 新进 / 增仓 / 减仓 / 持股 结尾(`保险重仓`、`社保新进`、`大基金持股` …)
/// - 风格:以「风格」结尾(`消费风格`、`科技风格` …)
/// - 昨日系列:以「昨日」开头(`昨日涨停`、`昨日高换手`、`昨日炸板` …),东财隔一阵就补一种
///
/// 主题概念里没有以这些构词开头/结尾的(`参股券商`、`超级品牌` 之类都不沾),所以按名字剔不会误伤。
fn is_recurring_non_concept(name: &str) -> bool {
    const POSITION_SUFFIXES: &[&str] = &["重仓", "新进", "增仓", "减仓", "持股"];
    const STYLE_SUFFIXES: &[&str] = &["风格"];

    is_earnings_series(name)
        || name.starts_with("昨日")
        || POSITION_SUFFIXES.iter().any(|s| name.ends_with(s))
        || STYLE_SUFFIXES.iter().any(|s| name.ends_with(s))
}

/// 「2026三季报预增」这类业绩预告板块:四位年份 + 含「报」。
fn is_earnings_series(name: &str) -> bool {
    // `get(..4)` 在第四个字节不是字符边界时返回 None(中文名几乎都如此),正好直接排除。
    let Some(year) = name.get(..4) else {
        return false;
    };
    year.bytes().all(|b| b.is_ascii_digit()) && name[4..].contains('报')
}

/// 解析新浪指数响应,累加两行(上证 + 深证)的成交额(字段索引 9)。
/// 响应形如 `var hq_str_sh000001="名称,开,昨收,价,高,低,0,0,量,额,...";`
fn parse_sina_turnover(body: &str) -> f64 {
    body.lines()
        .filter_map(|line| {
            let eq = line.find('=')?;
            let start = line[eq + 1..].find('"')? + eq + 2;
            let end = line[start..].find('"')? + start;
            let data = &line[start..end];
            let fields: Vec<&str> = data.split(',').collect();
            if fields.len() < 10 {
                return None;
            }
            fields[9].parse::<f64>().ok()
        })
        .sum()
}

/// 分时累计成交额曲线:`(HHMM, 当日累计成交额(元))`,按时间升序。
type AmountCurve = Vec<(u32, f64)>;

/// 一个交易日的分时曲线
#[derive(Debug, Clone)]
struct DayCurve {
    /// `YYYYMMDD`
    date: String,
    curve: AmountCurve,
}

/// 前一交易日的沪深两条曲线 —— 口径与 `SINA_INDEX_URL` 相同(沪指 + 深证综指)。
struct PrevDayCurves {
    /// 抓取时 UTC+8 的日期。跨日即失效:「昨天」是相对于今天说的。
    for_date: String,
    sh: AmountCurve,
    sz: AmountCurve,
}

/// UTC+8 的当前时间 —— 盘中判断与时间戳都按北京时间,不看本机时区。
fn beijing_now() -> chrono::DateTime<FixedOffset> {
    Utc::now().with_timezone(&FixedOffset::east_opt(8 * 3600).expect("UTC+8 is a valid offset"))
}

/// 解析腾讯分时的单行:`0930 3671.00 4371035 7416126878.20`
/// → `(930, 7416126878.20)`。第四列是**当日累计**成交额,不是本分钟的量。
fn parse_amount_line(line: &str) -> Option<(u32, f64)> {
    let mut fields = line.split_whitespace();
    let hhmm = fields.next()?.parse::<u32>().ok()?;
    let _price = fields.next()?;
    let _volume = fields.next()?;
    let amount = fields.next()?.parse::<f64>().ok()?;
    Some((hhmm, amount))
}

fn parse_curve(lines: &[serde_json::Value]) -> AmountCurve {
    lines
        .iter()
        .filter_map(|v| parse_amount_line(v.as_str()?))
        .collect()
}

/// `.../minute/query`:`data.<code>.data = { date, data: [...] }`
fn parse_minute_query(body: &serde_json::Value, code: &str) -> Option<DayCurve> {
    let data = body.pointer(&format!("/data/{}/data", code))?;
    Some(DayCurve {
        date: data.get("date")?.as_str()?.to_string(),
        curve: parse_curve(data.get("data")?.as_array()?),
    })
}

/// `.../day/query`:`data.<code>.data = [{ date, data: [...] }, ...]`(最近五个交易日)
fn parse_day_query(body: &serde_json::Value, code: &str) -> Vec<DayCurve> {
    let Some(days) = body
        .pointer(&format!("/data/{}/data", code))
        .and_then(|d| d.as_array())
    else {
        return Vec::new();
    };
    days.iter()
        .filter_map(|d| {
            Some(DayCurve {
                date: d.get("date")?.as_str()?.to_string(),
                curve: parse_curve(d.get("data")?.as_array()?),
            })
        })
        .collect()
}

/// 取 `hhmm` 时点的累计成交额 —— 最后一条时间 ≤ hhmm 的记录。
/// 午休时 11:30 之后没有新行,自然停在 11:30,正是要和昨天 11:30 对比的那个数。
fn cumulative_at(curve: &[(u32, f64)], hhmm: u32) -> Option<f64> {
    curve
        .iter()
        .rev()
        .find(|(t, _)| *t <= hhmm)
        .map(|(_, amount)| *amount)
}

/// 从五日分时里挑**前一交易日**。接口按时间**倒序**给(最新的一天在前):
/// 今天已经出现时,昨天就在它后一条;今天还没出现(盘前 / 休市)时最新那条就是
/// 前一交易日 —— 那种情况下今天本来也拿不到曲线,调用方会放弃对比。
fn pick_prev_day<'a>(days: &'a [DayCurve], today: &str) -> Option<&'a DayCurve> {
    match days.iter().position(|d| d.date == today) {
        Some(i) => days.get(i + 1),
        None => days.first(),
    }
}

/// 组装纯计算输入 `MarketRegimeInputs`（命令层将历史广度与成交额量比合入）。
pub fn assemble_regime_inputs(
    bundle: RegimeFetchBundle,
    volume_ratio: Option<f64>,
    mut historical_breadths: BTreeMap<NaiveDate, MarketBreadth>,
) -> MarketRegimeInputs {
    if bundle.facts.total_count >= 50 {
        if let Some(up_ratio) = bundle.facts.up_ratio {
            historical_breadths.insert(
                bundle.trade_date,
                MarketBreadth {
                    total_count: bundle.facts.total_count,
                    up_count: bundle.facts.up_count,
                    down_count: bundle.facts.down_count,
                    up_ratio,
                    limit_down_count: bundle.facts.limit_down_count,
                    median_pct_chg: bundle.facts.median_pct_chg,
                },
            );
        }
    }
    MarketRegimeInputs {
        trade_date: bundle.trade_date,
        facts: bundle.facts,
        limit_data_available: bundle.limit_data_available,
        trailing_limit_stats: bundle.trailing_limit_stats,
        breadth_by_date: historical_breadths,
        volume_ratio,
    }
}

/// 生成早于 `date` 的前 `count` 个工作日（自动跳过周六/周日），按时间倒序排列。
fn previous_weekdays(date: NaiveDate, count: usize) -> Vec<NaiveDate> {
    let mut out = Vec::with_capacity(count);
    let mut cursor = date;
    while out.len() < count {
        cursor -= Duration::days(1);
        if !matches!(cursor.weekday(), Weekday::Sat | Weekday::Sun) {
            out.push(cursor);
        }
    }
    out
}

async fn fetch_eastmoney_json_with_reason(url: &str) -> Result<serde_json::Value, String> {
    let resp = headers::with_browser_headers(
        super::shared_client().get(url),
        "https://quote.eastmoney.com/",
    )
    .send()
    .await
    .map_err(|e| format!("请求失败: {:#}", e))?;

    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status));
    }

    resp.json()
        .await
        .map_err(|e| format!("JSON 解析失败: {}", e))
}

/// 将单日历史涨停池响应分类为：有效交易日 / 确认休市日 / 异常失败。
fn classify_zt_pool_probe_response(
    body: &serde_json::Value,
    day: NaiveDate,
) -> LimitPoolProbeOutcome {
    if let Some(pool) = parse_zt_pool(body, day) {
        if pool.total_count > 0 {
            return LimitPoolProbeOutcome::TradingDay(DailyLimitStats {
                trade_date: day,
                limit_up_count: pool.total_count,
                max_board: pool.max_board,
            });
        }
        // 东财历史涨停池响应里的 `qdate` 恒为最新交易日，真正区分交易日与
        // 休市日的是 `tc > 0`（周末/节假日返回 tc=0、pool=[]）。
        return LimitPoolProbeOutcome::NonTradingDay;
    }

    // 东财在部分休市日会返回 `{"rc": 0, "data": null}`，不应视为请求失败。
    let rc = body.get("rc").and_then(|v| v.as_i64());
    if rc == Some(0) && body.get("data").is_some_and(|v| v.is_null()) {
        return LimitPoolProbeOutcome::NonTradingDay;
    }

    LimitPoolProbeOutcome::Failed(format!("响应结构异常 (rc={:?})", rc))
}

async fn probe_historical_zt_day(day: NaiveDate) -> LimitPoolProbeOutcome {
    let d_str = day.format("%Y%m%d").to_string();
    let url = format!(
        "{}/getTopicZTPool?ut={}&dpt=wz.ztzt&Pageindex=0&pagesize=1&sort=lbc:desc&date={}",
        EASTMONEY_PUSH2EX, BREADTH_UT, d_str
    );
    let outcome = match fetch_eastmoney_json_with_reason(&url).await {
        Ok(body) => classify_zt_pool_probe_response(&body, day),
        Err(reason) => LimitPoolProbeOutcome::Failed(reason),
    };
    if let LimitPoolProbeOutcome::Failed(ref reason) = outcome {
        crate::logging::warn_throttled("market.regime.prev5_zt_pool", || {
            format!("[market] 历史涨停池({})获取失败: {}", d_str, reason)
        });
    }
    outcome
}

/// 分批低并发探测前 5 个交易日的涨停梯队：
/// - 每批最多 `max_concurrency` 并发，按时间倒序（最新日优先）补拉；
/// - 跳过已命中的交易日与已确认休市日；
/// - 整批全部报错或累计报错达上限时立刻熔断，避免限流/断网时打满 16 天并拖慢返回。
async fn probe_prev5_with<F, Fut>(
    candidate_weekdays: &[NaiveDate],
    existing_found: &BTreeMap<NaiveDate, DailyLimitStats>,
    existing_holidays: &BTreeSet<NaiveDate>,
    max_concurrency: usize,
    probe: F,
) -> Prev5ProbeResult
where
    F: Fn(NaiveDate) -> Fut,
    Fut: std::future::Future<Output = LimitPoolProbeOutcome> + Send + 'static,
{
    let concurrency = max_concurrency.max(1);
    let mut found = existing_found.clone();
    let mut holidays = existing_holidays.clone();
    let mut attempted: BTreeSet<NaiveDate> = BTreeSet::new();
    let mut total_errors = 0usize;

    loop {
        let cutoff = if found.len() >= 5 {
            found.keys().rev().nth(4).copied()
        } else {
            None
        };

        let limit = if cutoff.is_some() {
            concurrency
        } else {
            (5 - found.len()).min(concurrency)
        };

        let batch: Vec<NaiveDate> = candidate_weekdays
            .iter()
            .copied()
            .filter(|day| {
                if let Some(oldest_top5) = cutoff {
                    if *day <= oldest_top5 {
                        return false;
                    }
                }
                !found.contains_key(day) && !holidays.contains(day) && !attempted.contains(day)
            })
            .take(limit)
            .collect();

        if batch.is_empty() {
            break;
        }

        let wave_size = batch.len();
        let mut set = tokio::task::JoinSet::new();
        for day in batch {
            attempted.insert(day);
            let fut = probe(day);
            set.spawn(async move { (day, fut.await) });
        }

        let mut wave_errors = 0usize;
        while let Some(res) = set.join_next().await {
            match res {
                Ok((day, LimitPoolProbeOutcome::TradingDay(stat))) => {
                    found.insert(day, stat);
                }
                Ok((day, LimitPoolProbeOutcome::NonTradingDay)) => {
                    holidays.insert(day);
                }
                Ok((_, LimitPoolProbeOutcome::Failed(_))) | Err(_) => {
                    wave_errors += 1;
                    total_errors += 1;
                }
            }
        }

        if wave_errors == wave_size || total_errors >= PREV5_LIMIT_MAX_ATTEMPT_ERRORS {
            break;
        }
    }

    let mut prev5: Vec<DailyLimitStats> = found.values().cloned().collect();
    if prev5.len() > 5 {
        let start = prev5.len() - 5;
        prev5 = prev5[start..].to_vec();
    }

    let prev5_has_newer_gap = if prev5.len() < 5 {
        true
    } else {
        let oldest_kept = prev5[0].trade_date;
        candidate_weekdays
            .iter()
            .any(|&d| d > oldest_kept && !found.contains_key(&d) && !holidays.contains(&d))
    };

    let yesterday_confirmed = prev5.last().is_some_and(|y| {
        !candidate_weekdays
            .iter()
            .any(|&d| d > y.trade_date && !holidays.contains(&d))
    });

    Prev5ProbeResult {
        prev5_limits: prev5,
        confirmed_holidays: holidays,
        prev5_has_newer_gap,
        yesterday_confirmed,
    }
}

fn build_updated_baseline_cache(
    trade_date: NaiveDate,
    prev_cache: Option<&RegimeBaselineCache>,
    csi300_history: Vec<(NaiveDate, f64)>,
    cn2000_history: Vec<(NaiveDate, f64)>,
    limits: Prev5LimitFetchResult,
    now: Instant,
) -> RegimeBaselineCache {
    let prev = prev_cache.filter(|c| c.baseline.for_trade_date == trade_date);
    let baseline = Arc::new(RegimeDailyBaseline {
        for_trade_date: trade_date,
        prev5_limits: limits.prev5_limits,
        prev_day_limit_stocks: limits.prev_day_limit_stocks,
        csi300_history,
        cn2000_history,
    });

    let mut next = RegimeBaselineCache {
        baseline,
        confirmed_holidays: limits.confirmed_holidays,
        prev5_has_newer_gap: limits.prev5_has_newer_gap,
        prev_day_stocks_date: limits.prev_day_stocks_date,
        last_attempt: now,
        stalled_attempts: 0,
    };

    if next.is_locked_for_day() {
        return next;
    }

    next.stalled_attempts = match prev {
        None => 1,
        Some(old) => {
            let made_progress = (!old.baseline.has_csi300() && next.baseline.has_csi300())
                || (!old.baseline.has_cn2000() && next.baseline.has_cn2000())
                || next.baseline.prev5_limits != old.baseline.prev5_limits
                || next.confirmed_holidays.len() > old.confirmed_holidays.len()
                || (old.prev5_has_newer_gap && !next.prev5_has_newer_gap)
                || (!old.baseline.has_prev_day_stocks() && next.baseline.has_prev_day_stocks())
                || (next.prev_day_stocks_date > old.prev_day_stocks_date
                    && next.baseline.has_prev_day_stocks());
            if made_progress {
                1
            } else {
                old.stalled_attempts.saturating_add(1)
            }
        }
    };
    next
}

/// 解析东财 `qdate` 字段（兼容整数 `20261218` 与字符串 `"20261218"`）。
fn parse_yyyymmdd_value(v: Option<&serde_json::Value>) -> Option<NaiveDate> {
    let s = match v? {
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => s.trim().to_string(),
        _ => return None,
    };
    NaiveDate::parse_from_str(&s, "%Y%m%d").ok()
}

/// 将东财涨停池 `(c, m)` 转为腾讯行情代码。
/// 注意北交所代码（`92xxxx` / `43xxxx` / `83xxxx` / `87xxxx` / `88xxxx`）在东财池里 `m=0`，
/// 必须优先按号段识别为 `bj`，否则会误拼成 `sz920xxx` 拿不到报价。
fn eastmoney_to_tencent_code(code: &str, market: i64) -> String {
    let c = code.trim();
    if c.starts_with("92")
        || c.starts_with("43")
        || c.starts_with("83")
        || c.starts_with("87")
        || c.starts_with("88")
    {
        format!("bj{}", c)
    } else if market == 1 {
        format!("sh{}", c)
    } else {
        format!("sz{}", c)
    }
}

/// 解析东财 `getTopicZTPool` 涨停池响应。
/// `requested_date` 始终作为该池的归属交易日：东财历史查询也会把 `data.qdate` 填成
/// 最新交易日，不能用 `qdate` 覆盖查询日期。
fn parse_zt_pool(body: &serde_json::Value, requested_date: NaiveDate) -> Option<LimitUpPool> {
    let data = body.get("data")?.as_object()?;
    let total_count = parse_count(data.get("tc")) as usize;

    let mut max_board = 0u32;
    let mut stocks = Vec::new();
    if let Some(pool) = data.get("pool").and_then(|v| v.as_array()) {
        for item in pool {
            let lbc = parse_count(item.get("lbc"));
            if lbc > max_board {
                max_board = lbc;
            }
            if let Some(code) = item.get("c").and_then(|v| v.as_str()) {
                let market = item.get("m").and_then(|v| v.as_i64()).unwrap_or(0);
                stocks.push(PoolStock {
                    code: code.to_string(),
                    tencent_code: eastmoney_to_tencent_code(code, market),
                });
            }
        }
    }

    Some(LimitUpPool {
        trade_date: requested_date,
        total_count,
        max_board,
        stocks,
    })
}

/// 解析东财 `getTopicDTPool` / `getTopicZBPool` 的 `data.tc` 计数。
fn parse_pool_tc(body: &serde_json::Value) -> Option<u32> {
    let data = body.get("data")?.as_object()?;
    Some(parse_count(data.get("tc")))
}

/// 解析腾讯 `web.ifzq.gtimg.cn` 指数日 K 响应为 `(NaiveDate, close)` 序列。
fn parse_tencent_index_kline(body: &serde_json::Value, code: &str) -> Vec<(NaiveDate, f64)> {
    let Some(node) = body.pointer(&format!("/data/{}", code)) else {
        return Vec::new();
    };
    let Some(bars) = node
        .get("qfqday")
        .or_else(|| node.get("day"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    bars.iter()
        .filter_map(|bar| {
            let arr = bar.as_array()?;
            if arr.len() < 3 {
                return None;
            }
            let date = NaiveDate::parse_from_str(arr[0].as_str()?, "%Y-%m-%d").ok()?;
            let close: f64 = arr[2].as_str()?.parse().ok()?;
            (close.is_finite() && close > 0.0).then_some((date, close))
        })
        .collect()
}

fn compute_index_score_with_live(
    history: &[(NaiveDate, f64)],
    trade_date: NaiveDate,
    live_close: Option<f64>,
) -> Option<f64> {
    if history.is_empty() {
        return None;
    }
    let filtered: Vec<(NaiveDate, f64)> = if live_close.is_some() {
        history
            .iter()
            .copied()
            .filter(|(d, _)| *d < trade_date)
            .collect()
    } else {
        history
            .iter()
            .copied()
            .filter(|(d, _)| *d <= trade_date)
            .collect()
    };
    latest_index_score(&filtered, trade_date, live_close)
}

/// 解析腾讯极简 `s_` 行情：`v_s_sz000586="51~汇源通信~000586~12.39~1.13~10.04~...";`
fn parse_tencent_compact_quotes(body: &str) -> HashMap<String, CompactQuote> {
    let mut map = HashMap::new();
    for line in body.lines() {
        let Some(eq) = line.find('=') else { continue };
        let Some(code) = line[..eq].trim().strip_prefix("v_s_") else {
            continue;
        };
        let Some(q_start) = line[eq + 1..].find('"') else { continue };
        let content_start = eq + 1 + q_start + 1;
        let Some(q_end) = line[content_start..].find('"') else { continue };
        let fields: Vec<&str> = line[content_start..content_start + q_end].split('~').collect();
        if fields.len() < 6 {
            continue;
        }
        let Ok(price) = fields[3].parse::<f64>() else { continue };
        let Ok(change_pct) = fields[5].parse::<f64>() else { continue };
        if price.is_finite() && change_pct.is_finite() {
            map.insert(code.to_string(), CompactQuote { price, change_pct });
        }
    }
    map
}

/// 解析东财涨跌分布响应，输出交易日 + 全部分桶统计。
fn parse_breadth_snapshot(body: &serde_json::Value) -> Option<MarketBreadthSnapshot> {
    let data = body.get("data")?.as_object()?;
    let fenbu = data.get("fenbu")?.as_array()?;
    if fenbu.is_empty() {
        return None;
    }
    let trade_date = parse_yyyymmdd_value(data.get("qdate"));
    let mut buckets = Vec::with_capacity(fenbu.len());
    for item in fenbu {
        let Some(obj) = item.as_object() else { continue };
        for (k, v) in obj {
            if let Ok(bucket_key) = k.parse::<i32>() {
                buckets.push((bucket_key, parse_count(Some(v))));
            }
        }
    }
    let stats = summarize_fenbu_buckets(&buckets)?;
    Some(MarketBreadthSnapshot { trade_date, stats })
}

/// 解析东财涨跌分布响应,自算涨/跌/平家数。
/// 响应形如 `{"data":{"fenbu":[{"-1":1173},{"0":143},{"1":1364},...]}}`,
/// 每个元素的 key 是涨跌幅区间(负=跌, 0=平, 正=涨),value 是该区间家数。
#[cfg(test)]
fn parse_breadth(body: &serde_json::Value) -> Option<(u32, u32, u32)> {
    parse_breadth_snapshot(body).map(|s| (s.stats.up, s.stats.down, s.stats.flat))
}

/// 解析东财 `clist` 板块列表响应。
/// 字段:f12=代码 f14=名称 f3=涨跌幅% f128=领涨股 f136=领涨股涨跌幅%
///       f207=领跌股 f222=领跌股涨跌幅%
///
/// 为什么两个都要:跌幅榜里 f128 返回的仍是该板块**涨得最好**的成分股
/// (实测 2026-09-15 种子板块 -6.93%,f128=ST荃银 -1.59%),直接把它标成
/// 「领跌」会张冠李戴;真正的领跌股在 f207(同板块 f207=国投丰乐 -9.99%)。
fn parse_clist(body: &serde_json::Value) -> Vec<SectorItem> {
    let Some(diff) = body.pointer("/data/diff").and_then(|d| d.as_array()) else {
        return Vec::new();
    };
    diff.iter()
        .filter_map(|item| {
            Some(SectorItem {
                code: item.get("f12")?.as_str()?.to_string(),
                name: item.get("f14")?.as_str()?.to_string(),
                change_pct: item.get("f3")?.as_f64().unwrap_or(0.0),
                leader_name: item.get("f128").and_then(|v| v.as_str()).map(|s| s.to_string()),
                leader_pct: item.get("f136").and_then(|v| v.as_f64()),
                laggard_name: item.get("f207").and_then(|v| v.as_str()).map(|s| s.to_string()),
                laggard_pct: item.get("f222").and_then(|v| v.as_f64()),
            })
        })
        .collect()
}

/// 板块名称末尾的申万层级罗马数字 —— 返回 (层级, 去掉后缀的本名)。
/// 无后缀记 0(申万一级,或该板块只出现过一层)。
fn split_board_level(name: &str) -> (u8, &str) {
    for (suffix, level) in [("Ⅳ", 4u8), ("Ⅲ", 3), ("Ⅱ", 2), ("Ⅰ", 1)] {
        if let Some(base) = name.strip_suffix(suffix) {
            return (level, base);
        }
    }
    (0, name)
}

/// 合并同名板块 —— 东财的「行业」榜(`m:90+t:2`)把申万一级/二级/三级行业混在同一张榜里,
/// 同一个板块在两级里各占一行,靠末尾的 Ⅱ/Ⅲ 区分:实测「白酒Ⅱ」与「白酒Ⅲ」的成分股
/// 完全一致(up/down/flat 与涨跌幅逐项相同),排名靠前时就是同一行内容重复两遍。
/// 这里按去掉后缀的本名合并,名称也还原成「白酒」—— 榜单是给人看排行,不是给人看分类层级。
///
/// 保留哪一只:层级更高(数字更小)的那只。二级是三级的上位集合,两者成分股偶尔并不相同
/// (`其他电源设备Ⅱ` 36 只 / `其他电源设备Ⅲ` 30 只),取上位的那只才不会漏掉成分股。
///
/// 合并后重排:替换代表项会让涨跌幅微调,不重排榜单就看起来失序。
fn merge_duplicate_boards(items: Vec<SectorItem>, direction: &str) -> Vec<SectorItem> {
    let mut kept: Vec<(SectorItem, u8)> = Vec::with_capacity(items.len());
    let mut index: HashMap<String, usize> = HashMap::new();

    for mut item in items {
        let (level, base) = split_board_level(&item.name);
        let base = base.to_string();
        item.name = base.clone();
        match index.get(&base) {
            Some(&pos) => {
                if level < kept[pos].1 {
                    kept[pos] = (item, level);
                }
            }
            None => {
                index.insert(base, kept.len());
                kept.push((item, level));
            }
        }
    }

    let mut merged: Vec<SectorItem> = kept.into_iter().map(|(item, _)| item).collect();
    sort_by_change(&mut merged, direction);
    merged
}

/// 按涨跌幅重排。`direction` 为 `"down"` 时升序(跌得最深在前),其余降序 ——
/// 与 `fetch_sector_ranking_paged` 里 `po` 的取值方向一致。
fn sort_by_change(items: &mut [SectorItem], direction: &str) {
    let descending = direction != "down";
    items.sort_by(|a, b| {
        let ord = a
            .change_pct
            .partial_cmp(&b.change_pct)
            .unwrap_or(std::cmp::Ordering::Equal);
        if descending { ord.reverse() } else { ord }
    });
}

/// 解析东财的计数/家数字段 —— 兼容整数(`1313`)与浮点(`1313.0`)两种返回。
fn parse_count(v: Option<&serde_json::Value>) -> u32 {
    match v {
        Some(v) => v
            .as_u64()
            .map(|n| n as u32)
            .or_else(|| v.as_f64().map(|f| f as u32))
            .unwrap_or(0),
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_top_n_bounds_the_configurable_sector_count() {
        assert_eq!(clamp_top_n(0), SECTOR_TOP_N_MIN, "0 条无意义，夹到下限");
        assert_eq!(clamp_top_n(5), 5);
        assert_eq!(clamp_top_n(50), 50);
        assert_eq!(clamp_top_n(999), SECTOR_TOP_N_MAX, "超限夹到上限");
    }

    /// 预拉量必须**严格大于**所需条数，否则概念榜过滤掉非主题板块后会缺列。
    /// 同时封顶 200：设置页允许填到 50，无上限的话 pz 会随配置线性放大，
    /// 东财那个接口的响应体也跟着涨。
    #[test]
    fn concept_prefetch_size_leaves_headroom_and_is_capped() {
        for n in SECTOR_TOP_N_MIN..=SECTOR_TOP_N_MAX {
            assert!(
                concept_prefetch_size(n) > n,
                "预拉 {} 条不足以在过滤后凑出 {} 条",
                concept_prefetch_size(n),
                n
            );
        }
        assert_eq!(concept_prefetch_size(1), 50, "小值走 50 下限");
        assert_eq!(concept_prefetch_size(5), 50);
        assert_eq!(concept_prefetch_size(10), 100);
        assert_eq!(concept_prefetch_size(50), 200, "大值封顶 200");
        assert_eq!(concept_prefetch_size(999), 200, "越界先夹到 50 再算");
    }

    #[test]
    fn parses_sina_turnover_two_lines() {
        let body = r#"var hq_str_sh000001="上证指数,1,2,3,4,5,0,0,489553021,857223487993,0";
var hq_str_sz399106="深证综指,1,2,3,4,5,0,0,57760736028,951499754726.529,0";"#;
        let t = parse_sina_turnover(body);
        assert!((t - 1808723242719.529).abs() < 0.001, "got {}", t);
    }

    #[test]
    fn parses_breadth_distribution() {
        let body = serde_json::json!({
            "data": { "fenbu": [
                {"-1": 1173}, {"-2": 690}, {"0": 143}, {"1": 1364}, {"2": 736}
            ]}
        });
        // 涨=1364+736=2100, 跌=1173+690=1863, 平=143
        assert_eq!(parse_breadth(&body), Some((2100, 1863, 143)));
    }

    #[test]
    fn breadth_empty_returns_none() {
        let body = serde_json::json!({ "data": { "fenbu": [] } });
        assert_eq!(parse_breadth(&body), None);
    }

    #[test]
    fn parses_clist_board() {
        let body = serde_json::json!({
            "data": { "diff": [
                {"f12": "BK1556", "f14": "教育运营及其他", "f3": 6.59, "f128": "ST豆神",
                 "f136": 12.92, "f207": "博瑞传播", "f222": 0.41}
            ]}
        });
        let items = parse_clist(&body);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "教育运营及其他");
        assert_eq!(items[0].change_pct, 6.59);
        assert_eq!(items[0].leader_name.as_deref(), Some("ST豆神"));
        assert_eq!(items[0].leader_pct, Some(12.92));
        assert_eq!(items[0].laggard_name.as_deref(), Some("博瑞传播"));
        assert_eq!(items[0].laggard_pct, Some(0.41));
    }

    /// 跌幅榜里 f128 仍是板块内**涨得最好**的股票,不能当领跌股用
    /// (实测 2026-09-15 种子板块 -6.93%:f128=ST荃银 -1.59%,f207=国投丰乐 -9.99%)。
    #[test]
    fn parses_clist_laggard_is_not_the_leader() {
        let body = serde_json::json!({
            "data": { "diff": [
                {"f12": "BK0433", "f14": "种子", "f3": -6.93, "f128": "ST荃银",
                 "f136": -1.59, "f207": "国投丰乐", "f222": -9.99}
            ]}
        });
        let items = parse_clist(&body);
        assert_eq!(items[0].leader_name.as_deref(), Some("ST荃银"));
        assert_eq!(items[0].laggard_name.as_deref(), Some("国投丰乐"));
        assert_ne!(items[0].leader_name, items[0].laggard_name);
    }

    #[test]
    fn concept_blacklist_flags_non_concept_boards() {
        // 风格因子、指数成分、资金持仓、业绩预披露 → 剔除
        assert!(is_non_concept_board("BK1675", "历史新高")); // 风格
        assert!(is_non_concept_board("BK1639", "周期股")); // 风格
        assert!(is_non_concept_board("BK0500", "HS300_")); // 指数
        assert!(is_non_concept_board("BK0999", "茅指数")); // 指数
        assert!(is_non_concept_board("BK0536", "基金重仓")); // 资金
        assert!(is_non_concept_board("BK0707", "沪股通")); // 资金
        assert!(is_non_concept_board("BK1749", "2026中报预增")); // 业绩
        // 股份类别 / 交易机制 → 与 AB股、B股 同类,同样剔除
        assert!(is_non_concept_board("BK0498", "AB股"));
        assert!(is_non_concept_board("BK0868", "GDR"));
        assert!(is_non_concept_board("BK1107", "科创板做市商"));
        assert!(is_non_concept_board("BK1108", "科创板做市股"));
        // 主题概念 → 保留
        assert!(!is_non_concept_board("BK0917", "半导体概念"));
        assert!(!is_non_concept_board("BK0800", "人工智能"));
        assert!(!is_non_concept_board("BK0900", "新能源车"));
        // 区域/参股主题是东财口径下的概念板块,不应误剔
        assert!(!is_non_concept_board("BK0813", "雄安新区"));
        assert!(!is_non_concept_board("BK0514", "参股券商"));
    }

    /// 代码表跟不住的那几类:东财每期新开一批板块、代码跟着变。
    /// 下面的代码都不在黑名单里(实测 2026-10),只能靠名字认。
    #[test]
    fn recurring_series_are_flagged_by_name_without_being_listed() {
        // 业绩预告:2026 三季报那四个当时一个都没在名单里
        assert!(is_non_concept_board("BK1755", "2026三季报预增"));
        assert!(is_non_concept_board("BK1756", "2026三季报预减"));
        assert!(is_non_concept_board("BK1757", "2026三季报扭亏"));
        assert!(is_non_concept_board("BK1754", "2026三季报首亏"));
        assert!(is_non_concept_board("BK9999", "2027年报预增"), "明年那批也认得出");
        // 持仓变化
        assert!(is_non_concept_board("BK1685", "保险重仓"));
        assert!(is_non_concept_board("BK1686", "保险新进"));
        assert!(is_non_concept_board("BK1689", "基金减仓"));
        assert!(is_non_concept_board("BK1690", "基金增仓"));
        assert!(is_non_concept_board("BK1694", "社保新进"));
        assert!(is_non_concept_board("BK1696", "私募新进"));
        assert!(is_non_concept_board("BK1697", "信托重仓"));
        assert!(is_non_concept_board("BK1688", "大基金持股"));
        // 风格
        assert!(is_non_concept_board("BK9998", "小盘风格"));
        // 昨日系列:名单里有 7 个变体,东财隔一阵还会补新的
        assert!(is_non_concept_board("BK9997", "昨日炸板"));
    }

    /// 按名字剔的口子不能开太大 —— 主题概念里没有以这些构词结尾的。
    #[test]
    fn name_rules_do_not_swallow_theme_boards() {
        for name in [
            "参股券商", "参股银行", "超级品牌", "稀缺资源", "中特估",
            "消费电子概念", "电池技术", "油气资源", "谷子经济", "首发经济",
            "北交所概念", "融资融券", "转债标的", "养老金", "券商金股",
        ] {
            assert!(!is_recurring_non_concept(name), "{} 被名字规则误剔", name);
        }
        // 四是四位年份开头的才认:3D 开头、少一位年份都不算业绩预告
        assert!(!is_recurring_non_concept("3D打印"));
        assert!(!is_recurring_non_concept("2026规划"));
    }

    fn board(code: &str, name: &str, pct: f64) -> SectorItem {
        SectorItem {
            code: code.to_string(),
            name: name.to_string(),
            change_pct: pct,
            leader_name: None,
            leader_pct: None,
            laggard_name: None,
            laggard_pct: None,
        }
    }

    /// 白酒Ⅱ / 白酒Ⅲ 是同一个板块在申万两级里的两次出现(成分股完全一致,
    /// 实测 2026-10),合并后只留一行,名称也不带后缀。
    #[test]
    fn merges_same_named_boards_across_levels() {
        let merged = merge_duplicate_boards(
            vec![
                board("BK1575", "白酒Ⅲ", 1.22),
                board("BK1277", "白酒Ⅱ", 1.22),
                board("BK1496", "洗护用品", 0.98),
            ],
            "up",
        );
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].name, "白酒");
        assert_eq!(merged[0].code, "BK1277", "保留层级更高的那只(Ⅱ)");
        assert_eq!(merged[1].name, "洗护用品");
    }

    /// 只有一层分类的板块没有孪生项,后缀照样去掉 —— 榜单上没有层级信息的位置。
    #[test]
    fn strips_level_suffix_without_a_twin() {
        let merged = merge_duplicate_boards(vec![board("BK1612", "农商行Ⅲ", -0.46)], "down");
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].name, "农商行");
    }

    /// 两个层级的成分股偶尔并不相同(其他电源设备Ⅱ 36 只 / Ⅲ 30 只),
    /// 取上位的那只,并按它的涨跌幅重排 —— 否则替换代表项后榜单会失序。
    #[test]
    fn keeps_the_upper_level_board_and_resorts() {
        let merged = merge_duplicate_boards(
            vec![
                board("BK0003", "风电设备", -2.09),
                board("BK0002", "其他电源设备Ⅲ", -3.44),
                board("BK0001", "其他电源设备Ⅱ", -3.23),
            ],
            "down",
        );
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].name, "其他电源设备", "跌幅榜里深的一只排前面");
        assert_eq!(merged[0].code, "BK0001");
        assert_eq!(merged[0].change_pct, -3.23, "用的是上位板块自己的涨跌幅");
        assert_eq!(merged[1].name, "风电设备");
    }

    /// 预拉量必须大于所需条数,否则合并同名板块后会缺列;同时封顶 100 控制响应体。
    #[test]
    fn industry_prefetch_size_leaves_headroom_and_is_capped() {
        for n in SECTOR_TOP_N_MIN..=SECTOR_TOP_N_MAX {
            assert!(
                industry_prefetch_size(n) > n,
                "预拉 {} 条不足以在合并后凑出 {} 条",
                industry_prefetch_size(n),
                n
            );
        }
        assert_eq!(industry_prefetch_size(1), 20, "小值走 20 下限");
        assert_eq!(industry_prefetch_size(10), 30);
        assert_eq!(industry_prefetch_size(50), 100, "大值封顶 100");
        assert_eq!(industry_prefetch_size(999), 100, "越界先夹到 50 再算");
    }

    fn day(date: &str, curve: AmountCurve) -> DayCurve {
        DayCurve {
            date: date.to_string(),
            curve,
        }
    }

    /// 腾讯分时一行是「时间 点位 累计成交量 累计成交额」,第四列才是成交额;
    /// 第三列是累计手数,用错会让「增量」变成一个荒谬的量级。
    #[test]
    fn parses_tencent_minute_amount_line() {
        let (t, a) = parse_amount_line("0930 3671.00 4371035 7416126878.20").unwrap();
        assert_eq!(t, 930);
        assert!((a - 7_416_126_878.20).abs() < 0.01);
        assert_eq!(parse_amount_line("坏行"), None);
        assert_eq!(parse_amount_line("0930 3671.00"), None);
    }

    #[test]
    fn parses_minute_and_day_payloads() {
        let minute = serde_json::json!({
            "data": { "sh000001": { "data": {
                "date": "20261027",
                "data": ["0930 3671.00 4371035 7416126878.20", "0931 3674.25 20772190 35232785418.20"]
            }}}
        });
        let parsed = parse_minute_query(&minute, "sh000001").unwrap();
        assert_eq!(parsed.date, "20261027");
        assert_eq!(parsed.curve.len(), 2);
        assert_eq!(parsed.curve[1].0, 931);

        let five = serde_json::json!({
            "data": { "sh000001": { "data": [
                { "date": "20261027", "data": ["0930 3671.00 4371035 7416126878.20"] },
                { "date": "20261026", "data": ["0930 3671.00 4371035 7416126878.20", "1500 3697.52 432794318 746528025716.40"] }
            ]}}
        });
        let days = parse_day_query(&five, "sh000001");
        assert_eq!(days.len(), 2);
        assert_eq!(days[0].date, "20261027", "接口按时间倒序给");
        assert_eq!(days[1].curve.len(), 2);

        // 码不对 / 结构不对都不该 panic,给空
        assert!(parse_day_query(&five, "sz399106").is_empty());
        assert!(parse_minute_query(&serde_json::json!({"data": {}}), "sh000001").is_none());
    }

    /// 午休与收盘后都要落在正确的那一行上 —— 这是「同时点」对比的全部依据。
    #[test]
    fn cumulative_at_uses_last_point_at_or_before_time() {
        let curve = vec![
            (930, 100.0),
            (935, 200.0),
            (1130, 900.0),
            (1300, 950.0),
            (1500, 1000.0),
        ];
        assert_eq!(cumulative_at(&curve, 930), Some(100.0));
        assert_eq!(cumulative_at(&curve, 940), Some(200.0), "取 <= t 的最后一条");
        assert_eq!(cumulative_at(&curve, 1200), Some(900.0), "午休停在 11:30");
        assert_eq!(cumulative_at(&curve, 1600), Some(1000.0), "收盘后是全天值");
        assert_eq!(cumulative_at(&curve, 925), None, "开盘前没有可比时点");
        assert_eq!(cumulative_at(&[], 1000), None);
    }

    /// 五日分时按时间倒序,「昨天」在今天**后面**一条;今天还没出现时最新那条就是昨天。
    #[test]
    fn picks_previous_trading_day() {
        let days = vec![
            day("20261027", vec![(930, 1.0)]),
            day("20261026", vec![(930, 2.0)]),
            day("20261023", vec![(930, 3.0)]),
        ];
        assert_eq!(
            pick_prev_day(&days, "20261027").map(|d| d.date.as_str()),
            Some("20261026")
        );
        assert_eq!(
            pick_prev_day(&days, "20261026").map(|d| d.date.as_str()),
            Some("20261023")
        );
        // 今天还没出现在五日分时里 → 最新那条就是「昨天」
        assert_eq!(
            pick_prev_day(&days, "20261028").map(|d| d.date.as_str()),
            Some("20261027")
        );
        assert!(pick_prev_day(&[], "20261027").is_none());
        assert!(pick_prev_day(&days[..1], "20261027").is_none(), "只有今天一条时没有基准");
    }

    #[test]
    fn count_parses_int_and_float() {
        assert_eq!(parse_count(Some(&serde_json::json!(1313))), 1313);
        assert_eq!(parse_count(Some(&serde_json::json!(1313.0))), 1313);
        assert_eq!(parse_count(Some(&serde_json::json!("x"))), 0);
        assert_eq!(parse_count(None), 0);
    }

    #[test]
    fn maps_eastmoney_market_codes_including_bj() {
        assert_eq!(eastmoney_to_tencent_code("600519", 1), "sh600519");
        assert_eq!(eastmoney_to_tencent_code("000586", 0), "sz000586");
        assert_eq!(eastmoney_to_tencent_code("300750", 0), "sz300750");
        assert_eq!(eastmoney_to_tencent_code("920001", 0), "bj920001");
        assert_eq!(eastmoney_to_tencent_code("831234", 0), "bj831234");
    }

    #[test]
    fn parses_zt_pool_and_tc_responses() {
        let requested = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        // 东财历史查询会返回最新交易日 qdate，但池子归属日应保持为请求日期
        let body = serde_json::json!({
            "data": {
                "qdate": 20261218,
                "tc": 48,
                "pool": [
                    { "c": "600376", "m": 1, "lbc": 4 },
                    { "c": "920118", "m": 0, "lbc": 2 }
                ]
            }
        });
        let pool = parse_zt_pool(&body, requested).unwrap();
        assert_eq!(pool.trade_date, requested);
        assert_eq!(pool.total_count, 48);
        assert_eq!(pool.max_board, 4);
        assert_eq!(pool.stocks.len(), 2);
        assert_eq!(pool.stocks[0].tencent_code, "sh600376");
        assert_eq!(pool.stocks[1].tencent_code, "bj920118");

        assert_eq!(parse_pool_tc(&body), Some(48));
        assert_eq!(parse_pool_tc(&serde_json::json!({ "data": null })), None);
    }

    #[test]
    fn parses_tencent_compact_quotes_and_index_kline() {
        let raw = r#"v_s_sh000300="1~沪深300~000300~3984.15~-8.39~-0.21~100~200~~518~ZS~";
v_s_sz000586="51~汇源通信~000586~12.39~1.13~10.04~435~531~~23~GP-A~";"#;
        let quotes = parse_tencent_compact_quotes(raw);
        assert_eq!(quotes.len(), 2);
        assert!((quotes["sh000300"].price - 3984.15).abs() < 1e-6);
        assert!((quotes["sz000586"].change_pct - 10.04).abs() < 1e-6);

        let kline = serde_json::json!({
            "data": {
                "sh000300": {
                    "day": [
                        ["2026-12-17", "4003.41", "3992.54", "4015.23", "3987.81", "100"],
                        ["2026-12-18", "4008.44", "3984.15", "4018.04", "3974.10", "200"]
                    ]
                }
            }
        });
        let series = parse_tencent_index_kline(&kline, "sh000300");
        assert_eq!(series.len(), 2);
        assert_eq!(series[1].0, NaiveDate::from_ymd_opt(2026, 12, 18).unwrap());
        assert!((series[1].1 - 3984.15).abs() < 1e-6);
    }

    #[test]
    fn previous_weekdays_skips_sat_and_sun() {
        // 2026-12-14 是周一，前一个工作日应跳到 2026-12-11（周五）
        let mon = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        let days = previous_weekdays(mon, 3);
        assert_eq!(
            days,
            vec![
                NaiveDate::from_ymd_opt(2026, 12, 11).unwrap(),
                NaiveDate::from_ymd_opt(2026, 12, 10).unwrap(),
                NaiveDate::from_ymd_opt(2026, 12, 9).unwrap(),
            ]
        );
    }

    fn sample_limit_stat(y: i32, m: u32, d: u32, count: usize) -> DailyLimitStats {
        DailyLimitStats {
            trade_date: NaiveDate::from_ymd_opt(y, m, d).unwrap(),
            limit_up_count: count,
            max_board: 4,
        }
    }

    fn sample_pool_stock() -> PoolStock {
        PoolStock {
            code: "600376".to_string(),
            tencent_code: "sh600376".to_string(),
        }
    }

    #[test]
    fn classify_zt_pool_probe_handles_trading_holiday_and_error() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 18).unwrap();
        let trading = serde_json::json!({
            "rc": 0,
            "data": { "tc": 52, "pool": [{ "c": "600376", "m": 1, "lbc": 5 }] }
        });
        assert_eq!(
            classify_zt_pool_probe_response(&trading, day),
            LimitPoolProbeOutcome::TradingDay(DailyLimitStats {
                trade_date: day,
                limit_up_count: 52,
                max_board: 5,
            })
        );

        let holiday_tc0 = serde_json::json!({
            "rc": 0,
            "data": { "tc": 0, "pool": [] }
        });
        assert_eq!(
            classify_zt_pool_probe_response(&holiday_tc0, day),
            LimitPoolProbeOutcome::NonTradingDay
        );

        let holiday_null = serde_json::json!({ "rc": 0, "data": null });
        assert_eq!(
            classify_zt_pool_probe_response(&holiday_null, day),
            LimitPoolProbeOutcome::NonTradingDay
        );

        let err_payload = serde_json::json!({ "rc": 100, "data": null });
        assert!(matches!(
            classify_zt_pool_probe_response(&err_payload, day),
            LimitPoolProbeOutcome::Failed(_)
        ));
    }

    /// 复现 Windows 半残缓存锁死 bug：双指数成功但前 5 日涨停池失败时，
    /// 不应锁死整日缓存，而是先走短退避（30s），退避过后允许补拉；
    /// 连续无进展则拉长退避，一旦补齐或有进展立刻重置。
    #[test]
    fn regime_baseline_partial_cache_is_not_locked_and_respects_backoff() {
        let trade_date = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        let t0 = Instant::now();
        let idx = vec![(NaiveDate::from_ymd_opt(2026, 12, 18).unwrap(), 3984.15)];

        let partial = build_updated_baseline_cache(
            trade_date,
            None,
            idx.clone(),
            idx.clone(),
            Prev5LimitFetchResult {
                prev5_limits: Vec::new(),
                prev_day_limit_stocks: Vec::new(),
                prev_day_stocks_date: None,
                confirmed_holidays: BTreeSet::new(),
                prev5_has_newer_gap: true,
            },
            t0,
        );
        assert!(!partial.is_locked_for_day());
        assert_eq!(partial.stalled_attempts, 1);
        assert!(
            partial.should_use_cached(trade_date, t0 + StdDuration::from_secs(10)),
            "30s 短退避内复用已有双指数，不重复打接口"
        );
        assert!(
            !partial.should_use_cached(trade_date, t0 + StdDuration::from_secs(30)),
            "30s 退避结束后允许下轮补拉缺失的涨停梯队"
        );

        // 第二次依然没补到数据 -> 渐进退避到 90s
        let t1 = t0 + StdDuration::from_secs(60);
        let still_partial = build_updated_baseline_cache(
            trade_date,
            Some(&partial),
            idx.clone(),
            idx.clone(),
            Prev5LimitFetchResult {
                prev5_limits: Vec::new(),
                prev_day_limit_stocks: Vec::new(),
                prev_day_stocks_date: None,
                confirmed_holidays: BTreeSet::new(),
                prev5_has_newer_gap: true,
            },
            t1,
        );
        assert_eq!(still_partial.stalled_attempts, 2);
        assert!(still_partial.should_use_cached(trade_date, t1 + StdDuration::from_secs(60)));
        assert!(!still_partial.should_use_cached(trade_date, t1 + StdDuration::from_secs(90)));

        // 第三次补回了 5 日梯队但昨日股票池仍失败 -> 有进展，退避重置回 30s，且仍不锁死
        let t2 = t1 + StdDuration::from_secs(95);
        let prev5 = vec![
            sample_limit_stat(2026, 12, 14, 50),
            sample_limit_stat(2026, 12, 15, 55),
            sample_limit_stat(2026, 12, 16, 60),
            sample_limit_stat(2026, 12, 17, 65),
            sample_limit_stat(2026, 12, 18, 70),
        ];
        let partial_progress = build_updated_baseline_cache(
            trade_date,
            Some(&still_partial),
            idx.clone(),
            idx.clone(),
            Prev5LimitFetchResult {
                prev5_limits: prev5.clone(),
                prev_day_limit_stocks: Vec::new(),
                prev_day_stocks_date: None,
                confirmed_holidays: BTreeSet::new(),
                prev5_has_newer_gap: false,
            },
            t2,
        );
        assert!(partial_progress.is_prev5_locked());
        assert!(!partial_progress.is_prev_day_stocks_locked());
        assert!(!partial_progress.is_locked_for_day());
        assert_eq!(partial_progress.stalled_attempts, 1);

        // 第四次昨日股票池也补齐 -> 四个关键字段齐全，整日锁死
        let t3 = t2 + StdDuration::from_secs(60);
        let complete = build_updated_baseline_cache(
            trade_date,
            Some(&partial_progress),
            idx.clone(),
            idx,
            Prev5LimitFetchResult {
                prev5_limits: prev5,
                prev_day_limit_stocks: vec![sample_pool_stock()],
                prev_day_stocks_date: Some(NaiveDate::from_ymd_opt(2026, 12, 18).unwrap()),
                confirmed_holidays: BTreeSet::new(),
                prev5_has_newer_gap: false,
            },
            t3,
        );
        assert!(complete.is_locked_for_day());
        assert!(complete.should_use_cached(trade_date, t3 + StdDuration::from_secs(8 * 3600)));

        // 跨交易日立刻失效
        let next_day = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
        assert!(!complete.should_use_cached(next_day, t3));
    }

    #[tokio::test]
    async fn probe_prev5_limits_concurrency_and_stops_once_five_days_found() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let trade_date = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        let candidates = previous_weekdays(trade_date, 16);
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let calls = Arc::new(AtomicUsize::new(0));

        let res = probe_prev5_with(
            &candidates,
            &BTreeMap::new(),
            &BTreeSet::new(),
            PREV5_LIMIT_PROBE_CONCURRENCY,
            {
                let active = active.clone();
                let peak = peak.clone();
                let calls = calls.clone();
                move |day| {
                    let active = active.clone();
                    let peak = peak.clone();
                    let calls = calls.clone();
                    async move {
                        calls.fetch_add(1, Ordering::SeqCst);
                        let cur = active.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(cur, Ordering::SeqCst);
                        tokio::time::sleep(StdDuration::from_millis(10)).await;
                        active.fetch_sub(1, Ordering::SeqCst);
                        LimitPoolProbeOutcome::TradingDay(DailyLimitStats {
                            trade_date: day,
                            limit_up_count: 60,
                            max_board: 4,
                        })
                    }
                }
            },
        )
        .await;

        assert_eq!(res.prev5_limits.len(), 5);
        assert!(!res.prev5_has_newer_gap);
        assert!(res.yesterday_confirmed);
        assert_eq!(calls.load(Ordering::SeqCst), 5, "常规周仅探 5 次即停止");
        assert!(
            peak.load(Ordering::SeqCst) <= PREV5_LIMIT_PROBE_CONCURRENCY,
            "并发峰值 {} 不应超过 {}",
            peak.load(Ordering::SeqCst),
            PREV5_LIMIT_PROBE_CONCURRENCY
        );
    }

    #[tokio::test]
    async fn probe_prev5_skips_holidays_and_backfills_newer_errored_day() {
        let trade_date = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        let candidates = previous_weekdays(trade_date, 16);
        let d1 = candidates[0]; // 2026-12-18 (昨日)
        let d2 = candidates[1]; // 2026-12-17 (休市日)

        // 第一轮：d1 限流报错，d2 休市，d3..d7 正常返回 5 天
        let first = probe_prev5_with(
            &candidates,
            &BTreeMap::new(),
            &BTreeSet::new(),
            PREV5_LIMIT_PROBE_CONCURRENCY,
            move |day| async move {
                if day == d1 {
                    LimitPoolProbeOutcome::Failed("HTTP 429".to_string())
                } else if day == d2 {
                    LimitPoolProbeOutcome::NonTradingDay
                } else {
                    LimitPoolProbeOutcome::TradingDay(DailyLimitStats {
                        trade_date: day,
                        limit_up_count: 50,
                        max_board: 3,
                    })
                }
            },
        )
        .await;

        assert_eq!(first.prev5_limits.len(), 5);
        assert!(first.confirmed_holidays.contains(&d2));
        assert!(
            first.prev5_has_newer_gap,
            "昨日 d1 报错时即使后面凑齐 5 天也不应锁死"
        );
        assert!(
            !first.yesterday_confirmed,
            "d1 状态未明时不应误把 d3 当作昨日涨停池"
        );

        // 第二轮补拉：仅需补查 d1 这 1 天，不应重查已命中的交易日与已确认的休市日 d2
        let existing_found: BTreeMap<NaiveDate, DailyLimitStats> = first
            .prev5_limits
            .into_iter()
            .map(|s| (s.trade_date, s))
            .collect();
        let probed_dates = Arc::new(Mutex::new(Vec::new()));
        let second = probe_prev5_with(
            &candidates,
            &existing_found,
            &first.confirmed_holidays,
            PREV5_LIMIT_PROBE_CONCURRENCY,
            {
                let probed_dates = probed_dates.clone();
                move |day| {
                    let probed_dates = probed_dates.clone();
                    async move {
                        probed_dates.lock().unwrap().push(day);
                        LimitPoolProbeOutcome::TradingDay(DailyLimitStats {
                            trade_date: day,
                            limit_up_count: 88,
                            max_board: 5,
                        })
                    }
                }
            },
        )
        .await;

        assert_eq!(*probed_dates.lock().unwrap(), vec![d1]);
        assert_eq!(second.prev5_limits.len(), 5);
        assert_eq!(second.prev5_limits.last().unwrap().trade_date, d1);
        assert!(!second.prev5_has_newer_gap);
        assert!(second.yesterday_confirmed);
    }

    #[tokio::test]
    async fn probe_prev5_aborts_early_when_full_wave_fails() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let trade_date = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        let candidates = previous_weekdays(trade_date, 16);
        let calls = Arc::new(AtomicUsize::new(0));

        let res = probe_prev5_with(
            &candidates,
            &BTreeMap::new(),
            &BTreeSet::new(),
            PREV5_LIMIT_PROBE_CONCURRENCY,
            {
                let calls = calls.clone();
                move |_day| {
                    let calls = calls.clone();
                    async move {
                        calls.fetch_add(1, Ordering::SeqCst);
                        LimitPoolProbeOutcome::Failed("timed out".to_string())
                    }
                }
            },
        )
        .await;

        assert!(res.prev5_limits.is_empty());
        assert!(res.prev5_has_newer_gap);
        assert!(!res.yesterday_confirmed);
        assert_eq!(
            calls.load(Ordering::SeqCst),
            PREV5_LIMIT_PROBE_CONCURRENCY,
            "首波全部失败时立即熔断，不继续打满 16 个日期"
        );
    }

    #[tokio::test]
    #[ignore = "hits live eastmoney/tencent endpoints"]
    async fn live_regime_fetch_smoke() {
        let client = MarketOverviewClient::new();
        let breadth = client.fetch_market_breadth_snapshot().await.unwrap();
        let cmp = client.fetch_turnover_comparison().await;
        let bundle = client
            .fetch_regime_bundle(Some(&breadth))
            .await
            .expect("live regime bundle should be available");
        let inputs = assemble_regime_inputs(
            bundle,
            cmp.and_then(|c| c.ratio),
            BTreeMap::new(),
        );
        let assessed = crate::market_regime::assess_daily_market_regime(&inputs);
        let domain = crate::market_regime::to_domain_regime(&assessed, "14:00".to_string(), true);
        println!(
            "LIVE REGIME: date={} total={} ({}) phase={:?} ma5={:?} trailing={} csi300={:?} cn2000={:?} seal={:?} promo={:?} prem={:?} vol_ratio={:?} vol_score={} relay_score={}",
            domain.trade_date,
            domain.total_score,
            domain.state_label,
            domain.sentiment_label,
            domain.limit_up_ma5,
            domain.trailing_limits.len(),
            domain.facts.csi300_index_score,
            domain.facts.cn2000_index_score,
            domain.facts.seal_rate,
            domain.facts.promo_rate,
            domain.facts.prev_limit_up_premium,
            domain.volume_ratio,
            domain.volume_score,
            domain.relay_score,
        );
        assert!(domain.facts.total_count > 3000);
        assert_eq!(domain.trailing_limits.len(), 6);
        assert!(domain.sentiment_phase.is_some());
        assert!(domain.facts.csi300_index_score.is_some());
        assert!(domain.facts.cn2000_index_score.is_some());
        assert!(domain.facts.seal_rate.is_some());
        assert!(domain.facts.promo_rate.is_some());
        assert!(domain.facts.prev_limit_up_premium.is_some());
    }
}
