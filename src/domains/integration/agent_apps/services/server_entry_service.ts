import path from "node:path";
import { DEFAULT_INSTANCE } from "../../../../shared/config/instance_config.ts";
import { NPX_PACKAGE } from "../../../../shared/config/product_name_config.ts";
import type { AgentApp, EntryStatus, InstanceTemplate, McpTransport, ServerEntry } from "../models/agent_app_model.ts";
import { JsoncEditService } from "./jsonc_edit_service.ts";

/** What comparing an entry needs to know about the disk, asked through the caller (services do no I/O). */
export interface EntryProbe {
  exists: (file: string) => boolean;
  /** an executable `npx` in one of the folders of a PATH value */
  hasNpx: (pathValue: string) => boolean;
}

interface EntryState { status: EntryStatus; transport: McpTransport | null; detail: string | null }

/** `zano-relay` for the default instance, `zano-relay-<name>` for a named one (ADR-0007 §9.2). */
const entryName = (instance: string): string => (instance === DEFAULT_INSTANCE ? "zano-relay" : `zano-relay-${instance}`);
/** Names Zano-relay would use; an Orca-written copy carries `-orca-<id>`. */
const OUR_NAME = /^zano-relay(-[a-z0-9-]+)?$/;
const ORCA_MANAGED = /-orca-[0-9a-z]+$/;
const isOrcaManaged = (name: string): boolean => ORCA_MANAGED.test(name);
/** `text`, which may be broken JSON, mentions an Orca-written name anywhere; escapes are read, and a doubt counts as yes. */
const namesOrcaManaged = (text: string): boolean =>
  /-orca-[0-9a-z]/.test(text.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))));
/** A name Zano-relay would use for itself, whoever wrote it. */
const isOurName = (name: string): boolean => OUR_NAME.test(name.replace(ORCA_MANAGED, ""));

/**
 * The arguments after `npx` that start the MCP server over stdio: `-y github:vinhmdev/zano-relay --instance <name> mcp`.
 * `--instance` is always there, `default` included: without it `mcp` falls back to $ZANO_RELAY_INSTANCE
 * (InstanceConfig.chooseInstanceName), so an app started from a shell that sets it would open another Zalo account.
 */
function launcherArgs(instance: string): string[] {
  return ["-y", NPX_PACKAGE, "--instance", instance, "mcp"];
}

const argsOf = (e: ServerEntry): string[] => (Array.isArray(e.args) ? e.args.map(String) : []);
const commandOf = (e: ServerEntry): string => (typeof e.command === "string" ? e.command : "");
const urlOf = (e: ServerEntry): string | null => (typeof e.url === "string" ? e.url : typeof e.serverUrl === "string" ? e.serverUrl : null);
const envOf = (e: ServerEntry): Record<string, unknown> => (e.env && typeof e.env === "object" ? (e.env as Record<string, unknown>) : {});
const CLI_JS = /(^|\/)dist\/cli\.js$/;
const isOurPackage = (arg: string): boolean => arg === NPX_PACKAGE || arg.startsWith(`${NPX_PACKAGE}#`);

/** Ours = it runs Zano-relay's `mcp` (npx package, a global `zano-relay`, or a cli.js path), or calls a local /mcp URL. */
function isOurs(e: ServerEntry): boolean {
  const args = argsOf(e);
  const runsOurCli = args.some((a) => CLI_JS.test(a) || isOurPackage(a)) || path.basename(commandOf(e)) === "zano-relay";
  if (runsOurCli && args.includes("mcp")) return true;
  return /^http:\/\/(127\.0\.0\.1|localhost):\d+\/mcp$/.test(urlOf(e) ?? "");
}

/** The instance an stdio entry names with `--instance <name>`; null without the flag. */
function instanceOfArgs(args: string[]): string | null {
  const at = args.indexOf("--instance");
  return at >= 0 ? (args[at + 1] ?? "") : null;
}

/** The arguments with a pinned package (`github:vinhmdev/zano-relay#<ref>`) read as the plain one, so a pin is not a difference. */
const unpinnedArgs = (args: string[]): string[] => args.map((a) => (isOurPackage(a) ? NPX_PACKAGE : a));

/**
 * `mcp --read-only` (only read tools) is the owner's choice, not a difference: one trailing `--read-only` is accepted,
 * reported in the detail, and kept in the snippet and the update offered for that entry.
 */
const READ_ONLY_ARG = "--read-only";
const READ_ONLY_DETAIL = "Chỉ đọc (mcp --read-only): agent chỉ có công cụ đọc, không đồng bộ, không tải tệp, không gửi tin.";
const isReadOnlyArgs = (args: string[]): boolean => args.at(-1) === READ_ONLY_ARG;
const withoutReadOnly = (args: string[]): string[] => (isReadOnlyArgs(args) ? args.slice(0, -1) : args);
/** Our stdio entry, kept read-only by its owner. */
const isReadOnly = (e: ServerEntry): boolean => isOurs(e) && urlOf(e) === null && isReadOnlyArgs(argsOf(e));

/**
 * A same-named entry that is not Zano-relay blocks ours (`claude mcp add` refuses the name, a pasted entry would
 * overwrite it); Zano-relay never removes it, so the card says what the owner can do.
 */
const conflictDetail = (app: AgentApp): string =>
  `Trùng tên với một server khác: đổi tên hoặc xoá mục đó trong ${app.name} rồi ${app.style === "claude_cli" || app.style === "orca_cli" ? "chạy lại lệnh" : "dán lại đoạn bên dưới"}.`;

/**
 * Compare one entry with the instance's template. `app.needsPathEnv`: the app does not load the shell's PATH, so an
 * npx entry also needs an env.PATH with npx in it (ADR-0007 §9.2).
 */
function statusOf(e: ServerEntry, t: InstanceTemplate, app: AgentApp, probe: EntryProbe): EntryState {
  const url = urlOf(e);
  if (!isOurs(e)) return { status: "conflict", transport: url ? "http" : "stdio", detail: conflictDetail(app) };
  if (url) return url === t.httpUrl ? { status: "current", transport: "http", detail: null } : { status: "outdated", transport: "http", detail: `URL khác ${t.httpUrl}` };
  const args = argsOf(e);
  const command = commandOf(e);
  const outdated = (detail: string): EntryState => ({ status: "outdated", transport: "stdio", detail });
  const current: EntryState = { status: "current", transport: "stdio", detail: isReadOnlyArgs(args) ? READ_ONLY_DETAIL : null };
  const opened = instanceOfArgs(args);
  if (opened === null) return outdated(`Thiếu --instance ${t.name}: biến ZANO_RELAY_INSTANCE trong shell có thể mở tài khoản khác.`);
  if (opened !== t.name) return outdated(`Mở instance khác (${opened || "trống"})`);
  const cliJs = args.find((a) => CLI_JS.test(a));
  if (cliJs !== undefined) {
    // the older form: absolute Node + cli.js paths; fine while both exist and the cli.js is not in npx's cache
    if (!probe.exists(command)) return outdated(`Đường dẫn Node không còn (${command})`);
    if (!probe.exists(cliJs)) return outdated(`Không còn file ${cliJs}`);
    if (cliJs.includes(`${path.sep}_npx${path.sep}`)) return outdated("Trỏ vào bộ nhớ đệm của npx, sẽ hỏng khi npx tải lại; thay bằng lệnh mới.");
    return current;
  }
  if (path.basename(command) === "npx") {
    if (JSON.stringify(unpinnedArgs(withoutReadOnly(args))) !== JSON.stringify(t.args)) return outdated(`Tham số khác: ${args.join(" ")}`);
    const pathValue = envOf(e).PATH;
    if (app.needsPathEnv && !probe.hasNpx(typeof pathValue === "string" ? pathValue : "")) {
      return outdated("Thiếu env.PATH có npx: mở từ Dock, ứng dụng không tìm thấy npx. Dán lại đoạn mới.");
    }
  }
  return current;
}

/** The entry of the fixed template (ADR-0007 §9.2): the only thing Zano-relay ever writes or offers to paste. */
function build(app: AgentApp, t: InstanceTemplate, transport: McpTransport, o: { nodePath: string; token: string; isReadOnly: boolean }): ServerEntry {
  const type = app.hasTypeField ? { type: transport } : {};
  if (transport === "http") return { ...type, [app.urlKey]: t.httpUrl, headers: { Authorization: `Bearer ${o.token}` } };
  return {
    ...type, command: "npx", args: o.isReadOnly ? [...t.args, READ_ONLY_ARG] : t.args,
    ...(app.needsPathEnv ? { env: { PATH: `${path.dirname(o.nodePath)}:/usr/bin:/bin` } } : {}),
  };
}

/** Fields the template owns; anything else in an entry (`disabled`, approved tools, a timeout) is the owner's and stays. */
const TEMPLATE_FIELDS = new Set(["type", "command", "args", "url", "serverUrl", "httpUrl", "headers", "env"]);

/** The template's entry put over the one in the file: the owner's own settings and env variables are kept. */
function merge(existing: ServerEntry, built: ServerEntry): ServerEntry {
  const env = built.command === undefined ? {} : { ...envOf(existing), ...envOf(built) };
  return {
    ...built,
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...Object.fromEntries(Object.entries(existing).filter(([field]) => !TEMPLATE_FIELDS.has(field))),
  };
}

/** Holds something that must not reach a process list: a header, or an env variable other than PATH. */
const hasPrivateValues = (e: ServerEntry): boolean => e.headers !== undefined || Object.keys(envOf(e)).some((name) => name !== "PATH");

/** The server entries under the app's key; throws when the file is not in that shape. */
function parseServers(app: AgentApp, text: string): Record<string, ServerEntry> {
  if (text.trim() === "") return {};
  const doc = JsoncEditService.parse(text, app.format === "jsonc").value as Record<string, unknown> | null;
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) throw new SyntaxError("unknown format");
  const raw = Object.hasOwn(doc, app.key) ? doc[app.key] : {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new SyntaxError("unknown format");
  return raw as Record<string, ServerEntry>;
}

/** The entry named `name`, or null; a value that is not an object counts as none. */
function entryIn(servers: Record<string, ServerEntry>, name: string): ServerEntry | null {
  const e = Object.hasOwn(servers, name) ? servers[name] : undefined;
  return e && typeof e === "object" && !Array.isArray(e) ? e : null;
}

/** `zr_…9f2c`: the first three and last four characters of a token. */
const maskToken = (token: string): string => `${token.slice(0, 3)}…${token.slice(-4)}`;
/** One shell word: as is when safe, else in single quotes. */
const shellWord = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

export const ServerEntryService = {
  READ_ONLY_ARG, entryName, isOrcaManaged, namesOrcaManaged, isOurName, launcherArgs, isOurs, isReadOnly, urlOf, statusOf, build, merge, hasPrivateValues, parseServers, entryIn, maskToken, shellWord,
} as const;
