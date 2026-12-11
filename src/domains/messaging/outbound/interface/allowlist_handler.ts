import type { Command } from "commander";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { ListAllowlistBindingsUseCase } from "../usecases/list_allowlist_bindings_usecase.ts";
import { ResetAllowlistBindingUseCase } from "../usecases/reset_allowlist_binding_usecase.ts";

/**
 * `allowlist`: show what each send.allowlist entry matches, and reset name bindings. Reset is CLI
 * only: an agent must never be able to re-bind a name to a conversation that was renamed into it.
 */
function register(program: Command, deps: CliDeps): void {
  program.command("allowlist")
    .description("Xem send.allowlist khớp hội thoại nào (tên được ghi cố định vào zalo_thread_id lần đầu dùng); --reset để ghi lại")
    .option("--reset <entry>", "xoá ràng buộc của một mục tên (lần gửi sau sẽ tìm lại theo tên)")
    .option("--reset-all", "xoá mọi ràng buộc tên")
    .option("--json", "xuất JSON")
    .action((opts: { reset?: string; resetAll?: boolean; json?: boolean }, cmd: Command) => {
      const { paths, config } = CliContextAdapter.resolveContext(cmd);
      CliContextAdapter.withDatabase(paths, (db) => {
        if (opts.reset !== undefined || opts.resetAll) {
          const n = ResetAllowlistBindingUseCase.execute(db, opts.resetAll ? null : opts.reset ?? null);
          deps.out(`Đã xoá ${n} ràng buộc.`);
          return;
        }
        const s = ListAllowlistBindingsUseCase.execute(db, config.send.allowlist);
        if (opts.json) {
          deps.out(JSON.stringify(s, null, 2));
          return;
        }
        if (s.entries.length === 0) deps.out("send.allowlist rỗng: không gửi được tới hội thoại nào.");
        for (const e of s.entries) {
          const what = e.kind === "zalo_thread_id" ? "zalo_thread_id"
            : e.binding ? `→ ${e.binding.threadType} ${e.binding.zaloThreadId} ("${e.binding.boundName}", ghi lúc ${new Date(e.binding.boundAt).toISOString()})`
              : "chưa ràng buộc (cần đúng một hội thoại có tên này)";
          deps.out(`${e.entry}  ${what}`);
        }
        for (const b of s.unused) deps.out(`${b.entry}  → ${b.threadType} ${b.zaloThreadId} (không còn trong config; xoá: allowlist --reset "${b.entry}")`);
      });
    });
}

export const AllowlistHandler = { register } as const;
