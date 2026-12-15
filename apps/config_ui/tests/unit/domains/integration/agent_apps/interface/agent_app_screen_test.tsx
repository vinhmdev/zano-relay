import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentAppApiAdapter } from "../../../../../../src/domains/integration/agent_apps/adapters/agent_app_api_adapter.ts";
import { AgentAppScreen } from "../../../../../../src/domains/integration/agent_apps/interface/agent_app_screen.tsx";
import type { AgentAppApi } from "../../../../../../src/domains/integration/agent_apps/models/agent_app_model.ts";
import { MOCK_HTTP_TOKEN, MOCK_HTTP_TOKEN_MASKED } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

const SHORT_LAUNCHER = "npx -y github:vinhmdev/zano-relay --instance default mcp";
/** The fixture lists a Zano-relay entry in Claude Code for both instances, so its command replaces it. */
const CLAUDE_REPLACE = `claude mcp remove --scope user zano-relay && claude mcp add --scope user zano-relay -- ${SHORT_LAUNCHER}`;

function renderScreen(options: { instance?: string; agentAppApi?: AgentAppApi } = {}) {
  const { apiClient, requests } = createApiClientFixture();
  const copyText = vi.fn((_text: string) => Promise.resolve());
  const agentAppApi = options.agentAppApi ?? new AgentAppApiAdapter(apiClient);
  render(<AgentAppScreen instance={options.instance ?? "default"} agentAppApi={agentAppApi} copyText={copyText} />);
  return { copyText, requests };
}

/** the read-only fakes below never change an app */
const NO_CHANGES: Pick<AgentAppApi, "planChange" | "applyPlan" | "listBackups"> = {
  planChange: () => Promise.reject(new Error("not used")),
  applyPlan: () => Promise.reject(new Error("not used")),
  listBackups: () => Promise.resolve([]),
};

const card = (name: string): HTMLElement => screen.getByRole("article", { name });

describe("AgentAppScreen (ADR-0007 §9, read-only)", () => {
  afterEach(() => cleanup());

  it("one card per app: installed ones say Đã cài with no install link; absent ones are tucked away with a small download link", async () => {
    renderScreen();
    expect(await screen.findByRole("heading", { name: "Claude Code" })).toBeTruthy();
    const claude = card("Claude Code");
    expect(within(claude).getByText("Đã cài")).toBeTruthy();
    expect(within(claude).queryByRole("link")).toBeNull();
    expect(within(claude).getByText("đã kết nối")).toBeTruthy();
    expect(screen.getByText("do Orca quản lý")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Ứng dụng khác" })).toBeTruthy();

    const absent = screen.getByText("Chưa cài trên máy này (3)");
    const group = absent.closest("details") as HTMLDetailsElement;
    group.open = true;
    fireEvent.keyDown(group, { key: "Escape" });
    expect(group.open, "Escape closes the group like every Chi tiết (QA F5)").toBe(false);
    expect(document.activeElement).toBe(absent);
    const cursor = card("Cursor");
    expect(within(cursor).getByText("Chưa cài")).toBeTruthy();
    const download = within(cursor).getByRole("link", { name: "Tải Cursor" });
    expect(download.getAttribute("href")).toBe("https://cursor.com/download");
    expect(download.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(cursor).queryByTestId("snippet-cursor")).toBeNull();
    fireEvent.click(within(cursor).getByRole("button", { name: "Xem cách kết nối" }));
    expect((await within(cursor).findByTestId("snippet-cursor")).textContent).toContain('"command": "npx"');
  });

  it("a command is labelled Chạy lệnh trong Terminal, is the short npx form behind Xem lệnh, and Sao chép lệnh copies it exactly", async () => {
    const { copyText } = renderScreen();
    await screen.findByRole("heading", { name: "Claude Code" });
    const claude = card("Claude Code");
    const shown = await within(claude).findByTestId("snippet-claude_code");
    expect(shown.textContent).toBe(CLAUDE_REPLACE);
    expect(within(claude).getByText("Chạy lệnh trong Terminal")).toBeTruthy();
    // the command itself is one click away (owner rule 12/12/2026): hidden until Xem lệnh
    expect(shown.closest("[hidden]")).not.toBeNull();
    fireEvent.click(within(claude).getByRole("button", { name: "Xem lệnh" }));
    expect(shown.closest("[hidden]")).toBeNull();
    expect(within(claude).getAllByRole("button", { name: "Sao chép lệnh" })).toHaveLength(1);
    fireEvent.click(within(claude).getByRole("button", { name: "Sao chép lệnh" }));
    await within(claude).findByRole("button", { name: "Đã sao chép" });
    expect(copyText.mock.calls).toEqual([[shown.textContent]]);
    expect(shown.textContent).not.toMatch(/cli\.js|_npx|</);
    expect(shown.textContent).toContain("--instance default mcp");
  });

  it("snippets wrap between words and after a path's slashes or a PATH's colons (never inside `--`, `zano-relay` or `v24.15.0/bin`); the text itself is unchanged", async () => {
    renderScreen();
    await screen.findByRole("heading", { name: "Claude Code" });
    const shown = await within(card("Claude Code")).findByTestId("snippet-claude_code");
    const pieces = [...shown.querySelectorAll(".snippet__token")].map((token) => token.textContent);
    expect(pieces).toEqual([
      "claude", "mcp", "remove", "--scope", "user", "zano-relay", "&&",
      "claude", "mcp", "add", "--scope", "user", "zano-relay", "--", "npx", "-y", "github:vinhmdev/", "zano-relay", "--instance", "default", "mcp",
    ]);
    expect(shown.textContent).toBe(CLAUDE_REPLACE);

    const antigravity = await within(card("Antigravity")).findByTestId("snippet-antigravity");
    const tokens = [...antigravity.querySelectorAll(".snippet__token")].map((token) => token.textContent);
    const at = tokens.indexOf('"PATH":');
    expect(tokens.slice(at, at + 11)).toEqual(['"PATH":', '"/Users/', "u/", ".nvm/", "versions/", "node/", "v24.15.0/", "bin:", "/usr/", "bin:", '/bin"']);
    expect(antigravity.textContent).toContain('"PATH": "/Users/u/.nvm/versions/node/v24.15.0/bin:/usr/bin:/bin"');

    const vscode = card("VS Code (Copilot agent)");
    await within(vscode).findByTestId("snippet-vscode");
    const path = vscode.querySelector(".snippet__path");
    expect(path?.textContent).toBe("/Users/u/Library/Application Support/Code/User/mcp.json");
    expect([...(path?.querySelectorAll(".snippet__token") ?? [])].map((token) => token.textContent)).toEqual([
      "/", "Users/", "u/", "Library/", "Application Support/", "Code/", "User/", "mcp.json",
    ]);
  });

  it("once at the top: a pre-warm command that fetches Zano-relay into npx's cache, said in words first, one copy button", async () => {
    const { copyText } = renderScreen();
    const shown = await screen.findByTestId("snippet-prewarm");
    expect(shown.textContent).toBe("npx -y github:vinhmdev/zano-relay --help");
    const block = shown.closest(".prewarm") as HTMLElement;
    expect(block.textContent).toContain("Trước lần kết nối đầu tiên: chạy lệnh trong Terminal");
    expect(block.textContent).toContain("Chạy lại sau mỗi lần cập nhật Zano-relay. Lần đầu cần mạng và có thể mất vài phút.");
    expect(document.body.textContent).not.toContain("20 giây");
    expect(screen.getAllByTestId("snippet-prewarm")).toHaveLength(1);
    fireEvent.click(within(block).getByRole("button", { name: "Sao chép lệnh" }));
    await within(block).findByRole("button", { name: "Đã sao chép" });
    expect(copyText.mock.calls).toEqual([["npx -y github:vinhmdev/zano-relay --help"]]);
  });

  it("file content is labelled Dán vào file with a path that cannot be mistaken, says visibly not to replace the whole file, and keeps the full path (own copy button) and merge rules in Xem nội dung", async () => {
    renderScreen();
    await screen.findByRole("heading", { name: "Claude Code" });
    const vscode = card("VS Code (Copilot agent)");
    await within(vscode).findByTestId("snippet-vscode");
    // a long path is said by its last folders; a short one whole, home as ~ (review b9d0863 #2)
    expect(within(vscode).getByText("Dán vào file mcp.json trong thư mục Code/User", { exact: false })).toBeTruthy();
    expect(vscode.textContent).not.toContain("Dán vào file /Users");
    const antigravity = card("Antigravity");
    await within(antigravity).findByTestId("snippet-antigravity");
    expect(within(antigravity).getByText("Dán vào file ~/.gemini/config/mcp_config.json", { exact: false })).toBeTruthy();
    // the rule that keeps other servers in the file is visible next to the copy button, not hidden (review b9d0863 #1)
    const warning = within(vscode).getByText('File đã có nội dung: chỉ thêm (hoặc thay) mục "zano-relay" trong phần "servers", đừng thay cả file.');
    expect(warning.closest("[hidden]")).toBeNull();
    fireEvent.click(within(vscode).getByRole("button", { name: "Xem nội dung" }));
    expect(within(vscode).getByRole("button", { name: "Sao chép đường dẫn", description: "File cần dán vào" })).toBeTruthy();
    expect(vscode.querySelector(".snippet__path")?.textContent).toBe("/Users/u/Library/Application Support/Code/User/mcp.json");
    expect(vscode.textContent).toContain('File đã có "servers"');
    expect(vscode.textContent).toContain('nếu đã có "zano-relay" thì thay mục cũ, đừng thêm mục thứ hai');
    expect(vscode.textContent).toContain("Sau đó: Reload Window.");
  });

  it("every instance, the default one too, gets --instance <name> in the command", async () => {
    renderScreen({ instance: "cong-viec" });
    await screen.findByRole("heading", { name: "Claude Code" });
    const shown = await within(card("Claude Code")).findByTestId("snippet-claude_code");
    expect(shown.textContent).toBe("claude mcp remove --scope user zano-relay-cong-viec && claude mcp add --scope user zano-relay-cong-viec -- npx -y github:vinhmdev/zano-relay --instance cong-viec mcp");
    expect(screen.getByText(/dành cho instance “cong-viec”/)).toBeTruthy();
  });

  it("Orca: no command until a bot is chosen; the chosen bot is in the copied command, never a placeholder", async () => {
    const { copyText, requests } = renderScreen();
    await screen.findByRole("heading", { name: "Orca" });
    const orca = card("Orca");
    expect(await within(orca).findByTestId("orca-bot-needed")).toBeTruthy();
    expect(within(orca).queryByRole("button", { name: "Sao chép lệnh" })).toBeNull();
    expect(requests.some((request) => request.url.includes("/agent-apps/orca/snippet"))).toBe(false);

    fireEvent.change(within(orca).getByLabelText("Bot nhận công cụ"), { target: { value: "Google Workspace" } });
    const shown = await within(orca).findByTestId("snippet-orca");
    expect(shown.textContent).toBe(`orca bot tools add '${SHORT_LAUNCHER}' --name zano-relay --bot 'Google Workspace'`);
    expect(within(orca).getByText("Chạy lệnh trong Terminal")).toBeTruthy();
    fireEvent.click(within(orca).getByRole("button", { name: "Sao chép lệnh" }));
    await within(orca).findByRole("button", { name: "Đã sao chép" });
    expect(copyText.mock.calls).toEqual([[shown.textContent]]);
    expect(String(copyText.mock.calls[0]?.[0])).not.toMatch(/<|tên-bot/);

    fireEvent.change(within(orca).getByLabelText("Bot nhận công cụ"), { target: { value: "__other__" } });
    expect(await within(orca).findByTestId("orca-bot-needed")).toBeTruthy();
    fireEvent.input(within(orca).getByLabelText("Tên bot Orca"), { target: { value: "Trợ lý Zalo" } });
    await waitFor(() => expect(within(orca).getByTestId("snippet-orca").textContent).toContain("--bot 'Trợ lý Zalo'"));
  });

  it("a same-named entry that is not Zano-relay shows the server's next step on its card, next to the add-only command", async () => {
    const { apiClient } = createApiClientFixture();
    const adapter = new AgentAppApiAdapter(apiClient);
    const hint = "Trùng tên với một server khác: đổi tên hoặc xoá mục đó trong Claude Code rồi chạy lại lệnh.";
    const agentAppApi: AgentAppApi = {
      listAgentApps: async () =>
        (await adapter.listAgentApps()).map((app) =>
          app.app_id === "claude_code"
            ? { ...app, entries: [{ instance: "default", entry_name: "zano-relay", transport: "stdio" as const, status: "conflict" as const, detail: hint }] }
            : app,
        ),
      getSnippet: (...args) => adapter.getSnippet(...args),
      ...NO_CHANGES,
      listOrcaBots: () => adapter.listOrcaBots(),
    };
    renderScreen({ agentAppApi });
    await screen.findByRole("heading", { name: "Claude Code" });
    const claude = card("Claude Code");
    expect(within(claude).getByText("trùng tên, không phải Zano-relay")).toBeTruthy();
    expect(within(claude).getByText(hint)).toBeTruthy();
  });

  it("an entry's argv, path or URL is never on the card: a plain line there, the value and the entry's name behind its (i) (review b9d0863 #3, #6)", async () => {
    const { apiClient } = createApiClientFixture();
    const adapter = new AgentAppApiAdapter(apiClient);
    const argv = "npx -y github:vinhmdev/zano-relay --instance default mcp --read-only --extra";
    const agentAppApi: AgentAppApi = {
      listAgentApps: async () =>
        (await adapter.listAgentApps()).map((app) =>
          app.app_id === "claude_code"
            ? {
                ...app,
                entries: [
                  { instance: "default", entry_name: "zano-relay", transport: "stdio" as const, status: "outdated" as const, detail: `Tham số khác: ${argv}` },
                  { instance: null, entry_name: "zano-relay-old", transport: null, status: "outdated" as const, detail: "Tên không ứng với instance nào đang có." },
                  { instance: null, entry_name: "zano-relay-test", transport: null, status: "outdated" as const, detail: "Đường dẫn Node không còn (/opt/homebrew/Cellar/node/22.1.0/bin/node)" },
                  { instance: "cong-viec", entry_name: "zano-relay-cong-viec", transport: "stdio" as const, status: "current" as const, detail: "Chỉ đọc (mcp --read-only): agent chỉ có công cụ đọc, không đồng bộ, không tải tệp, không gửi tin." },
                ],
              }
            : app,
        ),
      getSnippet: (...args) => adapter.getSnippet(...args),
      ...NO_CHANGES,
      listOrcaBots: () => adapter.listOrcaBots(),
    };
    renderScreen({ agentAppApi });
    await screen.findByRole("heading", { name: "Claude Code" });
    const claude = card("Claude Code");
    expect(within(claude).getByText("Lệnh chạy khác với cách kết nối mới.")).toBeTruthy();
    expect(within(claude).getByText("Đường dẫn Node.js trong mục này không còn trên máy.")).toBeTruthy();
    expect(within(claude).getByText("Tên không ứng với instance nào đang có.")).toBeTruthy();
    expect(within(claude).getByText("Chỉ đọc: agent chỉ có công cụ đọc, không đồng bộ, không tải tệp, không gửi tin.")).toBeTruthy();
    for (const hidden of [argv, "/opt/homebrew/Cellar/node/22.1.0/bin/node", "zano-relay-old", "zano-relay-test", "mcp --read-only"]) {
      expect(within(claude).getByText(hidden).closest("[hidden]"), hidden).not.toBeNull();
    }
    // two "Mục Zano-relay khác" rows stay apart: each has its own (i) with its name and a copy button
    const infos = within(claude).getAllByRole("button", { name: "Chi tiết mục: Mục Zano-relay khác" });
    expect(infos).toHaveLength(2);
    fireEvent.click(infos[1] as HTMLElement);
    expect(within(claude).getByText("zano-relay-test").closest("[hidden]")).toBeNull();
    expect(within(claude).getByText("zano-relay-old").closest("[hidden]")).not.toBeNull();
    expect(within(claude).getAllByRole("button", { name: "Sao chép", description: "Tên mục trong file cấu hình" })).toHaveLength(1);
  });

  it("Orca without a bot list: a text field stands in, with a short reason", async () => {
    const { apiClient } = createApiClientFixture();
    const adapter = new AgentAppApiAdapter(apiClient);
    const agentAppApi: AgentAppApi = {
      listAgentApps: () => adapter.listAgentApps(),
      getSnippet: (...args) => adapter.getSnippet(...args),
      ...NO_CHANGES,
      listOrcaBots: () => Promise.resolve({ bot_names: [], is_list_available: false }),
    };
    renderScreen({ agentAppApi });
    await screen.findByRole("heading", { name: "Orca" });
    const orca = card("Orca");
    expect(await within(orca).findByText(/Không lấy được danh sách bot/)).toBeTruthy();
    expect(within(orca).queryByLabelText("Bot nhận công cụ")).toBeNull();
    fireEvent.input(within(orca).getByLabelText("Tên bot Orca"), { target: { value: "ops" } });
    await waitFor(() => expect(within(orca).getByTestId("snippet-orca").textContent).toBe(`orca bot tools add '${SHORT_LAUNCHER}' --name zano-relay --bot 'ops'`));
  });

  it("http: the masked text is a preview only; the copy button copies the terminal command, and the full token never reaches the page", async () => {
    const { copyText, requests } = renderScreen();
    await screen.findByRole("heading", { name: "Claude Code" });
    const claude = card("Claude Code");
    await within(claude).findByTestId("snippet-claude_code");
    fireEvent.click(within(claude).getByRole("button", { name: "Tuỳ chọn nâng cao" }));
    fireEvent.change(within(claude).getByLabelText("Kiểu kết nối"), { target: { value: "http" } });
    await waitFor(() => expect(within(claude).getByTestId("snippet-claude_code").textContent).toContain(MOCK_HTTP_TOKEN_MASKED));
    expect(within(claude).getByTestId("snippet-command-claude_code").textContent).toBe("npx github:vinhmdev/zano-relay agent-app snippet claude_code --transport http");
    expect(within(claude).getAllByRole("button", { name: /^Sao chép/ })).toHaveLength(1);
    expect(claude.textContent).toContain("Chạy lệnh trong Terminal để in cấu hình đầy đủ (kèm mã bí mật)");
    expect(claude.textContent).toContain("Rồi chạy lệnh mà bước trên in ra, cũng trong Terminal");
    expect(within(claude).getByRole("button", { name: "Xem mẫu (mã bí mật đã che)" })).toBeTruthy();
    expect([...within(claude).getAllByRole("option")].map((option) => option.textContent)).toEqual(["Mặc định (khuyên dùng)", "Qua tiến trình nền (HTTP)"]);

    fireEvent.click(within(claude).getByRole("button", { name: "Sao chép lệnh" }));
    await within(claude).findByRole("button", { name: "Đã sao chép" });
    expect(copyText.mock.calls).toEqual([["npx github:vinhmdev/zano-relay agent-app snippet claude_code --transport http"]]);
    expect(document.body.textContent).not.toContain(MOCK_HTTP_TOKEN);
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("Codex and Orca offer no HTTP choice (stdio only)", async () => {
    renderScreen();
    await screen.findByRole("heading", { name: "Orca" });
    expect(within(card("Orca")).queryByLabelText("Kiểu kết nối")).toBeNull();
    const codex = card("Codex CLI");
    fireEvent.click(within(codex).getByRole("button", { name: "Xem cách kết nối" }));
    const shown = await within(codex).findByTestId("snippet-codex");
    expect(shown.textContent).toContain('command = "npx"');
    expect(within(codex).getByText("Dán vào file ~/.codex/config.toml", { exact: false })).toBeTruthy();
    expect(within(codex).getByText("File đã có nội dung: thêm vào cuối file; đã có [mcp_servers.zano-relay] thì thay khối đó. Đừng thay cả file.")).toBeTruthy();
    expect(codex.textContent).toContain("/Users/u/.codex/config.toml");
    expect(within(codex).queryByLabelText("Kiểu kết nối")).toBeNull();
  });
});
