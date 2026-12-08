//! Combined market data source.
//!
//! Mainland China symbols are fetched from the TongdaXin protocol through
//! `tdxrs`. Hong Kong and US symbols use Yahoo Finance's public chart/search
//! endpoints. Keeping both adapters behind one `DataSource` makes the source
//! selectable from the existing settings UI without requiring Python.

use async_trait::async_trait;
use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, TimeZone, Timelike, Utc, Weekday};
use chrono_tz::Tz;
use reqwest::Client;
use serde_json::Value;
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex as AsyncMutex;

use crate::datasource::tdx_session::TdxSession;
use crate::datasource::{DataSource, INDEX_CODES, INDEX_POOL_NAMES};
use crate::domain::{AppError, Depth, IndexQuote, KLineData, Level, MinuteData, Quote, StockBrief};

const YAHOO_CHART_URL: &str = "https://query1.finance.yahoo.com/v8/finance/chart";
const YAHOO_SEARCH_URL: &str = "https://query1.finance.yahoo.com/v1/finance/search";
/// Yahoo 的 v7 quote：唯一带夜盘（Blue Ocean ATS）报价的接口。
///
/// v8 chart 的 `includePrePost` 只覆盖盘前/盘后，`currentTradingPeriod` 也没有
/// overnight 段；23/5 交易上线后夜盘价只在 v7 quote 的 `overnightMarket*` 字段里。
/// 代价是它需要 cookie + crumb（未带时 401），见 `yahoo_auth`。
const YAHOO_QUOTE_URL: &str = "https://query1.finance.yahoo.com/v7/finance/quote";
const YAHOO_COOKIE_URL: &str = "https://fc.yahoo.com/";
const YAHOO_CRUMB_URL: &str = "https://query1.finance.yahoo.com/v1/test/getcrumb";
/// 显式列出字段：v7 的默认字段集不含 overnight 系列，不传 `fields` 拿不到夜盘价。
const YAHOO_QUOTE_FIELDS: &str = "regularMarketPrice,regularMarketChange,regularMarketChangePercent,\
regularMarketPreviousClose,regularMarketOpen,regularMarketDayHigh,regularMarketDayLow,\
regularMarketTime,regularMarketVolume,preMarketPrice,preMarketChange,preMarketChangePercent,\
preMarketTime,preMarketVolume,postMarketPrice,postMarketChange,postMarketChangePercent,\
postMarketTime,postMarketVolume,overnightMarketPrice,overnightMarketChange,\
overnightMarketChangePercent,overnightMarketTime,overnightMarketVolume,marketState,longName,shortName";
const YAHOO_QUOTE_BATCH_SIZE: usize = 50;
/// cookie/crumb 的有效期没有公开契约；一小时主动换一次，401 时再强制换。
const YAHOO_SESSION_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_YAHOO_SEARCH_RESULTS: usize = 20;
const YAHOO_US_EXCHANGES: &[&str] = &[
    "ASE", "BATS", "BTS", "NCM", "NGM", "NMS", "NAS", "NYQ", "NYS", "OTC", "PCX", "PNK",
];
const TDX_QUOTE_BATCH_SIZE: usize = 60;
const TDX_KLINE_PAGE_SIZE: u16 = 800;
const MAX_TDX_KLINE_PAGES: usize = 20;
const YAHOO_CHART_BATCH_SIZE: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MarketProvider {
    Tdx,
    Yahoo,
}

struct YahooChartData {
    quote: Quote,
    bars: Vec<KLineData>,
    minutes: Vec<MinuteData>,
}

#[derive(Clone)]
struct YahooSession {
    cookie: String,
    crumb: String,
    fetched_at: Instant,
}

/// A selectable source that routes CN/HK/US symbols to the appropriate backend.
#[derive(Clone)]
pub struct YahooTdxAdapter {
    yahoo: Arc<OnceLock<Client>>,
    yahoo_session: Arc<AsyncMutex<Option<YahooSession>>>,
    tdx: Arc<TdxSession>,
}

impl YahooTdxAdapter {
    pub fn new() -> Self {
        Self {
            yahoo: Arc::new(OnceLock::new()),
            yahoo_session: Arc::new(AsyncMutex::new(None)),
            tdx: Arc::new(TdxSession::new()),
        }
    }

    fn yahoo_client(&self) -> &Client {
        // Yahoo 在境内通常要走代理。reqwest 的 `system-proxy` feature 已打开：
        // Windows 会读 HKCU 的 Internet Settings（Clash/V2Ray 的「系统代理」），
        // macOS 读系统配置，Linux 读环境变量。除此之外 `detect_and_set_proxy`
        // 还会探测常见本地端口并设置 env。Client 必须惰性构造 —— 它只在构建时
        // 读取一次代理配置，早于探测就会把「直连」固化下来。
        self.yahoo.get_or_init(|| {
            // 不打印代理 URL（可能带凭据）。Windows 上即使 env 为空，打开
            // `system-proxy` 后 reqwest 仍会读系统代理设置。
            let has_env_proxy = [
                "HTTPS_PROXY",
                "https_proxy",
                "HTTP_PROXY",
                "http_proxy",
                "ALL_PROXY",
                "all_proxy",
            ]
            .iter()
            .any(|key| std::env::var_os(key).is_some());
            log::info!(
                "[yahoo] HTTP client built (env proxy: {}, system proxy fallback: enabled)",
                if has_env_proxy { "set" } else { "none" }
            );

            Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .user_agent(concat!(
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ",
                    "AppleWebKit/537.36 (KHTML, like Gecko) ",
                    "Chrome/131.0.0.0 Safari/537.36"
                ))
                .pool_idle_timeout(std::time::Duration::from_secs(30))
                .tcp_keepalive(std::time::Duration::from_secs(30))
                .build()
                .expect("failed to build Yahoo Finance HTTP client")
        })
    }
}

fn market_provider(market: &str) -> Option<MarketProvider> {
    match market.trim().to_ascii_uppercase().as_str() {
        "CN" => Some(MarketProvider::Tdx),
        "HK" | "US" => Some(MarketProvider::Yahoo),
        _ => None,
    }
}

fn tdx_symbol(code: &str) -> Option<(u8, String, String)> {
    let normalized = code.trim().strip_prefix("s_").unwrap_or(code.trim());
    let (market, digits) = if let Some(digits) = normalized.strip_prefix("sh") {
        (tdxrs::protocol::constants::MARKET_SH, digits)
    } else if let Some(digits) = normalized.strip_prefix("sz") {
        (tdxrs::protocol::constants::MARKET_SZ, digits)
    } else if let Some(digits) = normalized.strip_prefix("bj") {
        (tdxrs::protocol::constants::MARKET_BJ, digits)
    } else if normalized.len() == 6 && normalized.bytes().all(|b| b.is_ascii_digit()) {
        match normalized.as_bytes()[0] {
            b'5' | b'6' | b'9' => (tdxrs::protocol::constants::MARKET_SH, normalized),
            b'4' | b'8' => (tdxrs::protocol::constants::MARKET_BJ, normalized),
            _ => (tdxrs::protocol::constants::MARKET_SZ, normalized),
        }
    } else {
        return None;
    };
    if digits.len() != 6 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let prefix = match market {
        tdxrs::protocol::constants::MARKET_SH => "sh",
        tdxrs::protocol::constants::MARKET_SZ => "sz",
        tdxrs::protocol::constants::MARKET_BJ => "bj",
        _ => return None,
    };
    Some((market, digits.to_string(), format!("{}{}", prefix, digits)))
}

fn yahoo_symbol(code: &str, market: &str) -> Option<String> {
    let code = code.trim().to_ascii_uppercase();
    match market.trim().to_ascii_uppercase().as_str() {
        "HK" => {
            let digits = code
                .strip_suffix(".HK")
                .or_else(|| code.strip_prefix("HK"))
                .unwrap_or(&code);
            if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            let significant = digits.trim_start_matches('0');
            Some(format!(
                "{:0>4}.HK",
                if significant.is_empty() { "0" } else { significant }
            ))
        }
        "US" => Some(code.strip_suffix(".US").unwrap_or(&code).to_string()),
        _ => None,
    }
}

fn yahoo_search_query(keyword: &str) -> String {
    let trimmed = keyword.trim();
    let upper = trimmed.to_ascii_uppercase();
    if let Some(code) = upper.strip_suffix(".US") {
        return code.to_string();
    }
    if upper.ends_with(".HK") {
        return yahoo_symbol(&upper, "HK").unwrap_or(upper);
    }

    let hk_code = upper.strip_prefix("HK").unwrap_or(&upper);
    if !hk_code.is_empty()
        && hk_code.len() <= 5
        && hk_code.bytes().all(|byte| byte.is_ascii_digit())
    {
        return yahoo_symbol(hk_code, "HK").unwrap_or(upper);
    }

    trimmed.to_string()
}

fn yahoo_quote_market(symbol: &str, exchange: &str) -> Option<&'static str> {
    if symbol.to_ascii_uppercase().ends_with(".HK") {
        return Some("HK");
    }
    if YAHOO_US_EXCHANGES.contains(&exchange.to_ascii_uppercase().as_str()) {
        return Some("US");
    }
    None
}

fn local_timezone(meta: &Value, market: &str) -> Tz {
    let fallback = if market.eq_ignore_ascii_case("HK") {
        "Asia/Hong_Kong"
    } else {
        "America/New_York"
    };
    meta.get("exchangeTimezoneName")
        .and_then(Value::as_str)
        .and_then(|name| Tz::from_str(name).ok())
        .or_else(|| Tz::from_str(fallback).ok())
        .unwrap_or(chrono_tz::UTC)
}

fn number_at(row: &Value, field: &str, index: usize) -> Option<f64> {
    row.get(field)
        .and_then(Value::as_array)
        .and_then(|values| values.get(index))
        .and_then(Value::as_f64)
}

fn meta_number(meta: &Value, field: &str) -> Option<f64> {
    meta.get(field).and_then(Value::as_f64)
}

fn yahoo_market_phase_at(meta: &Value, market: &str, now: i64) -> &'static str {
    let is_us = market.eq_ignore_ascii_case("US");
    let is_hk = market.eq_ignore_ascii_case("HK");
    if !is_us && !is_hk {
        return "regular";
    }
    for phase in ["pre", "regular", "post"] {
        let period = meta.pointer(&format!("/currentTradingPeriod/{phase}"));
        let start = period.and_then(|value| value.get("start")).and_then(Value::as_i64);
        let end = period.and_then(|value| value.get("end")).and_then(Value::as_i64);
        if matches!((start, end), (Some(start), Some(end)) if now >= start && now < end) {
            return phase;
        }
    }
    let timezone = local_timezone(meta, market);
    if let Some(utc) = DateTime::<Utc>::from_timestamp(now, 0) {
        let local = utc.with_timezone(&timezone);
        let hour = local.hour();
        let weekday = local.weekday();
        let is_weekday = !matches!(weekday, Weekday::Sat | Weekday::Sun);
        if is_us {
            if is_weekday {
                let total_minutes = hour * 60 + local.minute();
                if (4 * 60..9 * 60 + 30).contains(&total_minutes) {
                    return "pre";
                }
                if (9 * 60 + 30..16 * 60).contains(&total_minutes) {
                    return "regular";
                }
                if (16 * 60..20 * 60).contains(&total_minutes) {
                    return "post";
                }
            }
            let overnight = match weekday {
                Weekday::Sun => hour >= 20,
                Weekday::Mon | Weekday::Tue | Weekday::Wed | Weekday::Thu => {
                    hour < 4 || hour >= 20
                }
                Weekday::Fri => hour < 4,
                Weekday::Sat => false,
            };
            if overnight {
                return "overnight";
            }
        } else {
            let minute = local.minute();
            if is_weekday {
                if hour == 9 && minute < 30 {
                    return "pre";
                }
                if ((hour > 9 || (hour == 9 && minute >= 30)) && hour < 12)
                    || (hour >= 13 && hour < 16)
                {
                    return "regular";
                }
                if hour == 16 && minute < 10 {
                    return "post";
                }
            }
        }
    }
    "closed"
}

fn positive_meta_number(meta: &Value, field: &str) -> Option<f64> {
    meta_number(meta, field).filter(|value| *value > 0.0)
}

fn timestamp_in_period(meta: &Value, phase: &str, timestamp: i64) -> bool {
    let Some(period) = meta.pointer(&format!("/currentTradingPeriod/{phase}")) else {
        return false;
    };
    let start = period.get("start").and_then(Value::as_i64);
    let end = period.get("end").and_then(Value::as_i64);
    matches!((start, end), (Some(start), Some(end)) if timestamp >= start && timestamp < end)
}

fn period_bar(
    meta: &Value,
    phase: &str,
    timestamps: &[Value],
    quote_rows: &Value,
    now: i64,
    max_age_seconds: Option<i64>,
) -> Option<(i64, f64, u64)> {
    let mut latest: Option<(i64, f64)> = None;
    let mut total_volume = 0_u64;
    for (index, value) in timestamps.iter().enumerate() {
        let Some(timestamp) = value.as_i64() else {
            continue;
        };
        if !timestamp_in_period(meta, phase, timestamp) || timestamp > now {
            continue;
        }
        total_volume = total_volume.saturating_add(
            number_at(quote_rows, "volume", index)
                .unwrap_or(0.0)
                .max(0.0) as u64,
        );
        if max_age_seconds.is_some_and(|max_age| now - timestamp > max_age) {
            continue;
        }
        let Some(price) = number_at(quote_rows, "close", index).filter(|price| *price > 0.0) else {
            continue;
        };
        if latest.map_or(true, |(latest_timestamp, _)| timestamp > latest_timestamp) {
            latest = Some((timestamp, price));
        }
    }
    latest.map(|(timestamp, price)| (timestamp, price, total_volume))
}

fn current_period_market_time(meta: &Value, phase: &str, now: i64) -> Option<i64> {
    let field = match phase {
        "pre" => "preMarketTime",
        "post" => "postMarketTime",
        _ => return None,
    };
    meta.get(field).and_then(Value::as_i64).filter(|timestamp| {
        *timestamp <= now
            && now - timestamp <= 5 * 60
            && timestamp_in_period(meta, phase, *timestamp)
    })
}

fn period_change_pct(meta: &Value, phase: &str, now: i64) -> Option<f64> {
    let (time_field, change_field) = match phase {
        "pre" => ("preMarketTime", "preMarketChangePercent"),
        "post" => ("postMarketTime", "postMarketChangePercent"),
        _ => return None,
    };
    let timestamp = meta.get(time_field).and_then(Value::as_i64)?;
    (timestamp <= now && timestamp_in_period(meta, phase, timestamp))
        .then(|| meta_number(meta, change_field))
        .flatten()
}

fn parse_yahoo_chart(
    response: &Value,
    symbol: &str,
    market: &str,
    intraday: bool,
) -> Result<YahooChartData, AppError> {
    parse_yahoo_chart_at(response, symbol, market, intraday, Utc::now().timestamp())
}

fn parse_yahoo_chart_at(
    response: &Value,
    symbol: &str,
    market: &str,
    intraday: bool,
    now: i64,
) -> Result<YahooChartData, AppError> {
    let chart = response
        .get("chart")
        .ok_or_else(|| AppError::parse("yahoo", "响应中缺少 chart"))?;
    if !chart.get("error").unwrap_or(&Value::Null).is_null() {
        return Err(AppError::network("yahoo", chart["error"].to_string()));
    }
    let result = chart
        .get("result")
        .and_then(Value::as_array)
        .and_then(|rows| rows.first())
        .ok_or_else(|| AppError::parse("yahoo", "没有可用行情结果"))?;
    let meta = result
        .get("meta")
        .ok_or_else(|| AppError::parse("yahoo", "响应中缺少 meta"))?;
    let quote_rows = result
        .pointer("/indicators/quote/0")
        .ok_or_else(|| AppError::parse("yahoo", "响应中缺少 quote 指标"))?;
    let timestamps = result
        .get("timestamp")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let timezone = local_timezone(meta, market);
    let mut bars = Vec::new();
    let mut minutes = Vec::new();

    for (index, timestamp) in timestamps.iter().enumerate() {
        let Some(seconds) = timestamp.as_i64() else {
            continue;
        };
        let Some(utc) = DateTime::<Utc>::from_timestamp(seconds, 0) else {
            continue;
        };
        let local = utc.with_timezone(&timezone);
        let Some(close) = number_at(quote_rows, "close", index) else {
            continue;
        };
        let open = number_at(quote_rows, "open", index).unwrap_or(close);
        let high = number_at(quote_rows, "high", index).unwrap_or(close);
        let low = number_at(quote_rows, "low", index).unwrap_or(close);
        let volume = number_at(quote_rows, "volume", index)
            .unwrap_or(0.0)
            .max(0.0) as u64;
        let timestamp_text = if intraday {
            local.format("%Y-%m-%d %H:%M").to_string()
        } else {
            local.format("%Y-%m-%d").to_string()
        };
        bars.push(KLineData {
            date: timestamp_text.clone(),
            open,
            high,
            low,
            close,
            volume,
            turnover: close * volume as f64,
        });
        minutes.push(MinuteData {
            time: local.format("%Y-%m-%d %H:%M").to_string(),
            price: close,
            open,
            high,
            low,
            volume,
            avg_price: close,
        });
    }

    let last_bar = bars.last();
    let session = yahoo_market_phase_at(meta, market, now);
    let previous_close = meta_number(meta, "chartPreviousClose")
        .or_else(|| meta_number(meta, "previousClose"))
        .unwrap_or(0.0);
    let regular_market_price = positive_meta_number(meta, "regularMarketPrice").or_else(|| {
        (session == "regular")
            .then(|| last_bar.map(|bar| bar.close))
            .flatten()
    });
    let phase_price_field = match session {
        "pre" => "preMarketPrice",
        "post" => "postMarketPrice",
        _ => "regularMarketPrice",
    };
    let current_extended_bar = if matches!(session, "pre" | "post") {
        period_bar(meta, session, &timestamps, quote_rows, now, Some(5 * 60))
    } else {
        None
    };
    let metadata_extended_quote = if matches!(session, "pre" | "post") {
        current_period_market_time(meta, session, now)
            .zip(positive_meta_number(meta, phase_price_field))
    } else {
        None
    };
    let live_extended_quote = metadata_extended_quote
        .or_else(|| current_extended_bar.map(|(timestamp, price, _)| (timestamp, price)));
    let has_extended_quote = live_extended_quote.is_some();
    let phase = match (session, has_extended_quote) {
        ("pre", false) => "pre_no_data",
        ("post", false) => "post_no_data",
        // v8 chart 没有任何夜盘字段；夜盘时即使拿到 chart 也只能是「暂无报价」。
        ("overnight", false) => "overnight_no_data",
        (phase, _) => phase,
    };
    let (change_field, change_pct_field, volume_field, time_field) = match phase {
        "pre" => (
            "preMarketChange",
            "preMarketChangePercent",
            "preMarketVolume",
            "preMarketTime",
        ),
        "post" => (
            "postMarketChange",
            "postMarketChangePercent",
            "postMarketVolume",
            "postMarketTime",
        ),
        _ => (
            "regularMarketChange",
            "regularMarketChangePercent",
            "regularMarketVolume",
            "regularMarketTime",
        ),
    };
    let price = live_extended_quote
        .map(|(_, price)| price)
        .or(regular_market_price)
        .or_else(|| last_bar.map(|bar| bar.close))
        .unwrap_or(0.0);
    let pre_market_bar = period_bar(meta, "pre", &timestamps, quote_rows, now, None);
    let post_market_bar = period_bar(meta, "post", &timestamps, quote_rows, now, None);
    let change_pct_from_reference = |reference_price: f64, session_price: f64| {
        (reference_price > 0.0)
            .then(|| (session_price - reference_price) / reference_price * 100.0)
    };
    let pre_market_change_pct = period_change_pct(meta, "pre", now)
        .or_else(|| {
            pre_market_bar
                .and_then(|(_, price, _)| change_pct_from_reference(previous_close, price))
        });
    let post_market_change_pct = period_change_pct(meta, "post", now)
        .or_else(|| {
            post_market_bar.and_then(|(_, price, _)| {
                regular_market_price
                    .and_then(|regular_close| change_pct_from_reference(regular_close, price))
            })
        });
    let volume = if has_extended_quote {
        meta.get(volume_field)
            .and_then(Value::as_u64)
            .or_else(|| current_extended_bar.map(|(_, _, volume)| volume))
            .unwrap_or(0)
    } else {
        meta.get("regularMarketVolume")
            .and_then(Value::as_u64)
            .or_else(|| last_bar.map(|bar| bar.volume))
            .unwrap_or(0)
    };
    let name = meta
        .get("longName")
        .or_else(|| meta.get("shortName"))
        .and_then(Value::as_str)
        .unwrap_or(symbol)
        .to_string();
    let quote_phase_time = live_extended_quote.map(|(timestamp, _)| timestamp);
    let timestamp = quote_phase_time
        .or_else(|| meta.get(time_field).and_then(Value::as_i64))
        .or_else(|| meta.get("regularMarketTime").and_then(Value::as_i64))
        .unwrap_or_else(|| Utc::now().timestamp());
    let change_reference = if phase == "post" {
        regular_market_price.unwrap_or(previous_close)
    } else {
        previous_close
    };
    let change = meta_number(meta, change_field).unwrap_or(price - change_reference);
    let change_pct = meta_number(meta, change_pct_field).unwrap_or_else(|| {
        change_pct_from_reference(change_reference, price).unwrap_or(0.0)
    });
    let regular_change_pct = market.eq_ignore_ascii_case("US").then(|| {
        meta_number(meta, "regularMarketChangePercent")
            .or_else(|| {
                regular_market_price
                    .and_then(|price| change_pct_from_reference(previous_close, price))
            })
    }).flatten();

    Ok(YahooChartData {
        quote: Quote {
            code: symbol.to_string(),
            market: market.to_ascii_uppercase(),
            name,
            price,
            change: (change * 1_000_000.0).round() / 1_000_000.0,
            change_pct: (change_pct * 1_000_000.0).round() / 1_000_000.0,
            open: meta_number(meta, "regularMarketOpen")
                .or_else(|| last_bar.map(|bar| bar.open))
                .unwrap_or(0.0),
            high: meta_number(meta, "regularMarketDayHigh")
                .or_else(|| last_bar.map(|bar| bar.high))
                .unwrap_or(0.0),
            low: meta_number(meta, "regularMarketDayLow")
                .or_else(|| last_bar.map(|bar| bar.low))
                .unwrap_or(0.0),
            volume,
            // Yahoo's chart response has no turnover field. This estimate is a
            // useful display value and preserves the project's unit (currency).
            turnover: price * volume as f64,
            turnover_rate: None,
            timestamp,
            market_phase: phase.to_string(),
            regular_change_pct,
            pre_market_change_pct,
            post_market_change_pct,
            // v8 chart 没有夜盘字段；夜盘报价只走 v7（见 parse_yahoo_quote）。
            overnight_change_pct: None,
        },
        bars,
        minutes,
    })
}

/// Yahoo v7 的 `marketState` → 项目内部的交易时段。
///
/// `PREPRE`/`POSTPOST` 是 Yahoo 在盘前/盘后边界上偶尔给出的变体，按对应时段处理。
fn market_phase_from_state(state: &str) -> Option<&'static str> {
    match state.trim().to_ascii_uppercase().as_str() {
        "PRE" | "PREPRE" => Some("pre"),
        "REGULAR" => Some("regular"),
        "POST" | "POSTPOST" => Some("post"),
        "OVERNIGHT" => Some("overnight"),
        "CLOSED" => Some("closed"),
        _ => None,
    }
}

fn pct_from_reference(reference: f64, price: f64) -> Option<f64> {
    (reference > 0.0).then(|| (price - reference) / reference * 100.0)
}

fn meta_u64(row: &Value, field: &str) -> Option<u64> {
    row.get(field).and_then(|value| {
        value
            .as_u64()
            .or_else(|| value.as_f64().map(|n| n.max(0.0) as u64))
    })
}

/// 解析 v7 quote 的单条结果。
///
/// 夜盘（`marketState == "OVERNIGHT"`）的价格/涨跌只来自 `overnightMarket*`；
/// 20:00–21:00 ET 的每日暂停里 Yahoo 已经报 OVERNIGHT，但夜盘字段是空的 ——
/// 这时落到 `overnight_no_data`，前端显示「夜盘暂无报价」，不要把常规收盘价
/// 冒充成夜盘价。
fn parse_yahoo_quote(row: &Value, symbol: &str, market: &str) -> Quote {
    let state = row.get("marketState").and_then(Value::as_str).unwrap_or("");
    let session = market_phase_from_state(state).unwrap_or("regular");

    let previous_close = meta_number(row, "regularMarketPreviousClose").unwrap_or(0.0);
    let regular_price = positive_meta_number(row, "regularMarketPrice");
    let session_price = match session {
        "pre" => positive_meta_number(row, "preMarketPrice"),
        "post" => positive_meta_number(row, "postMarketPrice"),
        "overnight" => positive_meta_number(row, "overnightMarketPrice"),
        _ => regular_price,
    };
    let has_data = session_price.is_some();
    let phase = match (session, has_data) {
        ("pre", false) => "pre_no_data",
        ("post", false) => "post_no_data",
        ("overnight", false) => "overnight_no_data",
        (phase, _) => phase,
    };

    // 扩展时段没有报价时退回常规字段；phase 仍然是 *_no_data，前端据此提示。
    let (change_field, pct_field, time_field, volume_field) = if has_data {
        match session {
            "pre" => (
                "preMarketChange",
                "preMarketChangePercent",
                "preMarketTime",
                "preMarketVolume",
            ),
            "post" => (
                "postMarketChange",
                "postMarketChangePercent",
                "postMarketTime",
                "postMarketVolume",
            ),
            "overnight" => (
                "overnightMarketChange",
                "overnightMarketChangePercent",
                "overnightMarketTime",
                "overnightMarketVolume",
            ),
            _ => (
                "regularMarketChange",
                "regularMarketChangePercent",
                "regularMarketTime",
                "regularMarketVolume",
            ),
        }
    } else {
        (
            "regularMarketChange",
            "regularMarketChangePercent",
            "regularMarketTime",
            "regularMarketVolume",
        )
    };

    let price = session_price.or(regular_price).unwrap_or(0.0);
    // 盘后/夜盘的涨跌以常规收盘价为基准；盘前与常规交易以昨收为基准。
    let change_reference = if has_data {
        match session {
            "post" | "overnight" => regular_price.unwrap_or(previous_close),
            _ => previous_close,
        }
    } else {
        previous_close
    };
    let change = meta_number(row, change_field).unwrap_or(price - change_reference);
    let change_pct = meta_number(row, pct_field)
        .or_else(|| pct_from_reference(change_reference, price))
        .unwrap_or(0.0);

    let regular_change_pct = market.eq_ignore_ascii_case("US").then(|| {
        meta_number(row, "regularMarketChangePercent")
            .or_else(|| regular_price.and_then(|p| pct_from_reference(previous_close, p)))
    }).flatten();
    let pre_market_change_pct = meta_number(row, "preMarketChangePercent").or_else(|| {
        positive_meta_number(row, "preMarketPrice")
            .and_then(|p| pct_from_reference(previous_close, p))
    });
    let post_market_change_pct = meta_number(row, "postMarketChangePercent").or_else(|| {
        positive_meta_number(row, "postMarketPrice").and_then(|p| {
            regular_price.and_then(|regular| pct_from_reference(regular, p))
        })
    });
    let overnight_change_pct = meta_number(row, "overnightMarketChangePercent").or_else(|| {
        positive_meta_number(row, "overnightMarketPrice").and_then(|p| {
            regular_price.and_then(|regular| pct_from_reference(regular, p))
        })
    });

    let volume = meta_u64(row, volume_field)
        .or_else(|| meta_u64(row, "regularMarketVolume"))
        .unwrap_or(0);
    let timestamp = row
        .get(time_field)
        .and_then(Value::as_i64)
        .or_else(|| row.get("regularMarketTime").and_then(Value::as_i64))
        .unwrap_or_else(|| Utc::now().timestamp());
    let name = row
        .get("longName")
        .or_else(|| row.get("shortName"))
        .and_then(Value::as_str)
        .unwrap_or(symbol)
        .to_string();

    Quote {
        code: symbol.to_string(),
        market: market.to_ascii_uppercase(),
        name,
        price,
        change: (change * 1_000_000.0).round() / 1_000_000.0,
        change_pct: (change_pct * 1_000_000.0).round() / 1_000_000.0,
        open: meta_number(row, "regularMarketOpen").unwrap_or(price),
        high: meta_number(row, "regularMarketDayHigh").unwrap_or(price),
        low: meta_number(row, "regularMarketDayLow").unwrap_or(price),
        volume,
        turnover: price * volume as f64,
        turnover_rate: None,
        timestamp,
        market_phase: phase.to_string(),
        regular_change_pct,
        pre_market_change_pct,
        post_market_change_pct,
        overnight_change_pct,
    }
}

fn index_name(code: &str) -> String {
    INDEX_POOL_NAMES
        .iter()
        .find(|(candidate, _)| *candidate == code)
        .map(|(_, name)| (*name).to_string())
        .unwrap_or_else(|| code.to_string())
}

fn quote_code(market: u8, code: &str) -> String {
    match market {
        tdxrs::protocol::constants::MARKET_SH => format!("sh{}", code),
        tdxrs::protocol::constants::MARKET_SZ => format!("sz{}", code),
        tdxrs::protocol::constants::MARKET_BJ => format!("bj{}", code),
        _ => code.to_string(),
    }
}

fn tdx_quote_to_domain(q: &tdxrs::protocol::types::SecurityQuote) -> Quote {
    let previous_close = q.last_close;
    let change = if q.price > 0.0 && previous_close > 0.0 {
        q.price - previous_close
    } else {
        0.0
    };
    Quote {
        code: quote_code(q.market, &q.code),
        market: "CN".to_string(),
        name: quote_code(q.market, &q.code),
        price: q.price,
        change,
        change_pct: if previous_close > 0.0 {
            change / previous_close * 100.0
        } else {
            0.0
        },
        open: q.open,
        high: q.high,
        low: q.low,
        // TDX real-time volume and depth quantities are lots.
        volume: (q.vol.max(0.0) as u64).saturating_mul(100),
        turnover: q.amount.max(0.0),
        turnover_rate: None,
        timestamp: Utc::now().timestamp(),
        market_phase: "regular".to_string(),
        regular_change_pct: None,
        pre_market_change_pct: None,
        post_market_change_pct: None,
        overnight_change_pct: None,
    }
}

fn tdx_depth(q: &tdxrs::protocol::types::SecurityQuote) -> Depth {
    let bids = [
        (q.bid1, q.bid_vol1),
        (q.bid2, q.bid_vol2),
        (q.bid3, q.bid_vol3),
        (q.bid4, q.bid_vol4),
        (q.bid5, q.bid_vol5),
    ]
    .into_iter()
    .filter(|(price, volume)| *price > 0.0 && *volume > 0.0)
    .map(|(price, volume)| Level {
        price,
        volume: (volume as u64).saturating_mul(100),
    })
    .collect();
    let asks = [
        (q.ask1, q.ask_vol1),
        (q.ask2, q.ask_vol2),
        (q.ask3, q.ask_vol3),
        (q.ask4, q.ask_vol4),
        (q.ask5, q.ask_vol5),
    ]
    .into_iter()
    .filter(|(price, volume)| *price > 0.0 && *volume > 0.0)
    .map(|(price, volume)| Level {
        price,
        volume: (volume as u64).saturating_mul(100),
    })
    .collect();
    Depth {
        code: quote_code(q.market, &q.code),
        bids,
        asks,
    }
}

fn tdx_category(period: &str) -> Option<u8> {
    use tdxrs::protocol::constants::*;
    match period {
        "1min" => Some(KLINE_1MIN),
        "5min" => Some(KLINE_5MIN),
        "15min" => Some(KLINE_15MIN),
        "30min" => Some(KLINE_30MIN),
        "60min" => Some(KLINE_1HOUR),
        "daily" => Some(KLINE_DAILY),
        "weekly" => Some(KLINE_WEEKLY),
        "monthly" => Some(KLINE_MONTHLY),
        _ => None,
    }
}

fn tdx_bar_to_domain(bar: &tdxrs::protocol::types::SecurityBar) -> KLineData {
    KLineData {
        date: bar.datetime.clone(),
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.vol.max(0.0) as u64,
        turnover: bar.amount.max(0.0),
    }
}

fn compact_tdx_date(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_ascii_digit())
        .collect()
}

fn normalize_tdx_end_date(value: &str) -> Option<String> {
    let compact = compact_tdx_date(value);
    if compact.len() < 8 {
        return None;
    }
    if compact.len() >= 12 {
        Some(compact[..12].to_string())
    } else {
        Some(format!("{}235959", &compact[..8]))
    }
}

fn bar_is_at_or_before(bar: &KLineData, end_date: &str) -> bool {
    compact_tdx_date(&bar.date).as_str() <= end_date
}

fn fixed_cst() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).expect("UTC+8 is valid")
}

fn date_prefix_for_tdx() -> String {
    Utc::now()
        .with_timezone(&fixed_cst())
        .format("%Y-%m-%d")
        .to_string()
}

impl YahooTdxAdapter {
    /// Run one TDX operation on the blocking pool.
    ///
    /// `TdxSession` owns connection reuse, stale-connection rotation and the
    /// single retry; every CN request must go through here instead of calling
    /// `connect_to_any` directly.
    async fn run_tdx<T, F>(&self, op: F) -> Result<T, AppError>
    where
        T: Send + 'static,
        F: Fn(&tdxrs::net::client::TdxHqClient) -> Result<T, tdxrs::error::TdxError>
            + Send
            + 'static,
    {
        let session = Arc::clone(&self.tdx);
        tokio::task::spawn_blocking(move || session.run(op))
            .await
            .map_err(|e| AppError::network("tdx", format!("阻塞任务失败: {e}")))?
            .map_err(|e| AppError::network("tdx", format!("TDX 请求失败: {}", e.format_coded())))
    }

    async fn yahoo_chart(
        &self,
        symbol: &str,
        range: Option<&str>,
        interval: &str,
        period1: Option<i64>,
        period2: Option<i64>,
        include_pre_post: bool,
    ) -> Result<Value, AppError> {
        let mut request = self
            .yahoo_client()
            .get(format!("{}/{}", YAHOO_CHART_URL, symbol))
            .query(&[
                ("interval", interval),
                ("includePrePost", if include_pre_post { "true" } else { "false" }),
                ("events", "div,splits"),
            ]);
        if let Some(range) = range {
            request = request.query(&[("range", range)]);
        }
        if let Some(value) = period1 {
            request = request.query(&[("period1", value)]);
        }
        if let Some(value) = period2 {
            request = request.query(&[("period2", value)]);
        }
        let response = request
            .send()
            .await
            .map_err(|e| AppError::network("yahoo", format!("请求失败: {e}")))?;
        if !response.status().is_success() {
            return Err(AppError::network(
                "yahoo",
                format!("HTTP {}", response.status()),
            ));
        }
        response
            .json()
            .await
            .map_err(|e| AppError::parse("yahoo", format!("JSON 解析失败: {e}")))
    }

    async fn fetch_yahoo_realtime(&self, code: &str, market: &str) -> Result<Quote, AppError> {
        let symbol = yahoo_symbol(code, market)
            .ok_or_else(|| AppError::Unsupported(format!("不支持的市场: {market}")))?;
        let response = self
            .yahoo_chart(&symbol, Some("1d"), "1m", None, None, true)
            .await?;
        let mut quote = parse_yahoo_chart(&response, &symbol, market, true)?.quote;
        quote.code = code.to_string();
        Ok(quote)
    }

    /// 取 Yahoo cookie + crumb。v7 quote 未带这两样时返回 401。
    ///
    /// cookie 从 `fc.yahoo.com` 的 `Set-Cookie` 里拿（该地址常返回 404，但
    /// 响应头照样带 cookie，不能按状态码判失败）；crumb 用 cookie 换。
    async fn yahoo_auth(&self, force: bool) -> Result<YahooSession, AppError> {
        let mut guard = self.yahoo_session.lock().await;
        if !force {
            if let Some(session) = guard.as_ref() {
                if session.fetched_at.elapsed() < YAHOO_SESSION_TTL {
                    return Ok(session.clone());
                }
            }
        }

        let client = self.yahoo_client();
        let cookie_response = client
            .get(YAHOO_COOKIE_URL)
            .send()
            .await
            .map_err(|e| AppError::network("yahoo", format!("获取 cookie 失败: {e}")))?;
        let mut cookie = String::new();
        for value in cookie_response.headers().get_all(reqwest::header::SET_COOKIE) {
            let Ok(text) = value.to_str() else { continue };
            let Some(pair) = text.split(';').next().map(str::trim) else {
                continue;
            };
            if pair.is_empty() {
                continue;
            }
            if !cookie.is_empty() {
                cookie.push_str("; ");
            }
            cookie.push_str(pair);
        }
        if cookie.is_empty() {
            return Err(AppError::network("yahoo", "未获取到 Yahoo cookie"));
        }

        let crumb_response = client
            .get(YAHOO_CRUMB_URL)
            .header(reqwest::header::COOKIE, &cookie)
            .send()
            .await
            .map_err(|e| AppError::network("yahoo", format!("获取 crumb 失败: {e}")))?;
        if !crumb_response.status().is_success() {
            return Err(AppError::network(
                "yahoo",
                format!("获取 crumb 失败: HTTP {}", crumb_response.status()),
            ));
        }
        let crumb = crumb_response
            .text()
            .await
            .map_err(|e| AppError::network("yahoo", format!("读取 crumb 失败: {e}")))?
            .trim()
            .to_string();
        if crumb.is_empty() {
            return Err(AppError::network("yahoo", "Yahoo 返回了空 crumb"));
        }

        let session = YahooSession {
            cookie,
            crumb,
            fetched_at: Instant::now(),
        };
        *guard = Some(session.clone());
        Ok(session)
    }

    /// 批量请求 v7 quote，返回 `quoteResponse.result`。
    async fn yahoo_quote_batch(&self, symbols: &[String]) -> Result<Vec<Value>, AppError> {
        if symbols.is_empty() {
            return Ok(vec![]);
        }
        let symbols_arg = symbols.join(",");
        let mut last_error = None;
        for attempt in 0..2 {
            // 401/403 只可能是 cookie 或 crumb 过期；第二次强制换一套再试。
            let session = self.yahoo_auth(attempt > 0).await?;
            let response = self
                .yahoo_client()
                .get(YAHOO_QUOTE_URL)
                .query(&[
                    ("symbols", symbols_arg.as_str()),
                    ("fields", YAHOO_QUOTE_FIELDS),
                    ("overnightPrice", "true"),
                    ("crumb", session.crumb.as_str()),
                ])
                .header(reqwest::header::COOKIE, &session.cookie)
                .send()
                .await
                .map_err(|e| AppError::network("yahoo", format!("v7 quote 请求失败: {e}")))?;

            let status = response.status();
            if status == reqwest::StatusCode::UNAUTHORIZED
                || status == reqwest::StatusCode::FORBIDDEN
            {
                last_error = Some(AppError::network(
                    "yahoo",
                    format!("v7 quote 鉴权失败: HTTP {status}"),
                ));
                continue;
            }
            if !status.is_success() {
                return Err(AppError::network("yahoo", format!("v7 quote HTTP {status}")));
            }
            let json: Value = response
                .json()
                .await
                .map_err(|e| AppError::parse("yahoo", format!("v7 quote JSON 解析失败: {e}")))?;
            if let Some(error) = json.pointer("/quoteResponse/error").filter(|v| !v.is_null()) {
                return Err(AppError::network("yahoo", format!("v7 quote 错误: {error}")));
            }
            return Ok(json
                .pointer("/quoteResponse/result")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default());
        }
        Err(last_error.unwrap_or_else(|| AppError::network("yahoo", "v7 quote 鉴权失败")))
    }

    /// US 实时报价：v7 quote（含夜盘）优先，失败的 symbol 回退到 v8 chart。
    async fn fetch_yahoo_us_quotes(&self, codes: &[String]) -> Result<Vec<Quote>, AppError> {
        let mut by_symbol = HashMap::new();
        let mut symbols = Vec::new();
        for code in codes {
            let Some(symbol) = yahoo_symbol(code, "US") else {
                continue;
            };
            by_symbol.insert(symbol.clone(), code.clone());
            symbols.push(symbol);
        }
        if symbols.is_empty() {
            return Ok(vec![]);
        }

        let mut quotes = Vec::with_capacity(symbols.len());
        let mut found = std::collections::HashSet::new();
        for batch in symbols.chunks(YAHOO_QUOTE_BATCH_SIZE) {
            let rows = self.yahoo_quote_batch(batch).await?;
            for row in rows {
                let Some(symbol) = row.get("symbol").and_then(Value::as_str) else {
                    continue;
                };
                let Some(code) = by_symbol.get(symbol) else {
                    continue;
                };
                let mut quote = parse_yahoo_quote(&row, symbol, "US");
                quote.code = code.clone();
                found.insert(symbol.to_string());
                quotes.push(quote);
            }
        }

        // v7 偶尔漏掉个别 symbol；用 chart 补齐，别让整批因为一只股票失败。
        let missing: Vec<String> = symbols
            .into_iter()
            .filter(|symbol| !found.contains(symbol))
            .collect();
        if !missing.is_empty() {
            log::warn!(
                "Yahoo v7 quote missing {} symbol(s), falling back to chart",
                missing.len()
            );
            for symbol in missing {
                let Some(code) = by_symbol.get(&symbol) else {
                    continue;
                };
                match self.fetch_yahoo_realtime(code, "US").await {
                    Ok(quote) => quotes.push(quote),
                    Err(e) => log::warn!("Yahoo chart fallback {} failed: {}", symbol, e),
                }
            }
        }
        Ok(quotes)
    }

    async fn fetch_yahoo_chart_quotes(
        &self,
        codes: &[String],
        market: &str,
    ) -> Result<Vec<Quote>, AppError> {
        let mut quotes = Vec::with_capacity(codes.len());
        for batch in codes.chunks(YAHOO_CHART_BATCH_SIZE) {
            let mut requests = tokio::task::JoinSet::new();
            for code in batch {
                let adapter = self.clone();
                let code = code.clone();
                let market = market.to_string();
                requests.spawn(async move {
                    let result = adapter.fetch_yahoo_realtime(&code, &market).await;
                    (code, market, result)
                });
            }
            while let Some(result) = requests.join_next().await {
                match result {
                    Ok((_code, _market, Ok(quote))) => quotes.push(quote),
                    Ok((code, market, Err(error))) => {
                        log::warn!("Yahoo quote {}:{} failed: {}", market, code, error)
                    }
                    Err(error) => {
                        log::warn!("Yahoo quote task failed: {}", error)
                    }
                }
            }
        }
        Ok(quotes)
    }

    async fn fetch_tdx_realtime(&self, codes: &[String]) -> Result<Vec<Quote>, AppError> {
        let symbols: Vec<(u8, String)> = codes
            .iter()
            .filter_map(|code| tdx_symbol(code).map(|(market, digits, _)| (market, digits)))
            .collect();
        if symbols.is_empty() {
            return Ok(vec![]);
        }
        let quotes = self
            .run_tdx(move |client| {
                let mut quotes = Vec::with_capacity(symbols.len());
                for batch in symbols.chunks(TDX_QUOTE_BATCH_SIZE) {
                    let requests: Vec<(u8, &str)> = batch
                        .iter()
                        .map(|(market, code)| (*market, code.as_str()))
                        .collect();
                    let mut batch_quotes = client.get_security_quotes(&requests)?;
                    quotes.append(&mut batch_quotes);
                }
                Ok(quotes)
            })
            .await?;
        Ok(quotes.iter().map(tdx_quote_to_domain).collect())
    }

    async fn fetch_tdx_indices(&self) -> Result<Vec<IndexQuote>, AppError> {
        let symbols: Vec<(u8, String, String)> =
            INDEX_CODES.split(',').filter_map(tdx_symbol).collect();
        let order: Vec<String> = symbols
            .iter()
            .map(|(_, _, code)| format!("s_{code}"))
            .collect();
        let quotes = self
            .run_tdx(move |client| {
                let requests: Vec<(u8, &str)> = symbols
                    .iter()
                    .map(|(market, digits, _)| (*market, digits.as_str()))
                    .collect();
                client.get_security_quotes(&requests)
            })
            .await?;

        let mut indices = Vec::with_capacity(quotes.len());
        for q in quotes {
            let canonical = quote_code(q.market, &q.code);
            let code = format!("s_{}", canonical);
            let previous = q.last_close;
            let change = if q.price > 0.0 && previous > 0.0 {
                q.price - previous
            } else {
                0.0
            };
            indices.push(IndexQuote {
                code: code.clone(),
                name: index_name(&code),
                price: q.price,
                change,
                change_pct: if previous > 0.0 {
                    change / previous * 100.0
                } else {
                    0.0
                },
                volume: (q.vol.max(0.0) as u64).saturating_mul(100),
                turnover: q.amount.max(0.0),
            });
        }
        indices.sort_by_key(|index| {
            order
                .iter()
                .position(|code| *code == index.code)
                .unwrap_or(usize::MAX)
        });
        Ok(indices)
    }

    async fn fetch_tdx_minute(&self, code: &str) -> Result<Vec<MinuteData>, AppError> {
        let (market, digits, _) = tdx_symbol(code)
            .ok_or_else(|| AppError::Unsupported(format!("无效的 A 股代码: {code}")))?;
        let data = self
            .run_tdx(move |client| client.get_minute_time_data(market, &digits))
            .await?;

        let date = date_prefix_for_tdx();
        let mut result: Vec<MinuteData> = data
            .into_iter()
            .map(|point| MinuteData {
                time: format!("{} {}", date, point.time),
                price: point.price,
                open: point.price,
                high: point.price,
                low: point.price,
                volume: (point.vol.max(0.0) as u64).saturating_mul(100),
                avg_price: point.avg_price,
            })
            .collect();
        result.reverse();
        Ok(result)
    }

    async fn fetch_tdx_kline(
        &self,
        code: &str,
        period: &str,
        end_date: Option<&str>,
        count: Option<u32>,
    ) -> Result<Vec<KLineData>, AppError> {
        let (market, digits, _) = tdx_symbol(code)
            .ok_or_else(|| AppError::Unsupported(format!("无效的 A 股代码: {code}")))?;
        let category = tdx_category(period)
            .ok_or_else(|| AppError::Unsupported(format!("不支持的周期: {period}")))?;
        let requested = count.unwrap_or(200).clamp(1, 800) as u16;
        let end_date_owned = end_date.and_then(normalize_tdx_end_date);
        let bars = self
            .run_tdx(move |client| {
                if end_date_owned.is_none() {
                    return client.get_security_bars(category, market, &digits, 0, requested, 1);
                }

                let end_date = end_date_owned.clone().unwrap_or_default();
                let mut offset = 0_u32;
                let mut selected = Vec::new();
                for _ in 0..MAX_TDX_KLINE_PAGES {
                    let page = client
                        .get_security_bars(category, market, &digits, offset, TDX_KLINE_PAGE_SIZE, 1)?;
                    if page.is_empty() {
                        break;
                    }
                    let page_len = page.len();
                    let reached_end = page
                        .first()
                        .map(|bar| compact_tdx_date(&bar.datetime).as_str() <= end_date.as_str())
                        .unwrap_or(false);
                    let older_bars: Vec<_> = page
                        .into_iter()
                        .filter(|bar| compact_tdx_date(&bar.datetime).as_str() <= end_date.as_str())
                        .collect();
                    selected.splice(0..0, older_bars);

                    if (reached_end && selected.len() >= requested as usize)
                        || page_len < TDX_KLINE_PAGE_SIZE as usize
                    {
                        break;
                    }
                    offset = offset.saturating_add(page_len as u32);
                }
                Ok(selected)
            })
            .await?;

        let mut result: Vec<KLineData> = bars.iter().map(tdx_bar_to_domain).collect();
        if let Some(end_date) = end_date.and_then(normalize_tdx_end_date) {
            result.retain(|bar| bar_is_at_or_before(bar, &end_date));
        }
        if result.len() > requested as usize {
            result = result[result.len() - requested as usize..].to_vec();
        }
        Ok(result)
    }

    async fn fetch_yahoo_kline(
        &self,
        code: &str,
        market: &str,
        period: &str,
        end_date: Option<&str>,
        count: Option<u32>,
    ) -> Result<Vec<KLineData>, AppError> {
        let symbol = yahoo_symbol(code, market)
            .ok_or_else(|| AppError::Unsupported(format!("不支持的市场: {market}")))?;
        let (interval, range, intraday, days_per_bar) = match period {
            "1min" => ("1m", Some("5d"), true, 0),
            "5min" => ("5m", Some("1mo"), true, 0),
            "15min" => ("15m", Some("1mo"), true, 0),
            "30min" => ("30m", Some("1mo"), true, 0),
            "60min" => ("60m", Some("3mo"), true, 0),
            "daily" => ("1d", None, false, 3),
            "weekly" => ("1wk", None, false, 14),
            "monthly" => ("1mo", None, false, 62),
            other => return Err(AppError::Unsupported(format!("Yahoo 不支持周期: {other}"))),
        };
        let amount = count.unwrap_or(200).clamp(1, 2000) as i64;
        let end = end_date
            .and_then(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").ok())
            .and_then(|date| date.and_hms_opt(23, 59, 59))
            .and_then(|date| {
                local_timezone(&Value::Null, market)
                    .from_local_datetime(&date)
                    .single()
            })
            .map(|date| date.timestamp());
        let period2 = end.unwrap_or_else(|| Utc::now().timestamp());
        let (period1, period2) = if intraday {
            (None, None)
        } else {
            let period1 = period2 - amount * days_per_bar * 86_400;
            (Some(period1), Some(period2))
        };
        let response = self
            .yahoo_chart(&symbol, range, interval, period1, period2, false)
            .await?;
        let mut bars = parse_yahoo_chart(&response, &symbol, market, intraday)?.bars;
        if let Some(end_date) = end_date {
            bars.retain(|bar| bar.date.get(..10).unwrap_or(&bar.date) <= end_date);
        }
        if bars.len() > amount as usize {
            bars = bars[bars.len() - amount as usize..].to_vec();
        }
        Ok(bars)
    }

    async fn yahoo_search(&self, keyword: &str, market: &str) -> Result<Vec<StockBrief>, AppError> {
        let query = yahoo_search_query(keyword);
        let response = self
            .yahoo_client()
            .get(YAHOO_SEARCH_URL)
            .query(&[
                ("q", query.as_str()),
                ("quotesCount", "20"),
                ("newsCount", "0"),
            ])
            .send()
            .await
            .map_err(|e| AppError::network("yahoo", format!("搜索请求失败: {e}")))?;
        if !response.status().is_success() {
            return Err(AppError::network(
                "yahoo",
                format!("搜索 HTTP {}", response.status()),
            ));
        }
        let body: Value = response
            .json()
            .await
            .map_err(|e| AppError::parse("yahoo", format!("搜索 JSON 解析失败: {e}")))?;
        let wanted = market.to_ascii_uppercase();
        let mut seen = std::collections::HashSet::new();
        let mut result = Vec::new();
        for item in body
            .get("quotes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if result.len() >= MAX_YAHOO_SEARCH_RESULTS {
                break;
            }
            let Some(symbol) = item.get("symbol").and_then(Value::as_str) else {
                continue;
            };
            let upper = symbol.to_ascii_uppercase();
            let exchange = item.get("exchange").and_then(Value::as_str).unwrap_or("");
            let Some(item_market) = yahoo_quote_market(&upper, exchange) else {
                continue;
            };
            if wanted != "ALL" && wanted != item_market {
                continue;
            }
            let quote_type = item.get("quoteType").and_then(Value::as_str).unwrap_or("");
            if !matches!(quote_type, "EQUITY" | "ETF" | "INDEX") {
                continue;
            }
            if !seen.insert(upper.clone()) {
                continue;
            }
            let name = item
                .get("longname")
                .or_else(|| item.get("shortname"))
                .and_then(Value::as_str)
                .unwrap_or(symbol)
                .to_string();
            result.push(StockBrief {
                code: upper,
                market: item_market.to_string(),
                name,
                category: if quote_type == "ETF" {
                    "ETF".to_string()
                } else if quote_type == "INDEX" {
                    "ZS".to_string()
                } else {
                    "GP-A".to_string()
                },
            });
        }
        Ok(result)
    }
}

#[async_trait]
impl DataSource for YahooTdxAdapter {
    fn name(&self) -> &str {
        "yahoo_tdx"
    }

    fn display_name(&self) -> &str {
        "通达信 + Yahoo Finance"
    }

    fn supports_market(&self, market: &str) -> bool {
        market_provider(market).is_some()
    }

    async fn fetch_realtime(&self, codes: &[String], market: &str) -> Result<Vec<Quote>, AppError> {
        match market_provider(market) {
            Some(MarketProvider::Tdx) => self.fetch_tdx_realtime(codes).await,
            Some(MarketProvider::Yahoo) => {
                // 只有美股有夜盘；v7 失败（cookie/crumb 拿不到、接口变更）时
                // 退回原来的 v8 chart，至少保住常规/盘前/盘后报价。
                if market.eq_ignore_ascii_case("US") {
                    match self.fetch_yahoo_us_quotes(codes).await {
                        Ok(quotes) if !quotes.is_empty() => return Ok(quotes),
                        Ok(_) => log::warn!(
                            "Yahoo v7 quote returned no US quotes, falling back to chart"
                        ),
                        Err(e) => log::warn!(
                            "Yahoo v7 quote failed ({}), falling back to chart",
                            e
                        ),
                    }
                }
                self.fetch_yahoo_chart_quotes(codes, market).await
            }
            None => Err(AppError::Unsupported(format!("不支持的市场: {market}"))),
        }
    }

    async fn fetch_indices(&self) -> Result<Vec<IndexQuote>, AppError> {
        self.fetch_tdx_indices().await
    }

    async fn search(&self, keyword: &str, market: &str) -> Result<Vec<StockBrief>, AppError> {
        if market.eq_ignore_ascii_case("CN") {
            // TDX quote data does not include the security name; reuse the
            // existing CN exact-code lookup when the suggest APIs are down.
            return crate::datasource::tencent::TencentAdapter::new()
                .search(keyword, market)
                .await;
        }
        if market.eq_ignore_ascii_case("HK")
            || market.eq_ignore_ascii_case("US")
            || market.eq_ignore_ascii_case("ALL")
        {
            return self.yahoo_search(keyword, market).await;
        }
        Ok(vec![])
    }

    async fn fetch_depth(&self, code: &str, market: &str) -> Result<Depth, AppError> {
        if !market.eq_ignore_ascii_case("CN") {
            return Ok(Depth {
                code: code.to_string(),
                bids: vec![],
                asks: vec![],
            });
        }
        let (tdx_market, digits, _) = tdx_symbol(code)
            .ok_or_else(|| AppError::Unsupported(format!("无效的 A 股代码: {code}")))?;
        self.run_tdx(move |client| {
            let refs = [(tdx_market, digits.as_str())];
            let quotes = client.get_security_quotes(&refs)?;
            quotes.first().map(tdx_depth).ok_or_else(|| {
                tdxrs::error::TdxError::InvalidData("TDX 未返回盘口数据".to_string())
            })
        })
        .await
    }

    async fn fetch_minute_data(
        &self,
        code: &str,
        market: &str,
    ) -> Result<Vec<MinuteData>, AppError> {
        match market_provider(market) {
            Some(MarketProvider::Tdx) => self.fetch_tdx_minute(code).await,
            Some(MarketProvider::Yahoo) => {
                let symbol = yahoo_symbol(code, market)
                    .ok_or_else(|| AppError::Unsupported(format!("不支持的市场: {market}")))?;
                let response = self
                    .yahoo_chart(&symbol, Some("5d"), "1m", None, None, false)
                    .await?;
                Ok(parse_yahoo_chart(&response, &symbol, market, true)?.minutes)
            }
            None => Err(AppError::Unsupported(format!("不支持的市场: {market}"))),
        }
    }

    async fn fetch_kline(
        &self,
        code: &str,
        market: &str,
        period: &str,
        end_date: Option<&str>,
        count: Option<u32>,
    ) -> Result<Vec<KLineData>, AppError> {
        match market_provider(market) {
            Some(MarketProvider::Tdx) => self.fetch_tdx_kline(code, period, end_date, count).await,
            Some(MarketProvider::Yahoo) => {
                self.fetch_yahoo_kline(code, market, period, end_date, count)
                    .await
            }
            None => Err(AppError::Unsupported(format!("不支持的市场: {market}"))),
        }
    }

    async fn health_check(&self) -> Result<bool, AppError> {
        // `run_tdx` 本身就会建连（或复用已连接的客户端）。
        self.run_tdx(|_| Ok::<bool, tdxrs::error::TdxError>(true))
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::{
        bar_is_at_or_before, current_period_market_time, market_phase_from_state,
        market_provider, normalize_tdx_end_date, parse_yahoo_chart, parse_yahoo_chart_at,
        parse_yahoo_quote, tdx_symbol, yahoo_market_phase_at, yahoo_quote_market,
        yahoo_search_query, yahoo_symbol, MarketProvider, YahooTdxAdapter,
    };
    use serde_json::json;
    use tdxrs::protocol::constants::{MARKET_SH, MARKET_SZ};

    #[test]
    fn shares_a_lazily_initialized_yahoo_client() {
        let adapter = YahooTdxAdapter::new();
        let clone = adapter.clone();

        assert!(adapter.yahoo.get().is_none());
        let first = clone.yahoo_client();

        assert!(adapter.yahoo.get().is_some());
        assert!(std::ptr::eq(first, adapter.yahoo_client()));
    }

    #[test]
    fn routes_cn_to_tdx_and_hk_us_to_yahoo() {
        assert_eq!(market_provider("CN"), Some(MarketProvider::Tdx));
        assert_eq!(market_provider("HK"), Some(MarketProvider::Yahoo));
        assert_eq!(market_provider("US"), Some(MarketProvider::Yahoo));
        assert_eq!(market_provider("OTHER"), None);
    }

    #[test]
    fn normalizes_symbols_for_both_protocols() {
        assert_eq!(tdx_symbol("sh600519").unwrap().0, MARKET_SH);
        assert_eq!(tdx_symbol("000001").unwrap().0, MARKET_SZ);
        assert_eq!(tdx_symbol("s_sh000001").unwrap().2, "sh000001");
        assert_eq!(yahoo_symbol("700", "HK"), Some("0700.HK".into()));
        assert_eq!(yahoo_symbol("AAPL", "US"), Some("AAPL".into()));
    }

    #[test]
    fn normalizes_foreign_search_codes_and_filters_non_us_exchanges() {
        assert_eq!(yahoo_search_query("700"), "0700.HK");
        assert_eq!(yahoo_search_query("HK700"), "0700.HK");
        assert_eq!(yahoo_search_query("0700.HK"), "0700.HK");
        assert_eq!(yahoo_search_query("01888.HK"), "1888.HK");
        assert_eq!(yahoo_search_query("AAPL.US"), "AAPL");
        assert_eq!(yahoo_search_query("AAPL"), "AAPL");
        assert_eq!(yahoo_quote_market("0700.HK", "HKG"), Some("HK"));
        assert_eq!(yahoo_quote_market("AAPL", "NMS"), Some("US"));
        assert_eq!(yahoo_quote_market("AAPL.TO", "TOR"), None);
    }

    #[test]
    fn classifies_us_extended_sessions_and_overnight() {
        let meta = json!({
            "exchangeTimezoneName": "America/New_York",
            "currentTradingPeriod": {
                "pre": { "start": 1_000, "end": 2_000 },
                "regular": { "start": 2_000, "end": 3_000 },
                "post": { "start": 3_000, "end": 4_000 }
            }
        });
        assert_eq!(yahoo_market_phase_at(&meta, "US", 1_500), "pre");
        assert_eq!(yahoo_market_phase_at(&meta, "US", 2_500), "regular");
        assert_eq!(yahoo_market_phase_at(&meta, "US", 3_500), "post");

        // 2026-11-12 03:00 ET: outside Yahoo's pre/regular/post windows.
        let overnight = 1_794_470_400;
        assert_eq!(yahoo_market_phase_at(&meta, "US", overnight), "overnight");
    }

    #[test]
    fn classifies_us_fallback_sessions_without_period_metadata() {
        let meta = json!({ "exchangeTimezoneName": "America/New_York" });
        assert_eq!(yahoo_market_phase_at(&meta, "US", 1_794_477_600), "pre");
        assert_eq!(yahoo_market_phase_at(&meta, "US", 1_794_502_800), "regular");
        assert_eq!(yahoo_market_phase_at(&meta, "US", 1_794_520_800), "post");
    }

    #[test]
    fn does_not_call_weekend_hours_us_sessions_without_period_metadata() {
        let meta = json!({ "exchangeTimezoneName": "America/New_York" });
        // Saturday 12:00 ET and Sunday 12:00 ET are closed; Sunday 20:00 is
        // the weekly overnight window and is reported separately.
        assert_eq!(yahoo_market_phase_at(&meta, "US", 1_794_675_600), "closed");
        assert_eq!(yahoo_market_phase_at(&meta, "US", 1_794_762_000), "closed");
        assert_eq!(yahoo_market_phase_at(&meta, "US", 1_794_790_800), "overnight");
    }

    #[test]
    fn current_extended_quote_time_must_be_recent() {
        let meta = json!({
            "preMarketTime": 1_000,
            "currentTradingPeriod": { "pre": { "start": 900, "end": 2_000 } }
        });
        assert_eq!(current_period_market_time(&meta, "pre", 1_100), Some(1_000));
        assert_eq!(current_period_market_time(&meta, "pre", 1_000 + 5 * 60 + 1), None);
    }

    #[test]
    fn tdx_end_date_supports_daily_and_minute_bars() {
        assert_eq!(
            normalize_tdx_end_date("2026-11-12"),
            Some("20261112235959".to_string())
        );
        assert_eq!(
            normalize_tdx_end_date("202611120935"),
            Some("202611120935".to_string())
        );
        assert!(bar_is_at_or_before(
            &crate::domain::KLineData {
                date: "2026-11-12 09:30".to_string(),
                open: 1.0,
                high: 1.0,
                low: 1.0,
                close: 1.0,
                volume: 0,
                turnover: 0.0,
            },
            "202611120935"
        ));
    }

    #[test]
    fn parses_yahoo_chart_into_project_quote_and_bars() {
        let response = json!({
            "chart": { "result": [{
                "meta": {
                    "symbol": "AAPL",
                    "currency": "USD",
                    "longName": "Apple Inc.",
                    "exchangeTimezoneName": "America/New_York",
                    "chartPreviousClose": 172.0,
                    "regularMarketPrice": 176.32,
                    "regularMarketVolume": 1000,
                    "regularMarketTime": 1700000000
                },
                "timestamp": [1700000000],
                "indicators": { "quote": [{
                    "open": [175.0],
                    "high": [177.0],
                    "low": [174.0],
                    "close": [176.32],
                    "volume": [1000]
                }] }
            }], "error": null }
        });
        let parsed = parse_yahoo_chart(&response, "AAPL", "US", false).unwrap();
        assert_eq!(parsed.quote.name, "Apple Inc.");
        assert_eq!(parsed.quote.market, "US");
        assert_eq!(parsed.quote.price, 176.32);
        assert_eq!(parsed.quote.change, 4.32);
        assert_eq!(parsed.quote.volume, 1000);
        assert_eq!(parsed.bars[0].date, "2023-11-14");
    }

    #[test]
    fn uses_extended_session_bar_when_yahoo_quote_fields_are_empty() {
        let response = json!({
            "chart": { "result": [{
                "meta": {
                    "symbol": "SOXS",
                    "currency": "USD",
                    "shortName": "Direxion Daily Semiconductor Bear 3X Shares",
                    "exchangeTimezoneName": "America/New_York",
                    "chartPreviousClose": 45.0,
                    "regularMarketPrice": 45.32,
                    "regularMarketVolume": 100000,
                    "regularMarketTime": 1_800,
                    "preMarketPrice": null,
                    "preMarketTime": null,
                    "currentTradingPeriod": {
                        "pre": { "start": 1_000, "end": 2_000 },
                        "regular": { "start": 2_000, "end": 3_000 },
                        "post": { "start": 3_000, "end": 4_000 }
                    }
                },
                "timestamp": [1_700, 1_850],
                "indicators": { "quote": [{
                    "open": [47.70, 47.75],
                    "high": [47.80, 47.90],
                    "low": [47.60, 47.70],
                    "close": [47.78, 47.88],
                    "volume": [120, 80]
                }] }
            }], "error": null }
        });
        let parsed = parse_yahoo_chart_at(&response, "SOXS", "US", true, 1_900).unwrap();
        assert_eq!(parsed.quote.market_phase, "pre");
        assert_eq!(parsed.quote.price, 47.88);
        assert_eq!(parsed.quote.volume, 200);
        assert_eq!(parsed.quote.timestamp, 1_850);
        assert_eq!(parsed.quote.change_pct, 6.4);
        assert!((parsed.quote.regular_change_pct.unwrap() - 0.711111).abs() < 0.00001);
        assert!((parsed.quote.pre_market_change_pct.unwrap() - 6.4).abs() < 0.00001);
        assert_eq!(parsed.quote.post_market_change_pct, None);

        let response = json!({
            "chart": { "result": [{
                "meta": {
                    "symbol": "SOXS",
                    "currency": "USD",
                    "exchangeTimezoneName": "America/New_York",
                    "chartPreviousClose": 45.0,
                    "regularMarketPrice": 45.32,
                    "regularMarketChangePercent": 0.711111,
                    "regularMarketVolume": 100000,
                    "currentTradingPeriod": {
                        "pre": { "start": 1_000, "end": 2_000 },
                        "regular": { "start": 2_000, "end": 3_000 },
                        "post": { "start": 3_000, "end": 4_000 }
                    }
                },
                "timestamp": [1_700, 1_850, 3_100, 3_400],
                "indicators": { "quote": [{
                    "open": [47.70, 47.75, 47.90, 47.95],
                    "high": [47.80, 47.90, 48.00, 48.10],
                    "low": [47.60, 47.70, 47.85, 47.90],
                    "close": [47.78, 47.88, 47.95, 48.00],
                    "volume": [120, 80, 50, 70]
                }] }
            }], "error": null }
        });
        let parsed = parse_yahoo_chart_at(&response, "SOXS", "US", true, 3_500).unwrap();
        assert_eq!(parsed.quote.market_phase, "post");
        assert_eq!(parsed.quote.price, 48.0);
        let post_change_pct = (48.0_f64 - 45.32) / 45.32 * 100.0;
        assert!((parsed.quote.change_pct - post_change_pct).abs() < 0.00001);
        assert!((parsed.quote.regular_change_pct.unwrap() - 0.711111).abs() < 0.00001);
        assert!((parsed.quote.pre_market_change_pct.unwrap() - 6.4).abs() < 0.00001);
        assert!((parsed.quote.post_market_change_pct.unwrap() - post_change_pct).abs() < 0.00001);
    }

    #[tokio::test]
    #[ignore = "live Yahoo network check"]
    async fn live_v7_quote_smoke() {
        use crate::datasource::DataSource;
        let adapter = YahooTdxAdapter::new();
        let quotes = adapter
            .fetch_realtime(&["AAPL".to_string(), "MSFT".to_string()], "US")
            .await
            .expect("v7 quote fetch");
        println!("{quotes:#?}");
        assert!(!quotes.is_empty());
        assert!(quotes.iter().all(|q| q.market == "US"));
        assert!(quotes.iter().any(|q| q.market_phase == "overnight"
            || q.market_phase == "overnight_no_data"
            || q.market_phase == "post"
            || q.market_phase == "post_no_data"
            || q.market_phase == "closed"));
    }

    #[test]
    fn chart_fallback_marks_overnight_as_no_data() {
        // v8 chart 没有夜盘字段；即便时钟判断为 overnight，也只能标成
        // overnight_no_data，不能把常规收盘价当成夜盘价。
        let response = json!({
            "chart": { "result": [{
                "meta": {
                    "symbol": "AAPL",
                    "exchangeTimezoneName": "America/New_York",
                    "chartPreviousClose": 345.87,
                    "regularMarketPrice": 349.46,
                    "regularMarketTime": 1_796_677_201_i64,
                    "regularMarketVolume": 1_000_u64,
                    "currentTradingPeriod": {
                        "pre": { "start": 1, "end": 2 },
                        "regular": { "start": 2, "end": 3 },
                        "post": { "start": 3, "end": 4 }
                    }
                },
                "timestamp": [1_796_677_201_i64],
                "indicators": { "quote": [{
                    "open": [348.82],
                    "high": [352.16],
                    "low": [345.33],
                    "close": [349.46],
                    "volume": [1_000]
                }] }
            }], "error": null }
        });
        // 2026-12-08 03:20 UTC = 2026-12-07 22:20 ET，夜盘时段。
        let parsed = parse_yahoo_chart_at(&response, "AAPL", "US", true, 1_796_700_000).unwrap();
        assert_eq!(parsed.quote.market_phase, "overnight_no_data");
        assert_eq!(parsed.quote.price, 349.46);
        assert_eq!(parsed.quote.overnight_change_pct, None);
    }

    #[test]
    fn maps_yahoo_market_state_variants() {
        assert_eq!(market_phase_from_state("PRE"), Some("pre"));
        assert_eq!(market_phase_from_state("PREPRE"), Some("pre"));
        assert_eq!(market_phase_from_state("REGULAR"), Some("regular"));
        assert_eq!(market_phase_from_state("POST"), Some("post"));
        assert_eq!(market_phase_from_state("POSTPOST"), Some("post"));
        assert_eq!(market_phase_from_state("OVERNIGHT"), Some("overnight"));
        assert_eq!(market_phase_from_state("CLOSED"), Some("closed"));
        assert_eq!(market_phase_from_state("BOGUS"), None);
    }

    #[test]
    fn parses_us_overnight_quote_from_v7() {
        let row = json!({
            "symbol": "AAPL",
            "marketState": "OVERNIGHT",
            "longName": "Apple Inc.",
            "regularMarketPrice": 349.46,
            "regularMarketPreviousClose": 345.87,
            "regularMarketChange": 3.59,
            "regularMarketChangePercent": 1.03796,
            "regularMarketTime": 1_796_677_201_i64,
            "regularMarketOpen": 348.82,
            "regularMarketDayHigh": 352.16,
            "regularMarketDayLow": 345.33,
            "regularMarketVolume": 29_904_146_u64,
            "preMarketChangePercent": 0.89,
            "postMarketChangePercent": -0.18,
            "overnightMarketPrice": 350.12,
            "overnightMarketChange": 0.66,
            "overnightMarketChangePercent": 0.19,
            "overnightMarketTime": 1_796_691_000_i64,
            "overnightMarketVolume": 1_234_u64,
        });
        let quote = parse_yahoo_quote(&row, "AAPL", "US");
        assert_eq!(quote.market_phase, "overnight");
        assert_eq!(quote.price, 350.12);
        assert_eq!(quote.change, 0.66);
        assert!((quote.change_pct - 0.19).abs() < 0.00001);
        assert!((quote.regular_change_pct.unwrap() - 1.03796).abs() < 0.00001);
        assert!((quote.overnight_change_pct.unwrap() - 0.19).abs() < 0.00001);
        assert_eq!(quote.volume, 1_234);
        assert_eq!(quote.timestamp, 1_796_691_000);
        assert_eq!(quote.name, "Apple Inc.");
    }

    #[test]
    fn overnight_without_prints_is_no_data_not_regular_price() {
        // 20:00–21:00 ET 的暂停期：Yahoo 已报 OVERNIGHT，但夜盘字段为空。
        // 此时价格回退常规收盘，phase 必须是 overnight_no_data，前端据此提示
        // 「夜盘暂无报价」，不能把常规收盘价当成夜盘价展示。
        let row = json!({
            "symbol": "AAPL",
            "marketState": "OVERNIGHT",
            "regularMarketPrice": 349.46,
            "regularMarketPreviousClose": 345.87,
            "regularMarketChange": 3.59,
            "regularMarketChangePercent": 1.03796,
            "regularMarketTime": 1_796_677_201_i64,
            "regularMarketVolume": 29_904_146_u64,
        });
        let quote = parse_yahoo_quote(&row, "AAPL", "US");
        assert_eq!(quote.market_phase, "overnight_no_data");
        assert_eq!(quote.price, 349.46);
        assert!((quote.change_pct - 1.03796).abs() < 0.00001);
        assert_eq!(quote.overnight_change_pct, None);
    }

    #[test]
    fn parses_v7_pre_and_post_quotes() {
        let pre = json!({
            "symbol": "AAPL",
            "marketState": "PRE",
            "regularMarketPrice": 349.46,
            "regularMarketPreviousClose": 345.87,
            "regularMarketChangePercent": 1.03796,
            "regularMarketTime": 1_796_677_201_i64,
            "preMarketPrice": 348.96,
            "preMarketChange": 3.09,
            "preMarketChangePercent": 0.8934,
            "preMarketTime": 1_796_653_799_i64,
            "preMarketVolume": 100_u64,
        });
        let quote = parse_yahoo_quote(&pre, "AAPL", "US");
        assert_eq!(quote.market_phase, "pre");
        assert_eq!(quote.price, 348.96);
        assert_eq!(quote.change, 3.09);
        assert!((quote.change_pct - 0.8934).abs() < 0.00001);
        assert_eq!(quote.volume, 100);
        assert_eq!(quote.timestamp, 1_796_653_799);

        let post = json!({
            "symbol": "AAPL",
            "marketState": "POST",
            "regularMarketPrice": 349.46,
            "regularMarketPreviousClose": 345.87,
            "regularMarketChangePercent": 1.03796,
            "regularMarketTime": 1_796_677_201_i64,
            "postMarketPrice": 348.80,
            "postMarketChange": -0.66,
            "postMarketChangePercent": -0.1888,
            "postMarketTime": 1_796_691_523_i64,
            "postMarketVolume": 200_u64,
        });
        let quote = parse_yahoo_quote(&post, "AAPL", "US");
        assert_eq!(quote.market_phase, "post");
        assert_eq!(quote.price, 348.80);
        assert_eq!(quote.change, -0.66);
        assert!((quote.change_pct - -0.1888).abs() < 0.00001);
        assert_eq!(quote.volume, 200);
        assert_eq!(quote.timestamp, 1_796_691_523);
    }
}
