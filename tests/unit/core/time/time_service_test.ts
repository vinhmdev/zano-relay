import { test } from "node:test";
import assert from "node:assert/strict";
import { TimeService } from "../../../../src/core/time/time_service.ts";

const { parseTime } = TimeService;

test("parseTime accepts ISO, epoch ms and relative values", () => {
  const now = Date.UTC(2026, 11, 9);
  assert.equal(parseTime("2026-12-01T00:00:00Z", now), Date.UTC(2026, 11, 1));
  assert.equal(parseTime("2026-12-01T07:00:00+07:00", now), Date.UTC(2026, 11, 1));
  assert.equal(parseTime("2026-12-01 07:00-0700", now), Date.UTC(2026, 11, 1, 14));
  assert.equal(parseTime("2026-12-01T00:00:00.5Z", now), Date.UTC(2026, 11, 1) + 500);
  assert.equal(parseTime("1764547200000", now), 1764547200000);
  assert.equal(parseTime("14d", now), now - 14 * 86_400_000);
  assert.equal(parseTime("12h", now), now - 12 * 3_600_000);
  assert.equal(parseTime("45m", now), now - 45 * 60_000);
  assert.throws(() => parseTime("hôm qua", now));
});

test("parseTime: values without a zone are local time, date-only included (QA D4)", () => {
  assert.equal(parseTime("2026-12-01"), new Date(2026, 11, 1).getTime());
  assert.equal(parseTime("2026-12-01T08:30"), new Date(2026, 11, 1, 8, 30).getTime());
  assert.equal(parseTime("2026-12-01 08:30:15"), new Date(2026, 11, 1, 8, 30, 15).getTime());
});

test("parseTime rejects impossible or ambiguous values instead of guessing (QA D4)", () => {
  for (const bad of ["2026-13-45", "2026-02-30", "2026-12-01T24:00", "2026-12-01T10:60", "1000", "20261201", "Dec 1 2026", "2026-12-01T00:00+15:00", "2026/12/01", ""]) {
    assert.throws(() => parseTime(bad), /không hợp lệ/, bad);
  }
  assert.equal(parseTime("2024-02-29"), new Date(2024, 1, 29).getTime(), "leap day is valid");
});

test("parseSince: no cap on how far back, `all` is the beginning (ADR-0009)", () => {
  const { parseSince, describeSince } = TimeService;
  const now = Date.UTC(2026, 11, 10);
  assert.equal(parseSince("all", now), 0);
  assert.equal(parseSince(" ALL ", now), 0, "case and spaces do not matter");
  assert.equal(parseSince("30d", now), now - 30 * 86_400_000);
  assert.equal(parseSince("365d", now), now - 365 * 86_400_000, "past the old 30-day picker");
  assert.equal(parseSince("3650d", now), now - 3650 * 86_400_000);
  assert.equal(parseSince("2019-01-01", now), new Date(2019, 0, 1).getTime());
  assert.equal(parseSince("1546300800000", now), 1546300800000);
  assert.equal(parseSince("0d", now), now, "now is not the future");
  assert.equal(describeSince(0), "toàn bộ lịch sử");
  assert.equal(describeSince(Date.UTC(2026, 0, 1)), "2026-01-01T00:00:00.000Z");
});

test("parseSince refuses a future start, a relative start before 1970, and anything parseTime refuses (ADR-0009)", () => {
  const { parseSince } = TimeService;
  const now = Date.UTC(2026, 11, 10);
  assert.throws(() => parseSince("2027-01-01", now), /tương lai/);
  assert.throws(() => parseSince(String(now + 1), now), /tương lai/);
  assert.throws(() => parseSince("30000d", now), /trước năm 1970: dùng all/);
  for (const bad of ["al", "all-time", "toàn bộ", "30 ngày", "-5d", ""]) assert.throws(() => parseSince(bad, now), /không hợp lệ/, bad);
});

test("describeRange: all history, a whole number of days back with its local start, or a start date (QA df55bfe #1, #4)", () => {
  const { describeRange } = TimeService;
  const asked = new Date(2026, 11, 10, 17, 23).getTime();
  assert.equal(describeRange(0, asked), "toàn bộ lịch sử");
  assert.equal(describeRange(asked - 7 * 86_400_000, asked), "7 ngày (từ 03/12/2026 17:23)");
  assert.equal(describeRange(asked - 7 * 86_400_000 - 20_000, asked + 10_000), "7 ngày (từ 03/12/2026 17:22)", "a few seconds off is still 7 days");
  assert.equal(describeRange(new Date(2025, 0, 1).getTime(), asked), "từ 01/01/2025 00:00");
});

test("toInt: accepts safe integers, bigints and numeric strings, and turns unsafe/unusable values (incl. 2^64-1) into null", () => {
  const { toInt } = TimeService;
  assert.equal(toInt(0), 0);
  assert.equal(Object.is(toInt(-0), 0), true, "-0 is normalized to +0");
  assert.equal(toInt(42), 42);
  assert.equal(toInt(-42.9), -42, "fraction truncated toward zero");
  assert.equal(toInt(42.9), 42);
  assert.equal(toInt(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  assert.equal(toInt(Number.MIN_SAFE_INTEGER), Number.MIN_SAFE_INTEGER);
  assert.equal(toInt(Number.MAX_SAFE_INTEGER + 1), null, "2^53 is unsafe");
  assert.equal(toInt(Number.MIN_SAFE_INTEGER - 1), null, "-2^53 is unsafe");
  assert.equal(toInt(Number((1n << 64n) - 1n)), null, "2^64 - 1 decoded by zca-js as 18446744073709552000 is null");

  assert.equal(toInt(0n), 0);
  assert.equal(toInt(BigInt(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
  assert.equal(toInt(BigInt(Number.MIN_SAFE_INTEGER)), Number.MIN_SAFE_INTEGER);
  assert.equal(toInt(BigInt(Number.MAX_SAFE_INTEGER) + 1n), null);
  assert.equal(toInt((1n << 64n) - 1n), null);

  assert.equal(toInt(" 123 "), 123);
  assert.equal(toInt("-99.7"), -99);
  assert.equal(toInt("-0"), 0);
  assert.equal(Object.is(toInt("-0"), 0), true);
  assert.equal(toInt("9007199254740991"), Number.MAX_SAFE_INTEGER);
  assert.equal(toInt("9007199254740992"), null);

  for (const bad of ["", "   ", "NaN", "Infinity", "abc", NaN, Infinity, -Infinity, true, false, null, undefined, { low: 1, high: 0 }, [], [1]]) {
    assert.equal(toInt(bad), null, `expected null for ${typeof bad === "object" ? JSON.stringify(bad) : String(bad)}`);
  }
});
