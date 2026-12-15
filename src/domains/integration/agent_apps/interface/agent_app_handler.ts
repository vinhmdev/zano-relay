import { InvalidArgumentError, type Command } from "commander";
import type { CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { AppConfig, ConfigError } from "../../../../shared/config/app_config.ts";
import { AGENT_APP_IDS, AgentAppError, type AgentAppDeps, type McpTransport } from "../models/agent_app_model.ts";
import { GetAgentAppSnippetUseCase } from "../usecases/get_agent_app_snippet_usecase.ts";

function parseTransport(v: string): McpTransport {
  if (v !== "stdio" && v !== "http") throw new InvalidArgumentError("stdio hoặc http");
  return v;
}

/** `agent-app snippet <app>`: the full snippet on stdout, token included (the page shows it masked). */
function register(program: Command, cli: CliDeps, agentApps: () => AgentAppDeps): void {
  const agentApp = program.command("agent-app").description("Ứng dụng agent (Kết nối MCP, ADR-0007 §9)");
  agentApp.command("snippet")
    .description("In đoạn cấu hình MCP đầy đủ (kể cả http.token khi --transport http) ra màn hình, để dán vào ứng dụng agent; trang cấu hình chỉ hiện bản che token")
    .argument("<app>", `ứng dụng: ${AGENT_APP_IDS.join(", ")}`)
    .option("--transport <kind>", "stdio (mặc định, không cần token) hoặc http", parseTransport, "stdio" as McpTransport)
    .option("--bot <name>", "orca: tên bot nhận công cụ (xem orca bot list)")
    .action((app: string, opts: { transport: McpTransport; bot?: string }, cmd: Command) => {
      const instance = AppConfig.resolveInstance({ instance: cmd.optsWithGlobals<{ instance?: string }>().instance }).name;
      if (!(AGENT_APP_IDS as readonly string[]).includes(app)) throw new ConfigError(`Không biết ứng dụng "${app}". Chọn một trong: ${AGENT_APP_IDS.join(", ")}.`);
      try {
        cli.out(GetAgentAppSnippetUseCase.execute(app, instance, opts.transport, { reveal: true, ...(opts.bot !== undefined ? { bot: opts.bot } : {}) }, agentApps()).text);
      } catch (err) {
        if (err instanceof AgentAppError) throw new ConfigError(app === "orca" && opts.bot === undefined ? `${err.message} Thêm --bot và tên bot (danh sách: orca bot list).` : err.message);
        throw err;
      }
    });
}

export const AgentAppHandler = { register } as const;
