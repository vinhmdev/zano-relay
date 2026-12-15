import { AppConfig } from "../../../../shared/config/app_config.ts";
import { DEFAULT_INSTANCE } from "../../../../shared/config/instance_config.ts";
import { NPX_COMMAND } from "../../../../shared/config/product_name_config.ts";
import { AgentAppLocatorAdapter } from "../adapters/agent_app_locator_adapter.ts";
import { AgentAppError, OrcaBotName, type AgentApp, type AgentAppDeps, type AgentAppSnippet, type InstanceTemplate, type McpTransport } from "../models/agent_app_model.ts";
import { JsoncEditService } from "../services/jsonc_edit_service.ts";
import { ServerEntryService } from "../services/server_entry_service.ts";
import { ListAgentAppsUseCase } from "./list_agent_apps_usecase.ts";

const { shellWord } = ServerEntryService;

/**
 * The app's stdio entry for this instance is ours and ends with `--read-only` (an unreadable file is no). Codex's TOML
 * is not parsed, so a Codex snippet is always offered without `--read-only`; the owner adds it by hand if wanted.
 */
function hasReadOnlyEntry(app: AgentApp, t: InstanceTemplate): boolean {
  if (!app.file || app.format === null || app.format === "toml") return false;
  try {
    const e = ServerEntryService.entryIn(ServerEntryService.parseServers(app, AgentAppLocatorAdapter.readConfig(app.file) ?? ""), t.entry);
    return e !== null && ServerEntryService.isReadOnly(e);
  } catch {
    return false;
  }
}

/**
 * The entry as text to paste by hand. `reveal: false` (the page, GET …/snippet) masks the token; `reveal: true` is for
 * the terminal command only (`agent-app snippet`), never for an HTTP answer (ADR-0007 §9). Only the fixed template:
 * `npx -y github:vinhmdev/zano-relay --instance <name> mcp`, stdio or http, and for Orca the bot the owner picked; a
 * trailing `--read-only` is kept when the app's existing entry has it.
 */
function execute(appId: string, instance: string, transport: McpTransport, opts: { reveal: boolean; bot?: string }, d: AgentAppDeps): AgentAppSnippet {
  const app = AgentAppLocatorAdapter.knownApps(d).find((s) => s.appId === appId);
  if (!app) throw new AgentAppError("not_found", `Không biết ứng dụng ${appId}`);
  const t = ListAgentAppsUseCase.templates(d).find((x) => x.name === instance);
  if (!t) throw new AgentAppError("instance_unavailable", `Không có instance "${instance}"`);
  // re-read through the same resolver as the CLI so a broken config is reported, not guessed
  AppConfig.resolveInstance({ instance });
  let token = "";
  if (transport === "http") {
    if (app.style === "codex_toml" || app.style === "orca_cli") throw new AgentAppError("invalid", `${app.name}: chỉ có mẫu stdio (khuyên dùng; không cần token).`);
    if (!t.token) throw new AgentAppError("refused", `Instance "${instance}" chưa có http.token trong config.yaml; HTTP MCP chưa dùng được. Dùng stdio.`);
    token = opts.reveal ? t.token : ServerEntryService.maskToken(t.token);
  }
  const command = (text: string): AgentAppSnippet => ({ format: "shell", text, action: "run_command", file_path: null, file_key: null, entry_name: t.entry });
  // an entry the owner made read-only stays read-only when the snippet is pasted or run again
  const isReadOnly = transport === "stdio" && hasReadOnlyEntry(app, t);
  switch (app.style) {
    case "claude_cli": {
      const args = isReadOnly ? [...t.args, ServerEntryService.READ_ONLY_ARG] : t.args;
      const add = transport === "stdio"
        ? `claude mcp add --scope user ${t.entry} -- npx ${args.map(shellWord).join(" ")}`
        : `claude mcp add --scope user --transport http ${t.entry} ${t.httpUrl} --header ${shellWord(`Authorization: Bearer ${token}`)}`;
      // `claude mcp add` refuses a name that exists: replace our own entry; a same-named foreign one (conflict) is never removed
      const status = ListAgentAppsUseCase.entriesOf(app, [t]).entries[0]?.status ?? "missing";
      return command(status !== "missing" && status !== "conflict" ? `claude mcp remove --scope user ${t.entry} && ${add}` : add);
    }
    case "orca_cli": {
      const bot = opts.bot?.trim() ?? "";
      if (bot === "") throw new AgentAppError("invalid", "Chọn bot Orca sẽ nhận công cụ.");
      const problem = OrcaBotName.problemOf(bot);
      if (problem !== null) throw new AgentAppError("invalid", problem);
      return command(`orca bot tools add ${shellWord(["npx", ...t.args].join(" "))} --name ${t.entry} --bot ${shellWord(bot)}`);
    }
    case "codex_toml":
      return {
        format: "toml", action: "paste_into_file", file_path: app.file, file_key: "mcp_servers", entry_name: t.entry,
        text: `[mcp_servers.${t.entry}]\ncommand = "npx"\nargs = [${t.args.map((a) => JSON.stringify(a)).join(", ")}]\n`,
      };
    case "json": {
      const entry = ServerEntryService.build(app, t, transport, { nodePath: d.nodePath, token, isReadOnly });
      return { format: "json", action: "paste_into_file", file_path: app.file, file_key: app.key, entry_name: t.entry, text: JsoncEditService.format({ [app.key]: { [t.entry]: entry } }) };
    }
  }
}

/** The terminal command that prints a snippet whole (the page shows it next to a masked snippet), in the npx form the README uses. */
function terminalCommand(appId: string, instance: string, transport: McpTransport): string {
  return `${NPX_COMMAND} agent-app snippet ${appId}${instance === DEFAULT_INSTANCE ? "" : ` --instance ${instance}`}${transport === "http" ? " --transport http" : ""}`;
}

/** CLI calls as one terminal line, for showing only: they run as argument arrays, never through a shell. */
const shellLine = (program: string, calls: readonly string[][]): string => calls.map((args) => [program, ...args].map(shellWord).join(" ")).join(" && ");

export const GetAgentAppSnippetUseCase = { execute, terminalCommand, shellLine } as const;
