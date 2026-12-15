import { InvalidArgumentError, Option, type Command } from "commander";
import { SharedPacingAdapter } from "../../../../core/pacing/shared_pacing_adapter.ts";
import { TimeService } from "../../../../core/time/time_service.ts";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import type { Db } from "../../../../core/database/database_adapter.ts";
import { MIN_DELAY_MS } from "../../../../shared/config/app_config.ts";
import { PersistSessionUseCase } from "../../../identity/session/index.ts";
import { DescribePhoneSyncUseCase } from "../usecases/describe_phone_sync_usecase.ts";
import { RunAccountSyncUseCase } from "../usecases/run_account_sync_usecase.ts";

const { intArg, sinceArg } = CliContextAdapter;

/** Phone sync range when --since is not given (unchanged since before ADR-0009). */
const DEFAULT_PHONE_SINCE = "14d";

/**
 * The daemon's side of `--phone-sync` (ADR-0008), wired in bootstrap: while the daemon holds the listener, the phone
 * sync is queued for it instead of opening a second listener; `runByDaemon` resolves with the lines to print.
 */
export interface PhoneSyncByDaemon {
  isDaemonListening(db: Db): boolean;
  runByDaemon(db: Db, sinceMs: number): Promise<string[]>;
}

/** `sync`: pull account, friends, groups, members, conversations, group history; optional phone sync. */
function register(program: Command, deps: CliDeps, phoneByDaemon?: PhoneSyncByDaemon): void {
  program.command("sync")
    .description("Đồng bộ tài khoản, bạn bè, nhóm, thành viên, hội thoại và lịch sử nhóm (getCloudMessage); tuỳ chọn đồng bộ từ điện thoại")
    .addOption(new Option("--delay-ms <ms>", `khoảng nghỉ tối thiểu giữa 2 lần gọi API, ≥ ${MIN_DELAY_MS} (mặc định: pacing.min_delay_ms / $ZANO_RELAY_DELAY_MS, ${MIN_DELAY_MS})`).argParser(intArg("delay-ms", MIN_DELAY_MS)))
    .option("--retries <n>", "số lần thử lại mỗi lời gọi (backoff mũ + jitter)", intArg("retries"), 3)
    .option("--no-group-history", "bỏ qua lịch sử nhóm")
    .option("--max-pages <n>", "số trang (≤50 tin) tối đa mỗi nhóm mỗi lần chạy", intArg("max-pages", 1), 20)
    .option("--group <id...>", "chỉ đồng bộ các nhóm này (Zalo group id)")
    .option("--phone-sync", "đồng bộ tin nhắn từ điện thoại (api.syncMessages): cần điện thoại online và bấm xác nhận")
    .option("--since <14d|90d|2026-01-01|all>", `khoảng kéo cho --phone-sync, không giới hạn số ngày: <n>d / <n>h, ngày YYYY-MM-DD, `
      + `ISO, epoch ms, hoặc all = mọi tin điện thoại còn giữ (mặc định ${DEFAULT_PHONE_SINCE})`, sinceArg)
    .action(async (opts: { delayMs?: number; retries: number; groupHistory: boolean; maxPages: number; group?: string[]; phoneSync?: boolean; since?: number }, cmd: Command) => {
      if (opts.since !== undefined && !opts.phoneSync) throw new InvalidArgumentError("--since chỉ dùng cùng --phone-sync (vd. sync --phone-sync --since all)");
      const { paths, log, config } = CliContextAdapter.resolveContext(cmd);
      const client = await deps.connect(paths, log);
      const delayMs = opts.delayMs ?? config.pacing.minDelayMs;
      await CliContextAdapter.withDatabaseAsync(paths, async (db) => {
        // the daemon holds the account's one listener: it runs the phone part, after this cloud sync (ADR-0008)
        const isByDaemon = !!opts.phoneSync && (phoneByDaemon?.isDaemonListening(db) ?? false);
        // the same SQLite pacer as the daemon and every MCP instance: one ≥1.5 s pace per account
        const limiter = new SharedPacingAdapter(db, `zalo:${client.ownId}`, delayMs, deps.sleep);
        const sync = new RunAccountSyncUseCase(db, client, log, {
          delayMs,
          retries: opts.retries,
          groupHistory: opts.groupHistory,
          maxPagesPerGroup: opts.maxPages,
          ...(opts.group ? { groupIds: opts.group } : {}),
          phoneSince: opts.phoneSync && !isByDaemon ? (opts.since ?? TimeService.parseSince(DEFAULT_PHONE_SINCE)) : null,
        }, { limiter, ...(deps.sleep ? { sleep: deps.sleep } : {}) });
        const s = await sync.run();
        deps.out([
          s.phoneStoppedBecause === null ? "Đồng bộ xong:" : "Đồng bộ CHƯA xong (kéo từ điện thoại dừng giữa chừng):",
          `  bạn bè ${s.friends}, nhóm ${s.groups}, lượt thành viên ${s.members}, trang lịch sử nhóm ${s.groupHistoryPages}`,
          `  tin mới ${s.ingest.messagesInserted}, tin cập nhật ${s.ingest.messagesUpdated}, sửa ${s.ingest.edits}`,
          `  hội thoại từ điện thoại ${s.phoneConversations}${s.phoneUnresolved ? ` (không xác định id: ${s.phoneUnresolved})` : ""}`,
          `  lời gọi API ${s.apiCalls}${s.errors.length ? `, lỗi ${s.errors.length} (xem \`stats\`)` : ""}`,
        ].join("\n"));
        PersistSessionUseCase.execute(client, paths, log);
        // the phone part says how it ended; one that stopped before it was whole ends the command as a failure (exit 1), never as "xong"
        if (opts.phoneSync && !isByDaemon) {
          deps.out(DescribePhoneSyncUseCase.end(s));
          if (s.phoneStoppedBecause !== null) throw new Error(`Kéo từ điện thoại dừng giữa chừng: lịch sử chưa đủ. ${DescribePhoneSyncUseCase.rerun(s)}`);
        }
        if (isByDaemon && phoneByDaemon) deps.out((await phoneByDaemon.runByDaemon(db, opts.since ?? TimeService.parseSince(DEFAULT_PHONE_SINCE))).join("\n"));
      });
    });
}

export const AccountSyncHandler = { register } as const;
