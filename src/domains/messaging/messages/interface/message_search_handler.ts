import { Option, type Command } from "commander";
import { TimeService } from "../../../../core/time/time_service.ts";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { SearchMessagesUseCase } from "../usecases/search_messages_usecase.ts";

/** `search`: full-text search over stored messages. */
function register(program: Command, deps: CliDeps): void {
  program.command("search")
    .description("Tìm tin nhắn (FTS5, gõ không dấu vẫn ra: \"dep\" khớp \"đẹp\")")
    .argument("<query...>", "từ khoá")
    .option("--limit <n>", "số kết quả", CliContextAdapter.intArg("limit", 1), 20)
    .option("--exclude-undone", "bỏ tin đã thu hồi")
    // old spelling: still accepted, hidden from --help
    .addOption(new Option("--exclude-deleted").hideHelp())
    .action((query: string[], opts: { limit: number; excludeUndone?: boolean; excludeDeleted?: boolean }, cmd: Command) => {
      const { paths } = CliContextAdapter.resolveContext(cmd);
      CliContextAdapter.withDatabase(paths, (db) => {
        const rows = SearchMessagesUseCase.execute(db, query.join(" "), opts.limit, !(opts.excludeUndone ?? opts.excludeDeleted));
        if (!rows.length) deps.out("Không có kết quả.");
        for (const r of rows) {
          deps.out(`#${String(r.id)} ${TimeService.iso(r.sent_at as number)} [${String(r.conversation)}] ${String(r.sender)}${Number(r.is_undone) ? " (đã thu hồi)" : ""}: ${String(r.content_text).replace(/\s+/g, " ").slice(0, 200)}`);
        }
      });
    });
}

export const MessageSearchHandler = { register } as const;
