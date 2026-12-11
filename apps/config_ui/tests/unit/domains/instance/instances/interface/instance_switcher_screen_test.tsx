import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import type { InstanceSummary } from "../../../../../../src/domains/instance/instances/models/instance_summary_model.ts";
import { InstanceSwitcherScreen } from "../../../../../../src/domains/instance/instances/interface/instance_switcher_screen.tsx";

const REFUSED: InstanceSummary = {
  name: "bi-dang-xuat",
  is_default: false,
  is_openable: true,
  account: { zalo_uid: "u2", display_name: "Lan" },
  session_state: "saved",
  session_check_state: "refused",
  login_state: { code: "logged_out", text: "Đã bị đăng xuất (Zalo huỷ phiên lúc 13:19)", refused_at: 1 },
  daemon_state: "stopped",
};
const CONNECTED: InstanceSummary = {
  name: "default",
  is_default: true,
  is_openable: true,
  account: { zalo_uid: "u1", display_name: "Vinh" },
  session_state: "saved",
  session_check_state: "valid",
  login_state: { code: "connected", text: "Đang chạy, đã kết nối", refused_at: null },
  daemon_state: "running",
};

describe("InstanceSwitcherScreen login state (QA F4)", () => {
  afterEach(() => cleanup());

  it("marks a refused instance in the list and shows the server's login text for the selected one", () => {
    render(<InstanceSwitcherScreen instances={[CONNECTED, REFUSED]} selectedName="bi-dang-xuat" onSelect={() => {}} />);
    expect(screen.getByRole("option", { name: "bi-dang-xuat — Lan — cần đăng nhập lại" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "default (mặc định) — Vinh" })).toBeTruthy();
    const pill = screen.getByTestId("switcher-login-state");
    expect(pill.textContent).toBe("Đã bị đăng xuất (Zalo huỷ phiên lúc 13:19)");
    expect(pill.className).toContain("pill--bad");
  });

  it("a connected instance reads 'Đang chạy, đã kết nối', never 'Đã đăng nhập'", () => {
    render(<InstanceSwitcherScreen instances={[CONNECTED, REFUSED]} selectedName="default" onSelect={() => {}} />);
    const pill = screen.getByTestId("switcher-login-state");
    expect(pill.textContent).toBe("Đang chạy, đã kết nối");
    expect(pill.className).toContain("pill--ok");
    expect(screen.queryByText("Đã đăng nhập")).toBeNull();
  });
});
