const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Parse a time argument into epoch ms. Accepted forms only:
 *  - relative: "30d", "12h", "45m" (before `now`)
 *  - epoch milliseconds: 12 or more digits ("1764547200000")
 *  - "YYYY-MM-DD" → local midnight
 *  - "YYYY-MM-DDTHH:MM[:SS[.mmm]]" (T or space) → local time, or UTC/offset when it ends in Z / ±HH:MM
 * Anything else ("1000", "2026-13-45", "hôm qua", "Dec 1") is rejected instead of being guessed.
 */
function parseTime(input: string, now: number = Date.now()): number {
  const s = input.trim();
  const rel = /^(\d+)\s*([dhm])$/i.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const unit = (rel[2] ?? "d").toLowerCase();
    const ms = unit === "d" ? 86_400_000 : unit === "h" ? 3_600_000 : 60_000;
    return now - n * ms;
  }
  if (/^\d{12,}$/.test(s)) return Number(s);
  const m = DATE_TIME.exec(s);
  const bad = () => new Error(`Mốc thời gian không hợp lệ: "${input}" (dùng 2026-01-31, 2026-01-31T08:00, 2026-01-31T08:00:00Z, epoch ms, hoặc 30d/12h/45m; không có múi giờ = giờ máy)`);
  if (!m) throw bad();
  const [year, month, day, hour, minute, second] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i] ?? 0)) as [number, number, number, number, number, number];
  const ms = m[7] ? Number(m[7].padEnd(3, "0")) : 0;
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) throw bad();
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) throw bad();
  const zone = m[8];
  if (!zone) return new Date(year, month - 1, day, hour, minute, second, ms).getTime();
  const utc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (zone.toUpperCase() === "Z") return utc;
  const z = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
  if (!z) throw bad();
  const offH = Number(z[2]);
  const offM = Number(z[3]);
  if (offH > 14 || offM > 59) throw bad();
  const offset = (offH * 60 + offM) * 60_000 * (z[1] === "-" ? -1 : 1);
  return utc - offset;
}

/** The word for "from the very beginning" in a range start (`--since all`); parseSince turns it into epoch 0. */
const SINCE_ALL = "all";

/**
 * Parse the start of a range to pull (phone sync `--since`, the config page, MCP `sync_from_phone`) into epoch ms:
 * every form parseTime accepts, with no cap on how far back (`400d`, `2019-01-01`), plus `all` = from the beginning
 * (epoch 0). Refused: a start in the future (nothing to pull), and a relative start that reaches before 1970.
 */
function parseSince(input: string, now: number = Date.now()): number {
  if (input.trim().toLowerCase() === SINCE_ALL) return 0;
  const ms = parseTime(input, now);
  if (ms > now) throw new Error(`Mốc bắt đầu "${input}" nằm trong tương lai: không có tin nào để lấy (dùng 30d, 2026-01-01, hoặc all)`);
  if (ms < 0) throw new Error(`Mốc bắt đầu "${input}" trước năm 1970: dùng all để lấy toàn bộ lịch sử`);
  return ms;
}

/** A range start for people: "toàn bộ lịch sử" for 0 (all), the ISO time otherwise. */
function describeSince(ms: number): string {
  return ms <= 0 ? "toàn bộ lịch sử" : new Date(ms).toISOString();
}

/** "03/12/2026 17:23", local time (built by hand: ICU's vi-VN order differs between runtimes). */
function localAt(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * A range for people, as asked at `askedAt`: "toàn bộ lịch sử" for 0 (all), "7 ngày (từ 03/12/2026 17:23)" when it
 * was a whole number of days back, "từ 01/01/2025 00:00" otherwise (local time).
 */
function describeRange(sinceMs: number, askedAt: number): string {
  if (sinceMs <= 0) return "toàn bộ lịch sử";
  const at = localAt(sinceMs);
  const days = (askedAt - sinceMs) / 86_400_000;
  const whole = Math.round(days);
  return whole >= 1 && Math.abs(days - whole) * 86_400_000 < 60_000 ? `${whole} ngày (từ ${at})` : `từ ${at}`;
}

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

/**
 * A value from a Zalo payload as an integer that is safe to keep in a STRICT INTEGER column, or null when it is not one.
 * A number, a bigint or a numeric string is accepted; a fraction is cut toward zero; NaN, an infinity, an empty string,
 * a boolean, an object (a Long) and anything beyond ±(2^53 − 1) give null. node:sqlite stores such a number as a REAL
 * (refused by a STRICT INTEGER column) or as an integer it cannot read back, so it must never reach a statement.
 * zca-js decodes a protobuf varint of kind "number" as `Number(unsigned 64-bit)`: a −1 the phone wrote as 2^64 − 1
 * arrives here as 1.8446744073709552e19.
 */
function toInt(value: unknown): number | null {
  let n: number;
  if (typeof value === "number") n = value;
  else if (typeof value === "bigint") return value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT ? Number(value) : null;
  else if (typeof value === "string" && value.trim() !== "") n = Number(value);
  else return null;
  if (!Number.isFinite(n)) return null;
  const whole = Math.trunc(n);
  if (!Number.isSafeInteger(whole)) return null;
  return whole === 0 ? 0 : whole;
}

function iso(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? "" : new Date(ms).toISOString();
}

/** Time arguments and epoch-ms conversions. */
export const TimeService = { parseTime, parseSince, describeSince, describeRange, toInt, iso } as const;
