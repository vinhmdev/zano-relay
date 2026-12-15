import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import { AgentAppFileAdapter, type TargetFile } from "../adapters/agent_app_file_adapter.ts";
import { AgentAppLocatorAdapter } from "../adapters/agent_app_locator_adapter.ts";
import { ClaudeCliAdapter } from "../adapters/claude_cli_adapter.ts";
import { AgentAppError, type AgentApp, type AgentAppDeps, type InstanceTemplate, type ServerEntry } from "../models/agent_app_model.ts";
import type { AgentAppBackup, AgentAppChange, AgentAppPlan } from "../models/agent_app_plan_model.ts";
import { ConfigDiffService } from "../services/config_diff_service.ts";
import { JsoncEditService } from "../services/jsonc_edit_service.ts";
import { ServerEntryService } from "../services/server_entry_service.ts";
import { ListAgentAppsUseCase } from "./list_agent_apps_usecase.ts";

const PLAN_TTL_MS = 5 * 60_000;
const MAX_PLANS = 50;

export interface AppliedChange { isVerified: true; backupPath: string | null; app: AgentApp }

/** Throws the reason `text` cannot be edited, in words the owner can act on. */
function serversOf(app: AgentApp, target: TargetFile): Record<string, ServerEntry> {
  try {
    return ServerEntryService.parseServers(app, target.text ?? "");
  } catch {
    throw new AgentAppError("unparseable_file", `Tệp cấu hình của ${app.name} đang lỗi cú pháp, nên Zano-relay không sửa. Sửa tệp rồi thử lại, hoặc khôi phục bản sao lưu.`);
  }
}

/** Refuses a file with the servers' key or our entry in it twice: which one the app reads is not known, and an edit would touch one. */
function assertWrittenOnce(app: AgentApp, target: TargetFile, entry: string): void {
  if ((target.text ?? "").trim() === "") return;
  try {
    JsoncEditService.findEntry(JsoncEditService.parse(target.text ?? "", app.format === "jsonc"), app.key, entry);
  } catch {
    throw new AgentAppError("unparseable_file", `Tệp cấu hình của ${app.name} ghi hai lần phần "${app.key}" hoặc mục ${entry}, nên không rõ ứng dụng dùng phần nào và Zano-relay không sửa. Mở tệp, xoá phần thừa rồi thử lại.`);
  }
}

/** The entries Orca wrote, which no change may alter; null when `text` does not say for sure what they are. */
function managedIn(app: AgentApp, text: string): Record<string, ServerEntry> | null {
  try {
    const servers = ServerEntryService.parseServers(app, text);
    if (text.trim() !== "" && JsoncEditService.hasRepeatedName(JsoncEditService.parse(text, app.format === "jsonc"), app.key)) return null;
    return Object.fromEntries(Object.entries(servers).filter(([name]) => ServerEntryService.isOrcaManaged(name)));
  } catch {
    return null;
  }
}

/**
 * Adds, updates, removes or restores Zano-relay's entry in an agent app: a plan with a masked diff first, then one
 * apply after a check that nothing changed meanwhile (ADR-0007 §9.3). Callers name an app, an instance, a transport
 * and an action; everything written comes from the fixed template or from a backup Zano-relay made itself.
 */
export class ChangeAgentAppUseCase {
  private readonly deps: () => AgentAppDeps;
  private readonly now: () => number;
  private readonly plans = new Map<string, AgentAppPlan>();
  /** one apply at a time: two CLI writes of one file must not cross */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: () => AgentAppDeps, now: () => number) {
    this.deps = deps;
    this.now = now;
  }

  plan(appId: string, change: AgentAppChange): AgentAppPlan {
    const d = this.deps();
    const app = this.writableApp(appId, d);
    const target = this.target(app, d);
    const plan = change.action === "restore" ? this.planRestore(app, target, change.backupId) : this.planEntry(app, target, change, d);
    const now = this.now();
    for (const [id, old] of this.plans) if (old.expiresAt <= now) this.plans.delete(id);
    while (this.plans.size >= MAX_PLANS) this.plans.delete(this.plans.keys().next().value ?? "");
    this.plans.set(plan.id, plan);
    return plan;
  }

  apply(appId: string, planId: string): Promise<AppliedChange> {
    const plan = this.plans.get(planId);
    if (!plan || plan.appId !== appId || plan.expiresAt <= this.now()) {
      throw new AgentAppError("plan_expired", "Bản xem trước này đã dùng hoặc đã quá 5 phút. Bấm lại để xem thay đổi mới nhất.");
    }
    this.plans.delete(planId);
    const run = this.queue.then(() => this.write(plan));
    this.queue = run.catch(() => undefined);
    return run;
  }

  backups(appId: string): AgentAppBackup[] {
    const d = this.deps();
    const app = this.knownApp(appId, d);
    return app.writeMethod === "file_edit" ? AgentAppFileAdapter.listBackups(this.target(app, d).path) : [];
  }

  knownApp(appId: string, d: AgentAppDeps = this.deps()): AgentApp {
    const app = AgentAppLocatorAdapter.knownApps(d).find((a) => a.appId === appId);
    if (!app) throw new AgentAppError("not_found", `Không biết ứng dụng ${appId}`);
    return app;
  }

  private writableApp(appId: string, d: AgentAppDeps): AgentApp {
    const app = this.knownApp(appId, d);
    if (app.writableTransports.length === 0 || app.file === null) throw new AgentAppError("refused", `${app.name}: trang chưa tự ghi được; dùng nút Sao chép.`);
    return app;
  }

  private target(app: AgentApp, d: AgentAppDeps): TargetFile {
    const claudeDir = app.appId === "claude_code" ? d.env.CLAUDE_CONFIG_DIR : undefined;
    return AgentAppFileAdapter.readTarget(app.file ?? "", claudeDir ? [d.home, claudeDir] : [d.home]);
  }

  private base(app: AgentApp, target: TargetFile): Pick<AgentAppPlan, "id" | "appId" | "file" | "sha256" | "backupPath" | "expiresAt"> {
    const now = this.now();
    return {
      id: randomUUID(), appId: app.appId, file: target.path, sha256: target.sha256, expiresAt: now + PLAN_TTL_MS,
      backupPath: app.writeMethod === "file_edit" && target.text !== null ? AgentAppFileAdapter.backupPath(target.path, now) : null,
    };
  }

  private planEntry(app: AgentApp, target: TargetFile, change: AgentAppChange, d: AgentAppDeps): AgentAppPlan {
    const t = ListAgentAppsUseCase.templates(d).find((x) => x.name === change.instance);
    if (!t) throw new AgentAppError("instance_unavailable", `Không có instance "${change.instance ?? ""}"`);
    const servers = serversOf(app, target);
    assertWrittenOnce(app, target, t.entry);
    const before = this.ownEntry(app, servers, t);
    const { action } = change;
    if (action === "add" && before) throw new AgentAppError("entry_conflict", `${app.name} đã có mục ${t.entry}; dùng Cập nhật.`);
    if (action !== "add" && !before) throw new AgentAppError("refused", `${app.name} chưa có mục ${t.entry}; không có gì để ${action === "remove" ? "gỡ" : "cập nhật"}.`);
    if (action === "add" && !app.isInstalled) throw new AgentAppError("refused", `Chưa thấy ${app.name} trên máy này.`);

    const transport = action === "remove" ? null : (change.transport ?? "stdio");
    const after = transport === null ? null : this.newEntry(app, t, transport, before, d);
    if (after && isDeepStrictEqual(after, before)) throw new AgentAppError("refused", "Mục này đã đúng; không có gì để thay đổi.");
    const isJsonc = app.format === "jsonc";
    const text = target.text ?? "";
    const content = after ? JsoncEditService.setEntry(text, isJsonc, app.key, t.entry, after) : JsoncEditService.removeEntry(text, isJsonc, app.key, t.entry);
    // the edit is text surgery: prove that only our entry moved before anyone is asked to approve it
    const expected = { ...servers, ...(after ? { [t.entry]: after } : {}) };
    if (!after) delete expected[t.entry];
    if (!isDeepStrictEqual(serversOf(app, { ...target, text: content }), expected)) throw new AgentAppError("refused", `Không sửa được tệp của ${app.name} mà giữ nguyên phần còn lại; dùng nút Sao chép.`);
    const isCli = app.writeMethod === "app_cli";
    return {
      ...this.base(app, target), action, instance: t.name, entryName: t.entry, transport, before, after, hasSecret: transport === "http",
      content: isCli ? null : content, cliCalls: isCli ? this.cliCalls(app, t.entry, before, after) : [],
      diff: ConfigDiffService.unified(target.path, target, { text: content }, isJsonc, app.key),
    };
  }

  /** Our entry in the file, null when there is none; anybody else's is refused. */
  private ownEntry(app: AgentApp, servers: Record<string, ServerEntry>, t: InstanceTemplate): ServerEntry | null {
    if (ServerEntryService.isOrcaManaged(t.entry)) throw new AgentAppError("managed_elsewhere", `Mục ${t.entry} do Orca quản lý; Zano-relay không sửa.`);
    const entry = ServerEntryService.entryIn(servers, t.entry);
    if (entry ? !ServerEntryService.isOurs(entry) : Object.hasOwn(servers, t.entry)) {
      throw new AgentAppError("entry_conflict", `Mục ${t.entry} trong ${app.name} là của một server khác; Zano-relay không sửa. Đổi tên hoặc xoá mục đó rồi thử lại.`);
    }
    return entry;
  }

  private newEntry(app: AgentApp, t: InstanceTemplate, transport: "stdio" | "http", before: ServerEntry | null, d: AgentAppDeps): ServerEntry {
    if (!app.writableTransports.includes(transport)) throw new AgentAppError("refused", `${app.name}: trang không tự ghi kiểu ${transport === "http" ? "HTTP" : "stdio"}; dùng nút Sao chép.`);
    if (transport === "http" && !t.token) throw new AgentAppError("refused", `Instance "${t.name}" chưa có http.token trong config.yaml; dùng kiểu mặc định.`);
    const built = ServerEntryService.build(app, t, transport, { nodePath: d.nodePath, token: t.token ?? "", isReadOnly: before !== null && ServerEntryService.isReadOnly(before) });
    return before ? ServerEntryService.merge(before, built) : built;
  }

  /** `claude mcp` has no update: the old entry is removed, then the new one added. */
  private cliCalls(app: AgentApp, name: string, before: ServerEntry | null, after: ServerEntry | null): string[][] {
    // add-json takes the entry as an argument, which every process on the machine can read while it runs
    if (after && before && (ServerEntryService.hasPrivateValues(before) || ServerEntryService.hasPrivateValues(after))) {
      throw new AgentAppError("refused", `Mục này trong ${app.name} có giá trị riêng (header hoặc biến môi trường) nên trang không tự cập nhật. Gỡ kết nối rồi kết nối lại, hoặc dùng nút Sao chép.`);
    }
    return [
      ...(before ? [["mcp", "remove", "--scope", "user", name]] : []),
      ...(after ? [["mcp", "add-json", "--scope", "user", name, JSON.stringify(after)]] : []),
    ];
  }

  private planRestore(app: AgentApp, target: TargetFile, backupId: string | undefined): AgentAppPlan {
    const backup = app.writeMethod === "file_edit" ? AgentAppFileAdapter.listBackups(target.path).find((b) => b.id === backupId) : undefined;
    if (!backup) throw new AgentAppError("refused", "Không còn bản sao lưu này.");
    const old = AgentAppFileAdapter.readTarget(backup.path, [this.deps().home]);
    const restored = serversOf(app, old);
    const managed = managedIn(app, target.text ?? "");
    const managedBefore = managedIn(app, old.text ?? "");
    // restoring is how a broken file is repaired, but what an Orca entry says cannot be read from broken text
    const isManagedKept = managed && managedBefore
      ? isDeepStrictEqual(managed, managedBefore)
      : !ServerEntryService.namesOrcaManaged(target.text ?? "") && !ServerEntryService.namesOrcaManaged(old.text ?? "");
    if (!isManagedKept) throw new AgentAppError("managed_elsewhere", `Khôi phục có thể đổi cả mục do Orca quản lý, nên Zano-relay không làm. Bản sao lưu ở ${backup.path} nếu cần chép tay.`);
    if (old.text === target.text) throw new AgentAppError("refused", "Tệp đang giống hệt bản sao lưu này.");
    return {
      ...this.base(app, target), action: "restore", instance: null, entryName: null, transport: null, before: null, after: null, cliCalls: [],
      content: old.text, hasSecret: Object.keys(restored).some((name) => ServerEntryService.entryIn(restored, name)?.headers !== undefined),
      diff: ConfigDiffService.unified(target.path, target, old, app.format === "jsonc", app.key),
    };
  }

  private async write(plan: AgentAppPlan): Promise<AppliedChange> {
    const d = this.deps();
    const app = this.writableApp(plan.appId, d);
    const target = this.target(app, d);
    this.assertUnchanged(app, target, plan);
    const log = AgentAppFileAdapter.openLog(d.home);
    try {
      let failure: string | null = null;
      if (plan.content !== null) AgentAppFileAdapter.replace(target, plan.content, plan);
      else failure = await this.runCli(plan, d);
      const written = this.target(app, d);
      const isVerified = failure === null && this.isAsPlanned(app, written, plan);
      log.append({
        at: new Date(this.now()).toISOString(), app: plan.appId, file: plan.file, action: plan.action, instance: plan.instance, transport: plan.transport,
        backup_path: plan.backupPath, sha256_before: target.sha256, sha256_after: written.sha256, is_verified: isVerified,
      });
      if (failure !== null) throw new AgentAppError("refused", failure);
      if (!isVerified) throw new AgentAppError("refused", `Đã ghi nhưng đọc lại không đúng như dự tính; có thể ${app.name} vừa ghi đè. Tải lại trang để xem trạng thái.`);
      return { isVerified, backupPath: plan.backupPath, app };
    } finally {
      log.close();
    }
  }

  /**
   * A file edit replaces the whole file, so any other write since the plan refuses it. `claude mcp` edits only our
   * entry, and running sessions rewrite the rest of .claude.json all the time, so there only the entry is compared.
   */
  private assertUnchanged(app: AgentApp, target: TargetFile, plan: AgentAppPlan): void {
    const isSame = plan.content === null
      ? isDeepStrictEqual(ServerEntryService.entryIn(serversOf(app, target), plan.entryName ?? ""), plan.before)
      : target.sha256 === plan.sha256 && target.path === plan.file;
    if (!isSame) throw new AgentAppError("file_changed", `${app.name} vừa thay đổi tệp cấu hình sau khi xem trước. Chưa ghi gì; xem lại thay đổi rồi ghi.`);
  }

  private isAsPlanned(app: AgentApp, written: TargetFile, plan: AgentAppPlan): boolean {
    if (plan.action === "restore") return written.text === plan.content;
    try {
      const entry = ServerEntryService.entryIn(ServerEntryService.parseServers(app, written.text ?? ""), plan.entryName ?? "");
      // some claude versions add an empty env of their own
      if (plan.content === null && entry && isDeepStrictEqual(entry.env, {})) delete entry.env;
      return isDeepStrictEqual(entry, plan.after);
    } catch {
      return false;
    }
  }

  /** null when every call ended well. A failed add after a remove puts the old entry back. */
  private async runCli(plan: AgentAppPlan, d: AgentAppDeps): Promise<string | null> {
    const program = AgentAppLocatorAdapter.findClaudeCli(d);
    if (program === null) return "Không tìm thấy lệnh claude trên máy này.";
    for (const [at, args] of plan.cliCalls.entries()) {
      const problem = await ClaudeCliAdapter.run(program, args, d);
      if (problem === null) continue;
      const reason = `Lệnh claude mcp ${args[1] ?? ""} không chạy được: ${SecretRedactionService.redactText(problem)}`;
      if (at === 0 || !plan.before) return `${reason}. Chưa thay đổi gì.`;
      const undo = await ClaudeCliAdapter.run(program, ["mcp", "add-json", "--scope", "user", plan.entryName ?? "", JSON.stringify(plan.before)], d);
      return undo === null ? `${reason}. Đã đặt lại mục cũ.` : `${reason}. Mục cũ đã bị gỡ và chưa đặt lại được; bấm Kết nối để thêm lại.`;
    }
    return null;
  }
}
