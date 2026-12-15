import { InvalidArgumentError, Option, type Command } from "commander";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { SecretInputAdapter } from "../../../../shared/cli/secret_input_adapter.ts";
import { ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import { PingTargetError, type PingTargetKind, type PingTargetView } from "../models/ping_target_model.ts";
import type { WebhookEvent } from "../models/webhook_delivery_model.ts";
import { ManagePingTargetsUseCase } from "../usecases/manage_ping_targets_usecase.ts";
import { TestPingTargetUseCase } from "../usecases/test_ping_target_usecase.ts";

/** What `--events` takes for each event, and how the list prints it. */
const EVENT_WORDS: Record<WebhookEvent, string> = { "zalo.messages": "tin-moi", "zalo.session_lost": "mat-phien" };
const EVENTS = Object.keys(EVENT_WORDS) as WebhookEvent[];

function parseEvents(value: string): WebhookEvent[] {
  const words = value.split(",").map((w) => w.trim()).filter(Boolean);
  const events = EVENTS.filter((e) => words.includes(EVENT_WORDS[e]));
  if (events.length === 0 || words.some((w) => !EVENTS.some((e) => EVENT_WORDS[e] === w))) {
    throw new InvalidArgumentError(`chỉ nhận ${Object.values(EVENT_WORDS).join(", ")}, cách nhau bằng dấu phẩy`);
  }
  return events;
}

function parseLabel(value: string): string {
  const label = value.trim();
  if (label === "" || label.length > 60) throw new InvalidArgumentError("tên dài từ 1 đến 60 ký tự");
  return label;
}

function line(t: PingTargetView): string {
  const last = t.lastTest ? `; gửi thử ${ToolResultService.timestamp(t.lastTest.testedAt)?.iso ?? ""}: ${t.lastTest.isOk ? "được" : t.lastTest.error ?? "lỗi"}` : "";
  return `${t.targetId}  ${t.isEnabled ? "bật" : "tắt"}  [${t.kind}] ${t.label} → ${t.urlMasked}\n`
    + `    báo: ${t.events.map((e) => EVENT_WORDS[e]).join(", ")}; ${t.pendingDeliveryCount} chờ gửi, ${t.failedDeliveryCount} bỏ${last}`;
}

/** Ask for the URL without echoing it, or read it from a pipe: never an argument (shell history, `ps`). */
async function askUrl(deps: CliDeps): Promise<string> {
  const url = await (deps.readSecret ?? SecretInputAdapter.readSecret)("Dán địa chỉ nhận (URL webhook, không hiện ra màn hình) rồi bấm Enter: ");
  if (!url) throw new PingTargetError("invalid", "Chưa có địa chỉ nhận; không lưu gì.");
  return url;
}

/**
 * `ping-targets`: the page's "Báo tin" on the command line (ADR-0007 §10). A URL is read from a hidden prompt or a pipe and
 * only ever printed masked.
 */
function register(program: Command, deps: CliDeps): void {
  const targets = program.command("ping-targets").description("Nơi nhận báo tin (webhook): xem, thêm, sửa, bật, tắt, xoá, gửi thử");

  const open = <T>(cmd: Command, fn: (manage: ManagePingTargetsUseCase, ctx: { db: ConstructorParameters<typeof ManagePingTargetsUseCase>[0]; notify: NotifySettings; instance: string }) => T | Promise<T>): Promise<T> => {
    const { paths, config } = CliContextAdapter.resolveContext(cmd);
    return CliContextAdapter.withDatabaseAsync(paths, async (db) => fn(new ManagePingTargetsUseCase(db, config.notify), { db, notify: config.notify, instance: config.instance.name }));
  };

  targets.command("list")
    .description("Các nơi nhận (địa chỉ được che)")
    .option("--json", "xuất JSON")
    .action((opts: { json?: boolean }, cmd: Command) => open(cmd, (manage) => {
      const { items } = manage.list();
      deps.out(opts.json ? JSON.stringify(items.map((t) => ManagePingTargetsUseCase.describe(t)), null, 2) : items.length === 0 ? "Chưa có nơi nhận nào." : items.map(line).join("\n"));
    }));

  const kindOption = (): Option => new Option("--kind <loại>", "loại nơi nhận").choices(["orca", "n8n", "custom"]);
  targets.command("add")
    .description("Thêm một nơi nhận; lệnh hỏi địa chỉ (không hiện ra màn hình) hoặc đọc từ pipe")
    .addOption(kindOption().default("custom"))
    .requiredOption("--label <tên>", "tên để nhận ra nơi nhận này", parseLabel)
    .option("--events <danh-sách>", "việc cần báo: tin-moi, mat-phien", parseEvents, EVENTS)
    .option("--off", "thêm nhưng chưa bật")
    .action(async (opts: { kind: PingTargetKind; label: string; events: WebhookEvent[]; off?: boolean }, cmd: Command) => {
      const url = await askUrl(deps);
      await open(cmd, (manage) => deps.out(`Đã thêm:\n${line(manage.add({ kind: opts.kind, label: opts.label, url, events: opts.events, isEnabled: !opts.off }))}`));
    });

  targets.command("edit <id>")
    .description("Đổi tên, loại, việc cần báo hoặc địa chỉ của một nơi nhận")
    .addOption(kindOption())
    .option("--label <tên>", "tên mới", parseLabel)
    .option("--events <danh-sách>", "việc cần báo: tin-moi, mat-phien", parseEvents)
    .option("--url", "thay địa chỉ: lệnh hỏi địa chỉ mới (không hiện ra màn hình) hoặc đọc từ pipe")
    .action(async (id: string, opts: { kind?: PingTargetKind; label?: string; events?: WebhookEvent[]; url?: boolean }, cmd: Command) => {
      const { url: isNewUrl, ...patch } = opts;
      if (!isNewUrl && Object.keys(patch).length === 0) throw new PingTargetError("invalid", "Chưa nói đổi gì: dùng --label, --kind, --events hoặc --url.");
      const url = isNewUrl ? { url: await askUrl(deps) } : {};
      await open(cmd, (manage) => deps.out(`Đã lưu:\n${line(manage.update(id, null, { ...patch, ...url }))}`));
    });

  for (const [name, isEnabled] of [["on", true], ["off", false]] as const) {
    targets.command(`${name} <id>`)
      .description(isEnabled ? "Bật một nơi nhận" : "Tắt một nơi nhận; các báo tin đang chờ gửi tới đó bị huỷ")
      .action((id: string, _opts: unknown, cmd: Command) => open(cmd, (manage) => deps.out(line(manage.update(id, null, { isEnabled })))));
  }

  targets.command("delete <id>")
    .description("Xoá một nơi nhận; các báo tin đang chờ gửi tới đó bị huỷ")
    .action((id: string, _opts: unknown, cmd: Command) => open(cmd, (manage) => {
      manage.remove(id, null);
      deps.out(`Đã xoá nơi nhận ${id}.`);
    }));

  targets.command("test <id>")
    .description("Gửi một tin thử tới một nơi nhận ngay bây giờ")
    .option("--yes", "đồng ý chạy bot thật khi nơi nhận là Orca")
    .action((id: string, opts: { yes?: boolean }, cmd: Command) => open(cmd, async (manage, ctx) => {
      const target = manage.list().items.find((t) => t.targetId === id);
      if (target?.kind === "orca" && !opts.yes) {
        throw new PingTargetError("invalid", "Nơi nhận này là Orca: gửi thử sẽ chạy bot thật một lần. Chạy lại lệnh với --yes nếu đồng ý.");
      }
      const r = await TestPingTargetUseCase.execute(ctx.db, ctx.notify, ctx.instance, id);
      if (!r.isOk) throw new PingTargetError("invalid", `Gửi thử không được: ${r.error ?? "lỗi không rõ"} (${r.durationMs ?? 0} ms).`);
      deps.out(`Gửi thử được: HTTP ${r.httpStatus ?? ""} sau ${r.durationMs ?? 0} ms.`);
    }));
}

export const PingTargetHandler = { register } as const;
