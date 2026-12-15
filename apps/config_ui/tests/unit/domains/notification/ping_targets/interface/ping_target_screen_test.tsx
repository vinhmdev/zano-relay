import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { PingTargetApiAdapter } from "../../../../../../src/domains/notification/ping_targets/adapters/ping_target_api_adapter.ts";
import { PingTargetScreen } from "../../../../../../src/domains/notification/ping_targets/interface/ping_target_screen.tsx";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

function setUp(instance: string = MOCK_INSTANCE.primary) {
  const fixture = createApiClientFixture();
  render(<PingTargetScreen instance={instance} pingTargetApi={new PingTargetApiAdapter(fixture.apiClient)} />);
  const writes = () => fixture.requests.filter((request) => request.method !== "GET");
  return { ...fixture, writes };
}

const card = (id: string) => screen.findByTestId(`ping-target-${id}`);

describe("PingTargetScreen: Báo tin (ADR-0007 §10)", () => {
  afterEach(() => cleanup());

  it("shows each target in words, its masked URL and HTTP status behind Chi tiết, and the later kinds as disabled cards", async () => {
    setUp();
    const url = await screen.findByText("https://hooks.orca.example/…7f3c");
    expect(url.closest("[hidden]")).not.toBeNull();
    const orca = await card("t1");
    expect(orca.textContent).toContain("Báo khi: có tin mới, mất đăng nhập Zalo");
    expect(orca.textContent).toMatch(/Lần thử gần nhất: .* · được/);
    expect(orca.textContent).toContain("Mã trả lời lần thử gần nhất (HTTP)202");
    expect((await card("t2")).textContent).toContain("lỗi · Hết 10 giây chờ");
    expect(screen.getByText("Kênh Claude Code").closest("[aria-disabled='true']")).not.toBeNull();
  });

  it("adds a target: the form needs a name, an address and an event, says why a save was refused, then shows the address masked", async () => {
    const { writes } = setUp(MOCK_INSTANCE.work);
    fireEvent.click(await screen.findByRole("button", { name: "Thêm nơi nhận" }));
    const form = screen.getByRole("form", { name: "Thêm nơi nhận" });
    const save = within(form).getByRole<HTMLButtonElement>("button", { name: "Lưu" });
    expect(save.disabled).toBe(true);
    expect(form.textContent).toContain("bấm Copy URL");
    fireEvent.change(within(form).getByLabelText("Nơi nhận"), { target: { value: "n8n" } });
    fireEvent.input(within(form).getByLabelText("Tên để nhận ra"), { target: { value: "Luồng trả lời" } });
    fireEvent.input(within(form).getByLabelText("Địa chỉ nhận"), { target: { value: "http://n8n.example/webhook/abc-9999" } });
    fireEvent.click(within(form).getByLabelText("Mất đăng nhập Zalo"));
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toContain("chỉ nhận https://");
    fireEvent.input(within(form).getByLabelText("Địa chỉ nhận"), { target: { value: "https://n8n.example/webhook/abc-9999" } });
    fireEvent.click(save);
    expect((await screen.findByText("Luồng trả lời")).closest("article")?.textContent).toContain("https://n8n.example/…9999");
    expect(screen.queryByRole("form")).toBeNull();
    expect(document.body.innerHTML).not.toContain("abc-9999");
    expect(writes().at(-1)?.body).toEqual({ kind: "n8n", label: "Luồng trả lời", url: "https://n8n.example/webhook/abc-9999", events: ["zalo.messages"] });
  });

  it("editing keeps the stored address unless a new one is pasted", async () => {
    const { writes } = setUp();
    fireEvent.click(within(await card("t1")).getByRole("button", { name: "Sửa" }));
    const form = screen.getByRole("form", { name: /Sửa nơi nhận/ });
    expect(within(form).getByLabelText<HTMLInputElement>(/Địa chỉ nhận mới/).value).toBe("");
    fireEvent.input(within(form).getByLabelText("Tên để nhận ra"), { target: { value: "Bot đêm" } });
    fireEvent.click(within(form).getByRole("button", { name: "Lưu" }));
    expect(await screen.findByText("Bot đêm")).toBeTruthy();
    expect(writes().at(-1)?.body).toEqual({ version: 2, kind: "orca", label: "Bot đêm", events: ["zalo.messages", "zalo.session_lost"] });
  });

  it("the switch turns a target off and on at once", async () => {
    setUp();
    const toggle = async () => within(await card("t1")).getByRole("switch");
    fireEvent.click(await toggle());
    await waitFor(async () => expect((await toggle()).getAttribute("aria-checked")).toBe("false"));
    expect((await card("t1")).textContent).toContain("Đang chờ gửi: 0");
    fireEvent.click(await toggle());
    await waitFor(async () => expect((await toggle()).getAttribute("aria-checked")).toBe("true"));
  });

  it("a test to Orca first warns that it starts a real bot run; Thôi sends nothing", async () => {
    const { writes } = setUp();
    const orca = await card("t1");
    fireEvent.click(within(orca).getByRole("button", { name: "Gửi thử" }));
    expect(within(orca).getByRole("alertdialog").textContent).toContain("Gửi thử tới Orca sẽ chạy bot thật một lần");
    fireEvent.click(within(orca).getByRole("button", { name: "Thôi" }));
    expect(writes()).toEqual([]);
    fireEvent.click(within(orca).getByRole("button", { name: "Gửi thử" }));
    fireEvent.click(within(orca).getByRole("button", { name: "Gửi thử và chạy bot" }));
    await waitFor(() => expect(writes().map((request) => request.url).at(-1)).toContain("/ping-targets/t1/test"));
    await waitFor(async () => expect((await card("t1")).textContent).toContain("Mã trả lời lần thử gần nhất (HTTP)200"));
  });

  it("delete asks once, then removes the card", async () => {
    setUp();
    const n8n = await card("t2");
    fireEvent.click(within(n8n).getByRole("button", { name: "Xoá" }));
    expect(within(n8n).getByRole("alertdialog").textContent).toContain("phải dán lại địa chỉ");
    fireEvent.click(within(n8n).getByRole("button", { name: "Xoá nơi nhận" }));
    await waitFor(() => expect(screen.queryByTestId("ping-target-t2")).toBeNull());
    expect(screen.getByTestId("ping-target-t1")).toBeTruthy();
  });
});
