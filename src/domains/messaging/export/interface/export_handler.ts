import path from "node:path";
import { InvalidArgumentError, Option, type Command } from "commander";
import { PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import { TimeService } from "../../../../core/time/time_service.ts";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import type { ExportFormat } from "../models/export_request_model.ts";
import { ExportConversationUseCase } from "../usecases/export_conversation_usecase.ts";

/** `export`: one conversation to JSON / CSV / Markdown. */
function register(program: Command, deps: CliDeps): void {
  program.command("export")
    .description("Xuất một hội thoại ra JSON / CSV / Markdown theo khoảng thời gian")
    .requiredOption("-c, --conversation <ref>", "id nội bộ (cột # trong `stats`) hoặc zalo_thread_id")
    .option("--from <time>", "từ thời điểm (bao gồm): 2026-01-01, ISO, epoch ms, 30d", CliContextAdapter.timeArg)
    .option("--to <time>", "đến thời điểm (không bao gồm)", CliContextAdapter.timeArg)
    .addOption(new Option("-f, --format <fmt>", "định dạng").choices(["json", "csv", "md"]).default("json"))
    .option("-o, --out <file>", "ghi ra file (quyền 0600) thay vì stdout")
    .action((opts: { conversation: string; from?: number; to?: number; format: ExportFormat; out?: string }, cmd: Command) => {
      const { paths, log } = CliContextAdapter.resolveContext(cmd);
      if (opts.from !== undefined && opts.to !== undefined && opts.from >= opts.to) {
        throw new InvalidArgumentError(`--from (${TimeService.iso(opts.from)}) phải trước --to (${TimeService.iso(opts.to)}).`);
      }
      CliContextAdapter.withDatabase(paths, (db) => {
        const res = ExportConversationUseCase.execute(db, { conversation: opts.conversation, from: opts.from ?? null, to: opts.to ?? null, format: opts.format });
        if (opts.out) {
          PrivateFileAdapter.writePrivateFile(path.resolve(opts.out), res.content);
          log.info(`Đã xuất ${res.count} tin của hội thoại #${res.conversationId} ra ${opts.out}`);
        } else {
          deps.out(res.content);
        }
      });
    });
}

export const ExportHandler = { register } as const;
