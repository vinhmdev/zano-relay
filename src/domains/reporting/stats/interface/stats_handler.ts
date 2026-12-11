import type { Command } from "commander";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { CollectStatsUseCase } from "../usecases/collect_stats_usecase.ts";

/** `stats`: row counts, busiest conversations, recent runs. */
function register(program: Command, deps: CliDeps): void {
  program.command("stats")
    .description("Số dòng mỗi bảng, hội thoại nhiều tin nhất, các lần sync/listen gần nhất")
    .option("--json", "xuất JSON")
    .option("--top <n>", "số hội thoại hiển thị", CliContextAdapter.intArg("top", 1), 10)
    .action((opts: { json?: boolean; top: number }, cmd: Command) => {
      const { paths } = CliContextAdapter.resolveContext(cmd);
      CliContextAdapter.withDatabase(paths, (db) => {
        deps.out(opts.json ? JSON.stringify(CollectStatsUseCase.execute(db, opts.top), null, 2) : CollectStatsUseCase.text(db, opts.top));
      });
    });
}

export const StatsHandler = { register } as const;
