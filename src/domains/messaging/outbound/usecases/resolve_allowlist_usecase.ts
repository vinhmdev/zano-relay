import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { TextMatchService } from "../../../../core/text/text_match_service.ts";
import { NPX_COMMAND } from "../../../../shared/config/product_name_config.ts";
import { ConversationRepository } from "../../conversations/index.ts";
import { AllowlistBindingRepository } from "../adapters/allowlist_binding_repository.ts";
import type { AllowlistBinding } from "../models/allowlist_binding_model.ts";
import { SendPolicyService, type AllowedTargets, type AllowlistEntry } from "../services/send_policy_service.ts";

/**
 * Turns `send.allowlist` into Zalo thread ids, for its one-time import into per-conversation send modes
 * (ImportAllowlistUseCase; after that the config list is not read). A digits entry is a Zalo thread id and matches as is.
 * A name entry is bound once, in table `allowlist_bindings`, to the single conversation (of the
 * prefixed thread type, if any) that has that name, and every process after that (each MCP stdio
 * session is a new one) reuses the binding: a later rename by someone else cannot move the
 * permission. Names with no match, or more than one, are retried on the next write and never match
 * meanwhile. `zano-relay allowlist --reset` deletes a binding so it is made again.
 */
export class ResolveAllowlistUseCase {
  private readonly db: Db;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly entries: AllowlistEntry[];
  private readonly warned = new Set<string>();

  constructor(db: Db, log: Logger, allowlist: readonly string[], now: () => number = Date.now) {
    this.db = db;
    this.log = log;
    this.now = now;
    this.entries = allowlist.map(SendPolicyService.parseEntry).filter((e): e is AllowlistEntry => e !== null);
  }

  /** The entries as Zalo thread ids, binding name entries now where exactly one conversation matches (used by the import). */
  execute(): AllowedTargets {
    const zaloThreadIds = new Set<string>();
    const bindings = new AllowlistBindingRepository(this.db);
    let all: ReturnType<ConversationRepository["allConversations"]> | null = null;
    for (const e of this.entries) {
      if (e.kind === "id") {
        zaloThreadIds.add(e.zaloThreadId);
        continue;
      }
      let b = bindings.get(e.raw);
      if (!b) {
        all ??= new ConversationRepository(this.db).allConversations();
        b = this.bind(e, all, bindings);
      }
      if (b) zaloThreadIds.add(b.zaloThreadId);
    }
    return { zaloThreadIds };
  }

  private bind(e: Extract<AllowlistEntry, { kind: "name" }>, all: ReturnType<ConversationRepository["allConversations"]>, bindings: AllowlistBindingRepository): AllowlistBinding | null {
    const folded = TextMatchService.fold(e.name);
    const hits = all.filter((c) => (e.threadType === null || c.threadType === e.threadType) && TextMatchService.fold(c.name) === folded);
    const hit = hits[0];
    if (hits.length === 1 && hit) {
      const b = bindings.bind({ entry: e.raw, accountId: hit.accountId, threadType: hit.threadType, zaloThreadId: hit.zaloThreadId, boundName: hit.name, boundAt: this.now() });
      this.log.info(`send.allowlist "${e.raw}" → ${b.threadType} ${b.zaloThreadId}, đã ghi cố định (tên đổi sau này không đổi quyền này; xem/đặt lại: ${NPX_COMMAND} allowlist)`);
      return b;
    }
    if (!this.warned.has(e.raw)) {
      this.warned.add(e.raw);
      this.log.warn(hits.length === 0
        ? `send.allowlist "${e.raw}": chưa có hội thoại nào tên này; bị bỏ qua tới khi có`
        : `send.allowlist "${e.raw}": ${hits.length} hội thoại trùng tên (${hits.slice(0, 5).map((c) => `${c.threadType} ${c.zaloThreadId}`).join(", ")}); bị bỏ qua. Dùng zalo_thread_id thay cho tên`);
    }
    return null;
  }
}
