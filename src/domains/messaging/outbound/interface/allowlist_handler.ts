import type { Command } from "commander";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { ListAllowlistBindingsUseCase } from "../usecases/list_allowlist_bindings_usecase.ts";
import { ResetAllowlistBindingUseCase } from "../usecases/reset_allowlist_binding_usecase.ts";

/**
 * `allowlist`: show what each send.allowlist entry matched, and reset name bindings. Since per-conversation send modes the
 * list is read once, at the upgrade, into Cho phép rows (ADR-0007 §4); `policy` is where modes change. Reset is CLI only:
 * an agent must never be able to re-bind a name to a conversation that was renamed into it.
 */
function register(program: Command, deps: CliDeps): void {
  program.command("allowlist")
    .description("Xem send.allowlist cũ khớp hội thoại nào (chỉ nhập một lần thành Cho phép khi nâng cấp; đổi quyền gửi bằng lệnh policy)")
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
        deps.out("send.allowlist chỉ được nhập một lần thành chế độ Cho phép khi nâng cấp; xem và đổi quyền gửi bằng lệnh policy list / policy set.");
        if (s.entries.length === 0) deps.out("send.allowlist rỗng.");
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
