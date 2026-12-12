import { type Command, InvalidArgumentError } from "commander";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { ProductNameConfig } from "../../../../shared/config/product_name_config.ts";
import type { SendSettings } from "../models/send_settings_model.ts";
import { GetSendSettingsUseCase } from "../usecases/get_send_settings_usecase.ts";
import { SetSendEnabledUseCase } from "../usecases/set_send_enabled_usecase.ts";

const SWITCH_VALUES = { on: true, off: false } as const;

function parseSwitch(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (v === "on" || v === "off") return SWITCH_VALUES[v];
  throw new InvalidArgumentError("chỉ nhận on hoặc off");
}

/** What the owner reads after `config send`: the switch, then what still stops a message even when it is on. */
function describeLines(s: SendSettings, policyCommand: string): string[] {
  const lines = [`Gửi tin qua Zalo: ${s.isEnabled ? "BẬT" : "TẮT"} (send.enabled trong ${s.configFile})`];
  if (s.isEnabled && s.isDryRun) lines.push("Lưu ý: send.dry_run đang bật nên agent chỉ chạy thử, chưa gửi thật (đổi trong file trên, rồi khởi động lại agent).");
  if (s.isEnabled) lines.push(`Agent chỉ gửi thẳng vào hội thoại ở chế độ Cho phép; xem và đổi bằng ${policyCommand} hoặc ở mục Quyền gửi trên trang cấu hình.`);
  return lines;
}

/**
 * `config send [on|off]` (ADR-0010): show or flip the send switch, `send.enabled` in the instance's config.yaml, the
 * same switch as on the config page. MCP servers read it at their next write, so nothing restarts. There is no MCP tool
 * for it: only the owner, from the page or this command, turns sending on or off.
 */
function register(program: Command, deps: CliDeps): void {
  const config = program.commands.find((c) => c.name() === "config")
    ?? program.command("config").description("Xem hoặc đổi cấu hình của instance từ dòng lệnh (hiện có: send)");
  config.command("send")
    .description("Xem hoặc bật/tắt gửi tin qua Zalo (send.enabled), như công tắc \"Cho phép gửi tin qua Zalo\" trên trang cấu hình; có hiệu lực ngay")
    .argument("[on|off]", "bật (on) hoặc tắt (off); bỏ trống để xem", parseSwitch)
    .action((isEnabled: boolean | undefined, _opts: unknown, cmd: Command) => {
      const { config: resolved, log } = CliContextAdapter.resolveContext(cmd);
      const file = resolved.source.path;
      const policyCommand = ProductNameConfig.cliCommandForConfig("policy list", resolved);
      if (isEnabled === undefined) {
        const s = GetSendSettingsUseCase.execute(file);
        for (const line of describeLines(s, policyCommand)) deps.out(line);
        deps.out(`Đổi: ${ProductNameConfig.cliCommandForConfig(`config send ${s.isEnabled ? "off" : "on"}`, resolved)}`);
        return;
      }
      const { settings, isChanged } = SetSendEnabledUseCase.execute(file, isEnabled, "cli", log);
      if (!isChanged) deps.out(`Không đổi gì: gửi tin qua Zalo vốn đã ${isEnabled ? "bật" : "tắt"}.`);
      for (const line of describeLines(settings, policyCommand)) deps.out(line);
      if (isChanged) deps.out("Có hiệu lực ngay với mọi agent đang chạy (mỗi lần gửi đều đọc lại), không cần khởi động lại.");
    });
}

export const SendSettingsHandler = { register } as const;
