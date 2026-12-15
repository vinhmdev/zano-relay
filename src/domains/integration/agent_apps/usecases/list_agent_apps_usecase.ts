import { HTTP_HOST } from "../../../../shared/config/app_config.ts";
import { InstanceRegistryAdapter } from "../../../../shared/config/instance_registry_adapter.ts";
import { AgentAppLocatorAdapter } from "../adapters/agent_app_locator_adapter.ts";
import type { AgentApp, AgentAppDeps, AgentAppEntry, EntryStatus, InstanceTemplate, ServerEntry } from "../models/agent_app_model.ts";
import { ServerEntryService } from "../services/server_entry_service.ts";

/** Every known instance with the entry it should have (stdio args, HTTP url and token from its own config). */
function templates(d: AgentAppDeps): InstanceTemplate[] {
  return InstanceRegistryAdapter.knownInstanceNames(d.home).map((name) => {
    const config = InstanceRegistryAdapter.loadInstance(name, d.home).config;
    return {
      name, entry: ServerEntryService.entryName(name), args: ServerEntryService.launcherArgs(name),
      httpUrl: `http://${HTTP_HOST}:${config?.http.port ?? 0}/mcp`, token: config?.http.token ?? null,
    };
  });
}

/** The app's file compared with the template of every instance. */
function entriesOf(app: AgentApp, tpl: InstanceTemplate[]): { problem: "unparseable_file" | null; entries: AgentAppEntry[] } {
  const all = (status: EntryStatus, detail: string | null): AgentAppEntry[] => tpl.map((t) => ({ instance: t.name, entry_name: t.entry, transport: null, status, detail }));
  if (app.file === null) return { problem: null, entries: [] };
  let text: string | null;
  try {
    text = AgentAppLocatorAdapter.readConfig(app.file);
  } catch {
    return { problem: "unparseable_file", entries: all("unreadable", "Không đọc được file") };
  }
  if (text === null) return { problem: null, entries: all("missing", null) };
  if (app.format === "toml") {
    // read-only check of table names; the TOML content is not parsed
    const content = text;
    return {
      problem: null, entries: tpl.map((t) => {
        const isFound = new RegExp(`^\\[mcp_servers\\.("?)${t.entry.replace(/-/g, "\\-")}\\1\\]`, "m").test(content);
        return { instance: t.name, entry_name: t.entry, transport: null, status: isFound ? "unreadable" : "missing", detail: isFound ? "Có mục này; nội dung TOML không được đọc chi tiết" : null };
      }),
    };
  }
  let servers: Record<string, ServerEntry>;
  try {
    servers = ServerEntryService.parseServers(app, text);
  } catch {
    return { problem: "unparseable_file", entries: all("unreadable", "File không đọc được dưới dạng JSON") };
  }
  const entries: AgentAppEntry[] = tpl.map((t) => {
    const e = ServerEntryService.entryIn(servers, t.entry);
    if (!e) return { instance: t.name, entry_name: t.entry, transport: null, status: "missing", detail: null };
    return { instance: t.name, entry_name: t.entry, ...ServerEntryService.statusOf(e, t, app, AgentAppLocatorAdapter) };
  });
  const expected = new Set(tpl.map((t) => t.entry));
  for (const [name, e] of Object.entries(servers)) {
    if (expected.has(name) || !ServerEntryService.isOurName(name)) continue;
    if (ServerEntryService.isOrcaManaged(name)) entries.push({ instance: null, entry_name: name, transport: null, status: "managed_elsewhere", detail: "Do Orca quản lý; Zano-relay không sửa." });
    else entries.push({ instance: null, entry_name: name, transport: null, status: ServerEntryService.isOurs(e) ? "outdated" : "conflict", detail: "Tên không ứng với instance nào đang có." });
  }
  return { problem: null, entries };
}

const tilde = (file: string | null, home: string): string | null => (file?.startsWith(`${home}/`) === true ? `~${file.slice(home.length)}` : file);

/** One app as the API contract's AgentApp. */
function describe(app: AgentApp, tpl: InstanceTemplate[], d: AgentAppDeps): Record<string, unknown> {
  return {
    app_id: app.appId, name: app.name, is_installed: app.isInstalled, install_url: app.installUrl, config_path: tilde(app.file, d.home),
    write_method: app.writeMethod, writable_transports: app.writableTransports, restart_note: app.restartNote, ...entriesOf(app, tpl),
  };
}

/** Every known app (not "other") with its entries per instance. Never returns a token. */
function execute(d: AgentAppDeps): Array<Record<string, unknown>> {
  const tpl = templates(d);
  return AgentAppLocatorAdapter.knownApps(d).filter((app) => app.appId !== "other").map((app) => describe(app, tpl, d));
}

/** One app again, after a change; undefined for an id nobody knows. */
const describeOne = (appId: string, d: AgentAppDeps): Record<string, unknown> | undefined => execute(d).find((app) => app.app_id === appId);

/** The Orca bots a command can name; an empty list with is_list_available false when Orca does not answer. */
async function listOrcaBots(d: AgentAppDeps): Promise<{ bot_names: string[]; is_list_available: boolean }> {
  try {
    return { bot_names: await d.listOrcaBots(), is_list_available: true };
  } catch {
    return { bot_names: [], is_list_available: false };
  }
}

export const ListAgentAppsUseCase = { execute, describeOne, entriesOf, templates, listOrcaBots } as const;
