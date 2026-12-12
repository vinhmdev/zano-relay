import { type Command, InvalidArgumentError } from "commander";
import type { Db } from "../../../../core/database/database_adapter.ts";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import type { ResolvedConfig } from "../../../../shared/config/app_config.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { ResolveConversationUseCase, type Conversation } from "../../conversations/index.ts";
import type { ConversationPolicyChange, ConversationPolicyKey } from "../models/conversation_policy_model.ts";
import {
  GROUP_TRIGGER_LABELS, GROUP_TRIGGERS, SEND_MODE_LABELS, SEND_MODES, SendPolicyConflictError, SendPolicyInvalidError, type GroupTrigger, type SendMode, type SendPolicy,
} from "../models/send_policy_model.ts";
import { GetSendPolicyDefaultUseCase } from "../usecases/get_send_policy_default_usecase.ts";
import { GetSendPolicyUseCase } from "../usecases/get_send_policy_usecase.ts";
import { ListConversationPoliciesUseCase } from "../usecases/list_conversation_policies_usecase.ts";
import { ListSendPolicyChangesUseCase } from "../usecases/list_send_policy_changes_usecase.ts";
import { SetConversationPolicyUseCase } from "../usecases/set_conversation_policy_usecase.ts";
import { SetSendPolicyDefaultUseCase } from "../usecases/set_send_policy_default_usecase.ts";

/** What bootstrap adds around the command: steps owned by features this one must not import. */
export interface SendPolicyCliHooks {
  /** the one-time import of `send.allowlist` (messaging/outbound) */
  ensureImported(db: Db, config: ResolvedConfig, log: Logger): void;
  /** after a conversation is set to Chặn: discard its pending drafts (messaging/drafts); returns how many */
  onBlocked(db: Db, key: ConversationPolicyKey): number;
}

const parseMode = (v: string): SendMode | null => {
  if (v === "default") return null;
  if ((SEND_MODES as readonly string[]).includes(v)) return v as SendMode;
  throw new InvalidArgumentError(`chỉ nhận ${SEND_MODES.join(", ")} hoặc default`);
};
const parseTrigger = (v: string): GroupTrigger | null => {
  if (v === "default") return null;
  if ((GROUP_TRIGGERS as readonly string[]).includes(v)) return v as GroupTrigger;
  throw new InvalidArgumentError(`chỉ nhận ${GROUP_TRIGGERS.join(", ")} hoặc default`);
};
const parseDefaultMode = (v: string): SendMode => {
  if ((SEND_MODES as readonly string[]).includes(v)) return v as SendMode;
  throw new InvalidArgumentError(`chỉ nhận ${SEND_MODES.join(", ")}`);
};
const parseDefaultTrigger = (v: string): GroupTrigger => {
  if ((GROUP_TRIGGERS as readonly string[]).includes(v)) return v as GroupTrigger;
  throw new InvalidArgumentError(`chỉ nhận ${GROUP_TRIGGERS.join(", ")}`);
};


/** One line of `policy list`: mode, trigger, hidden, whether they are the conversation's own. */
function describe(c: Conversation, p: SendPolicy): string {
  const mode = `${p.mode} (${SEND_MODE_LABELS[p.mode]}${p.isExplicitMode ? "" : ", mặc định"})`;
  const trigger = p.groupTrigger ? `, ${p.groupTrigger} (${GROUP_TRIGGER_LABELS[p.groupTrigger]}${p.isExplicitTrigger ? "" : ", mặc định"})` : "";
  return `${c.id}\t${c.threadType}\t${c.name}\t${mode}${trigger}${p.isHiddenFromMcp ? ", ẩn khỏi agent" : ""}`;
}

const keyOf = (c: Conversation): ConversationPolicyKey => ({ accountId: c.accountId, threadType: c.threadType, zaloThreadId: c.zaloThreadId });

function conversationOf(db: Db, ref: string): Conversation {
  const r = new ResolveConversationUseCase(db).execute(ref);
  if (r.status === "found") return r.value;
  if (r.status === "ambiguous") throw new Error(`"${ref}" khớp nhiều hội thoại: ${r.candidates.map((c) => `${c.id} ${c.name}`).join("; ")}. Dùng conversation_id.`);
  throw new Error(`không tìm thấy hội thoại "${ref}"`);
}

/**
 * `policy` (ADR-0007 §4): everything the Quyền gửi screen does, without a browser. `list` shows each conversation's
 * mode, trigger and "Ẩn khỏi agent"; `set` changes a mode or trigger; `hide` / `unhide` the agent visibility; `defaults`
 * the defaults for conversations without their own mode; `history` the changes. Only the owner runs these: no MCP tool can.
 */
function register(program: Command, deps: CliDeps, hooks: SendPolicyCliHooks): void {
  const policy = program.command("policy").description("Quyền gửi theo hội thoại: Cho phép (auto_send), Chỉ nháp (draft_only), Chặn (blocked), ẩn khỏi agent");

  /** Open the database, run the import, give the use case the database. */
  const withPolicies = (cmd: Command, fn: (db: Db) => void): void => {
    const { paths, config, log } = CliContextAdapter.resolveContext(cmd);
    CliContextAdapter.withDatabase(paths, (db) => {
      hooks.ensureImported(db, config, log);
      fn(db);
    });
  };

  const change = (cmd: Command, ref: string, c: ConversationPolicyChange): void => withPolicies(cmd, (db) => {
    const conv = conversationOf(db, ref);
    const version = new GetSendPolicyUseCase(db).rowVersion(keyOf(conv));
    let isChanged: boolean;
    try {
      isChanged = new SetConversationPolicyUseCase(db).execute({ key: keyOf(conv), targetLabel: conv.name, change: c, version, by: "cli" }).isChanged;
    } catch (err) {
      if (err instanceof SendPolicyConflictError || err instanceof SendPolicyInvalidError) throw new Error(err.message, { cause: err });
      throw err;
    }
    const now = new GetSendPolicyUseCase(db).execute(keyOf(conv));
    const discarded = isChanged && now.mode === "blocked" ? hooks.onBlocked(db, keyOf(conv)) : 0;
    deps.out(isChanged ? `Đã đổi. ${describe(conv, now)}` : `Không đổi gì. ${describe(conv, now)}`);
    if (discarded > 0) deps.out(`Đã bỏ ${discarded} nháp đang chờ của hội thoại này (Chặn).`);
    if (isChanged) deps.out("Có hiệu lực ngay với mọi agent đang chạy.");
  });

  policy.command("list")
    .description("Liệt kê hội thoại với chế độ gửi, điều kiện nhóm và ẩn khỏi agent (mới hoạt động trước)")
    .option("--query <text>", "lọc theo tên, không phân biệt dấu")
    .option("--mode <mode>", `chỉ chế độ này (${SEND_MODES.join(", ")})`, parseDefaultMode)
    .option("--type <user|group>", "chỉ 1-1 (user) hoặc nhóm (group)")
    .option("--hidden", "chỉ hội thoại ẩn khỏi agent")
    .option("--json", "xuất JSON")
    .action((opts: { query?: string; mode?: SendMode; type?: string; hidden?: boolean; json?: boolean }, cmd: Command) => withPolicies(cmd, (db) => {
      const rows = new ListConversationPoliciesUseCase(db).execute({
        ...(opts.type === "user" || opts.type === "group" ? { threadType: opts.type } : {}), ...(opts.query ? { query: opts.query } : {}),
        ...(opts.mode ? { mode: opts.mode } : {}), ...(opts.hidden ? { isHiddenFromMcp: true } : {}),
      }).map((v) => ({ c: v.conversation, p: v.policy }));
      if (opts.json) {
        deps.out(JSON.stringify(rows.map(({ c, p }) => ({
          conversation_id: c.id, thread_type: c.threadType, zalo_thread_id: c.zaloThreadId, name: c.name, mode: p.mode, group_trigger: p.groupTrigger,
          is_explicit: p.isExplicitMode, is_hidden_from_mcp: p.isHiddenFromMcp,
        })), null, 2));
        return;
      }
      const account = ListAccountsUseCase.execute(db)[0];
      const d = account ? GetSendPolicyDefaultUseCase.execute(db, account.id) : null;
      deps.out(`Mặc định: 1-1 ${d?.userMode ?? "draft_only"}, nhóm ${d?.groupMode ?? "draft_only"} với ${d?.groupTrigger ?? "mention_only"}`);
      for (const { c, p } of rows) deps.out(describe(c, p));
      if (rows.length === 0) deps.out("Không có hội thoại nào khớp.");
    }));

  policy.command("set")
    .description("Đổi chế độ gửi của một hội thoại (default = theo mặc định); có hiệu lực ngay")
    .argument("<conversation>", "conversation_id, zalo_thread_id hoặc tên")
    .argument("<mode>", `${SEND_MODES.join(" | ")} | default`, parseMode)
    .option("--trigger <trigger>", `nhóm: ${GROUP_TRIGGERS.join(" | ")} | default`, parseTrigger)
    .action((ref: string, mode: SendMode | null, opts: { trigger?: GroupTrigger | null }, cmd: Command) =>
      change(cmd, ref, { mode, ...(opts.trigger !== undefined ? { groupTrigger: opts.trigger } : {}) }));

  policy.command("hide")
    .description("Ẩn hội thoại khỏi agent: mọi công cụ đọc, tìm kiếm và báo tin của MCP coi như không có")
    .argument("<conversation>", "conversation_id, zalo_thread_id hoặc tên")
    .action((ref: string, _opts: unknown, cmd: Command) => change(cmd, ref, { isHiddenFromMcp: true }));

  policy.command("unhide")
    .description("Cho agent thấy lại hội thoại đã ẩn")
    .argument("<conversation>", "conversation_id, zalo_thread_id hoặc tên")
    .action((ref: string, _opts: unknown, cmd: Command) => change(cmd, ref, { isHiddenFromMcp: false }));

  policy.command("defaults")
    .description("Xem hoặc đổi chế độ mặc định cho hội thoại chưa đặt riêng")
    .option("--user <mode>", `1-1: ${SEND_MODES.join(" | ")}`, parseDefaultMode)
    .option("--group <mode>", `nhóm: ${SEND_MODES.join(" | ")}`, parseDefaultMode)
    .option("--trigger <trigger>", `nhóm: ${GROUP_TRIGGERS.join(" | ")}`, parseDefaultTrigger)
    .action((opts: { user?: SendMode; group?: SendMode; trigger?: GroupTrigger }, cmd: Command) => withPolicies(cmd, (db) => {
      const account = ListAccountsUseCase.execute(db)[0];
      const d = account ? GetSendPolicyDefaultUseCase.execute(db, account.id) : null;
      if (!d) throw new Error("chưa có tài khoản Zalo nào đăng nhập: chưa có mặc định để đổi");
      if (opts.user || opts.group || opts.trigger) {
        const saved = new SetSendPolicyDefaultUseCase(db).execute({
          accountId: d.accountId, version: d.version, by: "cli",
          userMode: opts.user ?? d.userMode, groupMode: opts.group ?? d.groupMode, groupTrigger: opts.trigger ?? d.groupTrigger,
        });
        deps.out(`Mặc định: 1-1 ${saved.userMode}, nhóm ${saved.groupMode} với ${saved.groupTrigger}. Có hiệu lực ngay.`);
        return;
      }
      deps.out(`Mặc định: 1-1 ${d.userMode}, nhóm ${d.groupMode} với ${d.groupTrigger}.`);
    }));

  policy.command("history")
    .description("Lịch sử đổi quyền gửi, mới nhất trước")
    .option("--limit <n>", "số dòng (mặc định 20)", CliContextAdapter.intArg("limit", 1), 20)
    .action((opts: { limit: number }, cmd: Command) => withPolicies(cmd, (db) => {
      const account = ListAccountsUseCase.execute(db)[0];
      if (!account) return;
      for (const c of ListSendPolicyChangesUseCase.execute(db, account.id, opts.limit, null).changes) {
        deps.out(`${new Date(c.changedAt).toISOString()}\t${c.changedBy}\t${c.subject}\t${c.targetLabel ?? ""}\t${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`);
      }
    }));
}

export const SendPolicyHandler = { register } as const;
