import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { ApiRequestError } from "../../../../../../src/core/http/api_client_adapter.ts";
import { SendPolicyApiAdapter } from "../../../../../../src/domains/messaging/send_policies/adapters/send_policy_api_adapter.ts";
import { SendPolicyScreen } from "../../../../../../src/domains/messaging/send_policies/interface/send_policy_screen.tsx";
import type { SendPolicyApi } from "../../../../../../src/domains/messaging/send_policies/models/send_policy_model.ts";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

function setUp() {
  const fixture = createApiClientFixture();
  const sendPolicyApi = new SendPolicyApiAdapter(fixture.apiClient);
  render(<SendPolicyScreen instance={MOCK_INSTANCE.primary} sendPolicyApi={sendPolicyApi} />);
  return { ...fixture, sendPolicyApi };
}

/** the JSON bodies the page sent with `method` to a path ending in `suffix` */
function bodiesTo(requests: ReturnType<typeof setUp>["requests"], method: string, suffix: string): unknown[] {
  return requests.filter((request) => request.method === method && request.url.split("?")[0]?.endsWith(suffix)).map((request) => request.body);
}

function modeSelect(name: string): HTMLSelectElement {
  return screen.getByRole("combobox", { name: `Chế độ gửi của ${name}` }) as HTMLSelectElement;
}

describe("SendPolicyScreen: Quyền gửi (ADR-0007 §6, §12 item 5)", () => {
  afterEach(() => cleanup());

  it("lists every conversation with its mode, the default ones as Mặc định, the hidden one and the owner's Cloud marked", async () => {
    setUp();
    await screen.findByTestId("policy-11");
    expect(modeSelect("Trần Thị Bích").value).toBe("auto_send");
    expect(modeSelect("Anh Hùng").value).toBe("default");
    expect(within(modeSelect("Anh Hùng")).getByRole("option", { name: "Mặc định (Chỉ nháp)" })).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "Khi nào agent làm việc trong Gia đình" }) as HTMLSelectElement).value).toBe("default");
    expect((screen.getByRole("combobox", { name: "Khi nào agent làm việc trong Nhóm dự án" }) as HTMLSelectElement).value).toBe("needs_answer");
    expect(screen.queryByRole("combobox", { name: "Khi nào agent làm việc trong Anh Hùng" })).toBeNull();
    expect(screen.getByTestId("policy-16").textContent).toContain("Ẩn khỏi agent");
    expect(screen.getByTestId("policy-17").textContent).toContain("Cloud của tôi: agent không gửi");
    expect(screen.getByText("6 hội thoại")).toBeTruthy();
  });

  it("a new mode is saved at once with the row's version (null: it had none) and said in a notice", async () => {
    const { requests } = setUp();
    await screen.findByTestId("policy-13");
    fireEvent.change(modeSelect("Anh Hùng"), { target: { value: "auto_send" } });
    expect((await screen.findByRole("status")).textContent).toBe("Anh Hùng: Cho phép.");
    expect(bodiesTo(requests, "PUT", "/conversations/13/policy")).toEqual([{ version: null, mode: "auto_send" }]);
    await waitFor(() => expect(modeSelect("Anh Hùng").value).toBe("auto_send"));

    fireEvent.change(modeSelect("Anh Hùng"), { target: { value: "default" } });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Anh Hùng: Chỉ nháp (mặc định)."));
    expect(bodiesTo(requests, "PUT", "/conversations/13/policy")).toEqual([{ version: null, mode: "auto_send" }, { version: 1, mode: null }]);
  });

  it("Chặn tells how many waiting drafts it discarded; the group trigger cannot change while blocked", async () => {
    setUp();
    await screen.findByTestId("policy-12");
    fireEvent.change(modeSelect("Gia đình"), { target: { value: "blocked" } });
    const notice = await screen.findByRole("status");
    expect(notice.textContent).toContain("Gia đình: Chặn. Agent không được ping");
    expect(notice.textContent).toContain("Đã bỏ 1 nháp đang chờ");
    await waitFor(() => expect((screen.getByRole("combobox", { name: "Khi nào agent làm việc trong Gia đình" }) as HTMLSelectElement).disabled).toBe(true));
  });

  it("Ẩn khỏi agent is its own switch; the hidden-only filter asks the server for the hidden ones", async () => {
    const { requests } = setUp();
    const row = await screen.findByTestId("policy-13");
    fireEvent.click(within(row).getByRole("checkbox", { name: "Ẩn khỏi agent" }));
    expect((await screen.findByRole("status")).textContent).toContain("Hội thoại đang ẩn khỏi agent.");
    expect(bodiesTo(requests, "PUT", "/conversations/13/policy")).toEqual([{ version: null, is_hidden_from_mcp: true }]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Chỉ hội thoại ẩn" }));
    await waitFor(() => expect(screen.queryByTestId("policy-11")).toBeNull());
    expect(screen.getByTestId("policy-13")).toBeTruthy();
    expect(screen.getByTestId("policy-16")).toBeTruthy();
    expect(requests.some((request) => request.method === "GET" && request.url.includes("is_hidden_from_mcp=true"))).toBe(true);
  });

  it("searches by name and filters by type", async () => {
    setUp();
    await screen.findByTestId("policy-11");
    fireEvent.change(screen.getByRole("combobox", { name: "Loại" }), { target: { value: "group" } });
    await waitFor(() => expect(screen.queryByTestId("policy-11")).toBeNull());
    expect(screen.getByTestId("policy-12")).toBeTruthy();
    fireEvent.input(screen.getByRole("textbox", { name: "Tìm theo tên" }), { target: { value: "dự án" } });
    fireEvent.click(screen.getByRole("button", { name: "Tìm" }));
    await waitFor(() => expect(screen.queryByTestId("policy-12")).toBeNull());
    expect(screen.getByTestId("policy-15")).toBeTruthy();
  });

  it("saves the defaults with their version; rows without their own mode follow", async () => {
    const { requests } = setUp();
    await screen.findByTestId("policy-13");
    const card = screen.getByRole("article", { name: "Chế độ mặc định" });
    const save = within(card).getByRole("button", { name: "Lưu mặc định" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(card.textContent).toContain("2 tin mỗi phút, 5 tin mỗi giờ");
    // owner rule 12/12: the config path is not shown inline, only behind the shared Chi tiết toggle with its Sao chép button
    const toggle = within(card).getByRole("button", { name: "Đổi giới hạn hoặc chạy thử" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(panel?.hidden).toBe(true);
    expect(panel?.textContent).toContain("~/.config/zano-relay/config.yaml");
    fireEvent.click(toggle);
    expect(panel?.hidden).toBe(false);
    expect(within(card).getByRole("button", { name: "Sao chép đường dẫn", description: "File cấu hình" })).toBeTruthy();
    fireEvent.change(within(card).getByRole("combobox", { name: "Chat 1-1" }), { target: { value: "blocked" } });
    fireEvent.click(save);
    // the opened Chi tiết has its own Sao chép status region: the screen's notice is found by its test id
    expect((await screen.findByTestId("policy-notice")).textContent).toContain("Đã lưu chế độ mặc định");
    expect(bodiesTo(requests, "PUT", "/send-settings")).toEqual([
      { version: 1, default_user_mode: "blocked", default_group_mode: "draft_only", default_group_trigger: "mention_only" },
    ]);
    await waitFor(() => expect(within(modeSelect("Anh Hùng")).getByRole("option", { name: "Mặc định (Chặn)" })).toBeTruthy());
  });

  it("a version conflict reloads the list and says why", async () => {
    const sendPolicyApi = new SendPolicyApiAdapter(createApiClientFixture().apiClient);
    let listCount = 0;
    const api: SendPolicyApi = {
      listConversations: (...args) => {
        listCount += 1;
        return sendPolicyApi.listConversations(...args);
      },
      setPolicy: () => Promise.reject(new ApiRequestError(409, "version_conflict", "Quyền gửi của hội thoại này vừa đổi ở nơi khác.")),
      listChanges: (...args) => sendPolicyApi.listChanges(...args),
      getDefaults: (...args) => sendPolicyApi.getDefaults(...args),
      setDefaults: (...args) => sendPolicyApi.setDefaults(...args),
    };
    render(<SendPolicyScreen instance={MOCK_INSTANCE.primary} sendPolicyApi={api} />);
    await screen.findByTestId("policy-13");
    fireEvent.change(modeSelect("Anh Hùng"), { target: { value: "blocked" } });
    expect((await screen.findByRole("status")).textContent).toBe("Quyền gửi của hội thoại này vừa đổi ở nơi khác. Danh sách đã tải lại.");
    await waitFor(() => expect(listCount).toBe(2));
  });

  it("Lịch sử lists who changed what, newest first, including a change just made", async () => {
    setUp();
    await screen.findByTestId("policy-13");
    fireEvent.change(modeSelect("Anh Hùng"), { target: { value: "auto_send" } });
    await screen.findByRole("status");
    fireEvent.click(screen.getByRole("tab", { name: "Lịch sử" }));
    const list = await screen.findByRole("list", { name: "Lịch sử thay đổi quyền gửi" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((item) => item.querySelector("strong")?.textContent)).toEqual(["Anh Hùng", "Hồ sơ riêng", "Nhóm dự án", "Chế độ mặc định"]);
    expect(items[0]?.textContent).toContain("Trang cấu hình");
    expect(items[0]?.textContent).toContain("chế độ mặc định, agent đọc được → Cho phép, agent đọc được");
    expect(items[1]?.textContent).toContain("CLI");
    expect(items[1]?.textContent).toContain("Chỉ nháp, agent đọc được → Chặn, ẩn khỏi agent");
    expect(items[2]?.textContent).toContain("Nhập từ allowlist");
    expect(items[2]?.textContent).toContain("mặc định → Cho phép, khi cần trả lời, agent đọc được");
    expect(items[3]?.textContent).toContain("1-1: Chỉ nháp, nhóm: Chỉ nháp, chỉ khi được tag");
  });
});
