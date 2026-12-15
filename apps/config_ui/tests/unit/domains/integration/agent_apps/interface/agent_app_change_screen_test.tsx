import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "../../../../../../src/core/http/api_client_adapter.ts";
import { AgentAppApiAdapter } from "../../../../../../src/domains/integration/agent_apps/adapters/agent_app_api_adapter.ts";
import { AgentAppScreen } from "../../../../../../src/domains/integration/agent_apps/interface/agent_app_screen.tsx";
import { MOCK_HTTP_TOKEN } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

async function renderScreen(instance = "default") {
  const { apiClient, requests } = createApiClientFixture();
  const agentAppApi = new AgentAppApiAdapter(apiClient);
  render(<AgentAppScreen instance={instance} agentAppApi={agentAppApi} copyText={vi.fn(() => Promise.resolve())} />);
  await screen.findByRole("heading", { name: "Antigravity" });
  return { agentAppApi, writes: () => requests.filter((request) => request.method === "POST").map((request) => [request.url.replace("/api/v1/agent-apps/", ""), request.body]) };
}
const card = (name: string) => within(screen.getByRole("article", { name }));

describe("AgentAppChangeScreen (ADR-0007 §9.3)", () => {
  afterEach(() => cleanup());

  it("Kết nối asks for a preview, writes only after Đồng ý, then the card says đã kết nối and what to do next", async () => {
    const { writes } = await renderScreen();
    fireEvent.click(card("Antigravity").getByRole("button", { name: "Kết nối" }));
    const dialog = within(await card("Antigravity").findByRole("alertdialog"));
    expect(dialog.getByText(/Thêm Zano-relay vào Antigravity\. Các server khác trong Antigravity giữ nguyên\./)).toBeTruthy();
    expect(writes()).toEqual([["antigravity/plans", { action: "add", instance: "default", transport: "stdio" }]]);
    // the diff and the file are technical: behind Xem thay đổi (owner rule 12/12/2026)
    expect(dialog.getByTestId("plan-diff").closest("[hidden]")).not.toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Xem thay đổi" }));
    expect(dialog.getByTestId("plan-diff").textContent).toContain('+    "zano-relay": {');
    fireEvent.click(dialog.getByRole("button", { name: "Đồng ý, kết nối" }));
    expect(await card("Antigravity").findByText("Đã kết nối. Mở phiên Antigravity mới, hoặc làm mới trong bảng MCP của ứng dụng.")).toBeTruthy();
    expect(writes().at(-1)).toEqual(["antigravity/plans/plan-1/apply", {}]);
    expect(card("Antigravity").getByText("đã kết nối")).toBeTruthy();
    expect(card("Antigravity").queryByRole("button", { name: "Kết nối" })).toBeNull();
    expect(card("Antigravity").getByRole("button", { name: "Gỡ kết nối" })).toBeTruthy();
  });

  it("Thôi writes nothing; the copy button stays as the other way", async () => {
    const { writes } = await renderScreen();
    fireEvent.click(card("Antigravity").getByRole("button", { name: "Kết nối" }));
    fireEvent.click(await card("Antigravity").findByRole("button", { name: "Thôi" }));
    expect(card("Antigravity").queryByRole("alertdialog")).toBeNull();
    expect(writes()).toHaveLength(1);
    expect(await card("Antigravity").findByRole("button", { name: "Sao chép nội dung" })).toBeTruthy();
  });

  it("what is offered follows the entry: cần cập nhật gives Cập nhật and Gỡ; copy-only and absent apps get no button", async () => {
    const { writes } = await renderScreen("cong-viec");
    expect(card("Claude Code").getByRole("button", { name: "Cập nhật" })).toBeTruthy();
    fireEvent.click(card("Claude Code").getByRole("button", { name: "Gỡ kết nối" }));
    await card("Claude Code").findByRole("alertdialog");
    expect(writes()).toEqual([["claude_code/plans", { action: "remove", instance: "cong-viec" }]]);
    for (const name of ["Orca", "Cursor", "Codex CLI", "Ứng dụng khác"]) expect(card(name).queryByRole("button", { name: /^(Kết nối|Cập nhật|Gỡ kết nối)$/ }), name).toBeNull();
    expect(card("Claude Code").queryByRole("button", { name: "Xem bản sao lưu" }), "its own CLI writes: no backup").toBeNull();
  });

  it("HTTP: the preview warns that the file will hold a secret and shows it masked; Claude Code's HTTP stays copy and paste", async () => {
    await renderScreen();
    const pickHttp = (name: string) => {
      fireEvent.click(card(name).getByRole("button", { name: "Tuỳ chọn nâng cao" }));
      fireEvent.change(card(name).getByRole("combobox"), { target: { value: "http" } });
    };
    await card("Antigravity").findByRole("button", { name: "Sao chép nội dung" });
    pickHttp("Antigravity");
    fireEvent.click(card("Antigravity").getByRole("button", { name: "Kết nối" }));
    const dialog = within(await card("Antigravity").findByRole("alertdialog"));
    expect(dialog.getByText(/sẽ chứa mã bí mật/)).toBeTruthy();
    expect(document.body.textContent).not.toContain(MOCK_HTTP_TOKEN);
    pickHttp("Claude Code");
    expect(card("Claude Code").getByText("Kiểu kết nối này phải tự làm theo hướng dẫn bên dưới.")).toBeTruthy();
    expect(card("Claude Code").queryByRole("button", { name: "Cập nhật" })).toBeNull();
  });

  it("the file changed after the preview: says so, and Xem lại thay đổi asks for a new preview of the same change", async () => {
    const { agentAppApi, writes } = await renderScreen();
    fireEvent.click(card("Antigravity").getByRole("button", { name: "Kết nối" }));
    vi.spyOn(agentAppApi, "applyPlan").mockRejectedValueOnce(new ApiRequestError(409, "file_changed", "Antigravity vừa thay đổi tệp cấu hình."));
    fireEvent.click(await card("Antigravity").findByRole("button", { name: "Đồng ý, kết nối" }));
    expect((await card("Antigravity").findByRole("alert")).textContent).toContain("vừa thay đổi tệp cấu hình");
    fireEvent.click(card("Antigravity").getByRole("button", { name: "Xem lại thay đổi" }));
    await card("Antigravity").findByRole("alertdialog");
    expect(writes().map(([url]) => url)).toEqual(["antigravity/plans", "antigravity/plans"]);
  });

  it("backups: none yet is said; after a change the old file can be brought back, and the preview says the whole file goes back", async () => {
    const { writes } = await renderScreen();
    fireEvent.click(card("VS Code (Copilot agent)").getByRole("button", { name: "Xem bản sao lưu" }));
    expect(await card("VS Code (Copilot agent)").findByText(/Chưa có bản sao lưu nào/)).toBeTruthy();
    fireEvent.click(card("Antigravity").getByRole("button", { name: "Kết nối" }));
    fireEvent.click(await card("Antigravity").findByRole("button", { name: "Đồng ý, kết nối" }));
    await card("Antigravity").findByText(/^Đã kết nối\./);
    fireEvent.click(card("Antigravity").getByRole("button", { name: "Xem bản sao lưu" }));
    fireEvent.click(await card("Antigravity").findByRole("button", { name: "Khôi phục" }));
    expect((await card("Antigravity").findByRole("alertdialog")).textContent).toContain("Đưa cả tệp cấu hình của Antigravity về bản sao lưu đã chọn");
    await waitFor(() => expect(writes().at(-1)).toEqual(["antigravity/plans", { action: "restore", backup_id: "b1" }]));
  });
});
