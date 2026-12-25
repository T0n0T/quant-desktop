// src/utils/klineTime.ts
//
// K 线与分时图的时间戳换算（与图表库解耦）。
//
// lightweight-charts 始终按 UTC 解释数字型 `UTCTimestamp`（秒）。
// 本项目各数据源返回的日期/时刻字符串本身就是市场壁钟时间（A/港股为 UTC+8，
// 美股为美东壁钟），因此统一按 `Date.UTC(y, mo - 1, day, h, mi, s) / 1000`
// 编为「壁钟伪 UTC 秒数」传入图表：无论本机处于何种时区，横轴、十字线与
// 前向翻页 `endDate` 都能精确还原原始市场钟点，不出现 8 小时偏移。

const YMD_HMS = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/;
const COMPACT_12 = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/;
const COMPACT_8 = /^(\d{4})(\d{2})(\d{2})$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * 将后端 `KLineData.date` 解析为市场壁钟伪 UTC 秒数。
 * 无法识别返回 0。
 */
export function parseKLineDateToWallSec(raw: string): number {
  const text = raw.trim();
  if (!text) return 0;

  const m = YMD_HMS.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    const day = Number(m[3]);
    const hour = m[4] !== undefined ? Number(m[4]) : 0;
    const minute = m[5] !== undefined ? Number(m[5]) : 0;
    const second = m[6] !== undefined ? Number(m[6]) : 0;
    return Math.floor(Date.UTC(year, month, day, hour, minute, second) / 1000);
  }

  const c12 = COMPACT_12.exec(text);
  if (c12) {
    return Math.floor(
      Date.UTC(
        Number(c12[1]),
        Number(c12[2]) - 1,
        Number(c12[3]),
        Number(c12[4]),
        Number(c12[5]),
        0,
      ) / 1000,
    );
  }

  const c8 = COMPACT_8.exec(text);
  if (c8) {
    return Math.floor(Date.UTC(Number(c8[1]), Number(c8[2]) - 1, Number(c8[3]), 0, 0, 0) / 1000);
  }

  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return 0;
  const d = new Date(parsed);
  return Math.floor(
    Date.UTC(
      d.getFullYear(),
      d.getMonth(),
      d.getDate(),
      d.getHours(),
      d.getMinutes(),
      d.getSeconds(),
    ) / 1000,
  );
}

/**
 * 将 `minuteBars.ts` 产出的本地墙钟毫秒时间戳转为壁钟伪 UTC 秒数。
 */
export function localMsToWallSec(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  const d = new Date(ms);
  return Math.floor(
    Date.UTC(
      d.getFullYear(),
      d.getMonth(),
      d.getDate(),
      d.getHours(),
      d.getMinutes(),
      d.getSeconds(),
    ) / 1000,
  );
}

/** 壁钟伪 UTC 秒数 → `YYYY-MM-DD` */
export function formatWallSecDate(sec: number): string {
  const d = new Date(sec * 1000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 壁钟伪 UTC 秒数 → `HH:mm` */
export function formatWallSecTime(sec: number): string {
  const d = new Date(sec * 1000);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/** 壁钟伪 UTC 秒数 → `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm` */
export function formatWallSecDateTime(sec: number, includeTime: boolean): string {
  return includeTime
    ? `${formatWallSecDate(sec)} ${formatWallSecTime(sec)}`
    : formatWallSecDate(sec);
}

/** 壁钟伪 UTC 秒数 → `YYYYMMDDHHmm`（通达信分钟 K 前向翻页 `endDate` 格式） */
export function formatWallSecMinuteStamp(sec: number): string {
  const d = new Date(sec * 1000);
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}`;
}

/** 前一自然日的 `YYYY-MM-DD`（日/周/月 K 前向翻页 `endDate` 格式） */
export function previousWallSecDate(sec: number): string {
  return formatWallSecDate(sec - 86_400);
}
