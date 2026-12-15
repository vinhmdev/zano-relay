import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../../../src/bootstrap/app_module.tsx";
import { MOCK_INSTANCE } from "../../fixtures/config_ui_api_fixture.ts";
import { createConfigUiApiFake, createFakeFetch } from "../../support/config_ui_api_fake.ts";
import type { ConfigUiApiFakeOptions } from "../../support/config_ui_api_fake.ts";
import { advanceFakeClock, useFakeClock } from "../../support/fake_clock_fixture.ts";

const INSTANCE_KEY = "zano_relay_ui_instance";

function setUp(options: ConfigUiApiFakeOptions = {}) {
  const fake = createConfigUiApiFake(options);
  const { fetchFn, requests } = createFakeFetch(fake);
  const view = render(<AppModule fetchFn={fetchFn} storage={window.localStorage} />);
  return { fake, requests, view };
}

describe("AppModule: a plain URL, no ticket and no token (ADR-0007 §3 as amended)", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => cleanup());

  it("loads straight away: no session call, no Authorization header, the default instance first", async () => {
    const { requests } = setUp();
    expect(await screen.findByText("Nguyễn Văn An", { selector: "dd" })).toBeTruthy();
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      "GET /api/v1/instances",
      "GET /api/v1/instances/default/status",
    ]);
    for (const request of requests) expect(request.headers.authorization).toBeUndefined();
    // the footer says how to stop the page in words, no command (owner rule 12/12/2026), never a make target
    const footer = document.querySelector("footer")?.textContent ?? "";
    expect(footer).toContain("Ctrl+C trong cửa sổ Terminal đã mở trang.");
    expect(footer).not.toContain("npx");
    expect(footer).not.toMatch(/\bmake\b/);
  });

  it("opens on the instance `web` was started for (start_instance), over the remembered one", async () => {
    window.localStorage.setItem(INSTANCE_KEY, MOCK_INSTANCE.primary);
    const { requests } = setUp({ startInstance: MOCK_INSTANCE.work });
    await screen.findByText("An (công việc)", { selector: "dd" });
    expect(requests.some((request) => request.url === "/api/v1/instances/cong-viec/status")).toBe(true);
    expect(requests.some((request) => request.url === "/api/v1/instances/default/status")).toBe(false);
  });

  it("without start_instance, reopens the instance remembered from the last visit", async () => {
    window.localStorage.setItem(INSTANCE_KEY, MOCK_INSTANCE.work);
    setUp();
    expect(await screen.findByText("An (công việc)", { selector: "dd" })).toBeTruthy();
  });

  it("an instance an older build made: no tab works until Nâng cấp is pressed, nothing is written by looking, then the page opens as usual", async () => {
    const { requests } = setUp({ startInstance: MOCK_INSTANCE.old });
    expect(await screen.findByRole("heading", { name: "Cần nâng cấp dữ liệu" })).toBeTruthy();
    expect(screen.getByText(/Chưa bấm thì chưa có gì thay đổi/)).toBeTruthy();
    expect(screen.getByRole("option", { name: /ban-cu.*cần nâng cấp/ })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Đồng bộ" }).disabled).toBe(true);
    expect(requests.map((request) => request.url)).toEqual(["/api/v1/instances"]);
    expect(requests.every((request) => request.method === "GET")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Nâng cấp" }));
    expect(await screen.findByText("Đã nâng cấp dữ liệu. Nghe tin nền đã chạy lại bằng bản mới.")).toBeTruthy();
    await screen.findByText("An (kho)", { selector: "dd" });
    expect(requests.filter((request) => request.method === "POST").map((request) => request.url)).toEqual(["/api/v1/instances/ban-cu/upgrade"]);
    expect(screen.queryByRole("heading", { name: "Cần nâng cấp dữ liệu" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Đồng bộ" }));
    expect(screen.queryByText(/Đã nâng cấp dữ liệu/)).toBeNull();
  });

  it("an upgrade the server refuses shows why and can be pressed again", async () => {
    const fake = createConfigUiApiFake({ startInstance: MOCK_INSTANCE.old });
    const { fetchFn } = createFakeFetch(fake);
    let isRefused = true;
    const refuseOnce: typeof fetch = (input, init) => {
      if (isRefused && init?.method === "POST") {
        isRefused = false;
        const body = JSON.stringify({ error: { code: "refused", message: "Lệnh listen trong Terminal (pid 77) đang dùng dữ liệu này." } });
        return Promise.resolve(new Response(body, { status: 409, headers: { "content-type": "application/json" } }));
      }
      return fetchFn(input, init);
    };
    render(<AppModule fetchFn={refuseOnce} storage={window.localStorage} />);
    fireEvent.click(await screen.findByRole("button", { name: "Nâng cấp" }));
    expect((await screen.findByRole("alert")).textContent).toContain("pid 77");
    fireEvent.click(screen.getByRole("button", { name: "Nâng cấp" }));
    expect(await screen.findByText(/Đã nâng cấp dữ liệu\./)).toBeTruthy();
  });

  it("switching instance reloads the screen for that instance", async () => {
    const { requests } = setUp();
    await screen.findByText("Nguyễn Văn An", { selector: "dd" });
    fireEvent.change(screen.getByRole("combobox", { name: /^Instance/ }), { target: { value: MOCK_INSTANCE.work } });
    await screen.findByText("An (công việc)", { selector: "dd" });
    await waitFor(() => expect(requests.at(-1)?.url).toBe("/api/v1/instances/cong-viec/status"));
  });

  it("Mở Nháp on Tổng quan opens the Nháp tab; sending a draft there lowers the count the status card shows", async () => {
    const { requests } = setUp();
    await screen.findByText("Nguyễn Văn An", { selector: "dd" });
    fireEvent.click(screen.getByRole("button", { name: "Mở Nháp" }));
    const card = await screen.findByTestId("draft-31");
    fireEvent.click(within(card).getByRole("button", { name: "Gửi" }));
    await screen.findByText("Đã gửi tới Trần Thị Bích.");
    await waitFor(() => expect(requests.filter((request) => request.url === "/api/v1/instances").length).toBeGreaterThan(1));
    fireEvent.click(within(screen.getByRole("navigation", { name: "Màn hình" })).getByRole("button", { name: "Tổng quan" }));
    expect((await screen.findByText("Đang chờ duyệt")).closest(".card")?.textContent).toContain("Đang chờ duyệt2");
  });

  it("Tắt trang asks once, posts JSON to /shutdown, then shows 'Đã tắt trang cấu hình'", async () => {
    const { requests } = setUp();
    await screen.findByText("Nguyễn Văn An", { selector: "dd" });

    fireEvent.click(screen.getByRole("button", { name: "Tắt trang" }));
    expect(requests.some((request) => request.url === "/api/v1/shutdown")).toBe(false);
    const confirm = within(screen.getByRole("group", { name: "Tắt trang cấu hình" }));
    fireEvent.click(confirm.getByRole("button", { name: "Tắt trang" }));

    const off = await screen.findByRole("alert");
    expect(within(off).getByRole("heading").textContent).toBe("Đã tắt trang cấu hình");
    expect(off.textContent).toContain("Đã tắt theo nút Tắt trang.");
    // the page does not know whether the daemon runs: it only says the daemon is not affected (QA f61147f finding 2)
    expect(off.textContent).toContain("Tiến trình nền không bị ảnh hưởng.");
    expect(off.textContent).not.toMatch(/vẫn chạy/);
    expect(off.textContent).toContain("npx github:vinhmdev/zano-relay web");
    expect(off.textContent).not.toMatch(/\bmake\b/);
    const shutdown = requests.find((request) => request.url === "/api/v1/shutdown");
    expect(shutdown?.method).toBe("POST");
    expect(shutdown?.headers["content-type"]).toBe("application/json");
    expect(shutdown?.body).toEqual({});
  });

  it("Huỷ keeps the page on", async () => {
    const { requests } = setUp();
    await screen.findByText("Nguyễn Văn An", { selector: "dd" });
    fireEvent.click(screen.getByRole("button", { name: "Tắt trang" }));
    fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
    expect(screen.getByRole("button", { name: "Tắt trang" })).toBeTruthy();
    expect(requests.some((request) => request.url === "/api/v1/shutdown")).toBe(false);
  });

  it("a server that stopped answering (Ctrl+C in the terminal) shows the same off screen, without 'theo nút'", async () => {
    const { fake } = setUp();
    await screen.findByText("Nguyễn Văn An", { selector: "dd" });
    // the terminal's Ctrl+C: the next request cannot connect
    fake.handle({ method: "POST", url: "/api/v1/shutdown", contentType: "application/json", body: {} });
    fireEvent.change(screen.getByRole("combobox", { name: /^Instance/ }), { target: { value: MOCK_INSTANCE.work } });
    // the page asks GET /instances once more after about a second before it says so (review finding 3)
    const off = await screen.findByRole("alert", {}, { timeout: 3_000 });
    expect(within(off).getByRole("heading").textContent).toBe("Đã tắt trang cấu hình");
    expect(off.textContent).not.toContain("theo nút");
    expect(off.textContent).toContain("Tiến trình nền không bị ảnh hưởng.");
    expect(off.textContent).not.toMatch(/vẫn chạy/);
  });
});

describe("AppModule: one failed request is not 'Đã tắt trang' (review finding 3)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useFakeClock();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const instanceListLoads = (requests: Array<{ method: string; url: string }>): number =>
    requests.filter((request) => request.method === "GET" && request.url === "/api/v1/instances").length;

  it("a blip: the request fails, the recheck of GET /instances a second later answers, and the page stays on", async () => {
    const { fake, requests } = setUp();
    await advanceFakeClock(0);
    const loadsBefore = instanceListLoads(requests);
    fake.handle({ method: "POST", url: "/api/v1/shutdown", contentType: "application/json", body: {} });
    fireEvent.click(screen.getByRole("button", { name: "Làm mới" }));
    await advanceFakeClock(0);
    fake.turnOn();
    await advanceFakeClock(500);
    expect(instanceListLoads(requests)).toBe(loadsBefore + 1);
    await advanceFakeClock(600);
    expect(instanceListLoads(requests)).toBe(loadsBefore + 2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Tắt trang" })).toBeTruthy();
  });

  it("still unreachable on the recheck: then the page says 'Đã tắt trang cấu hình'", async () => {
    const { fake, requests } = setUp();
    await advanceFakeClock(0);
    const loadsBefore = instanceListLoads(requests);
    fake.handle({ method: "POST", url: "/api/v1/shutdown", contentType: "application/json", body: {} });
    fireEvent.click(screen.getByRole("button", { name: "Làm mới" }));
    await advanceFakeClock(500);
    expect(screen.queryByRole("alert")).toBeNull();
    await advanceFakeClock(600);
    expect(instanceListLoads(requests)).toBe(loadsBefore + 2);
    expect(within(screen.getByRole("alert")).getByRole("heading").textContent).toBe("Đã tắt trang cấu hình");
  });
});

describe("AppModule: the switcher follows the login state (QA F4)", () => {
  /** the fake's login steps (waiting → scanned → succeeded) and the page's login poll */
  const LOGIN_STEP_MS = 6_000;
  const POLL_MS = 2_000;
  /** the Đăng nhập tab's light re-check once no login runs */
  const STATUS_CHECK_MS = 15_000;

  beforeEach(() => {
    window.localStorage.clear();
    useFakeClock();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  async function openPage() {
    const { fake, requests } = setUp();
    await advanceFakeClock(0);
    const instanceListLoads = () => requests.filter((request) => request.method === "GET" && request.url === "/api/v1/instances").length;
    return { fake, requests, instanceListLoads };
  }

  const pillText = (): string => screen.getByTestId("switcher-login-state").textContent ?? "";
  const switcher = (): HTMLSelectElement => screen.getByRole("combobox", { name: /^Instance/ });
  const optionText = (name: string): string =>
    Array.from(switcher().options).find((option) => option.value === name)?.textContent ?? "";
  const choose = async (name: string): Promise<void> => {
    fireEvent.change(switcher(), { target: { value: name } });
    await advanceFakeClock(0);
  };
  const openTab = async (label: string): Promise<void> => {
    fireEvent.click(within(screen.getByRole("navigation", { name: "Màn hình" })).getByRole("button", { name: label }));
    await advanceFakeClock(0);
  };

  it("Làm mới on Tổng quan reloads the switcher: a stopped daemon, then a session Zalo refused", async () => {
    const { fake, instanceListLoads } = await openPage();
    expect(pillText()).toBe("Đang chạy, đã kết nối");

    fake.changeInstance(MOCK_INSTANCE.primary, { daemonState: "stopped" });
    fireEvent.click(screen.getByRole("button", { name: "Làm mới" }));
    await advanceFakeClock(0);
    expect(screen.getByTestId("session-state").textContent).toBe("Có phiên đã lưu, dịch vụ đang dừng");
    expect(pillText()).toBe("Có phiên đã lưu, dịch vụ đang dừng");
    expect(instanceListLoads()).toBe(2);

    fake.changeInstance(MOCK_INSTANCE.primary, { sessionCheck: "refused" });
    expect(optionText(MOCK_INSTANCE.primary)).not.toContain("cần đăng nhập lại");
    fireEvent.click(screen.getByRole("button", { name: "Làm mới" }));
    await advanceFakeClock(0);
    expect(pillText()).toMatch(/^Đã bị đăng xuất/);
    expect(optionText(MOCK_INSTANCE.primary)).toBe("default (mặc định) — Nguyễn Văn An — cần đăng nhập lại");
  });

  it("a refused session, then a QR login in the page: the switcher drops 'cần đăng nhập lại' and shows the restarted daemon", async () => {
    const { requests } = await openPage();
    await choose(MOCK_INSTANCE.loggedOut);
    expect(pillText()).toMatch(/^Đã bị đăng xuất/);
    expect(optionText(MOCK_INSTANCE.loggedOut)).toContain("cần đăng nhập lại");

    await openTab("Đăng nhập");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập lại bằng mã QR" }));
    await advanceFakeClock(0);
    expect(pillText()).toMatch(/^Đã bị đăng xuất/);

    await advanceFakeClock(2 * LOGIN_STEP_MS + POLL_MS);
    expect(screen.getByTestId("login-status").textContent).toBe("Đăng nhập thành công");
    // the page restarted the daemon by itself; the switcher, like the card, shows what the server says now
    expect(requests.filter((request) => request.url === "/api/v1/instances/bi-dang-xuat/daemon/restart")).toHaveLength(1);
    expect(pillText()).toBe("Đang chạy, đã kết nối");
    expect(screen.getByTestId("session-state").textContent).toBe("Đang chạy, đã kết nối");
    expect(optionText(MOCK_INSTANCE.loggedOut)).toBe("bi-dang-xuat — An (bán hàng)");
  });

  it("a QR login that succeeds without a daemon restart still reloads the switcher", async () => {
    const { requests, instanceListLoads } = await openPage();
    await choose(MOCK_INSTANCE.work);
    expect(pillText()).toBe("Chưa đăng nhập");

    await openTab("Đăng nhập");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập bằng mã QR" }));
    await advanceFakeClock(0);
    // the fake lets this instance's first QR expire; the second one succeeds
    await advanceFakeClock(2 * LOGIN_STEP_MS + POLL_MS);
    fireEvent.click(screen.getByRole("button", { name: "Tạo mã mới" }));
    await advanceFakeClock(0);
    const loadsBeforeSuccess = instanceListLoads();

    await advanceFakeClock(2 * LOGIN_STEP_MS + POLL_MS);
    expect(screen.getByTestId("login-status").textContent).toBe("Đăng nhập thành công");
    expect(requests.some((request) => request.url.endsWith("/daemon/restart"))).toBe(false);
    expect(instanceListLoads()).toBe(loadsBeforeSuccess + 1);
    expect(pillText()).toBe("Có phiên đã lưu, chưa cài dịch vụ");
  });

  it("staying on Đăng nhập after a successful login: a session Zalo refuses later shows up without a tab switch (QA 51b7e43 finding 5)", async () => {
    const { fake } = await openPage();
    await choose(MOCK_INSTANCE.work);
    await openTab("Đăng nhập");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập bằng mã QR" }));
    await advanceFakeClock(0);
    await advanceFakeClock(2 * LOGIN_STEP_MS + POLL_MS);
    fireEvent.click(screen.getByRole("button", { name: "Tạo mã mới" }));
    await advanceFakeClock(0);
    await advanceFakeClock(2 * LOGIN_STEP_MS + POLL_MS);
    expect(screen.getByTestId("login-status").textContent).toBe("Đăng nhập thành công");

    // later, Zalo refuses the new session while the owner stays on this tab
    fake.changeInstance(MOCK_INSTANCE.work, { sessionCheck: "refused" });
    await advanceFakeClock(STATUS_CHECK_MS);
    expect(screen.getByTestId("session-state").textContent).toMatch(/^Đã bị đăng xuất/);
    expect(screen.queryByText("Đăng nhập thành công")).toBeNull();
    expect(pillText()).toMatch(/^Đã bị đăng xuất/);
  });

  it("'Khởi động lại tiến trình nền' pressed by hand reloads the switcher", async () => {
    await openPage();
    await choose(MOCK_INSTANCE.loggedOut);
    await openTab("Đăng nhập");
    fireEvent.click(screen.getByRole("button", { name: "Đăng nhập lại bằng mã QR" }));
    await advanceFakeClock(0);
    // leave the screen while the login runs: back on it, the login has already succeeded and the restart waits for a click
    await openTab("Tổng quan");
    await advanceFakeClock(2 * LOGIN_STEP_MS);
    await openTab("Đăng nhập");
    expect(screen.getByTestId("login-status").textContent).toBe("Đăng nhập thành công");
    expect(pillText()).toBe("Có phiên đã lưu, dịch vụ đang dừng");

    fireEvent.click(screen.getByRole("button", { name: "Khởi động lại tiến trình nền" }));
    await advanceFakeClock(0);
    expect(screen.getByRole("status").textContent).toBe("Đã khởi động lại tiến trình nền, đang chạy với phiên mới.");
    expect(screen.getByRole("status").closest(".notice")?.textContent).toContain("local.zano-relay.bi-dang-xuat");
    expect(pillText()).toBe("Đang chạy, đã kết nối");
  });

  it("choosing another instance reloads the list, so every option shows what changed since the page opened", async () => {
    const { fake } = await openPage();
    expect(optionText(MOCK_INSTANCE.primary)).toBe("default (mặc định) — Nguyễn Văn An");

    fake.changeInstance(MOCK_INSTANCE.primary, { sessionCheck: "refused" });
    await choose(MOCK_INSTANCE.work);
    expect(optionText(MOCK_INSTANCE.primary)).toBe("default (mặc định) — Nguyễn Văn An — cần đăng nhập lại");
    expect(switcher().value).toBe(MOCK_INSTANCE.work);

    await choose(MOCK_INSTANCE.primary);
    expect(pillText()).toMatch(/^Đã bị đăng xuất/);
  });
});
