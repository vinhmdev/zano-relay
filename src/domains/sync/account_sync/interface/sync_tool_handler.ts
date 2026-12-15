import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { TimeService } from "../../../../core/time/time_service.ts";
import { SYNC_SCOPES } from "../../../../shared/config/app_config.ts";
import { ProductNameConfig } from "../../../../shared/config/product_name_config.ts";
import type { McpToolContext } from "../../../../shared/mcp/mcp_tool_context_model.ts";
import { READ_ONLY_TOOL as READ_ONLY, ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import { describeConversation, ResolveConversationUseCase } from "../../../messaging/conversations/index.ts";
import { AccountSyncBusyError, type AccountSyncSummary } from "../models/account_sync_summary_model.ts";
import { DescribePhoneSyncUseCase } from "../usecases/describe_phone_sync_usecase.ts";
import { GetSyncStatusUseCase } from "../usecases/get_sync_status_usecase.ts";
import { GetArchiveCoverageUseCase } from "../usecases/get_archive_coverage_usecase.ts";
import type { SyncRunKind } from "../../sync_runs/index.ts";
import type { ArchiveCoverage } from "../models/archive_coverage_model.ts";
import { SyncNowUseCase, type SyncTarget } from "../usecases/sync_now_usecase.ts";

const { ok, fail, timestamp, resolved } = ToolResultService;

/** Pulls from Zalo into the local database; repeating it is harmless. */
const SYNC = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

/** True for a sync scope or error line about a group hidden from agents ("group_history:<zalo group id>…"). */
function isAboutHiddenGroup(text: string, hidden: ReadonlySet<string>): boolean {
  const gid = /^group_history:(\d+)/.exec(text)?.[1];
  return gid !== undefined && hidden.has(gid);
}

const describeSummary = (s: AccountSyncSummary, hidden: ReadonlySet<string>): Record<string, unknown> => ({
  friends: s.friends, groups: s.groups, members: s.members, group_history_pages: s.groupHistoryPages, phone_conversations: s.phoneConversations,
  phone_conversations_without_messages: s.phoneConversationsWithoutMessages,
  // a phone pull says how much of what the phone sent is stored, how many messages were skipped, and why it stopped when it did
  phone_conversations_received: s.phoneConversationsReceived, phone_messages_skipped: s.phoneMessagesSkipped, phone_parts_failed: s.phonePartsFailed,
  messages_new: s.ingest.messagesInserted, messages_updated: s.ingest.messagesUpdated, api_calls: s.apiCalls,
  errors: s.errors.filter((e) => !isAboutHiddenGroup(e, hidden)),
});

const waitSeconds = z.number().int().min(0).max(55).default(25)
  .describe("wait this long for the result; a longer sync keeps running in this process (see get_sync_status)");

/**
 * Run a sync, answering with its summary if it ends within `waitMs`; otherwise it keeps running
 * in the background and the agent follows it with get_sync_status.
 */
async function runWithin(ctx: McpToolContext, target: SyncTarget, maxPagesPerGroup: number, waitMs: number): Promise<CallToolResult> {
  let client;
  try {
    client = await ctx.zalo();
  } catch (err) {
    // the session error already says how to log in; add the hint only when it does not
    const why = (err as Error).message.trim().replace(/\.+$/, "");
    return fail(`Chưa đăng nhập Zalo được: ${why}.${/login/.test(why) ? "" : ` Đăng nhập trên trang cấu hình: ${command(ctx, "web")}.`}`);
  }
  const run = new SyncNowUseCase({
    db: ctx.db, client, log: ctx.log, pacer: ctx.pacer(client.ownId), delayMs: ctx.config.pacing.minDelayMs,
    maxPagesPerGroup, ownsListener: ctx.listener.ownedHere(),
  }).execute(target);
  const outcome = await Promise.race([
    run.then((s) => ({ done: true as const, s }), (err: unknown) => ({ done: true as const, err })),
    new Promise<{ done: false }>((resolve) => setTimeout(() => resolve({ done: false }), waitMs).unref()),
  ]);
  if (!outcome.done) {
    run.catch((err: unknown) => ctx.log.warn(`Đồng bộ chạy nền lỗi: ${(err as Error).message}`));
    return ok({ status: "running", note: "Vẫn đang đồng bộ trong tiến trình này (giãn cách ≥ 1.5 s mỗi lời gọi); xem tiến độ bằng get_sync_status." });
  }
  if ("err" in outcome) {
    const err = outcome.err as Error;
    return fail(err.message, err instanceof AccountSyncBusyError ? { busy: true } : {});
  }
  const summary = describeSummary(outcome.s, ctx.hiddenZaloThreadIds?.() ?? new Set<string>());
  // a phone pull that stopped before it was whole is an error result, never "done": what is stored stays, a new pull fills in the rest
  if (outcome.s.phoneStoppedBecause !== null) {
    return fail(`Kéo từ điện thoại dừng giữa chừng: ${outcome.s.phoneStoppedBecause}. ${DescribePhoneSyncUseCase.rerun(outcome.s)}`,
      { status: "stopped_early", phone_stopped_because: outcome.s.phoneStoppedBecause, phone_too_many_not_stored: outcome.s.phoneTooManyNotStored, ...summary });
  }
  // failed history parts end the pull as stopped_early above, so a done pull has none; skipped messages are the only note
  return ok({
    status: "done", ...summary,
    ...(outcome.s.phoneMessagesSkipped > 0 ? { note: `${DescribePhoneSyncUseCase.skipped(outcome.s)}; phần còn lại đã lưu.` } : {}),
  });
}

/** A CLI command for this process's instance (`--instance <name>` for a named one). */
const command = (ctx: McpToolContext, sub: string): string => ProductNameConfig.cliCommand(sub, ctx.config.instance);

/**
 * periodic_sync as the status tools show it. It runs only inside the daemon, so `is_active` is true only while a daemon
 * holds the listener lease and the config enables it; `enabled` alone says nothing about whether it happens.
 */
function describePeriodicSync(ctx: McpToolContext, isDaemonRunning: boolean): Record<string, unknown> {
  const { enabled, intervalMs, scopes } = ctx.config.sync;
  const isActive = enabled && isDaemonRunning;
  return {
    enabled, is_active: isActive, interval_minutes: intervalMs / 60_000, scopes, runs_in: "daemon",
    ...(isActive ? {} : {
      note: enabled
        ? `Not running: no daemon is running, so nothing syncs on a schedule (start it: ${command(ctx, "daemon")}).`
        : "Off in the config (sync.enabled: false).",
    }),
  };
}

/** How this server reads the archive: `mcp --read-only` may read a snapshot of the file (see ReadOnlyDatabaseAdapter). Call after ctx.db. */
function archiveRead(ctx: McpToolContext): { archive_mode: "shared" | "snapshot"; isMissingRecentWrites: boolean; warning: string | null } {
  const state = ctx.archiveState?.() ?? { mode: "shared" as const, isMissingRecentWrites: false };
  return {
    archive_mode: state.mode,
    isMissingRecentWrites: state.isMissingRecentWrites,
    warning: state.isMissingRecentWrites
      ? "WARNING: this read-only server reads a snapshot of the database file because it cannot open the -wal/-shm files beside it, "
        + "so recent messages may be missing: what the daemon stored since its last checkpoint is not visible here, even while a listener runs. "
        + "Do not say the archive is current; give this server read/write access to the -wal and -shm files (or the data dir)."
      : null,
  };
}

/** One latest run as get_archive_coverage shows it; a running row whose heartbeat stopped is reported as stale. */
function describeLatestRun(r: ArchiveCoverage["latestRuns"][number]): Record<string, unknown> {
  return {
    run_id: r.id, status: r.isStale ? "stale" : r.status, started_at: timestamp(r.startedAt), finished_at: timestamp(r.finishedAt),
    ...(r.status === "running" ? { heartbeat_at: timestamp(r.heartbeatAt) } : {}), error: r.error, last_done_at: timestamp(r.lastDoneAt),
  };
}

/** MCP tools get_archive_coverage, get_sync_status, sync_now, catch_up_messages, sync_from_phone. */
function register(server: McpServer, ctx: McpToolContext): void {
  // conversations the owner hid from agents ("Ẩn khỏi agent") are treated as missing by every read
  const hidden = (): ReadonlySet<number> => ctx.hiddenConversationIds?.() ?? new Set<number>();
  server.registerTool("get_archive_coverage", {
    title: "Archive coverage and freshness",
    description: "Kho tin đã đủ và mới tới đâu. How complete and fresh the local archive is, so a summary can say what it covers: stored "
      + "messages (count, oldest, newest, per source: listen, cloud_history, old_messages, phone_sync, sent), whether a listener (the daemon) "
      + "is receiving new messages right now, and the latest account sync, phone sync and listener run with their status and when each last "
      + "succeeded. Without a running listener, messages after newest_message_at may exist in Zalo but not here; 1-1 chats arrive only "
      + "through the listener or a phone sync. archive_mode is how this server reads the database (`snapshot` only in mcp --read-only when "
      + "it cannot use the -wal/-shm files); a note starting with WARNING means recent messages may be missing. Reads the local archive only.",
    inputSchema: {},
    annotations: READ_ONLY,
  }, () => {
    const now = ctx.now();
    const c = GetArchiveCoverageUseCase.execute(ctx.db, now);
    const run = (kind: SyncRunKind) => {
      const r = c.latestRuns.find((x) => x.kind === kind);
      return r ? describeLatestRun(r) : null;
    };
    const isListening = c.accounts.some((a) => a.listenerLease !== null);
    const isDaemonRunning = c.accounts.some((a) => a.listenerLease?.holderKind === "daemon");
    const read = archiveRead(ctx);
    const freshness = isListening
      ? "A listener is receiving new messages: the archive is current up to now."
      : `No listener is running: messages sent after newest_message_at may be missing until the daemon runs (${command(ctx, "daemon")}) or a phone sync.`;
    return ok({
      generated_at: timestamp(now),
      archive_mode: read.archive_mode,
      messages: {
        stored: c.messages.total,
        oldest_message_at: timestamp(c.messages.oldestAt),
        newest_message_at: timestamp(c.messages.newestAt),
        sources: c.messages.bySource.map((x) => ({ source: x.source, count: x.count, oldest_at: timestamp(x.oldestAt), newest_at: timestamp(x.newestAt) })),
      },
      is_listener_running: isListening,
      accounts: c.accounts.map((a) => ({
        zalo_uid: a.account.zaloUid,
        name: a.account.name,
        listener: a.listenerLease
          ? { holder_kind: a.listenerLease.holderKind, pid: a.listenerLease.pid, since: timestamp(a.listenerLease.acquiredAt), heartbeat_at: timestamp(a.listenerLease.heartbeatAt) }
          : null,
      })),
      last_account_sync: run("sync"),
      last_phone_sync: run("phone_sync"),
      last_listener_run: run("listen"),
      periodic_sync: describePeriodicSync(ctx, isDaemonRunning),
      // a snapshot that cannot see -wal is never "current up to now", whatever the listener does
      note: (read.warning ?? freshness)
        + (isDaemonRunning ? "" : " No periodic sync is happening either (it runs only in the daemon): do not report scheduled syncing."),
    });
  });

  server.registerTool("get_sync_status", {
    title: "Sync and listener status",
    description: "Trạng thái đồng bộ và listener. Shows which process holds the listener lease (the single Zalo listener: only the daemon "
      + "listens; stdio MCP instances never do), each sync state with its checkpoint status, recent runs, dry run and the rate limits, and the webhook outbox (notify.webhook_url masked; pending/delivered/failed, open batches, an open session incident). With `conversation`: what is stored for "
      + "it per source (listen, old_messages, cloud_history, phone_sync, sent) with oldest/newest time, and a group's history sync state.",
    inputSchema: { conversation: z.string().optional().describe("conversation_id, zalo_thread_id or name") },
    annotations: READ_ONLY,
  }, ({ conversation }) => {
    if (conversation) {
      const r = resolved(new ResolveConversationUseCase(ctx.db, hidden()).execute(conversation), "hội thoại", conversation, describeConversation);
      if ("error" in r) return r.error;
      const { coverage, groupHistoryState } = GetSyncStatusUseCase.conversation(ctx.db, r.value);
      return ok({
        conversation: describeConversation(r.value),
        stored_messages: coverage.total,
        oldest_message_at: timestamp(coverage.oldestAt),
        newest_message_at: timestamp(coverage.newestAt),
        sources: coverage.bySource.map((x) => ({ source: x.source, count: x.count, oldest_at: timestamp(x.oldestAt), newest_at: timestamp(x.newestAt) })),
        group_history: groupHistoryState
          ? { last_synced_at: timestamp(groupHistoryState.updatedAt), status: groupHistoryState.status, older_history_complete: (groupHistoryState.checkpoint as { phase?: string } | null)?.phase === "complete", last_error: groupHistoryState.lastError }
          : null,
        ...(r.value.threadType === "user" ? { note: "Zalo Web has no history API for 1-1 chats: they come from the listener (and its catch-up) or sync_from_phone." } : {}),
      });
    }
    const s = GetSyncStatusUseCase.execute(ctx.db);
    const hiddenGroups = ctx.hiddenZaloThreadIds?.() ?? new Set<string>();
    const read = archiveRead(ctx);
    return ok({
      this_process: { pid: process.pid, owns_listener: ctx.listener.ownedHere() },
      archive_mode: read.archive_mode,
      ...(read.warning ? { archive_warning: read.warning } : {}),
      send: {
        // no `enabled`: the send switch is the owner's (page and CLI only); an agent learns it is off from a refusal (ADR-0010)
        dry_run: ctx.config.send.dryRun, per_minute: ctx.config.send.perMinute, per_hour: ctx.config.send.perHour,
        // no send modes either: they are the owner's (page and CLI only); Zano-relay routes each send by them (ADR-0007 §6)
      },
      periodic_sync: describePeriodicSync(ctx, s.accounts.some((a) => a.listenerLease?.holderKind === "daemon")),
      // blocks from features sync must not import, composed in bootstrap (the webhook outbox, URL masked)
      ...ctx.statusSections?.(),
      accounts: s.accounts.map((a) => ({
        account_id: a.account.id,
        zalo_uid: a.account.zaloUid,
        name: a.account.name,
        listener_lease: a.listenerLease
          ? { holder_kind: a.listenerLease.holderKind, pid: a.listenerLease.pid, hostname: a.listenerLease.hostname, since: timestamp(a.listenerLease.acquiredAt), heartbeat_at: timestamp(a.listenerLease.heartbeatAt) }
          : null,
        // the sync states of groups hidden from agents are left out, as everywhere else in MCP
        sync_states: a.syncStates.filter((c) => !isAboutHiddenGroup(c.scope, hiddenGroups)).map((c) => ({ scope: c.scope, status: c.status, items_done: c.itemsDone, last_error: c.lastError, updated_at: timestamp(c.updatedAt) })),
      })),
      recent_runs: s.recentRuns.map((r) => ({
        run_id: Number(r.id), command: r.command, status: r.status,
        started_at: timestamp(Number(r.started_at)), finished_at: r.finished_at === null ? null : timestamp(Number(r.finished_at)), error: r.error ?? null,
      })),
    });
  });

  server.registerTool("sync_now", {
    title: "Sync now",
    description: "Đồng bộ ngay từ máy chủ Zalo. Pulls from Zalo over HTTP in this process (never opens a listener), paced ≥ 1.5 s per call "
      + "and shared with every other process; resumes from the last checkpoint. scope: all | contacts (friends, names, avatars) | groups "
      + "(groups, members joined/left, group history) | conversation (one group's members and history; 1-1 chats have no history API). "
      + "Refused while another sync of the account runs (e.g. the daemon's periodic sync).",
    inputSchema: {
      scope: z.enum(["all", "contacts", "groups", "conversation"]).default("all")
        .describe("all | contacts (friends, names, avatars) | groups (groups, members, group history) | conversation (one group, needs `conversation`)"),
      conversation: z.string().optional().describe("required for scope=conversation: conversation_id, zalo_thread_id or name of a group"),
      max_pages_per_group: z.number().int().min(1).max(50).default(5).describe("pages of up to 50 messages"),
      wait_seconds: waitSeconds,
    },
    annotations: SYNC,
  }, async ({ scope, conversation, max_pages_per_group, wait_seconds }) => {
    let target: SyncTarget;
    if (scope === "conversation") {
      if (!conversation) return fail("scope=conversation cần tham số conversation");
      const r = resolved(new ResolveConversationUseCase(ctx.db, hidden()).execute(conversation), "hội thoại", conversation, describeConversation);
      if ("error" in r) return r.error;
      if (r.value.threadType !== "group") {
        return fail("Zalo Web không có API lịch sử cho hội thoại 1-1; tin 1-1 đến từ listener của daemon (catch_up_messages) hoặc sync_from_phone.", { conversation: describeConversation(r.value) });
      }
      target = { kind: "group", zaloGroupId: r.value.zaloThreadId };
    } else {
      target = { kind: "scopes", scopes: scope === "all" ? SYNC_SCOPES : scope === "contacts" ? ["contacts"] : ["groups", "group_history"] };
    }
    return runWithin(ctx, target, max_pages_per_group, wait_seconds * 1000);
  });

  server.registerTool("catch_up_messages", {
    title: "Catch up on missed messages",
    description: "Bổ sung tin nhắn bị lỡ. In the daemon (the listener lease holder): asks Zalo for every message newer than the newest stored one, "
      + "1-1 and groups. Elsewhere: pulls new group history over HTTP and reports the lease holder, which catches up 1-1 chats by itself "
      + "on every (re)connect.",
    inputSchema: {
      max_pages_per_group: z.number().int().min(1).max(10).default(2).describe("pages of up to 50 group messages fetched per group when this process does not hold the listener lease"),
      wait_seconds: waitSeconds,
    },
    annotations: SYNC,
  }, async ({ max_pages_per_group, wait_seconds }) => {
    if (ctx.listener.requestCatchUp()) return ok({ via: "listener", requested: true });
    const holder = GetSyncStatusUseCase.execute(ctx.db).accounts.find((a) => a.listenerLease)?.listenerLease ?? null;
    const res = await runWithin(ctx, { kind: "scopes", scopes: ["group_history"] }, max_pages_per_group, wait_seconds * 1000);
    if (res.isError) return res;
    return ok({
      via: "group_history", ...(res.structuredContent ?? {}),
      listener_lease: holder ? { holder_kind: holder.holderKind, pid: holder.pid } : null,
      note: holder ? "1-1 messages are caught up by the listener lease holder." : `No listener is running: start the daemon (${command(ctx, "daemon")}) to receive and catch up 1-1 messages.`,
    });
  });

  server.registerTool("sync_from_phone", {
    title: "Sync messages from the phone",
    description: "Đồng bộ tin nhắn từ điện thoại. Asks the owner's phone for messages newer than `since` (1-1 and groups). The phone must "
      + "be online with Zalo, and the owner must TAP CONFIRM on the phone within about 2 minutes, so tell the user before calling. "
      + "Runs only in the daemon (it goes over the single Zalo listener); stdio instances refuse.",
    inputSchema: {
      since: z.string().default("7d").describe("Start of the range, no day cap: relative like 7d, 90d, 12h; a date 2026-01-01; ISO date/time; "
        + "epoch ms; or \"all\" = everything the phone still keeps. A long range takes minutes: raise wait_seconds or poll get_sync_status."),
      wait_seconds: waitSeconds,
    },
    annotations: SYNC,
  }, async ({ since, wait_seconds }) => {
    if (!ctx.listener.ownedHere()) {
      return fail("sync_from_phone chỉ chạy trong daemon (tiến trình giữ listener Zalo duy nhất). Gọi công cụ này qua MCP HTTP của daemon "
        + `(\`${command(ctx, "daemon")}\` với http.enabled), hoặc dừng daemon rồi chạy \`${command(ctx, "sync --phone-sync")}\`.`, { owns_listener: false });
    }
    let from: number;
    try {
      from = TimeService.parseSince(since);
    } catch (err) {
      return fail(`since: ${(err as Error).message}`);
    }
    return runWithin(ctx, { kind: "phone", since: from }, 1, wait_seconds * 1000);
  });
}

export const SyncToolHandler = { register } as const;
