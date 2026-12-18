use tauri::State;
use std::sync::Arc;
use crate::cache::QuoteCache;
use crate::datasource::DataSourceManager;
use crate::domain::{Quote, IndexQuote, Depth, MinuteData, KLineData};

#[tauri::command]
pub fn get_quotes(cache: State<'_, Arc<QuoteCache>>) -> Vec<Quote> {
    cache.get_all_quotes()
}

#[tauri::command]
pub fn get_indices(cache: State<'_, Arc<QuoteCache>>) -> Vec<IndexQuote> {
    cache.get_indices()
}

/// 单只标的的按需实时报价（供搜索临时预览未加自选标的时使用）。
/// 不写入 QuoteCache / SQLite，避免污染自选报价池；活跃源不支持该市场或失败时
/// 自动回退到支持该市场的其它注册源（例如活跃源为腾讯、预览美股/港股时走 Yahoo）。
pub(crate) async fn fetch_single_quote(
    manager: &DataSourceManager,
    code: &str,
    market: &str,
) -> Result<Option<Quote>, String> {
    let trimmed_code = code.trim();
    if trimmed_code.is_empty() {
        return Ok(None);
    }
    let normalized_market = market.trim().to_ascii_uppercase();
    let market_ref = if normalized_market.is_empty() {
        "CN"
    } else {
        normalized_market.as_str()
    };
    let codes = vec![trimmed_code.to_string()];

    let pick_match = |quotes: Vec<Quote>| -> Option<Quote> {
        let mut iter = quotes.into_iter();
        let first = iter.next()?;
        if first.code.eq_ignore_ascii_case(trimmed_code) {
            return Some(first);
        }
        iter.find(|q| q.code.eq_ignore_ascii_case(trimmed_code))
            .or(Some(first))
    };

    let active_name = manager.active_name();
    if let Some(source) = manager.get_source(&active_name) {
        if source.supports_market(market_ref) {
            match source.fetch_realtime(&codes, market_ref).await {
                Ok(quotes) => {
                    if let Some(matched) = pick_match(quotes) {
                        return Ok(Some(matched));
                    }
                    log::debug!(
                        "Single quote empty from active source {} for {}:{}",
                        active_name, market_ref, trimmed_code
                    );
                }
                Err(e) => {
                    crate::logging::warn_throttled(
                        &format!("quote.single:{}:{}", market_ref, trimmed_code),
                        || {
                            format!(
                                "Single quote fetch failed on active source {} ({}:{}): {}",
                                active_name, market_ref, trimmed_code, e
                            )
                        },
                    );
                }
            }
        }
    }

    for (name, source) in manager.all_sources() {
        if name == active_name || !source.supports_market(market_ref) {
            continue;
        }
        match source.fetch_realtime(&codes, market_ref).await {
            Ok(quotes) => {
                if let Some(matched) = pick_match(quotes) {
                    return Ok(Some(matched));
                }
            }
            Err(e) => {
                crate::logging::warn_throttled(
                    &format!("quote.single-fallback:{}:{}:{}", name, market_ref, trimmed_code),
                    || {
                        format!(
                            "单股报价回退数据源 {} 失败 ({}:{}): {}",
                            name, market_ref, trimmed_code, e
                        )
                    },
                );
            }
        }
    }

    Ok(None)
}

#[tauri::command]
pub async fn get_stock_quote(
    code: String,
    market: String,
    manager: State<'_, Arc<DataSourceManager>>,
) -> Result<Option<Quote>, String> {
    fetch_single_quote(manager.inner().as_ref(), &code, &market).await
}

#[tauri::command]
pub async fn get_depth(
    code: String,
    market: String,
    manager: State<'_, Arc<DataSourceManager>>,
) -> Result<Depth, String> {
    let source = manager.active_source().ok_or_else(|| {
        crate::logging::warn_throttled("quote.depth.no-source", || {
            "Depth fetch skipped: no active data source".to_string()
        });
        "No active data source".to_string()
    })?;
    source.fetch_depth(&code, &market).await.map_err(|e| {
        // 深度面板打开时 3s 拉一次：断网时逐次记 warn 会把日志刷满，
        // 同一个代码五分钟只记一条。失败原因仍原样交给面板显示。
        crate::logging::warn_throttled(&format!("quote.depth:{}:{}", market, code), || {
            format!("Depth fetch failed ({}:{}): {}", market, code, e)
        });
        e.to_string()
    })
}

#[tauri::command]
pub async fn get_intraday(
    code: String,
    market: String,
    manager: State<'_, Arc<DataSourceManager>>,
) -> Result<Vec<MinuteData>, String> {
    // 优先用活跃源；返回空时回退到备用源（如腾讯对北交所 bj 代码无分时数据）。
    let active_name = manager.active_name();
    if let Some(source) = manager.get_source(&active_name) {
        match source.fetch_minute_data(&code, &market).await {
            Ok(data) if !data.is_empty() => return Ok(data),
            Ok(_) => log::debug!(
                "Intraday empty from active source {} for {}:{}",
                active_name, market, code
            ),
            Err(e) => {
                // 活跃源报错以前被 `if let Ok` 吞掉，图表空白时日志里什么都没有
                crate::logging::warn_throttled(
                    &format!("quote.intraday:{}:{}", market, code),
                    || format!(
                        "Intraday fetch failed on active source {} ({}:{}): {}",
                        active_name, market, code, e
                    ),
                );
            }
        }
    }
    for (name, source) in manager.all_sources() {
        if name == active_name {
            continue;
        }
        match source.fetch_minute_data(&code, &market).await {
            Ok(data) if !data.is_empty() => return Ok(data),
            Ok(_) => {}
            Err(e) => crate::logging::warn_throttled(
                &format!("quote.intraday-fallback:{}:{}:{}", name, market, code),
                || format!("分时回退数据源 {} 失败: {}", name, e),
            ),
        }
    }
    log::debug!("No intraday data for {}:{} from any source", market, code);
    Ok(vec![])
}

#[tauri::command]
pub async fn get_kline(
    code: String,
    market: String,
    period: String,
    end_date: Option<String>,
    count: Option<u32>,
    manager: State<'_, Arc<DataSourceManager>>,
) -> Result<Vec<KLineData>, String> {
    // 优先用活跃源；仅返回单根 K 线时视为数据缺失（如腾讯对北交所仅返回当日），回退备用源。
    let active_name = manager.active_name();
    let mut active_result: Vec<KLineData> = Vec::new();
    if let Some(source) = manager.get_source(&active_name) {
        match source
            .fetch_kline(&code, &market, &period, end_date.as_deref(), count)
            .await
        {
            Ok(data) => {
                active_result = data;
                if active_result.len() >= 2 {
                    return Ok(active_result);
                }
                log::debug!(
                    "Kline {} from active source {} for {}:{} has {} bar(s), trying fallback",
                    period, active_name, market, code, active_result.len()
                );
            }
            Err(e) => {
                crate::logging::warn_throttled(
                    &format!("quote.kline:{}:{}:{}", market, code, period),
                    || format!(
                        "Kline {} fetch failed on active source {} ({}:{}): {}",
                        period, active_name, market, code, e
                    ),
                );
            }
        }
    }
    for (name, source) in manager.all_sources() {
        if name == active_name {
            continue;
        }
        match source
            .fetch_kline(&code, &market, &period, end_date.as_deref(), count)
            .await
        {
            Ok(data) if !data.is_empty() => return Ok(data),
            Ok(_) => {}
            Err(e) => crate::logging::warn_throttled(
                &format!("quote.kline-fallback:{}:{}:{}:{}", name, market, code, period),
                || format!("K线回退数据源 {} 失败: {}", name, e),
            ),
        }
    }
    // 回退失败时返回活跃源的结果（可能为空或单根）。
    Ok(active_result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::datasource::DataSource;
    use crate::domain::{AppError, StockBrief};
    use async_trait::async_trait;

    struct StubSource {
        id: &'static str,
        markets: &'static [&'static str],
        result: Result<Vec<Quote>, &'static str>,
    }

    fn sample_quote(code: &str, market: &str, name: &str, price: f64) -> Quote {
        Quote {
            code: code.to_string(),
            market: market.to_string(),
            name: name.to_string(),
            price,
            change: 0.5,
            change_pct: 1.2,
            open: price - 0.5,
            high: price + 0.2,
            low: price - 0.6,
            volume: 10000,
            turnover: 100000.0,
            turnover_rate: Some(1.5),
            timestamp: 1700000000,
            market_phase: "regular".to_string(),
            regular_change_pct: None,
            pre_market_change_pct: None,
            post_market_change_pct: None,
            overnight_change_pct: None,
        }
    }

    #[async_trait]
    impl DataSource for StubSource {
        fn name(&self) -> &str {
            self.id
        }

        fn display_name(&self) -> &str {
            self.id
        }

        fn supports_market(&self, market: &str) -> bool {
            self.markets
                .iter()
                .any(|m| m.eq_ignore_ascii_case(market))
        }

        async fn fetch_realtime(
            &self,
            _codes: &[String],
            _market: &str,
        ) -> Result<Vec<Quote>, AppError> {
            match &self.result {
                Ok(v) => Ok(v.clone()),
                Err(msg) => Err(AppError::Parse {
                    origin: self.id.to_string(),
                    message: (*msg).to_string(),
                }),
            }
        }

        async fn fetch_indices(&self) -> Result<Vec<IndexQuote>, AppError> {
            Ok(vec![])
        }

        async fn search(&self, _keyword: &str, _market: &str) -> Result<Vec<StockBrief>, AppError> {
            Ok(vec![])
        }

        async fn health_check(&self) -> Result<bool, AppError> {
            Ok(true)
        }
    }

    #[tokio::test]
    async fn single_quote_prefers_active_source() {
        let mut manager = DataSourceManager::new();
        manager.register(Box::new(StubSource {
            id: "tencent",
            markets: &["CN"],
            result: Ok(vec![sample_quote("sh600519", "CN", "贵州茅台", 1500.0)]),
        }));
        manager.register(Box::new(StubSource {
            id: "sina",
            markets: &["CN"],
            result: Ok(vec![sample_quote("sh600519", "CN", "贵州茅台", 1499.0)]),
        }));

        let quote = fetch_single_quote(&manager, "sh600519", "CN")
            .await
            .unwrap()
            .expect("should return quote from active source");
        assert_eq!(quote.price, 1500.0);
    }

    #[tokio::test]
    async fn single_quote_falls_back_when_active_lacks_market_or_fails() {
        let mut manager = DataSourceManager::new();
        manager.register(Box::new(StubSource {
            id: "tencent",
            markets: &["CN"],
            result: Err("boom"),
        }));
        manager.register(Box::new(StubSource {
            id: "yahoo_tdx",
            markets: &["CN", "HK", "US"],
            result: Ok(vec![sample_quote("AAPL", "US", "Apple", 210.5)]),
        }));

        // 活跃源不支持 US，直接跳过并回退到 yahoo_tdx
        let us = fetch_single_quote(&manager, "AAPL", "us")
            .await
            .unwrap()
            .expect("US fallback quote");
        assert_eq!(us.code, "AAPL");
        assert_eq!(us.price, 210.5);

        // 活跃源 CN 报错时也会回退到备用源
        let cn = fetch_single_quote(&manager, "sh600519", "CN")
            .await
            .unwrap()
            .expect("CN fallback quote");
        assert_eq!(cn.price, 210.5);
    }

    #[tokio::test]
    async fn single_quote_returns_none_for_empty_code_or_no_match() {
        let mut manager = DataSourceManager::new();
        manager.register(Box::new(StubSource {
            id: "tencent",
            markets: &["CN"],
            result: Ok(vec![]),
        }));

        assert!(fetch_single_quote(&manager, "  ", "CN").await.unwrap().is_none());
        assert!(fetch_single_quote(&manager, "sh600519", "CN").await.unwrap().is_none());
    }
}
