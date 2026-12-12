import { cleanup, fireEvent, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { SendSettingsApiAdapter } from "../../../../../../src/domains/messaging/send_settings/adapters/send_settings_api_adapter.ts";
import type { SendSettings, SendSettingsApi } from "../../../../../../src/domains/messaging/send_settings/models/send_settings_model.ts";
import { SendSwitchScreen } from "../../../../../../src/domains/messaging/send_settings/interface/send_switch_screen.tsx";
import { ApiRequestError } from "../../../../../../src/core/http/api_client_adapter.ts";
import { MOCK_INSTANCE } from "../../../../../fixtures/config_ui_api_fixture.ts";
import { createApiClientFixture } from "../../../../../support/api_client_fixture.ts";

const OFF: SendSettings = {
  is_send_enabled: false, allowlist_count: 2, cli_command: "npx github:vinhmdev/zano-relay config send on|off", config_problem: null,
  config: { is_dry_run: false, per_minute: 2, per_hour: 5, config_file: "/Users/an/.config/zano-relay/config.yaml" },
};

describe("SendSwitchScreen (ADR-0010)", () => {
  afterEach(() => cleanup());

  it("shows the switch off with what that means, where it is saved and the CLI command", async () => {
    const { apiClient } = createApiClientFixture();
    render(<SendSwitchScreen instance={MOCK_INSTANCE.primary} sendSettingsApi={new SendSettingsApiAdapter(apiClient)} />);
    expect((await screen.findByTestId("send-switch-meaning")).textContent).toContain("Agent không gửi được gì");
    const toggle = screen.getByRole("switch", { name: "Cho phép gửi tin qua Zalo" });
    expect(screen.getByTestId("send-switch-state").textContent).toBe("Đang tắt");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("send-switch-meaning").textContent).toContain("Agent không gửi được gì");
    expect(screen.getByText(/có hiệu lực ngay với mọi agent đang chạy, không cần khởi động lại/)).toBeTruthy();
    // the file and the CLI command are technical: behind Chi tiết, each with its own copy button (owner rule 12/12/2026)
    const command = screen.getByText("npx github:vinhmdev/zano-relay config send on|off");
    expect(command.closest("[hidden]")).not.toBeNull();
    fireEvent.click(within(screen.getByTestId("send-switch-details")).getByRole("button", { name: "Chi tiết công tắc" }));
    expect(command.closest("[hidden]")).toBeNull();
    expect(screen.getByRole("button", { name: "Sao chép đường dẫn", description: "File cấu hình" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sao chép lệnh", description: "Đổi bằng lệnh (chạy trong Terminal)" })).toBeTruthy();
    expect(screen.getByTestId("send-switch-card").querySelector(".disclosure__panel")?.textContent).toContain("~/.config/zano-relay/config.yaml");
  });

  it("turning on asks on the card first; Huỷ sends nothing; Bật gửi tin sends PUT { is_send_enabled: true } and shows it on", async () => {
    const { apiClient, requests } = createApiClientFixture();
    render(<SendSwitchScreen instance={MOCK_INSTANCE.primary} sendSettingsApi={new SendSettingsApiAdapter(apiClient)} />);
    await screen.findByTestId("send-switch-meaning");
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByTestId("send-switch-confirm").textContent).toContain("Agent sẽ gửi được tin thay chủ tài khoản tới 2 hội thoại được phép");
    expect(document.activeElement, "focus moves to the question").toBe(screen.getByRole("button", { name: "Bật gửi tin" }));
    fireEvent.click(screen.getByRole("button", { name: "Huỷ" }));
    expect(screen.queryByTestId("send-switch-confirm")).toBeNull();
    expect(document.activeElement, "and back to the switch").toBe(screen.getByRole("switch"));
    expect(requests.filter((r) => r.method === "PUT")).toHaveLength(0);

    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Bật gửi tin" }));
    expect((await screen.findByText("Đang bật")).className).toContain("pill--ok");
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("send-switch-meaning").textContent).toContain("2 hội thoại");
    const put = requests.filter((r) => r.method === "PUT");
    expect(put).toHaveLength(1);
    expect(put[0]?.url).toBe("/api/v1/instances/default/send-settings");
    expect(put[0]?.body).toEqual({ is_send_enabled: true });
  });

  it("turning off is immediate (no confirm)", async () => {
    const { apiClient, requests } = createApiClientFixture();
    const api = new SendSettingsApiAdapter(apiClient);
    await api.setSendEnabled(MOCK_INSTANCE.primary, true);
    render(<SendSwitchScreen instance={MOCK_INSTANCE.primary} sendSettingsApi={api} />);
    expect((await screen.findByText("Đang bật")).getAttribute("data-testid")).toBe("send-switch-state");
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.queryByTestId("send-switch-confirm")).toBeNull();
    expect((await screen.findByText("Đang tắt")).getAttribute("data-testid")).toBe("send-switch-state");
    expect(requests.filter((r) => r.method === "PUT").map((r) => r.body)).toEqual([{ is_send_enabled: true }, { is_send_enabled: false }]);
  });

  it("the confirm never promises '0 hội thoại … ngay lập tức': dry run or an empty allowlist is said instead (QA F3)", async () => {
    for (const [isDryRun, count, said] of [
      [true, 0, "Đang chạy thử: agent gọi gửi được nhưng chưa có tin nào đi thật."],
      [false, 0, "Chưa có hội thoại nào được phép gửi, nên agent vẫn chưa gửi được tới ai."],
    ] as const) {
      const api: SendSettingsApi = {
        getSendSettings: () => Promise.resolve({ ...OFF, allowlist_count: count, config: { ...OFF.config, is_dry_run: isDryRun } }),
        setSendEnabled: () => Promise.reject(new Error("not used")),
      };
      const { unmount } = render(<SendSwitchScreen instance="default" sendSettingsApi={api} />);
      await screen.findByTestId("send-switch-meaning");
      fireEvent.click(screen.getByRole("switch"));
      const confirm = screen.getByTestId("send-switch-confirm").textContent ?? "";
      expect(confirm).toContain(said);
      expect(confirm).not.toContain("ngay lập tức");
      unmount();
    }
  });

  it("when on, says plainly what still stops a real message: dry run and an empty allowlist", async () => {
    const api: SendSettingsApi = {
      getSendSettings: () => Promise.resolve({ ...OFF, is_send_enabled: true, allowlist_count: 0, config: { ...OFF.config, is_dry_run: true } }),
      setSendEnabled: () => Promise.reject(new Error("not used")),
    };
    render(<SendSwitchScreen instance="default" sendSettingsApi={api} />);
    expect((await screen.findByTestId("send-switch-dry-run")).textContent).toContain("chưa có tin nào đi thật");
    expect(screen.getByTestId("send-switch-empty-allowlist").textContent).toContain("Chưa có hội thoại nào được phép gửi");
    // the config keys are in the hint behind the toggle, not in the sentence
    expect(screen.getByText("Chưa có hội thoại nào được phép gửi, nên agent chưa gửi được tới ai.").textContent).not.toContain("send.");
    expect(screen.getByRole("button", { name: "Cách thêm hội thoại" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cách gửi thật" })).toBeTruthy();
  });

  it("a config.yaml that cannot be read: the switch is disabled and the problem is shown; a refused write is shown as an error", async () => {
    const broken: SendSettingsApi = {
      getSendSettings: () => Promise.resolve({ ...OFF, config_problem: "File cấu hình có quyền 0644. Chạy: chmod 600" }),
      setSendEnabled: () => Promise.reject(new Error("not used")),
    };
    render(<SendSwitchScreen instance="default" sendSettingsApi={broken} />);
    expect((await screen.findByTestId("send-switch-problem")).textContent).toContain("chmod 600");
    expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);

    cleanup();
    const refusing: SendSettingsApi = {
      getSendSettings: () => Promise.resolve(OFF),
      setSendEnabled: () => Promise.reject(new ApiRequestError(409, "refused", "Không ghi được công tắc gửi tin: file đang bị sửa")),
    };
    render(<SendSwitchScreen instance="default" sendSettingsApi={refusing} />);
    await screen.findByTestId("send-switch-meaning");
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Bật gửi tin" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Không ghi được công tắc gửi tin");
    expect(screen.getByTestId("send-switch-state").textContent).toBe("Đang tắt");
  });
});
