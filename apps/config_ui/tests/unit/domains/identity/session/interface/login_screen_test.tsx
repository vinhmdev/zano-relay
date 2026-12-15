import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginApiAdapter } from "../../../../../../src/domains/identity/session/adapters/login_api_adapter.ts";
import type { LoginApi, LoginState } from "../../../../../../src/domains/identity/session/models/login_state_model.ts";
import { LoginScreen } from "../../../../../../src/domains/identity/session/interface/login_screen.tsx";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";
import { advanceFakeClock, useFakeClock } from "../../../../../support/fake_clock_fixture.ts";

const STEP_MS = 6_000;
const POLL_MS = 2_000;

const advance = advanceFakeClock;

function setUp(instance: string) {
  const fixture = createApiClientFixture({ loginStepMs: STEP_MS });
  const loginApi = new LoginApiAdapter(fixture.apiClient);
  const view = render(<LoginScreen instance={instance} loginApi={loginApi} pollIntervalMs={POLL_MS} />);
  const loginPolls = () => fixture.requests.filter((request) => request.method === "GET" && request.url.endsWith("/login")).length;
  return { ...fixture, view, loginPolls };
}

const statusText = (): string => screen.getByTestId("login-status").textContent ?? "";

describe("LoginScreen (ADR-0007 §11)", () => {
  beforeEach(() => {
    useFakeClock();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("shows the QR while waiting, then scanned, then succeeded, and stops polling", async () => {
    const { loginPolls, requests } = setUp(MOCK_INSTANCE.work);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập bằng mã QR" }));
    await advance(0);

    // first QR expires for this instance in the fake; regenerate to get the successful run
    await advance(2 * STEP_MS + POLL_MS);
    expect(statusText()).toBe("Mã QR đã hết hạn");
    fireEvent.click(screen.getByRole("button", { name: "Tạo mã mới" }));
    await advance(0);

    expect(statusText()).toBe("Đang chờ quét mã");
    const qr = screen.getByRole("img", { name: "Mã QR đăng nhập Zalo" });
    expect(qr.getAttribute("src")).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
    // no token any more (ADR-0007 §3 as amended): a plain same-origin GET
    const qrRequest = requests.find((request) => request.url.endsWith("/login/qr"));
    expect(qrRequest?.method).toBe("GET");
    expect(qrRequest?.headers.authorization).toBeUndefined();

    await advance(STEP_MS + POLL_MS);
    expect(statusText()).toBe("Đã quét, chờ xác nhận trên điện thoại");
    expect(screen.getByText(/Đã quét mã bằng tài khoản An \(công việc\)\./)).toBeTruthy();
    expect(screen.queryByRole("img", { name: "Mã QR đăng nhập Zalo" })).toBeNull();

    await advance(STEP_MS);
    expect(statusText()).toBe("Đăng nhập thành công");
    const pollsAtSuccess = loginPolls();
    await advance(10 * POLL_MS);
    // no more 2 s polls: only the light 15 s re-check once no login runs (QA 51b7e43 finding 5)
    expect(loginPolls()).toBe(pollsAtSuccess + 1);
  });

  it("stops polling when the QR expires and regenerates on demand", async () => {
    const { loginPolls, requests } = setUp(MOCK_INSTANCE.work);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập bằng mã QR" }));
    await advance(0);
    const firstQr = screen.getByRole("img", { name: "Mã QR đăng nhập Zalo" }).getAttribute("src");

    await advance(2 * STEP_MS + POLL_MS);
    expect(statusText()).toBe("Mã QR đã hết hạn");
    const pollsAtExpiry = loginPolls();
    await advance(10 * POLL_MS);
    // no more 2 s polls: only the light 15 s re-check once no login runs (QA 51b7e43 finding 5)
    expect(loginPolls()).toBe(pollsAtExpiry + 1);

    fireEvent.click(screen.getByRole("button", { name: "Tạo mã mới" }));
    await advance(0);
    expect(requests.filter((request) => request.method === "POST" && request.url.endsWith("/login"))).toHaveLength(2);
    expect(statusText()).toBe("Đang chờ quét mã");
    const secondQr = screen.getByRole("img", { name: "Mã QR đăng nhập Zalo" }).getAttribute("src");
    expect(secondQr).not.toBe(firstQr);
  });

  it("stops polling on unmount", async () => {
    const { loginPolls, view } = setUp(MOCK_INSTANCE.work);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập bằng mã QR" }));
    await advance(2 * POLL_MS);
    const pollsBefore = loginPolls();
    expect(pollsBefore).toBeGreaterThan(1);
    view.unmount();
    await advance(10 * POLL_MS);
    expect(loginPolls()).toBe(pollsBefore);
  });

  it("asks before replacing a valid session, then logs in with force and restarts the daemon by itself", async () => {
    const { requests } = setUp(MOCK_INSTANCE.primary);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập lại" }));
    await advance(0);
    expect(screen.getByRole("alert").textContent).toContain("Tài khoản đang đăng nhập");

    fireEvent.click(screen.getByRole("button", { name: "Vẫn đăng nhập lại" }));
    await advance(0);
    const posts = requests.filter((request) => request.method === "POST" && request.url.endsWith("/login"));
    expect(posts.map((request) => request.body)).toEqual([{ force: false }, { force: true }]);
    expect(statusText()).toBe("Đang chờ quét mã");

    await advance(2 * STEP_MS + POLL_MS);
    expect(statusText()).toBe("Đăng nhập thành công");
    await advance(0);
    // the daemon must read the new session: restarted at once, and the page says so; launchd's label and pid are in Chi tiết (QA F4)
    // only the sentence is live: the details beside it are not announced again when opened (review b9d0863 #10)
    expect(screen.getByRole("status").textContent).toBe("Đã khởi động lại tiến trình nền, đang chạy với phiên mới.");
    const details = screen.getByRole("status").closest(".notice")?.querySelector(".disclosure__panel");
    expect(details?.textContent).toContain("local.zano-relay.daemon");
    expect(details?.textContent).toContain("4242");
    expect(screen.getByRole("button", { name: "Chi tiết khởi động lại" })).toBeTruthy();
    expect(requests.filter((request) => request.url === "/api/v1/instances/default/daemon/restart")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Khởi động lại tiến trình nền" })).toBeNull();
  });

  it("a session Zalo refused: says so, and 'Đăng nhập lại bằng mã QR' starts the QR at once, without the force question (QA F4)", async () => {
    const { requests } = setUp(MOCK_INSTANCE.loggedOut);
    await advance(0);
    expect(screen.getByTestId("session-state").textContent).toMatch(/^Đã bị đăng xuất \(Zalo huỷ phiên lúc \d\d:\d\d\)$/);
    expect(screen.getByRole("alert").textContent).toContain("Cần đăng nhập lại.");
    expect(screen.queryByRole("button", { name: "Đăng nhập lại" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập lại bằng mã QR" }));
    await advance(0);
    const posts = requests.filter((request) => request.method === "POST" && request.url.endsWith("/login"));
    expect(posts.map((request) => request.body)).toEqual([{ force: true }]);
    expect(statusText()).toBe("Đang chờ quét mã");
    expect(screen.queryByText(/Tài khoản đang đăng nhập/)).toBeNull();

    await advance(2 * STEP_MS + POLL_MS);
    expect(statusText()).toBe("Đăng nhập thành công");
    // the page restarted the stopped daemon by itself, then read the state again: the card shows it running
    expect(requests.filter((request) => request.url === "/api/v1/instances/bi-dang-xuat/daemon/restart")).toHaveLength(1);
    expect(screen.getByTestId("session-state").textContent).toBe("Đang chạy, đã kết nối");
    expect(screen.queryByText("Cần đăng nhập lại.")).toBeNull();
  });

  it("a refusal newer than the login wins over its 'succeeded': the card offers a new QR login, never the restart (QA f61147f finding 1)", async () => {
    vi.useRealTimers();
    const state: LoginState = {
      session_state: "saved", session_check_state: "refused", session_refused_at: Date.UTC(2026, 11, 10, 7, 31),
      login_state: { code: "logged_out", text: "Đã bị đăng xuất (Zalo huỷ phiên lúc 14:31)", refused_at: Date.UTC(2026, 11, 10, 7, 31) },
      account: { zalo_uid: "1", display_name: "Nguyễn Văn An" },
      login: { status: "succeeded", qr_renewed_at: null, reason: null }, can_restart_daemon: true,
    };
    const api: LoginApi = {
      getLoginState: () => Promise.resolve(state), startLogin: vi.fn(() => Promise.resolve(state)),
      getQrDataUrl: () => Promise.reject(new Error("no QR")), restartDaemon: vi.fn(() => Promise.resolve({})), logout: vi.fn(),
    };
    render(<LoginScreen instance="default" loginApi={api} pollIntervalMs={POLL_MS} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Cần đăng nhập lại.");
    expect(screen.getByRole("button", { name: "Đăng nhập lại bằng mã QR" })).toBeTruthy();
    expect(screen.queryByText(/Đăng nhập thành công/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Khởi động lại tiến trình nền" })).toBeNull();
    expect(api.restartDaemon).not.toHaveBeenCalled();
  });

  it("offers no daemon restart when the instance has no launchd job", async () => {
    setUp(MOCK_INSTANCE.work);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập bằng mã QR" }));
    await advance(2 * STEP_MS + POLL_MS);
    fireEvent.click(screen.getByRole("button", { name: "Tạo mã mới" }));
    await advance(2 * STEP_MS + POLL_MS);
    expect(statusText()).toBe("Đăng nhập thành công");
    // the fake says this instance has no launchd job, so the page offers no restart
    expect(screen.queryByRole("button", { name: "Khởi động lại tiến trình nền" })).toBeNull();
  });

  it("shows why the daemon restart was refused", async () => {
    const loginApi = {
      getLoginState: vi.fn(() =>
        Promise.resolve({
          session_state: "saved" as const,
          account: { display_name: "Nguyễn Văn An", zalo_uid: "1" },
          login: { status: "succeeded" as const, qr_renewed_at: null, reason: null },
          can_restart_daemon: true,
        }),
      ),
      startLogin: vi.fn(),
      getQrDataUrl: vi.fn(),
      restartDaemon: vi.fn(() => Promise.reject(new Error("Instance này chưa cài tiến trình nền (launchd)."))),
      logout: vi.fn(),
    };
    render(<LoginScreen instance="default" loginApi={loginApi} pollIntervalMs={POLL_MS} />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Khởi động lại tiến trình nền" }));
    await advance(0);
    expect(screen.getByRole("alert").textContent).toBe("Không khởi động lại được: Instance này chưa cài tiến trình nền (launchd).");
    await advance(5 * POLL_MS);
    expect(loginApi.getLoginState).toHaveBeenCalledTimes(1);
  });

  it("a new account without a display name yet: never 'null', its uid one click away behind (i)", async () => {
    vi.useRealTimers();
    const state: LoginState = {
      session_state: "saved", account: { zalo_uid: "7001000000000000001", display_name: null },
      login: { status: "succeeded", qr_renewed_at: null, reason: null }, can_restart_daemon: false,
    };
    const api: LoginApi = {
      getLoginState: () => Promise.resolve(state), startLogin: () => Promise.resolve(state),
      getQrDataUrl: () => Promise.reject(new Error("no QR")), restartDaemon: () => Promise.resolve({}), logout: vi.fn(),
    };
    render(<LoginScreen instance="default" loginApi={api} pollIntervalMs={POLL_MS} />);
    expect((await screen.findByText("Đăng nhập thành công.")).textContent).not.toContain("null");
    const uid = screen.getByText("7001000000000000001");
    expect(uid.closest("[hidden]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mã tài khoản Zalo" }));
    expect(uid.closest("[hidden]")).toBeNull();
    expect(document.body.textContent).not.toContain("null");
  });

  it("Đăng xuất asks once, then stops the background listener and deletes the session; the stored messages stay (ADR-0008)", async () => {
    const { requests } = setUp(MOCK_INSTANCE.primary);
    await advance(0);
    const card = screen.getByTestId("logout-card");
    expect(card.textContent).toContain("Dừng nghe tin nhắn mới và xoá phiên Zalo trên máy này.");
    fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
    expect(screen.getByRole("alert").textContent).toContain("Tin nhắn đã lưu vẫn còn");
    fireEvent.click(screen.getByRole("button", { name: "Thôi" }));
    expect(requests.filter((request) => request.url.endsWith("/logout"))).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Đăng xuất" }));
    fireEvent.click(screen.getByRole("button", { name: "Vẫn đăng xuất" }));
    await advance(0);
    expect(requests.filter((request) => request.method === "POST" && request.url === "/api/v1/instances/default/logout")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe(
      "Đã đăng xuất và xoá phiên Zalo đã lưu. Đã dừng và gỡ tiến trình nghe tin nền. Tin nhắn đã lưu vẫn còn.",
    );
    // logged out: the page offers the QR login again, and no second Đăng xuất
    expect(screen.getByRole("button", { name: "Đăng nhập bằng mã QR" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Đăng xuất" })).toBeNull();
  });

  it("after a login on a server that starts the listener by itself, says so instead of offering a restart (ADR-0008)", async () => {
    vi.useRealTimers();
    const state: LoginState = {
      session_state: "saved", account: { zalo_uid: "1", display_name: "Nguyễn Văn An" },
      login: { status: "succeeded", qr_renewed_at: null, reason: null }, can_restart_daemon: false,
    };
    const api: LoginApi = {
      getLoginState: () => Promise.resolve(state), startLogin: () => Promise.resolve(state),
      getQrDataUrl: () => Promise.reject(new Error("no QR")), restartDaemon: vi.fn(), logout: vi.fn(),
    };
    render(<LoginScreen instance="default" loginApi={api} pollIntervalMs={POLL_MS} />);
    expect((await screen.findByTestId("listener-autostart-note")).textContent).toContain("tự bật và chạy ngầm");
    expect(screen.queryByRole("button", { name: "Khởi động lại tiến trình nền" })).toBeNull();
  });
});
