import { cleanup, fireEvent, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InstanceApiAdapter } from "../../../../../../src/domains/instance/instances/adapters/instance_api_adapter.ts";
import type { InstanceApi, InstanceStatus } from "../../../../../../src/domains/instance/instances/models/instance_status_model.ts";
import { InstanceStatusScreen } from "../../../../../../src/domains/instance/instances/interface/instance_status_screen.tsx";
import { ListenerApiAdapter } from "../../../../../../src/domains/sync/listener/adapters/listener_api_adapter.ts";
import { SendSettingsApiAdapter } from "../../../../../../src/domains/messaging/send_settings/adapters/send_settings_api_adapter.ts";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

describe("InstanceStatusScreen (ADR-0007 §12.2)", () => {
  afterEach(() => cleanup());

  it("shows daemon, session and, first, the send switch for a healthy instance (ADR-0010)", async () => {
    const { apiClient } = createApiClientFixture();
    render(
      <InstanceStatusScreen
        instance={MOCK_INSTANCE.primary}
        instanceApi={new InstanceApiAdapter(apiClient)}
        sendSettingsApi={new SendSettingsApiAdapter(apiClient)}
      />,
    );
    // the launchd label is technical: behind the card's Chi tiết, with its own copy button (owner rule 12/12/2026)
    const label = await screen.findByText("local.zano-relay.daemon");
    expect(label.closest("[hidden]")).not.toBeNull();
    fireEvent.click(within(screen.getByTestId("daemon-details")).getByRole("button", { name: "Chi tiết tiến trình nền" }));
    expect(label.closest("[hidden]")).toBeNull();
    expect(screen.getByRole("button", { name: "Sao chép", description: "Tên dịch vụ trong launchd" })).toBeTruthy();
    expect(screen.getByText("Đang nhận tin", { selector: "dt" }).parentElement?.querySelector("dd")?.textContent).toBe("Tiến trình nền");
    expect((await screen.findByText("Đang tắt")).getAttribute("data-testid")).toBe("send-switch-state");
    expect(document.querySelector(".card")?.getAttribute("data-testid")).toBe("send-switch-card");
    expect(screen.queryByText("Gửi qua MCP")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the Nháp card shows the drafts waiting and opens the Nháp tab (ADR-0007 §7.5)", async () => {
    const { apiClient } = createApiClientFixture();
    const onOpenDrafts = vi.fn();
    render(<InstanceStatusScreen instance={MOCK_INSTANCE.primary} instanceApi={new InstanceApiAdapter(apiClient)} onOpenDrafts={onOpenDrafts} />);
    const card = (await screen.findByText("Đang chờ duyệt")).closest(".card");
    expect(card?.textContent).toContain("Đang chờ duyệt3");
    expect(card?.textContent).toContain("Tin agent gửi được giữ lại chờ duyệt; chủ tài khoản gửi, sửa hoặc bỏ ở mục Nháp.");
    fireEvent.click(screen.getByRole("button", { name: "Mở Nháp" }));
    expect(onOpenDrafts).toHaveBeenCalledTimes(1);
  });

  it("a saved session Zalo refused is not 'logged in': red 'Cần đăng nhập lại' with a button to the login screen (QA F4)", async () => {
    const { apiClient } = createApiClientFixture();
    const onOpenLogin = vi.fn();
    render(<InstanceStatusScreen instance={MOCK_INSTANCE.loggedOut} instanceApi={new InstanceApiAdapter(apiClient)} onOpenLogin={onOpenLogin} />);
    const alert = await screen.findByTestId("relogin-needed");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Cần đăng nhập lại.");
    expect(alert.textContent).toContain("Zalo đã huỷ phiên đã lưu");
    expect(screen.getByTestId("session-state").textContent).toMatch(/^Đã bị đăng xuất \(Zalo huỷ phiên lúc \d\d:\d\d\)$/);
    expect(screen.getByTestId("session-state").className).toContain("pill--bad");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập lại" }));
    expect(onOpenLogin).toHaveBeenCalledTimes(1);
  });

  it("shows the background listener card when given its api (ADR-0008)", async () => {
    const { apiClient } = createApiClientFixture();
    render(
      <InstanceStatusScreen instance={MOCK_INSTANCE.primary} instanceApi={new InstanceApiAdapter(apiClient)} listenerApi={new ListenerApiAdapter(apiClient)} />,
    );
    expect((await screen.findByTestId("listener-state")).textContent).toBe("Đang nghe tin");
    expect(screen.getByTestId("listener-card").textContent).toContain("Nghe tin mới");
  });

  it("a session Zalo accepted, daemon connected, reads 'Đang chạy, đã kết nối' (never 'Đã đăng nhập' from the file alone)", async () => {
    const { apiClient } = createApiClientFixture();
    render(<InstanceStatusScreen instance={MOCK_INSTANCE.primary} instanceApi={new InstanceApiAdapter(apiClient)} />);
    expect((await screen.findByTestId("session-state")).textContent).toBe("Đang chạy, đã kết nối");
    expect(screen.queryByTestId("relogin-needed")).toBeNull();
  });

  it("raises the session incident at the top", async () => {
    const { apiClient } = createApiClientFixture();
    render(<InstanceStatusScreen instance={MOCK_INSTANCE.work} instanceApi={new InstanceApiAdapter(apiClient)} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Mất phiên Zalo từ");
    expect(screen.getByText("2 lần liên tiếp")).toBeTruthy();
  });

  it("a soft incident (listener_kicked) shows its own advice, not 'go log in'; the drafts card hides until drafts exist", async () => {
    const status: InstanceStatus = {
      name: "default",
      daemon: { launchd_label: "local.zano-relay.daemon", state: "running", lease_holder: "daemon" },
      session: {
        file_state: "saved", open_incident_since: 1_800_000_000_000,
        incident: { reason: "listener_kicked", since: 1_800_000_000_000, is_session_lost: false, advice: "Đóng Zalo Web ở nơi khác." },
      },
      pending_draft_count: 0,
      is_draft_feature_ready: false,
    };
    const api: InstanceApi = { upgradeInstance: () => Promise.reject(new Error("not used here")), listInstances: () => Promise.resolve({ instances: [], startInstance: null }), getInstanceStatus: () => Promise.resolve(status) };
    render(<InstanceStatusScreen instance="default" instanceApi={api} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Đóng Zalo Web ở nơi khác.");
    expect(alert.textContent).not.toContain("Mất phiên");
    expect(screen.queryByText("Nháp")).toBeNull();
  });

  it("says why the daemon reads 'chưa cài' or 'không rõ' when launchd's label is another config's or unreadable (QA f61147f finding 4)", async () => {
    const statusWith = (daemon: InstanceStatus["daemon"]): InstanceStatus => ({
      name: "default", daemon,
      session: { file_state: "saved" },
      pending_draft_count: 0,
      is_draft_feature_ready: false,
    });
    const show = async (daemon: InstanceStatus["daemon"]): Promise<string | null> => {
      cleanup();
      const api: InstanceApi = { upgradeInstance: () => Promise.reject(new Error("not used here")), listInstances: () => Promise.resolve({ instances: [], startInstance: null }), getInstanceStatus: () => Promise.resolve(statusWith(daemon)) };
      render(<InstanceStatusScreen instance="default" instanceApi={api} />);
      await screen.findByText("Tiến trình nền", { selector: "h3" });
      return screen.queryByTestId("daemon-reason")?.textContent ?? null;
    };
    const label = "local.zano-relay.daemon";
    expect(await show({ launchd_label: label, state: "not_installed", is_label_used_elsewhere: true })).toBe(
      "Tên dịch vụ của instance này đang thuộc một bản cài khác trên máy (cấu hình hoặc thư mục dữ liệu khác), nên trang không đụng tới nó.",
    );
    // the command to look at that job is in Chi tiết, ready to copy, never in the sentence
    expect(screen.getByTestId("daemon-details").textContent).toContain("launchctl print gui/$(id -u)/local.zano-relay.daemon");
    expect(await show({ launchd_label: label, state: "unknown", is_job_unreadable: true })).toBe(
      "Không đọc được dịch vụ này đang chạy cấu hình nào, nên trang không khởi động lại nó.",
    );
    expect(screen.getByTestId("daemon-details").textContent).not.toContain("launchctl print");
    expect(await show({ launchd_label: label, state: "not_installed", is_label_used_elsewhere: false })).toBeNull();
    expect(await show({ launchd_label: label, state: "running" })).toBeNull();
  });

  const bareStatus = (session: InstanceStatus["session"]): InstanceStatus => ({
    name: "default", daemon: { launchd_label: "local.zano-relay.daemon", state: "running" }, session,
    pending_draft_count: 0,
    is_draft_feature_ready: false,
  });
  const renderStatus = async (status: InstanceStatus): Promise<void> => {
    cleanup();
    const api: InstanceApi = { upgradeInstance: () => Promise.reject(new Error("not used here")), listInstances: () => Promise.resolve({ instances: [], startInstance: null }), getInstanceStatus: () => Promise.resolve(status) };
    render(<InstanceStatusScreen instance="default" instanceApi={api} />);
    await screen.findByText("Tiến trình nền");
  };

  it("without login_state, a session check 'valid' is never 'Đã đăng nhập' (QA 51b7e43 F3)", async () => {
    await renderStatus(bareStatus({ file_state: "saved", state: "valid" }));
    expect(screen.getByTestId("session-state").textContent).toBe("Có phiên đã lưu");
    expect(screen.queryByText("Đã đăng nhập")).toBeNull();
  });

  it("logged out with no open incident: the incident row shows Zalo's refusal, not 'không có' (QA 51b7e43 F1)", async () => {
    const refusedAt = Date.parse("2026-12-10T07:31:00Z");
    await renderStatus(bareStatus({
      file_state: "saved", state: "refused", refused_at: refusedAt, open_incident_since: null,
      login_state: { code: "logged_out", text: "Đã bị đăng xuất (Zalo huỷ phiên lúc 14:31)", refused_at: refusedAt },
    }));
    const row = screen.getByTestId("incident-row");
    expect(row.textContent).toMatch(/^Zalo huỷ phiên lúc \d\d:\d\d/);
    expect(row.textContent).not.toContain("không có");
  });
});
