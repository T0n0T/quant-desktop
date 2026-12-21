use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::Emitter;
use crate::domain::{Quote, IndexQuote};
use crate::datasource::market_clock::MarketSession;

/// 行情快照落库最小间隔：盘中 2 秒轮询只在内存中更新并推送前端，
/// 落 SQLite 降频到 45 秒一次（首轮仍立即落盘，退出时强制刷盘），
/// 相比每 2 秒一次事务可将日写盘频次降低约 20 倍。
const QUOTE_PERSIST_INTERVAL: Duration = Duration::from_secs(45);

/// Quote cache (in-memory + throttled SQLite write-behind)
pub struct QuoteCache {
    quotes: Mutex<HashMap<String, CachedQuote>>,
    indices: Mutex<Vec<IndexQuote>>,
    persist_state: Mutex<PersistBuffer>,
    shutting_down: AtomicBool,
    db: Arc<crate::db::Database>,
}

struct PersistBuffer {
    pending: HashMap<String, Quote>,
    last_persisted_at: Option<Instant>,
}

struct CachedQuote {
    data: Quote,
    _cached_at: Instant,
}

fn quotes_for_watchlist(
    quotes: Vec<Quote>,
    watchlist_keys: &std::collections::HashSet<(String, String)>,
) -> Vec<Quote> {
    quotes
        .into_iter()
        .filter(|quote| watchlist_keys.contains(&(quote.market.clone(), quote.code.clone())))
        .collect()
}

impl QuoteCache {
    pub fn new(db: Arc<crate::db::Database>) -> Self {
        Self {
            quotes: Mutex::new(HashMap::new()),
            indices: Mutex::new(Vec::new()),
            persist_state: Mutex::new(PersistBuffer {
                pending: HashMap::new(),
                last_persisted_at: None,
            }),
            shutting_down: AtomicBool::new(false),
            db,
        }
    }

    /// Restore cache from SQLite (called on startup)
    pub fn restore_from_db(&self) {
        let cached = match self.db.get_cached_quotes() {
            Ok(cached) => cached,
            Err(e) => {
                // 恢复失败不影响运行（首次启动也没有缓存），但必须留痕 ——
                // 否则「启动后行情空白一下」在日志里完全看不出原因。
                log::warn!("Failed to restore quote cache from DB: {}", e);
                return;
            }
        };
        let count = cached.len();
        {
            let mut quotes = self.quotes.lock().unwrap_or_else(|e| e.into_inner());
            let now = std::time::Instant::now();
            for q in cached {
                let key = format!("{}:{}", q.market, q.code);
                quotes.insert(
                    key,
                    CachedQuote {
                        data: q,
                        _cached_at: now,
                    },
                );
            }
        }
        // 放出锁再写日志：日志后端可能因为轮转而做文件 IO，不该占着缓存锁。
        if count > 0 {
            log::info!("Restored {} cached quotes from DB", count);
        }
    }

    /// Update in-memory cache only (fast, no I/O)
    pub fn update_quotes_memory(&self, quotes: &[Quote]) {
        let mut cache = self.quotes.lock().unwrap_or_else(|e| e.into_inner());
        let now = std::time::Instant::now();
        for q in quotes {
            let key = format!("{}:{}", q.market, q.code);
            cache.insert(
                key,
                CachedQuote {
                    data: q.clone(),
                    _cached_at: now,
                },
            );
        }
    }

    /// Persist quotes to SQLite (call via spawn_blocking to avoid blocking tokio)
    pub fn persist_quotes(&self, quotes: &[Quote]) {
        if quotes.is_empty() {
            return;
        }
        if let Err(e) = self.db.cache_quotes(quotes) {
            crate::logging::warn_throttled("cache.persist_quotes", || {
                format!("Failed to persist quotes to DB: {}", e)
            });
        }
    }

    /// 将最新报价合并进待落盘缓冲区，并在达到节流间隔（或首次落盘）时取出整批。
    fn queue_and_take_due_persist(&self, quotes: &[Quote], now: Instant) -> Option<Vec<Quote>> {
        if self.shutting_down.load(Ordering::Acquire) || quotes.is_empty() {
            return None;
        }
        let mut state = self.persist_state.lock().unwrap_or_else(|e| e.into_inner());
        for q in quotes {
            let key = format!("{}:{}", q.market, q.code);
            state.pending.insert(key, q.clone());
        }
        let due = match state.last_persisted_at {
            None => true,
            Some(last) => now.saturating_duration_since(last) >= QUOTE_PERSIST_INTERVAL,
        };
        if !due || state.pending.is_empty() {
            return None;
        }
        state.last_persisted_at = Some(now);
        Some(state.pending.drain().map(|(_, q)| q).collect())
    }

    /// 退出或更新重启前调用：停止后续后台落盘，把缓冲区中尚未写盘的报价刷入 SQLite
    /// 并执行 WAL checkpoint，避免在途写盘事务被 `exit(0)` 截断。
    pub fn flush_on_shutdown(&self) {
        self.shutting_down.store(true, Ordering::Release);
        let batch: Vec<Quote> = {
            let mut state = self.persist_state.lock().unwrap_or_else(|e| e.into_inner());
            state.last_persisted_at = Some(Instant::now());
            state.pending.drain().map(|(_, q)| q).collect()
        };
        if !batch.is_empty() {
            if let Err(e) = self.db.cache_quotes(&batch) {
                log::warn!("Failed to flush {} pending quotes on shutdown: {}", batch.len(), e);
            } else {
                log::info!("Flushed {} pending cached quotes on shutdown", batch.len());
            }
        }
        if let Err(e) = self.db.checkpoint_wal() {
            log::warn!("Failed to checkpoint WAL on shutdown: {}", e);
        }
    }

    /// 若更新安装失败且进程未退出，恢复后续后台节流落盘。
    pub fn cancel_shutdown(&self) {
        self.shutting_down.store(false, Ordering::Release);
    }

    /// Update cache with fresh quotes (combines memory update + best-effort DB write)
    /// Prefer update_quotes_memory + spawn_blocking persist_quotes in async contexts.
    pub fn update_quotes(&self, quotes: &[Quote]) {
        self.update_quotes_memory(quotes);
        // Best-effort sync write — use update_quotes_memory + spawn_blocking persist_quotes
        // in async contexts to avoid blocking tokio worker threads.
        self.persist_quotes(quotes);
    }

    /// Get all cached quotes
    pub fn get_all_quotes(&self) -> Vec<Quote> {
        let cache = self.quotes.lock().unwrap_or_else(|e| e.into_inner());
        cache.values().map(|c| c.data.clone()).collect()
    }

    /// Update indices
    pub fn update_indices(&self, indices: Vec<IndexQuote>) {
        *self.indices.lock().unwrap_or_else(|e| e.into_inner()) = indices;
    }

    /// Get cached indices
    pub fn get_indices(&self) -> Vec<IndexQuote> {
        self.indices.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Snapshot current prices (code→price) for change detection
    pub fn get_price_snapshot(&self) -> HashMap<String, f64> {
        let cache = self.quotes.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .iter()
            .map(|(k, v)| (k.clone(), v.data.price))
            .collect()
    }
}

// ── Adaptive polling constants ──

/// Number of probes at session start to detect if market is actually open
const PROBE_COUNT: u32 = 3;
/// Interval used during probing phase (seconds)
const PROBE_INTERVAL: u64 = 2;
/// Number of consecutive unchanged polls before switching to idle
const STREAK_THRESHOLD: u32 = 10;
/// Idle polling interval when market is detected as closed (seconds)
const IDLE_INTERVAL: u64 = 30;

/// Adaptive polling state machine — detects holidays via price stasis
#[derive(Debug, Clone, Copy, PartialEq)]
enum PollingState {
    /// Probing at session start to determine if market is actually open
    Probing { remaining: u32 },
    /// Market is open, normal frequency. Tracks consecutive unchanged polls.
    Normal { unchanged_streak: u32 },
    /// Market detected as closed (holiday), throttled to idle frequency.
    Idle,
}

impl PollingState {
    fn new() -> Self {
        Self::Probing { remaining: PROBE_COUNT }
    }

    /// Reset to probing when entering a trading session
    fn on_session_enter(&mut self) {
        *self = Self::Probing { remaining: PROBE_COUNT };
    }

    /// Update state based on fetch result. Returns the interval for the next cycle.
    fn update(&mut self, prices_changed: bool, session: MarketSession) -> u64 {
        match self {
            Self::Probing { remaining } => {
                if prices_changed {
                    log::info!("Probe detected price change — market is open");
                    *self = Self::Normal { unchanged_streak: 0 };
                    return session.recommended_interval();
                }
                *remaining -= 1;
                if *remaining == 0 {
                    log::info!("All probes returned no price change — switching to idle (holiday/closure)");
                    *self = Self::Idle;
                    return IDLE_INTERVAL;
                }
                PROBE_INTERVAL
            }
            Self::Normal { unchanged_streak } => {
                if prices_changed {
                    *unchanged_streak = 0;
                } else {
                    *unchanged_streak += 1;
                    if *unchanged_streak >= STREAK_THRESHOLD {
                        log::info!(
                            "{} consecutive polls with no price change — switching to idle",
                            *unchanged_streak
                        );
                        *self = Self::Idle;
                        return IDLE_INTERVAL;
                    }
                }
                session.recommended_interval()
            }
            Self::Idle => {
                if prices_changed {
                    log::info!("Price change detected in idle mode — resuming normal polling");
                    *self = Self::Normal { unchanged_streak: 0 };
                    return session.recommended_interval();
                }
                IDLE_INTERVAL
            }
        }
    }
}

/// Outcome of a fetch cycle — indicates whether quote prices changed vs the cache
struct FetchOutcome {
    prices_changed: bool,
}

/// Background polling scheduler
pub struct Scheduler;

impl Scheduler {
    /// Spawn the global polling loop in a background tokio task.
    ///
    /// 不接收轮询间隔参数：节奏由 `market_clock`(按时段给出基准) 与下面的自适应
    /// 状态机(probe → normal → idle) 共同决定，没有用户可配的基准值。
    pub fn spawn(
        data_manager: Arc<crate::datasource::DataSourceManager>,
        cache: Arc<QuoteCache>,
        db: Arc<crate::db::Database>,
        app_handle: tauri::AppHandle,
    ) {
        tauri::async_runtime::spawn(async move {
            let mut last_session = MarketSession::current();
            let mut state = PollingState::new();
            let mut next_foreign_quote_fetch = std::time::Instant::now();

            // Fetch guard — prevents concurrent fetch_once calls from the two loops
            let fetching = Arc::new(AtomicBool::new(false));

            // Background wakeup listener — triggered on datasource switch for immediate refresh.
            // Each fetch is spawned as a separate task so a single panic (e.g. from
            // a poisoned Mutex or serialization error) doesn't kill the listener.
            // Subsequent datasource switches would otherwise be ignored until the
            // next timed poll cycle.
            let dm_wake = data_manager.clone();
            let c_wake = cache.clone();
            let d_wake = db.clone();
            let ah_wake = app_handle.clone();
            let fg_wake = fetching.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    dm_wake.wakeup.notified().await;
                    let dm = dm_wake.clone();
                    let c = c_wake.clone();
                    let d = d_wake.clone();
                    let ah = ah_wake.clone();
                    let fg = fg_wake.clone();
                    let handle = tauri::async_runtime::spawn(async move {
                        Self::fetch_once(&dm, &c, &d, &ah, &fg, true, true).await
                    });
                    if let Err(join_err) = handle.await {
                        log::warn!("Wakeup fetch task panicked: {}", join_err);
                    }
                }
            });

            loop {
                // ── Session transition handling ──
                let session = MarketSession::current();
                if session != last_session {
                    let is_trading_enter = matches!(
                        (last_session, session),
                        (MarketSession::PreOpen, MarketSession::MorningTrade)
                            | (MarketSession::LunchBreak, MarketSession::AfternoonTrade)
                    );

                    if is_trading_enter {
                        state.on_session_enter();
                        log::info!(
                            "Entering trading session ({:?}), starting probe",
                            session
                        );
                    }

                    last_session = session;
                    if let Err(e) = app_handle.emit("market-session-changed", serde_json::json!({
                        "session": session.name(),
                        "interval_secs": session.recommended_interval(),
                        "overview_interval_secs": session.overview_interval(),
                    })) {
                        log::warn!("Failed to emit market-session-changed: {}", e);
                    }
                }

                // ── Fetch data ──
                let include_foreign = std::time::Instant::now() >= next_foreign_quote_fetch;
                let outcome = Self::fetch_once(
                    &data_manager,
                    &cache,
                    &db,
                    &app_handle,
                    &fetching,
                    false,
                    include_foreign,
                )
                .await;
                if include_foreign {
                    next_foreign_quote_fetch = std::time::Instant::now() + Duration::from_secs(60);
                }

                // ── Adaptive interval ──
                // Adaptive polling (probe → normal → idle) is only used during
                // MorningTrade and AfternoonTrade sessions. During PreOpen,
                // LunchBreak, and Closed, prices are expected to be static, so
                // we skip the state machine and use the fixed recommended interval.
                let in_trading = matches!(session, MarketSession::MorningTrade | MarketSession::AfternoonTrade);
                let new_interval = match (outcome, in_trading) {
                    (Some(o), true) => state.update(o.prices_changed, session),
                    _ => session.recommended_interval(),
                };

                // Use sleep instead of interval to avoid the "immediate first tick"
                // problem. tokio::time::interval fires immediately when created,
                // which causes a burst of polls on every state transition —
                // creating an oscillation between idle and normal modes.
                // sleep always waits the full duration before resuming.
                tokio::time::sleep(Duration::from_secs(new_interval)).await;
            }
        });
    }

    /// Run one fetch cycle. Returns `FetchOutcome` with price-change info,
    /// or `None` if no quote data was fetched (empty watchlist, error, closed market).
    async fn fetch_once(
        manager: &crate::datasource::DataSourceManager,
        cache: &Arc<QuoteCache>,
        db: &std::sync::Arc<crate::db::Database>,
        app_handle: &tauri::AppHandle,
        fetching: &AtomicBool,
        force: bool,
        include_foreign: bool,
    ) -> Option<FetchOutcome> {
        // Skip if a fetch is already in progress (prevents duplicate API calls)
        if fetching.swap(true, Ordering::AcqRel) {
            return None;
        }
        let _guard = FetchGuard(fetching);

        let session = MarketSession::current();

        // 1. Get watchlist codes
        let db_for_codes = db.clone();
        let codes = match tokio::task::spawn_blocking(move || db_for_codes.get_watch_codes()).await
        {
            Ok(Ok(c)) if !c.is_empty() => c,
            Ok(Ok(_)) => {
                Self::fetch_and_emit_indices(manager, cache, app_handle).await;
                return None;
            }
            Ok(Err(e)) => {
                log::warn!("Failed to read watchlist from DB: {}", e);
                Self::fetch_and_emit_indices(manager, cache, app_handle).await;
                return None;
            }
            Err(join_err) => {
                log::warn!("spawn_blocking join error for get_watch_codes: {}", join_err);
                Self::fetch_and_emit_indices(manager, cache, app_handle).await;
                return None;
            }
        };

        // 2. Group by market. Foreign markets use a slower independent cadence
        // so the A-share two-second poll does not hammer Yahoo Finance.
        let mut market_codes = std::collections::HashMap::<String, Vec<String>>::new();
        for (code, market) in &codes {
            let market = market.to_ascii_uppercase();
            if matches!(market.as_str(), "CN" | "HK" | "US") {
                market_codes.entry(market).or_default().push(code.clone());
            }
        }
        let watchlist_keys: std::collections::HashSet<(String, String)> = market_codes
            .iter()
            .flat_map(|(market, codes)| {
                codes
                    .iter()
                    .map(move |code| (market.clone(), code.clone()))
            })
            .collect();

        // 3. When market is Closed (after 15:00 or weekend), emit cached quotes
        //    immediately for instant display (if cache fully covers the watchlist),
        //    then fall through to the API so the frontend receives the latest
        //    closing data — consistent with how indices are always refreshed.
        if session == MarketSession::Closed && !force {
            let cached = cache.get_all_quotes();
            if !cached.is_empty() {
                // Only require foreign quotes when this cycle is due to refresh them.
                let required = market_codes
                    .iter()
                    .filter(|(market, _)| *market == "CN" || include_foreign)
                    .flat_map(|(market, codes)| {
                        codes.iter().map(move |code| (code.as_str(), market.as_str()))
                    });
                let all_cached = required.into_iter().all(|(code, market)| {
                    cached.iter().any(|q| q.code == code && q.market == market)
                });
                if all_cached {
                    // Emit cached data first so the UI appears instantly; the
                    // subsequent API fetch will overwrite with fresher data.
                    if let Err(e) = app_handle.emit("quotes-updated", &cached) {
                        log::warn!("Failed to emit quotes-updated (cached): {}", e);
                    }
                } else {
                    log::info!("Cache incomplete during closed market — fetching to backfill missing stocks");
                }
            } else {
                log::info!("Cache empty during closed market — fetching to populate");
            }
            // Fall through to fetch from API so quotes receive the latest
            // closing data, consistent with how indices are always refreshed.
        }

        let cn_keys: std::collections::HashSet<String> = market_codes
            .get("CN")
            .into_iter()
            .flatten()
            .map(|code| format!("CN:{code}"))
            .collect();
        let mut prices_before = cache.get_price_snapshot();
        prices_before.retain(|key, _| cn_keys.contains(key));
        let mut cn_changed = None;
        if let Some(source) = manager.active_source() {
            for market in ["CN", "HK", "US"] {
                if market != "CN" && !include_foreign {
                    continue;
                }
                let Some(codes_for_market) = market_codes.get(market) else {
                    continue;
                };
                if codes_for_market.is_empty() || !source.supports_market(market) {
                    continue;
                }
                match source.fetch_realtime(codes_for_market, market).await {
                    Ok(quotes) => {
                        cache.update_quotes_memory(&quotes);
                        if !quotes.is_empty() {
                            // The frontend treats each event as a complete snapshot.  Keep
                            // quotes from the other markets when CN/HK/US are fetched on
                            // separate cadences.
                            let snapshot =
                                quotes_for_watchlist(cache.get_all_quotes(), &watchlist_keys);
                            if let Err(e) = app_handle.emit("quotes-updated", &snapshot) {
                                log::warn!("Failed to emit quotes-updated: {}", e);
                            }
                            if let Some(batch) =
                                cache.queue_and_take_due_persist(&quotes, Instant::now())
                            {
                                let cache_for_persist = cache.clone();
                                tokio::task::spawn_blocking(move || {
                                    cache_for_persist.persist_quotes(&batch);
                                });
                            }
                        }
                        if market == "CN" {
                            cn_changed = Some(Self::any_price_changed(&prices_before, &quotes));
                        }
                    }
                    Err(e) => {
                        crate::logging::warn_throttled(
                            &format!("scheduler.quotes.{}", market.to_ascii_lowercase()),
                            || format!("{} quote fetch failed (will retry): {}", market, e),
                        );
                        if market == "CN" {
                            let cached = cache.get_all_quotes();
                            if !cached.is_empty() {
                                if let Err(e) = app_handle.emit("quotes-updated", &cached) {
                                    log::warn!("Failed to emit quotes-updated (fallback): {}", e);
                                }
                            }
                        }
                    }
                }
            }
        }

        Self::fetch_and_emit_indices(manager, cache, app_handle).await;
        cn_changed.map(|prices_changed| FetchOutcome { prices_changed })
    }

    /// Check whether any quote price differs from the snapshot.
    /// Uses a small epsilon (0.001) instead of f64::EPSILON because the stock
    /// API may return values with slightly different floating-point representation
    /// across backend servers (e.g. 3250.68 vs 3250.680000000001).
    const PRICE_CHANGE_EPSILON: f64 = 0.001;

    fn any_price_changed(snapshot: &std::collections::HashMap<String, f64>, quotes: &[crate::domain::Quote]) -> bool {
        if snapshot.is_empty() {
            return true;
        }
        for q in quotes {
            let key = format!("{}:{}", q.market, q.code);
            match snapshot.get(&key) {
                Some(&prev_price) if (prev_price - q.price).abs() > Self::PRICE_CHANGE_EPSILON => return true,
                Some(_) => {} // same price (within tolerance)
                None => return true, // new stock added
            }
        }
        if snapshot.len() != quotes.len() {
            return true;
        }
        false
    }

    async fn fetch_and_emit_indices(
        manager: &crate::datasource::DataSourceManager,
        cache: &Arc<QuoteCache>,
        app_handle: &tauri::AppHandle,
    ) {
        if let Some(source) = manager.active_source() {
            match source.fetch_indices().await {
                Ok(fresh) => {
                    let prev = cache.get_indices();
                    let changed = prev.len() != fresh.len()
                        || !fresh.iter().zip(&prev).all(|(n, p)| {
                            n.code == p.code
                                && n.price == p.price
                                && n.change == p.change
                                && n.change_pct == p.change_pct
                        });
                    cache.update_indices(fresh);
                    if changed {
                        let current = cache.get_indices();
                        if let Err(e) = app_handle.emit("indices-updated", &current) {
                            log::warn!("Failed to emit indices-updated: {}", e);
                        }
                    } else {
                        log::debug!("Indices unchanged, skipping emit");
                    }
                }
                Err(e) => crate::logging::warn_throttled("scheduler.indices", || {
                    format!("Index fetch failed: {}", e)
                }),
            }
        }
    }
}

/// RAII guard that clears the fetch-in-progress flag on drop.
struct FetchGuard<'a>(&'a AtomicBool);

impl<'a> Drop for FetchGuard<'a> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn quote(market: &str, code: &str) -> Quote {
        Quote {
            code: code.to_string(),
            market: market.to_string(),
            name: code.to_string(),
            price: 1.0,
            change: 0.0,
            change_pct: 0.0,
            open: 1.0,
            high: 1.0,
            low: 1.0,
            volume: 0,
            turnover: 0.0,
            turnover_rate: None,
            timestamp: 0,
            market_phase: "regular".to_string(),
            regular_change_pct: None,
            pre_market_change_pct: None,
            post_market_change_pct: None,
            overnight_change_pct: None,
        }
    }

    #[test]
    fn quote_snapshot_keeps_all_watched_markets_and_drops_stale_rows() {
        let keys = HashSet::from([
            ("CN".to_string(), "sh600519".to_string()),
            ("HK".to_string(), "0700.HK".to_string()),
        ]);
        let snapshot = quotes_for_watchlist(
            vec![
                quote("CN", "sh600519"),
                quote("HK", "0700.HK"),
                quote("US", "AAPL"),
            ],
            &keys,
        );

        assert_eq!(snapshot.len(), 2);
        assert!(snapshot.iter().any(|q| q.market == "CN"));
        assert!(snapshot.iter().any(|q| q.market == "HK"));
        assert!(!snapshot.iter().any(|q| q.market == "US"));
    }

    #[test]
    fn quote_persist_is_throttled_and_flushed_on_shutdown() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "quant-desktop-cache-test-{}-{}",
            std::process::id(),
            nanos
        ));
        let db = Arc::new(crate::db::Database::open(dir.clone()).unwrap());
        db.add_watch("sh600519", "CN", "贵州茅台", &[]).unwrap();
        let cache = QuoteCache::new(db.clone());

        let t0 = Instant::now();
        // 首次拉到行情立即返回待落盘批次
        let mut q1 = quote("CN", "sh600519");
        q1.price = 1500.0;
        let first = cache.queue_and_take_due_persist(&[q1], t0);
        assert_eq!(first.as_ref().map(|v| v.len()), Some(1));
        cache.persist_quotes(&first.unwrap());

        // 节流窗口（45s）内只合并进缓冲区，不触发落盘
        let mut q2 = quote("CN", "sh600519");
        q2.price = 1505.0;
        assert!(cache
            .queue_and_take_due_persist(&[q2], t0 + Duration::from_secs(10))
            .is_none());

        let mut q3 = quote("CN", "sh600519");
        q3.price = 1512.5;
        assert!(cache
            .queue_and_take_due_persist(&[q3], t0 + Duration::from_secs(20))
            .is_none());

        // 退出刷盘应把最新合并值写入 SQLite，并禁止后续后台再出队
        cache.flush_on_shutdown();
        let restored = db.get_cached_quotes().unwrap();
        assert_eq!(restored.len(), 1);
        assert!((restored[0].price - 1512.5).abs() < 1e-6);

        let mut q4 = quote("CN", "sh600519");
        q4.price = 1520.0;
        assert!(cache
            .queue_and_take_due_persist(&[q4.clone()], t0 + Duration::from_secs(120))
            .is_none());

        // 取消退出状态后恢复正常节流落盘
        cache.cancel_shutdown();
        let after_cancel = cache.queue_and_take_due_persist(&[q4], t0 + Duration::from_secs(120));
        assert_eq!(after_cancel.as_ref().map(|v| v.len()), Some(1));

        drop(cache);
        drop(db);
        std::fs::remove_dir_all(&dir).ok();
    }
}
