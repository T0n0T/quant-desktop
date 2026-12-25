// src/types/index.ts
export interface Quote {
  code: string;
  market: string;
  name: string;
  price: number;
  change: number;
  change_pct: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  turnover: number;
  turnover_rate: number | null;
  timestamp: number;
  market_phase: 'pre' | 'pre_no_data' | 'regular' | 'post' | 'post_no_data' | 'overnight' | 'overnight_no_data' | 'closed';
  regular_change_pct?: number | null;
  pre_market_change_pct?: number | null;
  post_market_change_pct?: number | null;
  /** 夜盘涨跌幅（23/5 的 Overnight Trading Session），独立于常规收盘。 */
  overnight_change_pct?: number | null;
}

export interface IndexQuote {
  code: string;
  name: string;
  price: number;
  change: number;
  change_pct: number;
  volume: number;
  turnover: number;
}

export interface StockBrief {
  code: string;
  market: string;
  name: string;
  category: string;
}

/** 详情面板展示标的：自选股（WatchItem，带 id）或搜索临时预览（无 id） */
export interface StockTarget {
  code: string;
  market: string;
  name: string;
  id?: number;
}

export interface SectorItem {
  code: string;
  name: string;
  change_pct: number;
  /** 板块内涨幅最高的成分股(涨幅榜用) */
  leader_name: string | null;
  leader_pct: number | null;
  /** 板块内跌幅最深的成分股(跌幅榜用) */
  laggard_name: string | null;
  laggard_pct: number | null;
}

export interface DailyLimitPoint {
  trade_date: string;
  limit_up_count: number;
  max_board: number;
}

export interface MarketRegimeFacts {
  total_count: number;
  up_count: number;
  down_count: number;
  /** 上涨占比 (0.0–1.0) */
  up_ratio: number | null;
  /** 平均涨跌幅 (%)，由涨跌分桶近似 */
  avg_pct_chg: number | null;
  /** 中位涨跌幅 (%)，由涨跌分桶插值近似 */
  median_pct_chg: number | null;
  /** 涨超 3% 占比 (0–100) */
  strong_up_pct: number | null;
  /** 跌超 3% 占比 (0–100) */
  strong_down_pct: number | null;
  /** 站上 MA20 占比 (0–100)，缺失时后端按 50 中性计 */
  above_ma20_pct: number | null;
  limit_up_count: number;
  limit_down_count: number;
  broken_limit_count: number;
  /** 封板率 (0.0–1.0) */
  seal_rate: number | null;
  max_board: number;
  /** 跨日晋级率 (0.0–1.0)，昨日涨停池 >= 10 才计算 */
  promo_rate: number | null;
  prev_limit_up_count: number | null;
  promoted_count: number | null;
  /** 昨日涨停股今日实时平均涨跌幅 (%) */
  prev_limit_up_premium: number | null;
  csi300_index_score: number | null;
  cn2000_index_score: number | null;
}

export type MarketEnvState5 = 'strong' | 'lean_strong' | 'range' | 'lean_weak' | 'weak';
export type SentimentPhase = 'launch' | 'diffuse' | 'climax' | 'ebb';

export interface MarketRegime {
  trade_date: string;
  updated_at: string;
  is_intraday: boolean;

  total_score: number;
  profit_score: number;
  speculation_score: number;
  resilience_score: number;
  trend_score: number;
  state_5: MarketEnvState5;
  state_label: string;
  compat_env: 'strong' | 'neutral' | 'weak';

  /** 今日 / 昨日同期成交额量比（盘前/休市缺失为 null） */
  volume_ratio: number | null;
  /** 六维雷达参考维：量能分 (0–100，不计入总分权重) */
  volume_score: number;
  /** 六维雷达参考维：接力质量分 (0–100，不计入总分权重) */
  relay_score: number;

  sentiment_phase: SentimentPhase | null;
  sentiment_label: string | null;
  can_trade: boolean;
  weak_vetoed: boolean;
  prev_cold: boolean;
  breadth_note: string;
  limit_up_ma5: number | null;
  above_ma5: boolean | null;
  board_chg: number | null;
  trailing_limits: DailyLimitPoint[];

  facts: MarketRegimeFacts;
}

export interface MarketOverview {
  turnover: number;
  /** 较上一交易日同一时点的成交额增量(元):正=放量,负=缩量;盘前/休市时为 null */
  turnover_delta: number | null;
  up: number;
  down: number;
  flat: number;
  industry: SectorItem[];
  concept: SectorItem[];
  /** 市场环境分与短线情绪周期；核心广度与池均不可用时为 null */
  regime: MarketRegime | null;
}

export interface WatchItem {
  id: number;
  code: string;
  market: string;
  name: string;
  added_at: string;
  /** 是否参与行情条滚动播报。新增自选默认 true。 */
  ticker_enabled: boolean;
  /** 行情条轮播位次。与分组无关 —— 播报范围是跨分组的扁平列表。 */
  ticker_order: number;
}

export interface WatchGroup {
  id: number;
  name: string;
  sort_order: number;
  created_at: string;
  /** 组内成员的自选 id，按组内顺序。 */
  watch_ids: number[];
}

/** 导入时提交的一行。两列都可以为空 —— 填一个就够，后端按代码或名称匹配。 */
export interface ImportEntry {
  code: string;
  name: string;
}

/** 导入的逐行结果，顺序与提交的行一致。 */
export interface ImportRowResult {
  /** 提交时的行号（1 起），用来对回 CSV 里的那一行 */
  line: number;
  /** added = 已加入；exists = 已在所选分组；failed = 失败 */
  status: 'added' | 'exists' | 'failed';
  /** 原始输入，失败时回显 */
  input: string;
  code: string | null;
  name: string | null;
  market: string | null;
  /** 失败原因或补充说明 */
  message: string | null;
}

/**
 * 自选表的一次性全量状态。分组标签栏切换是纯本地过滤 —— 若分组与成员分两次
 * 拉取，切换时必然出现「分组已到、成员还没到」的中间态。
 *
 * 多归属模型：`items` 是全局股票池（一只股票只入池一次），`groups[].watch_ids`
 * 是 (分组, 股票) 多对多关联，同一只股票可以出现在多个分组里。
 */
export interface WatchlistSnapshot {
  items: WatchItem[];
  groups: WatchGroup[];
  /** 展示顺序最靠前的分组。新建自选在未指定分组时落进这里。 */
  default_group_id: number;
}

export interface Level {
  price: number;
  volume: number;
}

export interface Depth {
  code: string;
  bids: Level[];
  asks: Level[];
}

export interface MinuteData {
  /** 分钟时间戳 `YYYY-MM-DD HH:mm`（后端保证带日期，分时图据此切出当前交易日） */
  time: string;
  price: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  avg_price: number;
}

export interface KLineData {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
}

/** 分时图与行情条迷你分时共用的标准化 bar（与图表库解耦，timestamp 为本地墙钟毫秒）。 */
export interface ChartBar {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  turnover?: number;
  avgPrice?: number;
}

/** K 线图内部使用的标准化 bar（time 为市场壁钟伪 UTC 秒数，与 lightweight-charts / oakscriptjs 对齐）。 */
export interface KLineBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type PeriodType =
  | 'minute'
  | '1min'
  | '5min'
  | '15min'
  | '30min'
  | '60min'
  | 'daily'
  | 'weekly'
  | 'monthly';

/** K 线副图指标（支持四选多，0–4 个独立窗格任意开关）。 */
export type SubIndicatorType = 'VOL' | 'MACD' | 'KDJ' | 'RSI';

/** 主图内置叠加指标 — 均线 / 布林通道 */
export type MainOverlayType = 'MA' | 'BOLL';

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  release_date: string;
  notes: string;
  release_url: string;
  download_size: number | null;
}
