use std::sync::Arc;
use chrono::{FixedOffset, Utc};
use tauri::State;
use crate::datasource::market::{MarketOverviewClient, assemble_regime_inputs};
use crate::datasource::market_clock::MarketSession;
use crate::db::{Database, MarketSnapshotRecord};
use crate::domain::MarketOverview;
use crate::market_regime::{assess_daily_market_regime, to_domain_regime};

/// 市场概览的建议轮询间隔(秒),按时段由 `market_clock` 给出。
///
/// 前端用它决定下一次刷新的排期。为什么不全靠 `market-session-changed` 事件:
/// 该事件只在时段**切换**时推送,应用启动时不会补发,所以需要这个命令做初始种子。
#[tauri::command]
pub fn get_overview_interval() -> u64 {
    MarketSession::current().overview_interval()
}

/// 市场概览聚合:总成交额 + 涨跌家数 + 行业/概念板块排名 + 市场环境分与情绪周期。
///
/// 各块数据来源独立(新浪成交额 + 东财涨跌分布与涨跌停/炸板池 + 东财行业/概念板块 +
/// 腾讯分时与双指数日K),任一失败只降级对应字段,面板整体不因单一数据源失败而消失。
///
/// `top_n` 由设置页配置(默认 5)。这里再夹一次区间而不是直接透传:
/// IPC 参数来自前端,不能假设它已经被界面校验过。
#[tauri::command]
pub async fn get_market_overview(
    direction: String,
    top_n: Option<usize>,
    client: State<'_, Arc<MarketOverviewClient>>,
    db: State<'_, Arc<Database>>,
) -> Result<MarketOverview, String> {
    let top_n = crate::datasource::market::clamp_top_n(top_n.unwrap_or(5));

    // 并行发起:各块共用 10s 超时 client。`breadth_and_regime` 分支先拿涨跌分布
    // （顺带确认最新交易日 qdate，周末/节假日/盘前同样对齐真实交易日），再并行拉取
    // 当日三池、缓存的历史底座与批量实时价，整体与板块榜/成交额完全重叠。
    let (turnover, (breadth_res, regime_bundle), industry, concept, turnover_cmp) = tokio::join!(
        client.fetch_total_turnover(),
        async {
            let breadth = client.fetch_market_breadth_snapshot().await;
            let bundle = client.fetch_regime_bundle(breadth.as_ref().ok()).await;
            (breadth, bundle)
        },
        client.fetch_sector_ranking("m:90+t:2", &direction, top_n),
        client.fetch_concept_ranking(&direction, top_n),
        client.fetch_turnover_comparison(),
    );

    // 概览面板每隔一分钟刷新一次；网络不通时这几块会一起失败，逐次记 warn
    // 会把日志刷成同一句话的复读机。每类失败五分钟只记一条。
    let turnover = turnover.unwrap_or_else(|e| {
        crate::logging::warn_throttled("market.turnover", || {
            format!("[market] 成交额获取失败,降级为 0: {}", e)
        });
        0.0
    });

    let (up, down, flat) = match &breadth_res {
        Ok(snap) => (snap.stats.up, snap.stats.down, snap.stats.flat),
        Err(e) => {
            crate::logging::warn_throttled("market.breadth", || {
                format!("[market] 涨跌家数获取失败,降级为 0: {}", e)
            });
            (0, 0, 0)
        }
    };

    let industry = industry.unwrap_or_else(|e| {
        crate::logging::warn_throttled("market.industry", || {
            format!("[market] 行业板块获取失败,降级为空: {}", e)
        });
        Vec::new()
    });

    let concept = concept.unwrap_or_else(|e| {
        crate::logging::warn_throttled("market.concept", || {
            format!("[market] 概念板块获取失败,降级为空: {}", e)
        });
        Vec::new()
    });

    let turnover_delta = turnover_cmp.map(|c| c.delta);
    let volume_ratio = turnover_cmp.and_then(|c| c.ratio);

    let regime = regime_bundle.map(|bundle| {
        let trade_date = bundle.trade_date;
        let historical_breadths = db
            .get_recent_market_breadths(trade_date, 10)
            .unwrap_or_else(|e| {
                crate::logging::warn_throttled("market.snapshots.read", || {
                    format!("[market] 读取历史广度快照失败: {}", e)
                });
                Default::default()
            });

        let inputs = assemble_regime_inputs(bundle, volume_ratio, historical_breadths);
        let assessed = assess_daily_market_regime(&inputs);

        // 有效全市场广度时落一份当日快照，从次日起补齐前5日历史广度给情绪周期使用。
        if assessed.facts.total_count >= 50 {
            if let Some(up_ratio) = assessed.facts.up_ratio {
                let record = MarketSnapshotRecord {
                    trade_date: assessed.trade_date,
                    total_count: assessed.facts.total_count,
                    up_count: assessed.facts.up_count,
                    down_count: assessed.facts.down_count,
                    up_ratio,
                    limit_up_count: assessed.facts.limit_up_count,
                    limit_down_count: assessed.facts.limit_down_count,
                    max_board: assessed.facts.max_board,
                    median_pct_chg: assessed.facts.median_pct_chg,
                    env_score: assessed.env_score.total_score,
                    sentiment_phase: assessed
                        .sentiment_cycle
                        .as_ref()
                        .map(|c| c.phase.as_str().to_string()),
                };
                if let Err(e) = db.upsert_market_snapshot(&record) {
                    crate::logging::warn_throttled("market.snapshots.write", || {
                        format!("[market] 写入每日市场快照失败: {}", e)
                    });
                }
            }
        }

        let cst = FixedOffset::east_opt(8 * 3600).expect("UTC+8 is valid");
        let updated_at = Utc::now().with_timezone(&cst).format("%H:%M").to_string();
        let is_intraday = !matches!(MarketSession::current(), MarketSession::Closed);
        to_domain_regime(&assessed, updated_at, is_intraday)
    });

    Ok(MarketOverview {
        turnover,
        turnover_delta,
        up,
        down,
        flat,
        industry,
        concept,
        regime,
    })
}
