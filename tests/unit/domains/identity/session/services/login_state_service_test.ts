import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginStateService } from "../../../../../../src/domains/identity/session/services/login_state_service.ts";
import type { LoginStateInput, SessionCheck } from "../../../../../../src/domains/identity/session/models/session_check_model.ts";

const NOW = new Date(2026, 11, 10, 14, 0).getTime();
const AT_1319 = new Date(2026, 11, 10, 13, 19).getTime();
const check = (state: SessionCheck["state"], refusedAt: number | null = null): SessionCheck =>
  ({ state, refusedAt, refusedReason: refusedAt === null ? null : "login_failed", acceptedAt: null });
const text = (i: LoginStateInput): string => LoginStateService.describe(i, NOW).text;

test("the one login state and its text (QA F4): never 'logged in' from the file alone", () => {
  const stopped = { daemon: "stopped", listener: null } as const;
  assert.equal(text({ check: check("missing"), ...stopped }), "Chưa đăng nhập");
  const out = LoginStateService.describe({ check: check("refused", AT_1319), ...stopped }, NOW);
  assert.deepEqual(out, { code: "logged_out", text: "Đã bị đăng xuất (Zalo huỷ phiên lúc 13:19)", refusedAt: AT_1319 });
  assert.equal(text({ check: check("refused", AT_1319 - 86_400_000), ...stopped }), "Đã bị đăng xuất (Zalo huỷ phiên lúc 13:19 ngày 09/12)");
  // refused wins even while the daemon still runs (it waits, it cannot log in)
  assert.equal(text({ check: check("refused", AT_1319), daemon: "running", listener: null }), "Đã bị đăng xuất (Zalo huỷ phiên lúc 13:19)");

  for (const state of ["valid", "unknown"] as const) {
    assert.equal(text({ check: check(state), daemon: "running", listener: { holderKind: "daemon", isConnected: true } }), "Đang chạy, đã kết nối");
    assert.equal(text({ check: check(state), daemon: "running", listener: { holderKind: "daemon", isConnected: false } }), "Đang chạy, chưa kết nối");
    assert.equal(text({ check: check(state), daemon: "running", listener: null }), "Đang chạy, chưa kết nối");
    assert.equal(text({ check: check(state), daemon: "stopped", listener: null }), "Có phiên đã lưu, dịch vụ đang dừng");
    assert.equal(text({ check: check(state), daemon: "not_installed", listener: null }), "Có phiên đã lưu, chưa cài dịch vụ");
    assert.equal(text({ check: check(state), daemon: "unknown", listener: null }), "Có phiên đã lưu, không rõ dịch vụ có chạy không");
  }
  assert.equal(text({ check: check("valid"), daemon: "not_installed", listener: { holderKind: "listen", isConnected: true } }), "Lệnh listen đang chạy, đã kết nối");
});
