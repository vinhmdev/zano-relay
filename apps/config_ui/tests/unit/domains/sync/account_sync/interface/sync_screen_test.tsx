import { cleanup, fireEvent, render, screen, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "../../../../../../src/core/http/api_client_adapter.ts";
import { SyncApiAdapter } from "../../../../../../src/domains/sync/account_sync/adapters/sync_api_adapter.ts";
import { SyncScreen } from "../../../../../../src/domains/sync/account_sync/interface/sync_screen.tsx";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";
import { advanceFakeClock, useFakeClock } from "../../../../../support/fake_clock_fixture.ts";

const RUN_MS = 5_000;
const PHONE_STEP_MS = 4_000;
const POLL_MS = 2_000;

function setUp() {
  const fixture = createApiClientFixture({ syncRunMs: RUN_MS, phoneSyncStepMs: PHONE_STEP_MS });
  render(<SyncScreen instance={MOCK_INSTANCE.primary} syncApi={new SyncApiAdapter(fixture.apiClient)} pollIntervalMs={POLL_MS} />);
  return fixture;
}

/** What a person sees: the text of an element without anything inside a `hidden` element (a collapsed Chi tiết panel). */
function visibleText(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll("[hidden]").forEach((hidden) => hidden.remove());
  return copy.textContent ?? "";
}

describe("SyncScreen (ADR-0007 §5)", () => {
  beforeEach(() => useFakeClock());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("starts a sync with the chosen scope, follows it to done, then stops polling and refreshes the run list", async () => {
    const { requests } = setUp();
    await advanceFakeClock(0);
    expect(screen.getByText("Zalo trả lỗi 429 (quá nhiều yêu cầu); lần sau sẽ chạy tiếp.")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Nhóm"));
    fireEvent.click(screen.getByRole("button", { name: "Đồng bộ ngay" }));
    await advanceFakeClock(0);
    const post = requests.find((request) => request.method === "POST");
    expect(post?.url).toBe("/api/v1/instances/default/sync-runs");
    expect(post?.body).toEqual({ scope: "groups" });
    expect(screen.getByTestId("sync-run-status").textContent).toBe("Đang chạy");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Đang đồng bộ…" }).disabled).toBe(true);

    await advanceFakeClock(RUN_MS + POLL_MS);
    expect(screen.getByTestId("sync-run-status").textContent).toBe("Xong");
    const runPolls = () => requests.filter((request) => request.url.endsWith("/sync-runs/501")).length;
    const pollsAtDone = runPolls();
    await advanceFakeClock(5 * POLL_MS);
    expect(runPolls()).toBe(pollsAtDone);
    expect(requests.filter((request) => request.url.endsWith("/sync")).length).toBe(2);
    // the finished run is listed once in Các lần đồng bộ gần đây; its number is only in Chi tiết
    expect([...document.querySelectorAll(".runs > .runs__item")].filter((item) => item.textContent?.includes("Mã lần chạy: #501"))).toHaveLength(1);
  });

  it.each([
    ["the server cannot be reached for a moment", new ApiRequestError(0, null, "Không kết nối được")],
    ["the server answers 500 once", new ApiRequestError(500, "refused", "Lỗi bên trong")],
  ])("keeps following a run after one failed poll, and drops the error on the next answer: %s", async (_why, failure) => {
    const fixture = createApiClientFixture({ syncRunMs: RUN_MS });
    const syncApi = new SyncApiAdapter(fixture.apiClient);
    const poll = vi.spyOn(syncApi, "getSyncRun").mockRejectedValueOnce(failure);
    render(<SyncScreen instance={MOCK_INSTANCE.primary} syncApi={syncApi} pollIntervalMs={POLL_MS} />);
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Đồng bộ ngay" }));
    await advanceFakeClock(0);
    await advanceFakeClock(POLL_MS);
    expect(screen.getByText(failure.message)).toBeTruthy();
    await advanceFakeClock(POLL_MS);
    expect(screen.queryByText(failure.message)).toBeNull();
    expect(screen.getByTestId("sync-run-status").textContent).toBe("Đang chạy");
    await advanceFakeClock(RUN_MS);
    expect(screen.getByTestId("sync-run-status").textContent).toBe("Xong");
    const pollsAtDone = poll.mock.calls.length;
    await advanceFakeClock(5 * POLL_MS);
    expect(poll.mock.calls.length).toBe(pollsAtDone);
  });

  it("keeps trying while every poll fails, and stops on an answer that will not change (401, 403, 404)", async () => {
    const fixture = createApiClientFixture({ syncRunMs: RUN_MS });
    const syncApi = new SyncApiAdapter(fixture.apiClient);
    const poll = vi.spyOn(syncApi, "getSyncRun").mockRejectedValue(new ApiRequestError(503, null, "Đang bận"));
    render(<SyncScreen instance={MOCK_INSTANCE.primary} syncApi={syncApi} pollIntervalMs={POLL_MS} />);
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Đồng bộ ngay" }));
    await advanceFakeClock(0);
    for (let i = 1; i <= 3; i++) {
      await advanceFakeClock(POLL_MS);
      expect(poll).toHaveBeenCalledTimes(i);
    }
    poll.mockRejectedValue(new ApiRequestError(404, "not_found", "Không có lần chạy này"));
    await advanceFakeClock(POLL_MS);
    expect(screen.getByText("Không có lần chạy này")).toBeTruthy();
    await advanceFakeClock(5 * POLL_MS);
    expect(poll).toHaveBeenCalledTimes(4);
  });

  it("asks the owner to confirm on the phone while a phone sync runs", async () => {
    setUp();
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(screen.getByText("Đang chờ tiến trình nền nhận")).toBeTruthy();
    expect(screen.getByText("Hãy mở Zalo trên điện thoại và bấm xác nhận để gửi lịch sử.")).toBeTruthy();
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toContain("tin mới: 1.287");
    expect(screen.queryByText("Hãy mở Zalo trên điện thoại và bấm xác nhận để gửi lịch sử.")).toBeNull();
  });

  it("pulls the last 7 days by default; any number of days, one-tap presets past 30 (ADR-0009)", async () => {
    const { requests } = setUp();
    await advanceFakeClock(0);
    const phonePosts = () => requests.filter((request) => request.method === "POST" && request.url.endsWith("/phone-sync-requests"));
    const days = screen.getByLabelText<HTMLInputElement>("Số ngày gần đây (không giới hạn)");
    expect(days.value).toBe("7");
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(phonePosts().at(-1)?.body).toEqual({ since: "7d" });
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);

    fireEvent.click(screen.getByRole("button", { name: "365 ngày" }));
    expect(days.value).toBe("365");
    expect(screen.getByText(/Khoảng dài có thể mất nhiều phút/)).toBeTruthy();
    fireEvent.input(days, { target: { value: "1200" } });
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(phonePosts().at(-1)?.body).toEqual({ since: "1200d" });
  });

  it("refuses a day count below 1 or a future start date on the page, without asking the server (ADR-0009)", async () => {
    const { requests } = setUp();
    await advanceFakeClock(0);
    const posts = () => requests.filter((request) => request.method === "POST").length;
    fireEvent.input(screen.getByLabelText("Số ngày gần đây (không giới hạn)"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(screen.getByRole("alert").textContent).toBe("Số ngày phải là số nguyên từ 1 trở lên.");

    fireEvent.click(screen.getByLabelText("Từ ngày"));
    const date = screen.getByLabelText<HTMLInputElement>("Lấy tin từ ngày");
    expect(date.max).toBe("2026-12-10");
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(screen.getByRole("alert").textContent).toBe("Chọn ngày bắt đầu.");
    fireEvent.input(date, { target: { value: "2027-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(screen.getByRole("alert").textContent).toBe("Ngày bắt đầu không được ở tương lai.");
    expect(posts()).toBe(0);
  });

  it("drops a picker error as soon as the range changes: new date, new mode, new day count, preset (QA df55bfe #2)", async () => {
    setUp();
    await advanceFakeClock(0);
    const pull = () => fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    const alert = () => screen.queryByRole("alert")?.textContent ?? null;

    fireEvent.click(screen.getByLabelText("Từ ngày"));
    const date = screen.getByLabelText<HTMLInputElement>("Lấy tin từ ngày");
    fireEvent.input(date, { target: { value: "2027-01-01" } });
    pull();
    await advanceFakeClock(0);
    expect(alert()).toBe("Ngày bắt đầu không được ở tương lai.");
    fireEvent.input(date, { target: { value: "2020-01-01" } });
    expect(alert()).toBeNull();

    fireEvent.input(date, { target: { value: "2027-01-01" } });
    pull();
    await advanceFakeClock(0);
    expect(alert()).not.toBeNull();
    fireEvent.click(screen.getByLabelText("Số ngày gần đây"));
    expect(alert()).toBeNull();

    const days = screen.getByLabelText("Số ngày gần đây (không giới hạn)");
    fireEvent.input(days, { target: { value: "0" } });
    pull();
    await advanceFakeClock(0);
    expect(alert()).toBe("Số ngày phải là số nguyên từ 1 trở lên.");
    fireEvent.input(days, { target: { value: "3" } });
    expect(alert()).toBeNull();

    fireEvent.input(days, { target: { value: "0" } });
    pull();
    await advanceFakeClock(0);
    expect(alert()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "365 ngày" }));
    expect(alert()).toBeNull();
  });

  it("pulls from a start date, shown back as the range of the request (ADR-0009)", async () => {
    const { requests } = setUp();
    await advanceFakeClock(0);
    fireEvent.click(screen.getByLabelText("Từ ngày"));
    fireEvent.input(screen.getByLabelText("Lấy tin từ ngày"), { target: { value: "2024-03-01" } });
    expect(screen.getByText(/Khoảng dài có thể mất nhiều phút/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(requests.find((request) => request.method === "POST")?.body).toEqual({ since: "2024-03-01" });
    expect(screen.getByTestId("phone-sync-range").textContent).toMatch(/^Khoảng: từ .*1\/3\/2024|^Khoảng: từ .*01\/03\/2024/);
  });

  it("pulls all history: says what the phone can send, then shows how far the running sync has got (ADR-0009)", async () => {
    const { requests } = setUp();
    await advanceFakeClock(0);
    fireEvent.click(screen.getByLabelText("Toàn bộ lịch sử"));
    expect(screen.getByText(/Điện thoại chỉ gửi được những gì nó còn giữ/)).toBeTruthy();
    expect(screen.getByText(/Chạy lại không tạo tin trùng/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(requests.find((request) => request.method === "POST")?.body).toEqual({ since: "all" });
    expect(screen.getByTestId("phone-sync-range").textContent).toBe("Khoảng: toàn bộ lịch sử");
    expect(screen.queryByTestId("phone-sync-progress")).toBeNull();

    await advanceFakeClock(PHONE_STEP_MS + POLL_MS);
    const progress = screen.getByTestId("phone-sync-progress");
    expect(progress.textContent).toContain("Đã nhận 30/90 hội thoại, 4.210 tin.");
    const meter = screen.getByLabelText<HTMLProgressElement>("Hội thoại đã nhận");
    expect([meter.max, meter.value]).toEqual([90, 30]);
    expect(screen.getByLabelText<HTMLInputElement>("Toàn bộ lịch sử").closest("fieldset")?.disabled).toBe(true);

    await advanceFakeClock(PHONE_STEP_MS + POLL_MS);
    expect(screen.queryByTestId("phone-sync-progress")).toBeNull();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toContain("tin mới: 1.287");
  });

  it("after a reload (or in a second tab) picks the running phone sync up again: range, progress, picker locked (QA df55bfe #1)", async () => {
    const fixture = setUp();
    await advanceFakeClock(0);
    fireEvent.click(screen.getByLabelText("Toàn bộ lịch sử"));
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(PHONE_STEP_MS + POLL_MS);
    cleanup();

    // the same server, a fresh page
    render(<SyncScreen instance={MOCK_INSTANCE.primary} syncApi={new SyncApiAdapter(fixture.apiClient)} pollIntervalMs={POLL_MS} />);
    await advanceFakeClock(0);
    expect(screen.getByTestId("phone-sync-range").textContent).toBe("Khoảng: toàn bộ lịch sử");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Đang kéo…" }).disabled).toBe(true);
    expect(screen.getByTestId("phone-sync-progress").textContent).toContain("Đã nhận 30/90 hội thoại, 4.210 tin.");
    await advanceFakeClock(PHONE_STEP_MS + POLL_MS);
    expect(screen.queryByTestId("phone-sync-progress")).toBeNull();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toContain("tin mới: 1.287");
  });

  it("while a pull runs, the locked picker shows that pull's range (days, from date, all), also after a reload (QA df55bfe #1 nit)", async () => {
    const fixture = setUp();
    await advanceFakeClock(0);
    const reload = async () => {
      cleanup();
      render(<SyncScreen instance={MOCK_INSTANCE.primary} syncApi={new SyncApiAdapter(fixture.apiClient)} pollIntervalMs={POLL_MS} />);
      await advanceFakeClock(0);
    };
    const checked = () => screen.getAllByRole<HTMLInputElement>("radio").filter((radio) => radio.name === "phone-range" && radio.checked).map((radio) => radio.value);

    fireEvent.click(screen.getByRole("button", { name: "30 ngày" }));
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    await reload();
    expect(checked()).toEqual(["days"]);
    expect(screen.getByLabelText<HTMLInputElement>("Số ngày gần đây (không giới hạn)").value).toBe("30");
    expect(screen.getByRole("button", { name: "30 ngày" }).className).toContain("chip--on");
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);
    // done: the picker is the page's own again (7 days by default)
    expect(screen.getByLabelText<HTMLInputElement>("Số ngày gần đây (không giới hạn)").value).toBe("7");

    fireEvent.click(screen.getByLabelText("Từ ngày"));
    fireEvent.input(screen.getByLabelText("Lấy tin từ ngày"), { target: { value: "2024-03-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    await reload();
    expect(checked()).toEqual(["date"]);
    expect(screen.getByLabelText<HTMLInputElement>("Lấy tin từ ngày").value).toBe("2024-03-01");
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);

    fireEvent.click(screen.getByLabelText("Toàn bộ lịch sử"));
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    await reload();
    expect(checked()).toEqual(["all"]);
  });

  it("a background pull's panel shows the chosen range (30 days, with its start), not only the start date, also after a reload", async () => {
    const fixture = setUp();
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "30 ngày" }));
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    const posted = fixture.requests.find((request) => request.method === "POST" && request.url.endsWith("/phone-sync-requests"));
    expect(posted?.body).toEqual({ since: "30d" });
    expect(screen.getByText("Đang chờ tiến trình nền nhận")).toBeTruthy();
    const range = /^Khoảng: 30 ngày \(từ \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}\)$/;
    expect(screen.getByTestId("phone-sync-range").textContent).toMatch(range);

    cleanup();
    render(<SyncScreen instance={MOCK_INSTANCE.primary} syncApi={new SyncApiAdapter(fixture.apiClient)} pollIntervalMs={POLL_MS} />);
    await advanceFakeClock(0);
    expect(screen.getByTestId("phone-sync-range").textContent).toMatch(range);
  });

  it("a page with no open phone sync shows the picker, not an old request (QA df55bfe #1)", async () => {
    setUp();
    await advanceFakeClock(0);
    expect(screen.queryByTestId("phone-sync-range")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Kéo lịch sử từ điện thoại" }).disabled).toBe(false);
  });

  it("labels past phone syncs 'từ điện thoại' with their range, and lists a failed phone request once, with its reason (QA df55bfe #4)", async () => {
    setUp();
    await advanceFakeClock(0);
    await advanceFakeClock(0);
    const pad = (value: number): string => String(value).padStart(2, "0");
    const at = (ms: number): string => {
      const d = new Date(ms);
      return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    const HOUR = 3_600_000;
    const now = Date.now();
    const items = [...document.querySelectorAll(".runs > .runs__item")].map((item) => item.textContent ?? "");
    expect(items.map((text) => /#\d+/.exec(text)?.[0])).toEqual(["#412", "#411", "#410", "#409", "#408", "#66"]);
    const item = (id: string) => items.find((text) => text.includes(id)) ?? "";

    expect(item("#410")).toContain("Đồng bộ từ điện thoại");
    expect(item("#410")).toContain("Mã lần chạy: #410");
    expect(item("#410")).toContain(`Khoảng: 7 ngày (từ ${at(now - 4 * HOUR - 7 * 24 * HOUR - 20_000)})`);
    expect(item("#408")).toContain("Đồng bộ từ điện thoại");
    expect(item("#408")).toContain("Khoảng: toàn bộ lịch sử");
    // the run's request (#68) failed with the same reason: shown with its run, not as a second line
    expect(item("#408")).toContain("Điện thoại đã từ chối yêu cầu.");
    expect(items.filter((text) => text.includes("Điện thoại đã từ chối yêu cầu."))).toHaveLength(1);
    expect(items.some((text) => text.includes("#68"))).toBe(false);
    // a request that never started a run is listed on its own, with its range and reason
    expect(item("#66")).toContain("Kéo từ điện thoại");
    expect(item("#66")).toContain("Mã yêu cầu: #66");
    expect(item("#66")).toContain("Lỗi");
    expect(item("#66")).toContain(`Khoảng: 30 ngày (từ ${at(now - 30 * HOUR - 30 * 24 * HOUR)})`);
    expect(item("#66")).toContain("tiến trình nền không nhận yêu cầu trong 60 giây");
    // other runs carry no range
    expect(item("#412")).not.toContain("Khoảng");
    expect(item("#409")).not.toContain("điện thoại");

    // N1: nothing was received or stored for #408 (the phone declined) and #66 (never picked up): the real reason is the VISIBLE text,
    // and nothing says the pull stopped "midway" or that there is a missing part to fill in (hidden text does not count)
    const rows = [...document.querySelectorAll(".runs > .runs__item")];
    const visible = (id: string): string => visibleText(rows.find((row) => row.textContent?.includes(id)) as Element);
    expect(visible("#408")).toContain("Điện thoại đã từ chối yêu cầu.");
    expect(visible("#408")).not.toMatch(/dừng giữa chừng|bổ sung phần còn thiếu/);
    expect(visible("#66")).toContain("tiến trình nền không nhận yêu cầu trong 60 giây");
    expect(visible("#66")).not.toMatch(/dừng giữa chừng|bổ sung phần còn thiếu/);
    expect(rows.find((row) => row.textContent?.includes("#66"))?.textContent).not.toContain("Chi tiết lý do dừng");
    expect(rows.find((row) => row.textContent?.includes("#408"))?.textContent).not.toContain("Chi tiết lý do dừng");
  });

  it("says Zano-relay asks the phone, not 'the background process': with no daemon installed the page runs it itself (QA df55bfe #5)", async () => {
    setUp();
    await advanceFakeClock(0);
    const card = screen.getByRole("heading", { name: "Kéo lịch sử từ điện thoại" }).closest(".card");
    expect(card?.textContent).toContain("Zano-relay xin điện thoại gửi lại tin cũ. Cần bấm xác nhận trên điện thoại.");
    expect(card?.textContent).not.toContain("Tiến trình nền");
  });

  it("a finished phone sync counts the conversations Zalo gave no id apart, as the CLI does (QA df55bfe #6)", async () => {
    setUp();
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);
    const card = screen.getByRole("heading", { name: "Kéo lịch sử từ điện thoại" }).closest(".card");
    const counts = [...(card?.querySelectorAll("li") ?? [])].map((item) => item.textContent ?? "");
    expect(counts).toContain("hội thoại có tin đã lưu từ điện thoại: 46");
    expect(counts).toContain("hội thoại không xác định id: 2");
  });

  it("a phone pull clicked while this page's 'Đồng bộ ngay' runs says this page is syncing; once it is done the pull starts (QA df55bfe #3, round 2)", async () => {
    const { requests } = setUp();
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Đồng bộ ngay" }));
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(screen.getByRole("alert").textContent).toBe("Trang này đang đồng bộ (lần #501), chờ xong rồi kéo từ điện thoại.");
    expect(screen.queryByTestId("phone-sync-range")).toBeNull();

    await advanceFakeClock(RUN_MS + POLL_MS);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("phone-sync-range")).toBeTruthy();
    expect(requests.filter((request) => request.method === "POST" && request.url.endsWith("/phone-sync-requests"))).toHaveLength(2);
  });

  it("names every count of a sync, listener and phone sync summary in Vietnamese, never by its raw key (QA F3)", async () => {
    setUp();
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Đồng bộ ngay" }));
    await advanceFakeClock(RUN_MS + POLL_MS);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);

    // the main counts are shown; every count (API calls, reconnects…) is in Chi tiết, hidden until opened
    const items = screen.getAllByRole("listitem", { hidden: true }).map((item) => item.textContent ?? "");
    for (const expected of ["bạn bè: 214", "thành viên nhóm: 1.342", "lời gọi API: 57", "tin mới: 642", "lần kết nối lại: 2", "hội thoại có tin đã lưu từ điện thoại: 46"]) {
      expect(items).toContain(expected);
    }
    const labels = items.filter((text) => /^[^:]+: [\d.]+$/.test(text)).map((text) => text.split(":")[0] ?? "");
    expect(labels.length).toBeGreaterThan(10);
    // a raw key (friends, apiCalls, messages_new) is plain ASCII; every Vietnamese label has a diacritic
    expect(labels.filter((label) => !/[^\u0000-\u007f]/.test(label))).toEqual([]);
    expect(items.some((text) => /accountId|stopReason|signal|ingest|errors/.test(text))).toBe(false);
  });

  it("a finished run that found nothing still says so; its counts stay in Chi tiết lần chạy (review b9d0863 #8)", async () => {
    setUp();
    await advanceFakeClock(0);
    const rows = [...document.querySelectorAll(".runs > .runs__item")];
    for (const row of rows) {
      const shown = row.querySelector(":scope > ul.summary, :scope > p.summary");
      const all = row.querySelector(".summary--all");
      if (all === null) continue;
      expect(shown, row.textContent ?? "").not.toBeNull();
      expect(shown?.closest("[hidden]")).toBeNull();
    }
    expect(screen.getAllByRole("button", { name: "Chi tiết lần chạy" }).length).toBe(rows.length);
  });

  it("names every periodic sync scope in Vietnamese and calls conversations 'hội thoại' everywhere (QA f61147f finding 3)", async () => {
    setUp();
    await advanceFakeClock(0);
    const row = (term: string) => screen.getByText(term, { selector: "dt" }).parentElement?.querySelector("dd")?.textContent;
    expect(row("Phạm vi")).toBe("danh bạ, nhóm, lịch sử nhóm");
    expect(row("Hội thoại")).toMatch(/^[\d.]+$/);
    expect(document.body.textContent).not.toMatch(/trò chuyện|contacts|group_history/);
  });

  it("shows an early-stopped phone pull as Lỗi (never Xong) with the stop reason and stored X/Y conversations", async () => {
    const fixture = setUp();
    fixture.fake.setPhoneSyncOutcome(MOCK_INSTANCE.primary, {
      status: "error",
      reason: "lỗi kết nối (đã lưu 12/623 hội thoại điện thoại đã gửi)",
      result: {
        phone_conversations: 12,
        phone_conversations_received: 623,
        phone_unresolved: 0,
        phone_messages_skipped: 0,
        phone_parts_failed: 0,
        phone_stopped_because: "lỗi kết nối (đã lưu 12/623 hội thoại điện thoại đã gửi)",
        messages_new: 410,
        messages_updated: 0,
        api_calls: 19,
        errors: ["phone_sync: lỗi kết nối"],
      },
    });
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);

    const card = screen.getByRole("heading", { name: "Kéo lịch sử từ điện thoại" }).closest(".card");
    const pill = card?.querySelector(".pill");
    expect(pill?.textContent).toBe("Lỗi");
    expect(pill?.className).toContain("pill--bad");
    expect(card?.textContent).not.toContain("Xong");
    // plain Vietnamese first (QA-F2): the sentence, then the technical reason one click away under Chi tiết lý do dừng, never as the red line above it
    const notice = card?.querySelector(".notice--warn");
    expect(notice?.textContent).toBe("Lượt kéo từ điện thoại dừng giữa chừng. Đã lưu tin của 12/623 hội thoại. Chạy lại để bổ sung phần còn thiếu (tin đã lưu không bị lưu trùng).");
    expect(card?.querySelector("p.text-bad")).toBeNull();
    expect(visibleText(card as Element)).toContain("Lượt kéo từ điện thoại dừng giữa chừng. Đã lưu tin của 12/623 hội thoại.");
    const panel = card?.querySelector(".disclosure__panel");
    expect(panel?.hasAttribute("hidden")).toBe(true);
    expect(panel?.textContent).toContain("lỗi kết nối (đã lưu 12/623 hội thoại điện thoại đã gửi)");
    expect(notice && panel && (notice.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);
    fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "Chi tiết lý do dừng" }));
    expect(card?.querySelector(".disclosure__panel")?.hasAttribute("hidden")).toBe(false);
  });

  it("a stopped pull says how many conversations have messages stored and how many had nothing storable (QA-F1)", async () => {
    const fixture = setUp();
    fixture.fake.setPhoneSyncOutcome(MOCK_INSTANCE.primary, {
      status: "error",
      reason: "quá nhiều tin không lưu được (9/9 tin): CHECK constraint failed ×9",
      result: {
        phone_conversations: 480,
        phone_conversations_without_messages: 160,
        phone_conversations_received: 640,
        phone_unresolved: 0,
        phone_messages_skipped: 9,
        phone_parts_failed: 0,
        phone_stopped_because: "quá nhiều tin không lưu được (9/9 tin): CHECK constraint failed ×9",
        phone_too_many_not_stored: true,
        messages_new: 1200,
        messages_updated: 0,
        api_calls: 19,
        errors: ["phone_sync: quá nhiều tin không lưu được (9/9 tin): CHECK constraint failed ×9"],
      },
    });
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);
    const card = screen.getByRole("heading", { name: "Kéo lịch sử từ điện thoại" }).closest(".card");
    expect(card?.querySelector(".notice--warn")?.textContent).toContain("Đã lưu tin của 480/640 hội thoại; 160 hội thoại không có tin nào lưu được.");
    expect(card?.textContent).not.toContain("640/640");
    // a re-run gives the same result for those messages, so the page does not tell the owner to pull again for them
    expect(card?.querySelector(".notice--warn")?.textContent).not.toContain("Chạy lại để bổ sung");
    expect(card?.querySelector(".notice--warn")?.textContent).toContain("Tin không lưu được sẽ vẫn không lưu được khi chạy lại");
    // the save ran to the end: the page says that, never "stopped midway" (QA 49cf253 F2)
    expect(card?.querySelector(".notice--warn")?.textContent).toContain(
      "Lượt kéo từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được. Đã lưu tin của 480/640 hội thoại; 160 hội thoại không có tin nào lưu được.",
    );
    expect(visibleText(card as Element)).not.toContain("dừng giữa chừng");
    expect(card?.querySelector(".pill")?.textContent).toBe("Lỗi");
  });

  it("too many messages not stored AND failed history parts is still a pull that stopped midway (QA 49cf253 F2)", async () => {
    const fixture = setUp();
    fixture.fake.setPhoneSyncOutcome(MOCK_INSTANCE.primary, {
      status: "error",
      reason: "điện thoại không gửi được 1 phần lịch sử; quá nhiều tin không lưu được (9/9 tin): CHECK constraint failed ×9",
      result: {
        phone_conversations: 4,
        phone_conversations_received: 5,
        phone_messages_skipped: 9,
        phone_parts_failed: 1,
        phone_stopped_because: "điện thoại không gửi được 1 phần lịch sử; quá nhiều tin không lưu được (9/9 tin): CHECK constraint failed ×9",
        phone_too_many_not_stored: true,
        messages_new: 20,
        messages_updated: 0,
        api_calls: 3,
        errors: ["phone sync partition p1: code 500"],
      },
    });
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);
    const card = screen.getByRole("heading", { name: "Kéo lịch sử từ điện thoại" }).closest(".card");
    expect(card?.querySelector(".notice--warn")?.textContent).toContain("Lượt kéo từ điện thoại dừng giữa chừng. Đã lưu tin của 4/5 hội thoại.");
    expect(card?.querySelector(".notice--warn")?.textContent).not.toContain("đã lưu xong");
  });

  it("shows failed history parts as Lỗi (never Xong) while completed pulls with skipped messages stay Xong, with Vietnamese detail labels (F2)", async () => {
    const fixture = setUp();
    fixture.fake.setPhoneSyncOutcome(MOCK_INSTANCE.primary, {
      status: "error",
      reason: "điện thoại không gửi được 2 phần lịch sử (mã 500) (đã lưu 45/45 hội thoại điện thoại đã gửi)",
      result: {
        phone_conversations: 45,
        phone_conversations_received: 45,
        phone_unresolved: 0,
        phone_messages_skipped: 3,
        phone_parts_failed: 2,
        phone_stopped_because: "điện thoại không gửi được 2 phần lịch sử (mã 500) (đã lưu 45/45 hội thoại điện thoại đã gửi)",
        messages_new: 900,
        messages_updated: 5,
        api_calls: 7,
        errors: ["phone sync partition p1: code 500", "phone sync partition p2: code 500"],
      },
    });
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);

    const card = screen.getByRole("heading", { name: "Kéo lịch sử từ điện thoại" }).closest(".card");
    expect(card?.querySelector(".pill")?.textContent).toBe("Lỗi");
    expect(card?.querySelector(".pill")?.className).toContain("pill--bad");
    expect(card?.textContent).not.toContain("Xong");
    expect(card?.textContent).toContain("Đã lưu tin của 45/45 hội thoại. Chạy lại để bổ sung phần còn thiếu");
    expect(card?.textContent).toContain("Bỏ qua 3 tin không lưu được");
    expect(card?.textContent).toContain("Điện thoại không gửi được 2 phần lịch sử; phần còn lại đã lưu.");

    const items = [...(card?.querySelectorAll("li") ?? [])].map((item) => item.textContent ?? "");
    const labels = items.filter((text) => /^[^:]+: [\d.]+$/.test(text)).map((text) => text.split(":")[0] ?? "");
    expect(labels.filter((label) => !/[^\u0000-\u007f]/.test(label))).toEqual([]);
    expect(items).toContain("hội thoại điện thoại gửi: 45");
    expect(items).toContain("tin bỏ qua không lưu được: 3");
    expect(items).toContain("phần lịch sử điện thoại lỗi: 2");
  });

  it("shows completed pull with skipped messages only as Xong with skipped notice", async () => {
    const fixture = setUp();
    fixture.fake.setPhoneSyncOutcome(MOCK_INSTANCE.primary, {
      status: "done",
      reason: null,
      result: {
        phone_conversations: 45,
        phone_conversations_received: 45,
        phone_unresolved: 0,
        phone_messages_skipped: 3,
        phone_parts_failed: 0,
        phone_stopped_because: null,
        messages_new: 900,
        messages_updated: 5,
        api_calls: 7,
        errors: [],
      },
    });
    await advanceFakeClock(0);
    fireEvent.click(screen.getByRole("button", { name: "Kéo lịch sử từ điện thoại" }));
    await advanceFakeClock(2 * PHONE_STEP_MS + POLL_MS);

    const card = screen.getByRole("heading", { name: "Kéo lịch sử từ điện thoại" }).closest(".card");
    expect(card?.querySelector(".pill")?.textContent).toBe("Xong");
    expect(card?.textContent).toContain("Bỏ qua 3 tin không lưu được");
    expect(card?.textContent).not.toMatch(/chạy lại để bổ sung phần còn thiếu/i);
  });

  it("shows legacy v0.1.1 stopped/partition-failed rows as Lỗi, hides partial phone banner when cloud-only error happened, and shows it on stopped phone runs", async () => {
    const now = Date.now();
    const { fake, apiClient } = createApiClientFixture({ syncRunMs: RUN_MS, phoneSyncStepMs: PHONE_STEP_MS });
    fake.setSyncData(MOCK_INSTANCE.primary, {
      recentRuns: [
        {
          id: 901,
          kind: "sync",
          status: "error",
          started_at: now - 60_000,
          finished_at: now - 30_000,
          summary: { accountId: 1, phoneConversations: 12, apiCalls: 2, errors: ["phone_sync: cannot store REAL value in INTEGER column messages.ttl"] },
          reason: "phone_sync: cannot store REAL value in INTEGER column messages.ttl",
          phone_sync: true,
          phone_since_ms: 0,
        },
        {
          id: 900,
          kind: "sync",
          status: "done",
          started_at: now - 120_000,
          finished_at: now - 90_000,
          summary: { accountId: 1, phoneConversations: 50, phonePartsFailed: 1, apiCalls: 2, errors: ["phone sync partition p1: code 500"] },
          reason: "phone sync partition p1: code 500",
          phone_sync: true,
          phone_since_ms: 0,
        },
        {
          id: 898,
          kind: "sync",
          status: "error",
          started_at: now - 240_000,
          finished_at: now - 210_000,
          summary: {
            accountId: 1,
            phoneConversations: 45,
            phoneConversationsReceived: 45,
            phonePartsFailed: 0,
            phoneStoppedBecause: null,
            apiCalls: 4,
            errors: ["group_history:g1: timeout"],
          },
          reason: "group_history:g1: timeout",
          phone_sync: true,
          phone_since_ms: 0,
        },
        {
          id: 897,
          kind: "sync",
          status: "stopped",
          started_at: now - 300_000,
          finished_at: now - 270_000,
          summary: {
            accountId: 1,
            phoneConversations: 2,
            phoneConversationsReceived: 5,
            phonePartsFailed: 0,
            phoneStoppedBecause: "Đồng bộ từ điện thoại đã dừng giữa chừng (đã lưu 2/5 hội thoại điện thoại đã gửi)",
            apiCalls: 2,
            errors: [],
          },
          reason: "Đồng bộ từ điện thoại đã dừng giữa chừng (đã lưu 2/5 hội thoại điện thoại đã gửi)",
          phone_sync: true,
          phone_since_ms: 0,
        },
      ],
      failedPhoneRequests: [
        {
          id: 95,
          status: "error",
          run_by: "daemon",
          since_ms: 0,
          requested_at: now - 61_000,
          started_at: now - 60_000,
          finished_at: now - 30_000,
          result: { phone_conversations: 12, errors: ["phone_sync: cannot store REAL value in INTEGER column messages.ttl"] },
          reason: "cannot store REAL value in INTEGER column messages.ttl (dừng giữa chừng; đã lưu 12 hội thoại, bản cũ ghi nhầm là xong; chạy lại để bổ sung)",
          run_id: 901,
        },
        {
          // defense-in-depth: even if a raw done row with phone_sync: error slipped through without a matching run
          id: 94,
          status: "done",
          run_by: "daemon",
          since_ms: 0,
          requested_at: now - 180_000,
          started_at: now - 179_000,
          finished_at: now - 150_000,
          result: { phone_conversations: 9, errors: ["phone_sync: cannot store REAL value in INTEGER column messages.ttl"] },
          reason: null,
          run_id: 899,
        },
      ],
    });
    render(<SyncScreen instance={MOCK_INSTANCE.primary} syncApi={new SyncApiAdapter(apiClient)} pollIntervalMs={POLL_MS} />);
    await advanceFakeClock(0);
    await advanceFakeClock(0);

    const rows = [...document.querySelectorAll(".runs > .runs__item")];
    expect(rows).toHaveLength(5);
    const byText = (needle: string) => rows.find((r) => r.textContent?.includes(needle));

    const run901 = byText("#901");
    expect(run901?.querySelector(".pill")?.textContent).toBe("Lỗi");
    expect(run901?.textContent).not.toContain("Xong");
    expect(run901?.textContent).toContain("đã lưu 12 hội thoại, bản cũ ghi nhầm là xong");
    expect(run901?.textContent).toContain("Đã lưu tin của 12 hội thoại. Chạy lại để bổ sung phần còn thiếu");

    const req94 = byText("#94");
    expect(req94?.querySelector(".pill")?.textContent).toBe("Lỗi");
    expect(req94?.textContent).not.toContain("Xong");
    expect(req94?.textContent).toContain("cannot store REAL value in INTEGER column messages.ttl");
    expect(req94?.textContent).toContain("Đã lưu tin của 9 hội thoại. Chạy lại để bổ sung phần còn thiếu");

    const run900 = byText("#900");
    expect(run900?.querySelector(".pill")?.textContent).toBe("Lỗi");
    expect(run900?.querySelector(".pill")?.className).toContain("pill--bad");
    expect(run900?.textContent).not.toContain("Xong");
    expect(run900?.textContent).toContain("Điện thoại không gửi được 1 phần lịch sử; phần còn lại đã lưu.");

    const run898 = byText("#898");
    expect(run898?.querySelector(".pill")?.textContent).toBe("Lỗi");
    expect(run898?.textContent).toContain("group_history:g1: timeout");
    expect(run898?.textContent).not.toMatch(/dừng giữa chừng|Đã lưu tin của|bổ sung phần còn thiếu/);

    const run897 = byText("#897");
    expect(run897?.querySelector(".pill")?.textContent).toBe("Đã dừng");
    expect(run897?.textContent).toContain("Đã lưu tin của 2/5 hội thoại. Chạy lại để bổ sung phần còn thiếu");
  });

  it("reads a pull v0.2.0 ended for 2 odd messages of 20: Lỗi, what it stored, and to pull again, as this version stores the rest", async () => {
    const reason = "quá nhiều tin không lưu được (2/20): tin không có thời gian dùng được (đã lưu 1/100 hội thoại điện thoại đã gửi)";
    const { fake, apiClient } = createApiClientFixture({ syncRunMs: RUN_MS, phoneSyncStepMs: PHONE_STEP_MS });
    fake.setSyncData(MOCK_INSTANCE.primary, {
      recentRuns: [],
      failedPhoneRequests: [
        {
          id: 95,
          status: "error",
          run_by: "daemon",
          since_ms: 0,
          requested_at: Date.now() - 60_000,
          finished_at: Date.now() - 30_000,
          // v0.2.0 wrote no phone_conversations_without_messages and no phone_too_many_not_stored
          result: {
            phone_conversations: 1,
            phone_conversations_received: 100,
            phone_unresolved: 0,
            phone_messages_skipped: 2,
            phone_parts_failed: 0,
            phone_stopped_because: reason,
            messages_new: 18,
            messages_updated: 0,
            api_calls: 1,
            errors: ["phone_sync: quá nhiều tin không lưu được (2/20): tin không có thời gian dùng được"],
          },
          reason,
          run_id: null,
        },
      ],
    });
    render(<SyncScreen instance={MOCK_INSTANCE.primary} syncApi={new SyncApiAdapter(apiClient)} pollIntervalMs={POLL_MS} />);
    await advanceFakeClock(0);
    const row = document.querySelector(".runs > .runs__item");
    expect(row?.querySelector(".pill")?.textContent).toBe("Lỗi");
    expect(visibleText(row as Element)).toContain("Đã lưu tin của 1/100 hội thoại. Chạy lại để bổ sung phần còn thiếu");
    expect(visibleText(row as Element)).toContain("Bỏ qua 2 tin không lưu được");
    expect(row?.querySelector(".disclosure__panel")?.textContent).toContain(reason);
  });
});
