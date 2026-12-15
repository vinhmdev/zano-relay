import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListenerApiAdapter } from "../../../../../../src/domains/sync/listener/adapters/listener_api_adapter.ts";
import type { ListenerApi, ListenerStatus } from "../../../../../../src/domains/sync/listener/models/listener_status_model.ts";
import { ListenerStatusScreen } from "../../../../../../src/domains/sync/listener/interface/listener_status_screen.tsx";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

const STOPPED: ListenerStatus = {
  launchd_label: "local.zano-relay.daemon", state: "stopped", message: "Tiến trình nghe tin đã dừng (mã thoát 1). Bấm Bật lại.",
  is_autostart: true, pid: null, last_exit_code: 1, lease_holder: null, lease_heartbeat_age_ms: null, last_message_at: null, can_reinstall: true,
  running_build: null, update_by: null, update_command: null,
};
const LISTENING: ListenerStatus = {
  ...STOPPED, state: "listening", message: "Đang nghe tin mới và lưu vào máy, kể cả khi đóng trang này.", pid: 4242, last_exit_code: null,
  lease_holder: "daemon", lease_heartbeat_age_ms: 3_000, last_message_at: Date.now() - 60_000, running_build: "current",
};

describe("ListenerStatusScreen (ADR-0008)", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("a running listener reads 'Đang nghe tin' with when the last message came, from GET …/daemon, and offers no button at all", async () => {
    const { apiClient, requests } = createApiClientFixture();
    render(<ListenerStatusScreen instance={MOCK_INSTANCE.primary} listenerApi={new ListenerApiAdapter(apiClient)} />);
    const pill = await screen.findByTestId("listener-state");
    expect(pill.textContent).toBe("Đang nghe tin");
    expect(pill.className).toContain("pill--ok");
    expect(screen.getByTestId("listener-last-message").textContent).toMatch(/^Tin cuối nhận lúc .+ \(2 phút trước\)\.$/);
    // never a stop or disable button: only Đăng xuất stops the listener
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(requests.some((request) => request.method === "GET" && request.url === "/api/v1/instances/default/daemon")).toBe(true);
  });

  it("not logged in: says to log in, with no Bật lại", async () => {
    const { apiClient } = createApiClientFixture();
    render(<ListenerStatusScreen instance={MOCK_INSTANCE.work} listenerApi={new ListenerApiAdapter(apiClient)} />);
    expect((await screen.findByTestId("listener-state")).textContent).toBe("Cần đăng nhập");
    expect(screen.getByText(/nghe tin nền tự bật ngay sau đó/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bật lại" })).toBeNull();
  });

  it("a stopped listener shows why in red, and 'Bật lại' reinstalls it and shows the new state", async () => {
    const api: ListenerApi = {
      getListenerStatus: vi.fn(() => Promise.resolve(STOPPED)),
      reinstallListener: vi.fn(() => Promise.resolve(LISTENING)),
    };
    render(<ListenerStatusScreen instance="default" listenerApi={api} pollIntervalMs={60_000} />);
    const pill = await screen.findByTestId("listener-state");
    expect(pill.textContent).toBe("Đã dừng");
    expect(pill.className).toContain("pill--bad");
    expect(screen.getByRole("alert").textContent).toContain("mã thoát 1");
    fireEvent.click(screen.getByRole("button", { name: "Bật lại" }));
    expect(await screen.findByText("Đang nghe tin")).toBeTruthy();
    expect(api.reinstallListener).toHaveBeenCalledWith("default");
    expect(screen.queryByRole("button", { name: "Bật lại" })).toBeNull();
  });

  it("a running listener of an older build says so and offers Bật lại; one held by another command says where to stop it", async () => {
    const api: ListenerApi = {
      getListenerStatus: () => Promise.resolve({ ...LISTENING, running_build: "older", update_by: "reinstall" }),
      reinstallListener: vi.fn(() => Promise.resolve(LISTENING)),
    };
    render(<ListenerStatusScreen instance="default" listenerApi={api} pollIntervalMs={60_000} />);
    expect((await screen.findByTestId("listener-build-notice")).textContent).toContain("còn chạy bản cũ hơn trang này");
    expect(screen.getByTestId("listener-state").textContent).toBe("Đang nghe tin");
    fireEvent.click(screen.getByRole("button", { name: "Bật lại" }));
    await waitFor(() => expect(screen.queryByTestId("listener-build-notice")).toBeNull());
    cleanup();

    const other: ListenerApi = { ...api, getListenerStatus: () => Promise.resolve({ ...LISTENING, state: "waiting", running_build: "unknown", update_by: "stop_other" }) };
    render(<ListenerStatusScreen instance="default" listenerApi={other} pollIntervalMs={60_000} />);
    expect((await screen.findByTestId("listener-build-notice")).textContent).toContain("Dừng lệnh đó ở cửa sổ Terminal");
    expect(screen.queryByRole("button", { name: "Bật lại" })).toBeNull();
  });

  it("shows why 'Bật lại' was refused", async () => {
    const api: ListenerApi = {
      getListenerStatus: () => Promise.resolve({ ...STOPPED, state: "not_installed", message: "Nghe tin nền chưa bật cho tài khoản này. Bấm Bật lại." }),
      reinstallListener: () => Promise.reject(new Error("Đăng nhập bằng mã QR trước.")),
    };
    render(<ListenerStatusScreen instance="default" listenerApi={api} pollIntervalMs={60_000} />);
    expect((await screen.findByTestId("listener-state")).textContent).toBe("Chưa bật");
    fireEvent.click(screen.getByRole("button", { name: "Bật lại" }));
    expect((await screen.findByText("Đăng nhập bằng mã QR trước.")).getAttribute("role")).toBe("alert");
  });

  it("re-reads the real state every poll interval, and stops polling when it goes away", async () => {
    vi.useFakeTimers();
    const api: ListenerApi = { getListenerStatus: vi.fn(() => Promise.resolve(LISTENING)), reinstallListener: vi.fn() };
    const view = render(<ListenerStatusScreen instance="default" listenerApi={api} pollIntervalMs={5_000} />);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.getListenerStatus).toHaveBeenCalledTimes(4);
    view.unmount();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.getListenerStatus).toHaveBeenCalledTimes(4);
  });
});
