import { createHash } from "node:crypto";
import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { ConversationRepository } from "../../conversations/index.ts";
import { CreateSendPolicyDefaultUseCase, GetSendPolicyDefaultUseCase, type ConversationPolicyKey } from "../../send_policies/index.ts";
import { AllowlistBindingRepository } from "../adapters/allowlist_binding_repository.ts";
import { SendPolicyService, type AllowlistEntry } from "../services/send_policy_service.ts";
import { ResolveAllowlistUseCase } from "./resolve_allowlist_usecase.ts";

/** The hint every "allowlist no longer read" warning ends with. */
const WHERE_NOW = "đặt quyền gửi trên trang cấu hình (mục Quyền gửi) hoặc bằng lệnh policy";

/** processes that already warned about a changed allowlist, per account: once per process is enough */
const warnedChanged = new Set<string>();

/**
 * The one-time import of config `send.allowlist` into per-conversation send modes (ADR-0007 §4), per account: each entry
 * that names a conversation becomes an `auto_send` row (digit entries by Zalo thread id, name entries through their
 * `allowlist_bindings` row, bound now when exactly one conversation has the name), unresolved entries are reported and
 * skipped, and the account's defaults row records the hash. Runs at most once per account: every process calls it before
 * it reads policies (a write, the page, the daemon), so the live setup keeps sending where it did. While the account has
 * no conversation at all (just logged in, nothing synced) and an entry cannot be resolved, the import waits for a later
 * call. After the import a config allowlist with another hash is ignored with a warning.
 */
export class ImportAllowlistUseCase {
  private readonly db: Db;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly allowlist: readonly string[];
  private readonly entries: AllowlistEntry[];

  constructor(db: Db, log: Logger, allowlist: readonly string[], now: () => number = Date.now) {
    this.db = db;
    this.log = log;
    this.now = now;
    this.allowlist = allowlist;
    this.entries = allowlist.map(SendPolicyService.parseEntry).filter((e): e is AllowlistEntry => e !== null);
  }

  /** sha256 of the entries as written (trimmed, blank ones dropped), null for an empty list. */
  static hash(allowlist: readonly string[]): string | null {
    const raw = allowlist.map(SendPolicyService.parseEntry).filter((e): e is AllowlistEntry => e !== null).map((e) => e.raw);
    return raw.length === 0 ? null : createHash("sha256").update(raw.join("\n")).digest("hex");
  }

  /** Every account of this database. */
  executeAll(): void {
    for (const a of ListAccountsUseCase.execute(this.db)) this.execute(a.id);
  }

  /** Import for one account unless done; true when the account has its defaults row afterwards. */
  execute(accountId: number): boolean {
    const hash = ImportAllowlistUseCase.hash(this.allowlist);
    const existing = GetSendPolicyDefaultUseCase.execute(this.db, accountId);
    if (existing) {
      const key = `${accountId}:${hash ?? ""}`;
      if (hash !== null && hash !== existing.allowlistImportHash && !warnedChanged.has(key)) {
        warnedChanged.add(key);
        this.log.warn(`send.allowlist trong config không còn được đọc (chỉ nhập một lần, khi nâng cấp); ${WHERE_NOW}`);
      }
      return true;
    }
    const conversations = new ConversationRepository(this.db);
    if (this.entries.some((e) => e.kind === "name")) new ResolveAllowlistUseCase(this.db, this.log, this.allowlist, this.now).execute();
    const bindings = new AllowlistBindingRepository(this.db);
    const allowed = new Map<string, { key: ConversationPolicyKey; targetLabel: string }>();
    const unresolved: string[] = [];
    for (const e of this.entries) {
      const found: Array<{ key: ConversationPolicyKey; targetLabel: string }> = [];
      if (e.kind === "id") {
        for (const c of conversations.conversationsByZaloThreadId(e.zaloThreadId)) {
          if (c.accountId === accountId) found.push({ key: { accountId, threadType: c.threadType, zaloThreadId: c.zaloThreadId }, targetLabel: c.name });
        }
      } else {
        const b = bindings.get(e.raw);
        if (b && b.accountId === accountId) found.push({ key: { accountId, threadType: b.threadType, zaloThreadId: b.zaloThreadId }, targetLabel: b.boundName });
      }
      if (found.length === 0) unresolved.push(e.raw);
      for (const f of found) allowed.set(`${f.key.threadType}:${f.key.zaloThreadId}`, f);
    }
    if (unresolved.length > 0 && conversations.allConversations().every((c) => c.accountId !== accountId)) return false;
    const isCreated = new CreateSendPolicyDefaultUseCase(this.db, this.now).execute({ accountId, allowlistImportHash: hash, allowed: [...allowed.values()] });
    if (isCreated && this.entries.length > 0) {
      this.log.info(`Đã nhập send.allowlist một lần: ${allowed.size} hội thoại thành Cho phép; từ nay ${WHERE_NOW}`);
      if (unresolved.length > 0) this.log.warn(`send.allowlist: không tìm thấy hội thoại cho ${unresolved.map((r) => `"${r}"`).join(", ")}; bỏ qua (${WHERE_NOW})`);
    }
    return true;
  }
}
