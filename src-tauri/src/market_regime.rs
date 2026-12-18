//! 市场环境分（0–100）与短线情绪四阶段（纯计算，无 IO）。
//!
//! 核心算法对齐 `stock-select`（`src/environment/{mod,market_regime,sentiment_cycle}.rs`）：
//! 1. **双指数中周期趋势**（沪深300 `000300.SH` + 国证2000 `399303.SZ`：MA25/MA60 + MACD + 60日箱体，单指数约 `[-9.0, +9.5]`）；
//! 2. **四维市场环境分**（盈利 35% + 投机 25% + 韧性 20% + 趋势 20%，缺失项默认 50 中性分）；
//! 3. **四阶段情绪周期**（`launch` 启动 / `diffuse` 扩散 / `climax` 高潮 / `ebb` 退潮，含 `prev_cold` 冰点守卫与弱档否决 `< 45`）；
//! 4. **六维雷达附加两个参考维**（不参与 `total_score` 加权）：
//!    - `volume_score`：当日/昨日同时点成交额量比（`linear_score(ratio, 0.70, 1.35)`）
//!    - `relay_score`：接力质量（晋级率 `10%→40%` 与昨涨停溢价 `-2%→+5%` 等权线性映射）。

use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;

use crate::domain::{DailyLimitPoint, MarketRegime, MarketRegimeFacts};

pub const MIN_PROMO_POOL: usize = 10;
pub const WEAK_VETO_SCORE_THRESHOLD: f64 = 45.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SentimentPhase {
    Launch,
    Diffuse,
    Climax,
    Ebb,
}

impl SentimentPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Launch => "launch",
            Self::Diffuse => "diffuse",
            Self::Climax => "climax",
            Self::Ebb => "ebb",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Launch => "启动",
            Self::Diffuse => "扩散",
            Self::Climax => "高潮",
            Self::Ebb => "退潮",
        }
    }
}

pub fn state_5_label(state: &str) -> &'static str {
    match state {
        "strong" => "偏强",
        "lean_strong" => "偏暖",
        "range" => "震荡",
        "lean_weak" => "偏谨慎",
        _ => "偏弱",
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarketBreadth {
    pub total_count: usize,
    pub up_count: usize,
    pub down_count: usize,
    pub up_ratio: f64,
    pub limit_down_count: usize,
    pub median_pct_chg: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DailyLimitStats {
    pub trade_date: NaiveDate,
    pub limit_up_count: usize,
    pub max_board: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarketSentimentCycle {
    pub trade_date: NaiveDate,
    pub limit_up_count: usize,
    pub max_board: u32,
    pub limit_up_ma5: f64,
    pub above_ma5: bool,
    pub board_chg: i32,
    pub phase: SentimentPhase,
    pub breadth_note: String,
    pub prev_cold: bool,
}

impl MarketSentimentCycle {
    pub fn can_trade(&self) -> bool {
        self.phase != SentimentPhase::Ebb
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct DailyMarketFacts {
    pub trade_date: NaiveDate,
    pub total_count: usize,
    pub up_count: usize,
    pub down_count: usize,
    pub up_ratio: Option<f64>,
    pub avg_pct_chg: Option<f64>,
    pub median_pct_chg: Option<f64>,
    pub strong_up_pct: Option<f64>,
    pub strong_down_pct: Option<f64>,
    pub above_ma20_pct: Option<f64>,
    pub limit_up_count: usize,
    pub limit_down_count: usize,
    pub broken_limit_count: usize,
    pub seal_rate: Option<f64>,
    pub max_board: u32,
    pub promo_rate: Option<f64>,
    pub prev_limit_up_count: Option<usize>,
    pub promoted_count: Option<usize>,
    pub prev_limit_up_premium: Option<f64>,
    pub csi300_index_score: Option<f64>,
    pub cn2000_index_score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarketEnvScore {
    pub total_score: f64,
    pub profit_score: f64,
    pub speculation_score: f64,
    pub resilience_score: f64,
    pub trend_score: f64,
    pub state_5: String,
    pub compat_env: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarketRegimeInputs {
    pub trade_date: NaiveDate,
    pub facts: DailyMarketFacts,
    pub limit_data_available: bool,
    pub trailing_limit_stats: Vec<DailyLimitStats>,
    pub breadth_by_date: BTreeMap<NaiveDate, MarketBreadth>,
    pub volume_ratio: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DailyMarketRegime {
    pub trade_date: NaiveDate,
    pub facts: DailyMarketFacts,
    pub env_score: MarketEnvScore,
    pub sentiment_cycle: Option<MarketSentimentCycle>,
    pub weak_vetoed: bool,
    pub volume_ratio: Option<f64>,
    pub volume_score: f64,
    pub relay_score: f64,
    pub trailing_limit_stats: Vec<DailyLimitStats>,
}

/// 东财 `getTopicZDFenBu` 分桶聚合结果。
#[derive(Debug, Clone, PartialEq)]
pub struct BreadthBucketStats {
    pub up: u32,
    pub down: u32,
    pub flat: u32,
    pub total: u32,
    pub up_ratio: Option<f64>,
    pub strong_up_pct: Option<f64>,
    pub strong_down_pct: Option<f64>,
    pub avg_pct_chg: Option<f64>,
    pub median_pct_chg: Option<f64>,
    pub limit_up_bucket: u32,
    pub limit_down_bucket: u32,
}

/// 由东财 `fenbu` 涨跌幅分桶（键 `-11..=11`）近似全市场广度、均涨、中位数与强涨/强跌占比。
///
/// 桶口径（实测与涨跌停池 `tc` 一致）：
/// - `0`：平盘（0%）
/// - `1..=9`：`(k-1, k]%`（如 `1` = `0~1%`、`4` = `3~4%`），中心取 `k - 0.5`
/// - `10`：`> 9%` 且未涨停（含双创 10–19.9%），中心近似取 `+9.8%`
/// - `11`：涨停，中心近似取 `+10.5%`
/// - 负桶对称：`-1..=-9` 对应 `[-k, -(k-1))%`，`-10` 对应 `< -9%` 非跌停，`-11` 对应跌停。
/// - 强涨（`>= 3%`）对应 `k >= 4`，强跌（`<= -3%`）对应 `k <= -4`。
pub fn summarize_fenbu_buckets(buckets: &[(i32, u32)]) -> Option<BreadthBucketStats> {
    if buckets.is_empty() {
        return None;
    }

    let mut by_key: BTreeMap<i32, u32> = BTreeMap::new();
    for &(k, cnt) in buckets {
        *by_key.entry(k).or_insert(0) = by_key.get(&k).copied().unwrap_or(0).saturating_add(cnt);
    }

    let mut up = 0u32;
    let mut down = 0u32;
    let mut flat = 0u32;
    let mut strong_up = 0u32;
    let mut strong_down = 0u32;
    let mut limit_up_bucket = 0u32;
    let mut limit_down_bucket = 0u32;
    let mut weighted_sum = 0.0f64;

    for (&k, &cnt) in &by_key {
        if cnt == 0 {
            continue;
        }
        if k > 0 {
            up = up.saturating_add(cnt);
            if k >= 4 {
                strong_up = strong_up.saturating_add(cnt);
            }
            if k >= 11 {
                limit_up_bucket = limit_up_bucket.saturating_add(cnt);
            }
        } else if k < 0 {
            down = down.saturating_add(cnt);
            if k <= -4 {
                strong_down = strong_down.saturating_add(cnt);
            }
            if k <= -11 {
                limit_down_bucket = limit_down_bucket.saturating_add(cnt);
            }
        } else {
            flat = flat.saturating_add(cnt);
        }
        weighted_sum += bucket_midpoint(k) * (cnt as f64);
    }

    let total = up.saturating_add(down).saturating_add(flat);
    if total == 0 {
        return None;
    }

    let total_f = total as f64;
    let up_ratio = Some(up as f64 / total_f);
    let strong_up_pct = Some(round2(strong_up as f64 / total_f * 100.0));
    let strong_down_pct = Some(round2(strong_down as f64 / total_f * 100.0));
    let avg_pct_chg = Some(round2(weighted_sum / total_f));
    let median_pct_chg = interpolate_bucket_median(&by_key, total).map(round2);

    Some(BreadthBucketStats {
        up,
        down,
        flat,
        total,
        up_ratio,
        strong_up_pct,
        strong_down_pct,
        avg_pct_chg,
        median_pct_chg,
        limit_up_bucket,
        limit_down_bucket,
    })
}

fn bucket_bounds(k: i32) -> (f64, f64) {
    match k {
        0 => (0.0, 0.0),
        1..=9 => ((k - 1) as f64, k as f64),
        10 => (9.0, 10.6),
        k if k >= 11 => (10.0, 11.0),
        -9..=-1 => (k as f64, (k + 1) as f64),
        -10 => (-10.6, -9.0),
        _ => (-11.0, -10.0),
    }
}

fn bucket_midpoint(k: i32) -> f64 {
    let (lo, hi) = bucket_bounds(k);
    (lo + hi) * 0.5
}

fn interpolate_bucket_median(by_key: &BTreeMap<i32, u32>, total: u32) -> Option<f64> {
    if total == 0 {
        return None;
    }
    let half = (total as f64) * 0.5;
    let mut cumulative = 0.0;
    for (&k, &cnt) in by_key {
        if cnt == 0 {
            continue;
        }
        let next = cumulative + (cnt as f64);
        if next >= half {
            let (lo, hi) = bucket_bounds(k);
            if (hi - lo).abs() < f64::EPSILON {
                return Some(lo);
            }
            let frac = ((half - cumulative) / (cnt as f64)).clamp(0.0, 1.0);
            return Some(lo + frac * (hi - lo));
        }
        cumulative = next;
    }
    None
}

/// 线性归一化到 `[0.0, 100.0]`；缺失或非法值默认返回中性分 `50.0`（与 `stock-select` 一致）。
pub fn linear_score(value: Option<f64>, low: f64, high: f64) -> f64 {
    let Some(v) = value.filter(|v| v.is_finite()) else {
        return 50.0;
    };
    if !(high > low) {
        return 50.0;
    }
    (((v - low) / (high - low)) * 100.0).clamp(0.0, 100.0)
}

/// 六维雷达辅助维 1：量能参考分（不计入环境总分权重）。
/// 缩量 30%（0.70x）→ 0 分，持平 1.0x ≈ 46 分，放量 35%（1.35x）→ 100 分；缺失计 50。
pub fn compute_volume_score(volume_ratio: Option<f64>) -> f64 {
    round2(linear_score(volume_ratio, 0.70, 1.35))
}

/// 六维雷达辅助维 2：接力质量参考分（不计入环境总分权重）。
/// 晋级率（10% → 40%）与昨日涨停溢价（-2% → +5%）等权线性映射；单侧缺失按 50 中性计。
pub fn compute_relay_score(
    promo_rate: Option<f64>,
    prev_limit_up_premium: Option<f64>,
) -> f64 {
    let promo_norm = linear_score(promo_rate.map(|r| r * 100.0), 10.0, 40.0);
    let prem_norm = linear_score(prev_limit_up_premium, -2.0, 5.0);
    round2(0.5 * promo_norm + 0.5 * prem_norm)
}

/// 精确跨日晋级率（与 `stock-select` 一致：昨日涨停池 >= 10 只才计算）。
pub fn compute_promo_rate(
    prev_limit_codes: &BTreeSet<String>,
    today_limit_codes: &BTreeSet<String>,
) -> (Option<f64>, Option<usize>) {
    if prev_limit_codes.len() < MIN_PROMO_POOL {
        return (None, None);
    }
    let promoted = prev_limit_codes.intersection(today_limit_codes).count();
    (
        Some(promoted as f64 / prev_limit_codes.len() as f64),
        Some(promoted),
    )
}

/// 计算四维市场环境总分（严格对齐 `stock-select::environment::market_regime`）。
pub fn compute_market_env_score_with_availability(
    facts: &DailyMarketFacts,
    has_limit_data: bool,
    has_seal_rate_data: bool,
) -> MarketEnvScore {
    let strong_diff = facts
        .strong_up_pct
        .zip(facts.strong_down_pct)
        .map(|(up, down)| up - down);
    let profit_score = 0.45 * linear_score(facts.up_ratio.map(|r| r * 100.0), 21.0, 75.0)
        + 0.25 * linear_score(facts.avg_pct_chg, -1.2, 1.3)
        + 0.20 * linear_score(facts.median_pct_chg, -1.2, 1.3)
        + 0.10 * linear_score(strong_diff, -13.0, 14.0);

    let speculation_score = 0.30
        * linear_score(
            has_limit_data.then_some(facts.limit_up_count as f64),
            35.0,
            97.0,
        )
        + 0.40
            * linear_score(
                has_seal_rate_data
                    .then_some(facts.seal_rate)
                    .flatten()
                    .map(|r| r * 100.0),
                57.0,
                75.0,
            )
        + 0.30 * linear_score(has_limit_data.then_some(facts.max_board as f64), 4.0, 9.0);

    let resilience_score = 100.0 - linear_score(facts.strong_down_pct, 2.0, 18.0);

    let dual_index_avg = match (facts.csi300_index_score, facts.cn2000_index_score) {
        (Some(a), Some(b)) => Some((a + b) / 2.0),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };
    let dual_index_norm = linear_score(dual_index_avg, -9.0, 9.5);
    let ma20_norm = linear_score(facts.above_ma20_pct, 22.0, 76.0);
    let trend_score = 0.60 * dual_index_norm + 0.40 * ma20_norm;

    let total_score = round2(
        (0.35 * profit_score
            + 0.25 * speculation_score
            + 0.20 * resilience_score
            + 0.20 * trend_score)
            .clamp(0.0, 100.0),
    );

    let state_5 = if total_score >= 70.0 {
        "strong"
    } else if total_score >= 55.0 {
        "lean_strong"
    } else if total_score >= 45.0 {
        "range"
    } else if total_score >= 30.0 {
        "lean_weak"
    } else {
        "weak"
    }
    .to_string();

    let compat_env = if total_score >= 55.0 {
        "strong"
    } else if total_score >= 45.0 {
        "neutral"
    } else {
        "weak"
    }
    .to_string();

    MarketEnvScore {
        total_score,
        profit_score: round2(profit_score),
        speculation_score: round2(speculation_score),
        resilience_score: round2(resilience_score),
        trend_score: round2(trend_score),
        state_5,
        compat_env,
    }
}

/// 弱档否决：退潮立即生效绝不否决；环境分 < 45 时将正向 Launch / Climax 降级为 Diffuse。
pub fn apply_weak_regime_veto(
    mut cycle: MarketSentimentCycle,
    env_score: &MarketEnvScore,
) -> (MarketSentimentCycle, bool) {
    if env_score.total_score < WEAK_VETO_SCORE_THRESHOLD
        && matches!(cycle.phase, SentimentPhase::Launch | SentimentPhase::Climax)
    {
        cycle.phase = SentimentPhase::Diffuse;
        cycle.breadth_note = format!(
            "{}（市场水位分 {:.1} < {:.0}，弱档否决降级为扩散）",
            cycle.breadth_note, env_score.total_score, WEAK_VETO_SCORE_THRESHOLD
        );
        return (cycle, true);
    }
    (cycle, false)
}

#[allow(clippy::too_many_arguments)]
fn classify_phase(
    today_n: usize,
    today_h: u32,
    ma5: f64,
    h5ago: u32,
    board_chg: i32,
    today_breadth: Option<&MarketBreadth>,
    prev_breadths: &[&MarketBreadth],
    prev_day_breadth: Option<&MarketBreadth>,
) -> (SentimentPhase, String, bool) {
    let up_ratio = today_breadth.map(|b| b.up_ratio);
    let ld_cnt = today_breadth.map(|b| b.limit_down_count);

    let prev_up_ratios: Vec<f64> = prev_breadths.iter().map(|b| b.up_ratio).collect();
    let prev5_up_ma5 = (!prev_up_ratios.is_empty())
        .then(|| prev_up_ratios.iter().sum::<f64>() / prev_up_ratios.len() as f64);
    let prev3_up = if prev_up_ratios.len() >= 3 {
        &prev_up_ratios[prev_up_ratios.len() - 3..]
    } else {
        &prev_up_ratios[..]
    };
    let prev_day_up = prev_day_breadth.map(|breadth| breadth.up_ratio);

    let prev_cold = ma5 <= 45.0
        || prev5_up_ma5.is_some_and(|v| v < 0.35)
        || (prev3_up.len() >= 3 && prev3_up.iter().filter(|&&r| r < 0.30).count() >= 2)
        || prev_day_up.is_some_and(|v| v < 0.20);

    // 1. 退潮 (ebb)
    if let Some(ratio) = up_ratio.filter(|&r| r < 0.30) {
        return (
            SentimentPhase::Ebb,
            format!(
                "全市场普跌（上涨占比 {:.1}%），亏钱效应主导，退潮空仓",
                ratio * 100.0
            ),
            prev_cold,
        );
    }
    if let Some(ld) = ld_cnt.filter(|&c| c >= 80) {
        if up_ratio.is_none_or(|r| r < 0.45) {
            return (
                SentimentPhase::Ebb,
                format!("跌停潮蔓延（近似跌停 {ld} 家），亏钱效应扩散，退潮空仓"),
                prev_cold,
            );
        }
    }
    if (today_n as f64) <= ma5 * 0.6 && up_ratio.is_none_or(|r| r < 0.50) {
        return (
            SentimentPhase::Ebb,
            "涨停家数断崖萎缩且广度偏弱，退潮特征，空仓观望".to_string(),
            prev_cold,
        );
    }
    if h5ago >= 4 && (today_h as i32) <= (h5ago as i32) - 3 && up_ratio.is_none_or(|r| r < 0.45) {
        return (
            SentimentPhase::Ebb,
            "连板高度明显腰斩且市场偏弱，退潮特征，空仓观望".to_string(),
            prev_cold,
        );
    }

    // 2. 高潮 (climax)
    let extreme_climax = today_n >= 200 && up_ratio.is_none_or(|r| r >= 0.85);
    let normal_climax = !prev_cold
        && today_n >= 80
        && (today_n as f64) >= ma5 * 1.3
        && today_h >= 4
        && up_ratio.is_none_or(|r| r >= 0.70);
    let accel_climax = today_n >= 150
        && today_h >= 5
        && up_ratio.is_none_or(|r| r >= 0.80)
        && prev_day_up.is_some_and(|r| r >= 0.60);
    if extreme_climax || normal_climax || accel_climax {
        let note = if extreme_climax {
            format!("极端普涨涨停潮（{today_n} 家涨停），全市场一致高潮，严禁追高")
        } else {
            "涨停潮+高度板一致，情绪高位高潮，接力风险最大".to_string()
        };
        return (SentimentPhase::Climax, note, prev_cold);
    }

    // 3. 启动 (launch)
    let ice_rebound = prev_cold
        && (today_n as f64) >= 60.0_f64.max(ma5 * 1.2)
        && up_ratio.is_none_or(|r| r >= 0.55);
    let breadth_launch = up_ratio.is_some_and(|r| r >= 0.65)
        && today_n >= 65
        && prev_day_up.is_some_and(|r| r < 0.35);
    let normal_launch =
        (today_n as f64) > ma5 && board_chg > 0 && up_ratio.is_none_or(|r| r >= 0.45);
    if ice_rebound {
        return (
            SentimentPhase::Launch,
            "冰点低基数后首日放量普涨修复，情绪启动".to_string(),
            prev_cold,
        );
    }
    if breadth_launch {
        return (
            SentimentPhase::Launch,
            "退潮次日全市场强修复，情绪重新启动".to_string(),
            prev_cold,
        );
    }
    if normal_launch {
        return (
            SentimentPhase::Launch,
            "涨停回暖且高度打开，情绪启动".to_string(),
            prev_cold,
        );
    }

    // 4. 扩散 (diffuse)
    (
        SentimentPhase::Diffuse,
        "情绪温和轮动，赚钱效应扩散但未达一致高潮".to_string(),
        prev_cold,
    )
}

/// 评估四阶段短线情绪周期（需要含当日在内的至少 6 个交易日涨停梯队数据）。
pub fn assess_sentiment_cycle(
    day: NaiveDate,
    limit_window: &[DailyLimitStats],
    breadth_by_date: &BTreeMap<NaiveDate, MarketBreadth>,
) -> Option<MarketSentimentCycle> {
    if limit_window.len() < 6 {
        return None;
    }
    let mut sorted = limit_window.to_vec();
    sorted.sort_by_key(|item| item.trade_date);
    if sorted.last()?.trade_date != day {
        return None;
    }
    let today = sorted.last()?;
    let prev5 = &sorted[sorted.len() - 6..sorted.len() - 1];
    let ma5 = prev5
        .iter()
        .map(|item| item.limit_up_count as f64)
        .sum::<f64>()
        / prev5.len() as f64;
    let h5ago = prev5[0].max_board;
    let above_ma5 = (today.limit_up_count as f64) > ma5;
    let board_chg = today.max_board as i32 - h5ago as i32;

    let today_breadth = breadth_by_date.get(&day);
    let prev_breadths: Vec<&MarketBreadth> = prev5
        .iter()
        .filter_map(|item| breadth_by_date.get(&item.trade_date))
        .collect();

    let (phase, breadth_note, prev_cold) = classify_phase(
        today.limit_up_count,
        today.max_board,
        ma5,
        h5ago,
        board_chg,
        today_breadth,
        &prev_breadths,
        prev5
            .last()
            .and_then(|item| breadth_by_date.get(&item.trade_date)),
    );

    Some(MarketSentimentCycle {
        trade_date: day,
        limit_up_count: today.limit_up_count,
        max_board: today.max_board,
        limit_up_ma5: round2(ma5),
        above_ma5,
        board_chg,
        phase,
        breadth_note,
        prev_cold,
    })
}

/// 综合评估当日市场环境分、情绪周期与六维参考分（纯函数）。
pub fn assess_daily_market_regime(inputs: &MarketRegimeInputs) -> DailyMarketRegime {
    let env_score = compute_market_env_score_with_availability(
        &inputs.facts,
        inputs.limit_data_available,
        inputs.facts.seal_rate.is_some(),
    );

    let mut trailing = inputs.trailing_limit_stats.clone();
    trailing.sort_by_key(|item| item.trade_date);
    if trailing.len() > 6 {
        let start = trailing.len() - 6;
        trailing = trailing[start..].to_vec();
    }

    let raw_cycle = if trailing.len() < 6 {
        None
    } else {
        assess_sentiment_cycle(inputs.trade_date, &trailing, &inputs.breadth_by_date)
    };

    let (sentiment_cycle, weak_vetoed) = match raw_cycle {
        Some(cycle) => {
            let (adjusted, vetoed) = apply_weak_regime_veto(cycle, &env_score);
            (Some(adjusted), vetoed)
        }
        None => (None, false),
    };

    let volume_score = compute_volume_score(inputs.volume_ratio);
    let relay_score =
        compute_relay_score(inputs.facts.promo_rate, inputs.facts.prev_limit_up_premium);

    DailyMarketRegime {
        trade_date: inputs.trade_date,
        facts: inputs.facts.clone(),
        env_score,
        sentiment_cycle,
        weak_vetoed,
        volume_ratio: inputs.volume_ratio.map(round2),
        volume_score,
        relay_score,
        trailing_limit_stats: trailing,
    }
}

/// 将内部评估结果转为前端 IPC 结构 `domain::MarketRegime`。
pub fn to_domain_regime(
    regime: &DailyMarketRegime,
    updated_at: String,
    is_intraday: bool,
) -> MarketRegime {
    let state_label = state_5_label(&regime.env_score.state_5).to_string();
    let (sentiment_phase, sentiment_label, can_trade, prev_cold, breadth_note, limit_up_ma5, above_ma5, board_chg) =
        match &regime.sentiment_cycle {
            Some(c) => (
                Some(c.phase.as_str().to_string()),
                Some(c.phase.label().to_string()),
                c.can_trade(),
                c.prev_cold,
                c.breadth_note.clone(),
                Some(c.limit_up_ma5),
                Some(c.above_ma5),
                Some(c.board_chg),
            ),
            None => (
                None,
                None,
                true,
                false,
                format!("当前市场环境水位分 {:.1}（{}），近6日涨停梯队数据暂缺", regime.env_score.total_score, state_label),
                None,
                None,
                None,
            ),
        };

    let trailing_limits = regime
        .trailing_limit_stats
        .iter()
        .map(|s| DailyLimitPoint {
            trade_date: s.trade_date.format("%Y-%m-%d").to_string(),
            limit_up_count: s.limit_up_count as u32,
            max_board: s.max_board,
        })
        .collect();

    let f = &regime.facts;
    MarketRegime {
        trade_date: regime.trade_date.format("%Y-%m-%d").to_string(),
        updated_at,
        is_intraday,
        total_score: regime.env_score.total_score,
        profit_score: regime.env_score.profit_score,
        speculation_score: regime.env_score.speculation_score,
        resilience_score: regime.env_score.resilience_score,
        trend_score: regime.env_score.trend_score,
        state_5: regime.env_score.state_5.clone(),
        state_label,
        compat_env: regime.env_score.compat_env.clone(),
        volume_ratio: regime.volume_ratio,
        volume_score: regime.volume_score,
        relay_score: regime.relay_score,
        sentiment_phase,
        sentiment_label,
        can_trade,
        weak_vetoed: regime.weak_vetoed,
        prev_cold,
        breadth_note,
        limit_up_ma5,
        above_ma5,
        board_chg,
        trailing_limits,
        facts: MarketRegimeFacts {
            total_count: f.total_count as u32,
            up_count: f.up_count as u32,
            down_count: f.down_count as u32,
            up_ratio: f.up_ratio.map(|r| round4(r)),
            avg_pct_chg: f.avg_pct_chg.map(round2),
            median_pct_chg: f.median_pct_chg.map(round2),
            strong_up_pct: f.strong_up_pct.map(round2),
            strong_down_pct: f.strong_down_pct.map(round2),
            above_ma20_pct: f.above_ma20_pct.map(round2),
            limit_up_count: f.limit_up_count as u32,
            limit_down_count: f.limit_down_count as u32,
            broken_limit_count: f.broken_limit_count as u32,
            seal_rate: f.seal_rate.map(round4),
            max_board: f.max_board,
            promo_rate: f.promo_rate.map(round4),
            prev_limit_up_count: f.prev_limit_up_count.map(|n| n as u32),
            promoted_count: f.promoted_count.map(|n| n as u32),
            prev_limit_up_premium: f.prev_limit_up_premium.map(round2),
            csi300_index_score: f.csi300_index_score.map(round2),
            cn2000_index_score: f.cn2000_index_score.map(round2),
        },
    }
}

/// 单指数中周期趋势评分（MA25/MA60 + MACD(12,26,9) + 60日箱体，单指数约 `[-9.0, +9.5]`）。
/// 1:1 移植自 `stock-select::environment::score_index_environment_series`。
pub fn score_index_environment_series(
    closes_by_date: &[(NaiveDate, f64)],
) -> BTreeMap<NaiveDate, f64> {
    let mut result = BTreeMap::new();
    let mut valid: Vec<(NaiveDate, f64)> = closes_by_date
        .iter()
        .copied()
        .filter(|(_, close)| close.is_finite() && *close > 0.0)
        .collect();
    valid.sort_by_key(|(date, _)| *date);
    // 同一天若存在多条（如历史日 K 与盘中最新价重叠），保留最后一条最新收盘价。
    let mut deduped: Vec<(NaiveDate, f64)> = Vec::with_capacity(valid.len());
    for (date, close) in valid {
        if let Some(last) = deduped.last_mut() {
            if last.0 == date {
                last.1 = close;
                continue;
            }
        }
        deduped.push((date, close));
    }
    if deduped.len() < 61 {
        return result;
    }
    let closes: Vec<f64> = deduped.iter().map(|(_, close)| *close).collect();
    let (_dif, dea, hist) = macd(&closes, 12, 26, 9);
    for idx in 60..deduped.len() {
        let prefix = &closes[..=idx];
        let latest = closes[idx];
        let ma25 = mean_tail(prefix, 25);
        let ma60 = mean_tail(prefix, 60);
        let ma25_prev = mean_range(prefix, prefix.len() - 26, prefix.len() - 1);
        let ma60_prev = mean_range(prefix, prefix.len() - 61, prefix.len() - 1);
        let latest_hist = hist[idx];
        let prev_hist = hist[idx - 1];
        let latest_dea = dea[idx];
        let prev_dea = dea[idx - 1];

        let trend_score =
            if latest >= ma25 && ma25 >= ma60 && ma25 >= ma25_prev && ma60 >= ma60_prev {
                4.0
            } else if latest >= ma25 && ma25 >= ma25_prev {
                2.0
            } else if latest < ma60 && ma25 < ma25_prev && ma60 < ma60_prev {
                -5.0
            } else if latest < ma25 && ma25 < ma25_prev {
                -3.0
            } else {
                0.0
            };
        let macd_score = if latest_dea < 0.0 && latest_dea > prev_dea && latest_hist > 0.0 {
            4.0
        } else if latest_dea > 0.0 && latest_dea > prev_dea && latest_hist > 0.0 {
            4.5
        } else if latest_dea > 0.0 && latest_hist < 0.0 {
            -3.0
        } else if latest_hist < 0.0 && latest_hist < prev_hist {
            -2.5
        } else {
            0.0
        };
        let box_score = if latest >= max_tail(prefix, 60) * 0.98 {
            1.0
        } else if latest <= min_tail(prefix, 60) * 1.05 {
            -1.0
        } else {
            0.0
        };
        result.insert(deduped[idx].0, round3(trend_score + macd_score + box_score));
    }
    result
}

/// 将盘中实时收盘价拼接到历史日 K 序列并取最新趋势分。
pub fn latest_index_score(
    history: &[(NaiveDate, f64)],
    trade_date: NaiveDate,
    live_close: Option<f64>,
) -> Option<f64> {
    let mut series = history.to_vec();
    if let Some(close) = live_close.filter(|c| c.is_finite() && *c > 0.0) {
        series.push((trade_date, close));
    }
    score_index_environment_series(&series)
        .last_key_value()
        .map(|(_, &score)| score)
}

fn mean_tail(values: &[f64], len: usize) -> f64 {
    mean_range(values, values.len().saturating_sub(len), values.len())
}

fn mean_range(values: &[f64], start: usize, end: usize) -> f64 {
    let slice = &values[start.min(values.len())..end.min(values.len())];
    let mut total = 0.0;
    let mut count = 0.0;
    for value in slice.iter().copied().filter(|value| value.is_finite()) {
        total += value;
        count += 1.0;
    }
    if count == 0.0 {
        f64::NAN
    } else {
        total / count
    }
}

fn max_tail(values: &[f64], len: usize) -> f64 {
    values
        .iter()
        .rev()
        .take(len)
        .copied()
        .filter(|value| value.is_finite())
        .fold(f64::NEG_INFINITY, f64::max)
}

fn min_tail(values: &[f64], len: usize) -> f64 {
    values
        .iter()
        .rev()
        .take(len)
        .copied()
        .filter(|value| value.is_finite())
        .fold(f64::INFINITY, f64::min)
}

fn macd(close: &[f64], fast: usize, slow: usize, signal: usize) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let fast_ema = ema(close, fast);
    let slow_ema = ema(close, slow);
    let dif = fast_ema
        .iter()
        .zip(slow_ema.iter())
        .map(|(fast, slow)| fast - slow)
        .collect::<Vec<_>>();
    let dea = ema(&dif, signal);
    let hist = dif
        .iter()
        .zip(dea.iter())
        .map(|(dif, dea)| dif - dea)
        .collect();
    (dif, dea, hist)
}

fn ema(values: &[f64], span: usize) -> Vec<f64> {
    assert!(span > 0, "span must be positive");
    if values.is_empty() {
        return Vec::new();
    }
    let alpha = 2.0 / (span as f64 + 1.0);
    let beta = 1.0 - alpha;
    let mut out = Vec::with_capacity(values.len());
    let mut prev = f64::NAN;
    let mut missing_after_valid = 0_i32;
    for value in values {
        if value.is_nan() {
            out.push(prev);
            if !prev.is_nan() {
                missing_after_valid += 1;
            }
        } else if prev.is_nan() {
            prev = *value;
            missing_after_valid = 0;
            out.push(prev);
        } else {
            let effective_alpha = alpha / (alpha + beta.powi(missing_after_valid + 1));
            let current = effective_alpha * *value + (1.0 - effective_alpha) * prev;
            out.push(current);
            prev = current;
            missing_after_valid = 0;
        }
    }
    out
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn round3(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

fn round4(value: f64) -> f64 {
    (value * 10000.0).round() / 10000.0
}

#[cfg(test)]
mod tests {
    use chrono::Duration;

    use super::*;

    fn d(offset: i64) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 11, 2).unwrap() + Duration::days(offset)
    }

    fn breadth(up_ratio: f64, limit_down_count: usize) -> MarketBreadth {
        let total = 5000usize;
        let up = (total as f64 * up_ratio).round() as usize;
        MarketBreadth {
            total_count: total,
            up_count: up,
            down_count: total.saturating_sub(up),
            up_ratio,
            limit_down_count,
            median_pct_chg: Some((up_ratio - 0.5) * 4.0),
        }
    }

    fn window(specs: &[(usize, u32)]) -> Vec<DailyLimitStats> {
        specs
            .iter()
            .enumerate()
            .map(|(i, &(cnt, h))| DailyLimitStats {
                trade_date: d(i as i64),
                limit_up_count: cnt,
                max_board: h,
            })
            .collect()
    }

    #[test]
    fn classifies_ebb_on_broad_selloff() {
        let w = window(&[(60, 4), (60, 4), (60, 4), (60, 4), (60, 4), (55, 4)]);
        let mut b = BTreeMap::new();
        for i in 0..5 {
            b.insert(d(i), breadth(0.50, 5));
        }
        b.insert(d(5), breadth(0.24, 15));

        let cycle = assess_sentiment_cycle(d(5), &w, &b).unwrap();
        assert_eq!(cycle.phase, SentimentPhase::Ebb);
        assert!(!cycle.can_trade());
    }

    #[test]
    fn classifies_ice_rebound_as_launch_not_climax() {
        let w = window(&[(30, 3), (28, 3), (32, 3), (30, 3), (30, 3), (95, 4)]);
        let mut b = BTreeMap::new();
        for i in 0..5 {
            b.insert(d(i), breadth(0.32, 20));
        }
        b.insert(d(5), breadth(0.75, 2));

        let cycle = assess_sentiment_cycle(d(5), &w, &b).unwrap();
        assert!(cycle.prev_cold);
        assert_eq!(cycle.phase, SentimentPhase::Launch);
        assert!(cycle.can_trade());
    }

    #[test]
    fn classifies_high_consensus_without_cold_base_as_climax() {
        let w = window(&[(60, 4), (60, 4), (60, 4), (60, 4), (60, 4), (95, 5)]);
        let mut b = BTreeMap::new();
        for i in 0..5 {
            b.insert(d(i), breadth(0.55, 3));
        }
        b.insert(d(5), breadth(0.76, 1));

        let cycle = assess_sentiment_cycle(d(5), &w, &b).unwrap();
        assert!(!cycle.prev_cold);
        assert_eq!(cycle.phase, SentimentPhase::Climax);
    }

    #[test]
    fn classifies_mild_rotation_as_diffuse_even_without_breadth_history() {
        let w = window(&[(60, 4), (60, 4), (60, 4), (60, 4), (60, 4), (58, 4)]);
        let cycle = assess_sentiment_cycle(d(5), &w, &BTreeMap::new()).unwrap();
        assert_eq!(cycle.phase, SentimentPhase::Diffuse);
    }

    #[test]
    fn weak_regime_veto_downgrades_launch_and_climax_but_never_ebb() {
        let weak_env = MarketEnvScore {
            total_score: 41.2,
            profit_score: 40.0,
            speculation_score: 45.0,
            resilience_score: 40.0,
            trend_score: 40.0,
            state_5: "lean_weak".to_string(),
            compat_env: "weak".to_string(),
        };
        let launch = MarketSentimentCycle {
            trade_date: d(5),
            limit_up_count: 70,
            max_board: 5,
            limit_up_ma5: 40.0,
            above_ma5: true,
            board_chg: 2,
            phase: SentimentPhase::Launch,
            breadth_note: "冰点低基数后首日放量普涨修复，情绪启动".to_string(),
            prev_cold: true,
        };
        let (adj, vetoed) = apply_weak_regime_veto(launch, &weak_env);
        assert!(vetoed);
        assert_eq!(adj.phase, SentimentPhase::Diffuse);
        assert!(adj.breadth_note.contains("弱档否决降级为扩散"));

        let ebb = MarketSentimentCycle {
            phase: SentimentPhase::Ebb,
            breadth_note: "退潮".to_string(),
            ..adj
        };
        let (ebb_adj, ebb_vetoed) = apply_weak_regime_veto(ebb, &weak_env);
        assert!(!ebb_vetoed);
        assert_eq!(ebb_adj.phase, SentimentPhase::Ebb);
    }

    #[test]
    fn promo_rate_requires_min_pool_of_10() {
        let prev: BTreeSet<String> = (0..9).map(|i| format!("00000{i}")).collect();
        let curr = prev.clone();
        assert_eq!(compute_promo_rate(&prev, &curr), (None, None));

        let prev10: BTreeSet<String> = (0..10).map(|i| format!("0000{i:02}")).collect();
        let curr3: BTreeSet<String> = (0..3).map(|i| format!("0000{i:02}")).collect();
        let (rate, promoted) = compute_promo_rate(&prev10, &curr3);
        assert_eq!(promoted, Some(3));
        assert!((rate.unwrap() - 0.3).abs() < 1e-10);
    }

    #[test]
    fn fenbu_bucket_summary_approximates_breadth_avg_and_median() {
        let buckets = vec![
            (-11, 10), (-10, 14), (-9, 7), (-8, 18), (-7, 29), (-6, 39),
            (-5, 82), (-4, 251), (-3, 569), (-2, 1273), (-1, 1583),
            (0, 180),
            (1, 747), (2, 279), (3, 114), (4, 55), (5, 36), (6, 20),
            (7, 15), (8, 9), (9, 3), (10, 10), (11, 42),
        ];
        let stats = summarize_fenbu_buckets(&buckets).unwrap();
        assert_eq!(stats.up, 1330);
        assert_eq!(stats.down, 3875);
        assert_eq!(stats.flat, 180);
        assert_eq!(stats.total, 5385);
        assert_eq!(stats.limit_up_bucket, 42);
        assert_eq!(stats.limit_down_bucket, 10);
        // 强跌 = -11..-4 = 450 / 5385 ≈ 8.36%
        assert!((stats.strong_down_pct.unwrap() - 8.36).abs() < 0.05);
        // 强涨 = 4..11 = 190 / 5385 ≈ 3.53%
        assert!((stats.strong_up_pct.unwrap() - 3.53).abs() < 0.05);
        // 普跌日中位数与均值都应显著为负
        assert!(stats.median_pct_chg.unwrap() < -0.5 && stats.median_pct_chg.unwrap() > -1.0);
        assert!(stats.avg_pct_chg.unwrap() < -0.5);
    }

    #[test]
    fn index_environment_scores_uptrend_positive_and_downtrend_negative() {
        let up_series: Vec<(NaiveDate, f64)> = (0..80)
            .map(|i| (d(i), 3000.0 + (i * i) as f64 * 0.25))
            .collect();
        let down_series: Vec<(NaiveDate, f64)> = (0..80)
            .map(|i| (d(i), 5000.0 - (i * i) as f64 * 0.25))
            .collect();
        let up_score = latest_index_score(&up_series, d(79), None).unwrap();
        let down_score = latest_index_score(&down_series, d(79), None).unwrap();
        assert!(up_score >= 8.0, "strong uptrend should score near max, got {up_score}");
        assert!(down_score <= -8.0, "accelerating downtrend should score near min, got {down_score}");
    }

    #[test]
    fn reference_scores_default_to_neutral_50_when_missing() {
        assert_eq!(compute_volume_score(None), 50.0);
        assert_eq!(compute_relay_score(None, None), 50.0);
        assert!((compute_volume_score(Some(1.025)) - 50.0).abs() < 0.1);
        assert_eq!(compute_volume_score(Some(1.5)), 100.0);
        assert_eq!(compute_volume_score(Some(0.5)), 0.0);
        // promo 25% -> 50, premium +1.5% -> 50 => relay 50
        assert!((compute_relay_score(Some(0.25), Some(1.5)) - 50.0).abs() < 0.1);
    }

    #[test]
    fn env_score_matches_stock_select_weighting_and_reference_dims_do_not_alter_total() {
        let facts = DailyMarketFacts {
            trade_date: d(5),
            total_count: 5380,
            up_count: 3412,
            down_count: 1782,
            up_ratio: Some(3412.0 / 5380.0),
            avg_pct_chg: Some(0.62),
            median_pct_chg: Some(0.48),
            strong_up_pct: Some(11.2),
            strong_down_pct: Some(5.4),
            above_ma20_pct: None,
            limit_up_count: 62,
            limit_down_count: 6,
            broken_limit_count: 24,
            seal_rate: Some(62.0 / 86.0),
            max_board: 6,
            promo_rate: Some(0.35),
            prev_limit_up_count: Some(50),
            promoted_count: Some(17),
            prev_limit_up_premium: Some(4.2),
            csi300_index_score: Some(2.5),
            cn2000_index_score: Some(4.5),
        };
        let inputs_a = MarketRegimeInputs {
            trade_date: d(5),
            facts: facts.clone(),
            limit_data_available: true,
            trailing_limit_stats: window(&[(52, 6), (58, 5), (49, 5), (64, 6), (57, 5), (62, 6)]),
            breadth_by_date: BTreeMap::new(),
            volume_ratio: Some(1.30),
        };
        let mut inputs_b = inputs_a.clone();
        inputs_b.volume_ratio = Some(0.72);
        inputs_b.facts.promo_rate = Some(0.10);
        inputs_b.facts.prev_limit_up_premium = Some(-2.0);

        let a = assess_daily_market_regime(&inputs_a);
        let b = assess_daily_market_regime(&inputs_b);
        assert_eq!(a.env_score.total_score, b.env_score.total_score, "参考维不得改变四维环境总分");
        assert_eq!(a.env_score.state_5, "lean_strong");
        assert!(a.volume_score > b.volume_score);
        assert!(a.relay_score > b.relay_score);
    }
}
