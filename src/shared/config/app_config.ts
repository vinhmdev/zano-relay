import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { PrivateFileAdapter } from "../../core/filesystem/private_file_adapter.ts";
import { SecretRedactionService } from "../../core/logging/secret_redaction_service.ts";
import { DataPathConfig, type DataDirSource, type Paths } from "./data_path_config.ts";
import { DEFAULT_HTTP_PORT, InstanceConfig, type InstanceLayout, type InstanceSource } from "./instance_config.ts";
import { NPX_COMMAND, ProductNameConfig, type EnvKey } from "./product_name_config.ts";

/** Zalo API pacing: default and floor (ms between two calls), shared by sync and every write tool. */
export const MIN_DELAY_MS = 1500;
/** Bearer tokens shorter than this are refused (a 32-byte random token is 43 base64url chars). */
export const MIN_TOKEN_LENGTH = 32;
export const HTTP_HOST = "127.0.0.1";

const MiB = 1024 * 1024;

/** What the daemon's periodic sync covers: friends (names, avatars), groups + members, group history. */
export const SYNC_SCOPES = ["contacts", "groups", "group_history"] as const;
export type SyncScope = (typeof SYNC_SCOPES)[number];

/**
 * CDN domains media may be downloaded from (a host matches itself and its subdomains). zca-js 2.4.0
 * hardcodes no media host (grep of dist/: only chat.zalo.me, wpa.chat.zalo.me, jr.chat.zalo.me,
 * id.zalo.me, zalo.me, catalog.zalo.me, developers.zalo.me, none of them media); photo, file,
 * video, voice, sticker and thumb URLs come from the server payloads. The test fixtures, modelled on
 * those payloads, use f21-zpc.zdn.vn / f9-zpc.zdn.vn (photo, file, thumb), video.zdn.vn,
 * voice.zdn.vn and *.zadn.vn (avatars). Verified on live traffic on 2026-12-09: files are served
 * from file-stal-*.dlfl.vn (e.g. file-stal-2.dlfl.vn). Image and video hosts are still UNVERIFIED:
 * add a domain in media.allowed_hosts if a real attachment is refused with url_not_allowed.
 */
const DEFAULT_MEDIA_HOSTS = ["zdn.vn", "zadn.vn", "dlfl.vn"] as const;
/** Hosts plain http is allowed to (tests and a local relay); anything else must be https. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * Why a webhook URL is not accepted, or null: https, or http to loopback only (ADR-0004). The messages
 * never repeat the value (it is a secret; this text reaches logs, the terminal and the page).
 */
function webhookUrlProblem(value: string): string | null {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return "không phải URL hợp lệ (giá trị không in ra vì là bí mật)";
  }
  const isHttps = u.protocol === "https:";
  const isLoopbackHttp = u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname);
  return isHttps || isLoopbackHttp ? null : "chỉ nhận https://, hoặc http:// tới 127.0.0.1, [::1], localhost (để thử)";
}

/** `notify.webhook_url`: empty/null = none. */
const WebhookUrlSchema = z.string().trim().nullable().default("").superRefine((value, ctx) => {
  const problem = value ? webhookUrlProblem(value) : null;
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/** A Zalo thread id as `send.allowlist` reads it: digits only, trimmed (names are not accepted here). */
const ZALO_THREAD_ID = /^\d+$/;

const HOST_SUFFIX = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** Schema of config.yaml. Unknown keys are errors (a typo must not silently fall back to a default). */
const ConfigFileSchema = z.object({
  data_dir: z.string().min(1).optional(),
  media: z.object({
    dir: z.string().min(1).optional(),
    auto_download: z.enum(["off", "images", "all"]).default("off"),
    max_bytes: z.number().int().positive().max(512 * MiB).default(25 * MiB),
    inline_image_max_bytes: z.number().int().positive().max(5 * MiB).default(1 * MiB),
    download_timeout_ms: z.number().int().min(1000).max(600_000).default(30_000),
    allowed_hosts: z.array(z.string().regex(HOST_SUFFIX, "phải là tên miền, vd. zdn.vn")).min(1).default([...DEFAULT_MEDIA_HOSTS]),
  }).strict().prefault({}),
  send: z.object({
    enabled: z.boolean().default(false),
    dry_run: z.boolean().default(true),
    allowlist: z.array(z.string().min(1)).default([]),
    per_minute: z.number().int().min(1).max(30).default(5),
    per_hour: z.number().int().min(1).max(300).default(30),
    upload_dirs: z.array(z.string().min(1)).default([]),
  }).strict().prefault({}),
  cloud_review: z.object({
    enabled: z.boolean().default(false),
  }).strict().prefault({}),
  pacing: z.object({
    min_delay_ms: z.number().int().min(MIN_DELAY_MS, `phải ≥ ${MIN_DELAY_MS} ms`).default(MIN_DELAY_MS),
  }).strict().prefault({}),
  listener: z.object({
    mode: z.enum(["daemon", "off"]).default("daemon"),
    catch_up: z.boolean().default(true),
    max_reconnects: z.number().int().min(0).max(1000).default(20),
    stable_seconds: z.number().int().min(5).max(3600).default(60),
  }).strict().prefault({}),
  sync: z.object({
    enabled: z.boolean().default(true),
    interval_minutes: z.number().int().min(15).max(7 * 24 * 60).default(360),
    scopes: z.array(z.enum(SYNC_SCOPES)).min(1).default([...SYNC_SCOPES]),
    max_pages_per_group: z.number().int().min(1).max(500).default(20),
  }).strict().prefault({}),
  http: z.object({
    enabled: z.boolean().default(false),
    port: z.number().int().min(1024).max(65535).default(DEFAULT_HTTP_PORT),
    token: z.string().min(MIN_TOKEN_LENGTH, `token phải dài ≥ ${MIN_TOKEN_LENGTH} ký tự`).optional(),
  }).strict().prefault({}),
  notify: z.object({
    webhook_url: WebhookUrlSchema,
    include_self: z.boolean().default(false),
    debounce_seconds: z.number().int().min(5).max(600).default(20),
    conversations: z.union([
      z.literal("all"),
      z.array(z.string().trim().regex(ZALO_THREAD_ID, "chỉ nhận zalo_thread_id (chữ số), không nhận tên hay conversation_id")).min(1),
    ]).default("all"),
    timeout_seconds: z.number().int().min(1).max(60).default(10),
    max_attempts: z.number().int().min(1).max(100).default(20),
    max_age_hours: z.number().int().min(1).max(168).default(24),
  }).strict().prefault({}),
}).strict();

export type ConfigFile = z.infer<typeof ConfigFileSchema>;
/** Which setting chose the data dir: --data-dir, $ZANO_RELAY_DATA_DIR, config.yaml data_dir, or the per-user default. */
export type AutoDownloadPolicy = ConfigFile["media"]["auto_download"];
export type ListenerMode = ConfigFile["listener"]["mode"];

/** Everything the app needs after applying CLI flag > env > config file > default. */
export interface ResolvedConfig {
  /** the instance this process runs as (ADR-0005), and what chose it: --instance, $ZANO_RELAY_INSTANCE or the default */
  instance: InstanceLayout & { source: InstanceSource };
  /** config.yaml that was read (or would have been, when `loaded` is false), and where the data dir came from */
  source: { path: string; loaded: boolean; dataDir: DataDirSource };
  paths: Paths & { mediaDir: string };
  media: { autoDownload: AutoDownloadPolicy; maxBytes: number; inlineImageMaxBytes: number; downloadTimeoutMs: number; allowedHosts: string[] };
  send: { enabled: boolean; dryRun: boolean; allowlist: string[]; perMinute: number; perHour: number; uploadDirs: string[] };
  pacing: { minDelayMs: number };
  /** stableMs: how long a connection must stay up before the reconnect count and backoff start over */
  listener: { mode: ListenerMode; catchUp: boolean; maxReconnects: number; stableMs: number };
  sync: { enabled: boolean; intervalMs: number; scopes: SyncScope[]; maxPagesPerGroup: number };
  http: { enabled: boolean; host: typeof HTTP_HOST; port: number; token: string | null };
  /**
   * The webhook (notification/webhook). The receivers are in `targetsFile` (webhook_targets.json next to config.yaml,
   * ADR-0007 §10); `webhookUrl` (`notify.webhook_url`, null = none) counts only while that file does not exist, and
   * is imported into it. It is a secret, registered with SecretRedactionService as soon as it is loaded. A batch is
   * notified `debounceMs` after its last new message, and never later than `maxWaitMs` (2×) after
   * its first one.
   */
  notify: {
    targetsFile: string; webhookUrl: string | null; includeSelf: boolean; debounceMs: number; maxWaitMs: number;
    conversations: "all" | string[]; timeoutMs: number; maxAttempts: number; maxAgeMs: number;
  };
}

/** Command-line values; undefined = not given. */
export interface ConfigFlags {
  /** --instance (ADR-0005); undefined = $ZANO_RELAY_INSTANCE, then the default instance */
  instance?: string | undefined;
  config?: string | undefined;
  dataDir?: string | undefined;
  http?: boolean | undefined;
  port?: number | undefined;
}

export interface ConfigEnvironment {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  home?: string;
}

/** config.yaml is invalid, unreadable or readable by other users. */
export class ConfigError extends Error {
  override name = "ConfigError";
}

const { expandHome } = DataPathConfig;

/**
 * --instance > $ZANO_RELAY_INSTANCE > the default instance, validated (an invalid or reserved name is a
 * ConfigError, exit 78), with the instance's paths and label.
 */
function resolveInstance(flags: ConfigFlags = {}, envIn: ConfigEnvironment = {}): InstanceLayout & { source: InstanceSource } {
  const env = envIn.env ?? process.env;
  const home = envIn.home ?? os.homedir();
  const chosen = InstanceConfig.chooseInstanceName(flags.instance, env);
  const problem = InstanceConfig.nameProblem(chosen.name);
  if (problem) throw new ConfigError(chosen.source === "env" ? `$ZANO_RELAY_INSTANCE: ${problem}` : problem);
  return { ...InstanceConfig.layoutFor(chosen.name, home), source: chosen.source };
}

/**
 * --config > $ZANO_RELAY_CONFIG > the instance's config.yaml (default instance:
 * ~/.config/zano-relay/config.yaml; named: ~/.config/zano-relay/instances/<name>/config.yaml).
 */
function configPath(flags: ConfigFlags = {}, envIn: ConfigEnvironment = {}): { path: string; explicit: boolean } {
  const env = envIn.env ?? process.env;
  const home = envIn.home ?? os.homedir();
  const cwd = envIn.cwd ?? process.cwd();
  const given = flags.config ?? ProductNameConfig.readEnv(env, "CONFIG");
  if (given) return { path: path.resolve(cwd, expandHome(given, home)), explicit: true };
  return { path: resolveInstance(flags, { env, home }).configFile, explicit: false };
}

/**
 * Reads config.yaml. The file may hold the HTTP bearer token, so it must not be readable by
 * group/others: a looser mode is refused (not just warned about), with the chmod to fix it.
 */
function readConfigFile(file: string): ConfigFile {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new ConfigError(`${file} không phải là file`);
  if ((st.mode & 0o077) !== 0) {
    throw new ConfigError(`File cấu hình ${file} có quyền ${(st.mode & 0o777).toString(8).padStart(4, "0")} (người khác đọc được, mà file có thể chứa token). `
      + `Chạy: chmod 600 "${file}"`);
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(fs.readFileSync(file, "utf8")) ?? {};
  } catch (err) {
    throw new ConfigError(`${file}: YAML không hợp lệ: ${(err as Error).message}`);
  }
  const result = ConfigFileSchema.safeParse(parsed);
  if (!result.success) {
    // "path — message", not "path: message": redaction masks the value after a `webhook_url:` label, which
    // would eat the first word of the message (zod messages never contain the value; QA N2)
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".") || "(gốc)"} — ${i.message}`).join("\n");
    throw new ConfigError(`${file} không hợp lệ:\n${issues}`);
  }
  return result.data;
}

/**
 * config.yaml as it is on disk now (same checks as at start: mode 0600, valid YAML, schema), or every default when it
 * does not exist. For the few values read on every use instead of once per process (`send.enabled`, ADR-0010).
 */
function readConfigFileNow(file: string): ConfigFile {
  return fs.existsSync(file) ? readConfigFile(file) : ConfigFileSchema.parse({});
}

/** Header of a config.yaml created by `setConfigValue` because the instance had none (every other key keeps its default). */
const CREATED_CONFIG_HEADER = `# Zano-relay — file cấu hình (YAML), quyền 0600. Tạo khi bật/tắt gửi tin; mọi giá trị khác dùng mặc định.
# File mẫu đầy đủ, có chú thích: ${NPX_COMMAND} init-config --force (ghi đè file này).
`;
/** How often an edit is redone when another writer changed the file between our read and our write. */
const MAX_EDIT_TRIES = 3;

const readTextOrNull = (file: string): string | null => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

/**
 * Set one key of config.yaml in place (ADR-0010): a YAML document edit, so comments, key order and every other value
 * stay as the owner wrote them. The file must pass the same checks as at start first (a broken or world-readable file
 * is never rewritten), and the result must still pass the schema, or nothing is written. Written atomically (temp file
 * then rename) with mode 0600, to the file a symlink points at. A missing file is created with only this key. When
 * another writer changed the file between the read and the write, the edit is redone on the new content.
 * Returns false when the file already said so (it is then not touched).
 */
function setConfigValue(file: string, keyPath: readonly [string, ...string[]], value: boolean | number | string): boolean {
  const isLink = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  // a symlink whose target is gone: writing would replace the link with a plain file, so leave it to the owner
  if (isLink && !fs.existsSync(file)) throw new ConfigError(`${file} là symlink trỏ tới file không tồn tại (${fs.readlinkSync(file)}); không ghi.`);
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  for (let attempt = 1; ; attempt++) {
    if (fs.existsSync(target)) readConfigFile(target);
    const before = readTextOrNull(target);
    const doc = YAML.parseDocument(before ?? CREATED_CONFIG_HEADER);
    if (doc.errors.length > 0) throw new ConfigError(`${target}: YAML không hợp lệ: ${doc.errors[0]?.message ?? ""}`);
    const parent = keyPath.slice(0, -1);
    // a parent section the file does not have yet (e.g. no `send:` at all) is created as a map
    if (parent.length > 0 && !YAML.isMap(doc.getIn(parent, true))) doc.setIn(parent, doc.createNode({}));
    doc.setIn(keyPath, value);
    // no line folding and no padding inside [a, b], so every line but the edited one comes out as it went in
    const text = doc.toString({ lineWidth: 0, flowCollectionPadding: false });
    const after = before?.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
    if (after === before) return false;
    const check = ConfigFileSchema.safeParse(YAML.parse(after) ?? {});
    if (!check.success) throw new ConfigError(`${target}: đổi ${keyPath.join(".")} làm file không hợp lệ (${check.error.issues[0]?.message ?? ""}); không ghi.`);
    if (readTextOrNull(target) !== before) {
      if (attempt < MAX_EDIT_TRIES) continue;
      throw new ConfigError(`${target} đang bị chương trình khác sửa liên tục; không ghi. Thử lại sau.`);
    }
    PrivateFileAdapter.writePrivateFile(target, after);
    return true;
  }
}

function intFromEnv(env: NodeJS.ProcessEnv, key: EnvKey): number | undefined {
  const v = ProductNameConfig.readEnv(env, key);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new ConfigError(`$${ProductNameConfig.envName(key)} phải là số nguyên (đang là "${v}")`);
  return n;
}

/** Resolve every setting with precedence CLI flag > env > config file > default. */
function loadAppConfig(flags: ConfigFlags = {}, envIn: ConfigEnvironment = {}): ResolvedConfig {
  const env = envIn.env ?? process.env;
  const home = envIn.home ?? os.homedir();
  const cwd = envIn.cwd ?? process.cwd();
  const instance = resolveInstance(flags, { env, home });
  const where = configPath(flags, { env, home, cwd });
  const exists = fs.existsSync(where.path);
  if (!exists && where.explicit) throw new ConfigError(`Không tìm thấy file cấu hình ${where.path} (tạo bằng: ${NPX_COMMAND} init-config --config "${where.path}")`);
  const file = exists ? readConfigFile(where.path) : ConfigFileSchema.parse({});
  // paths inside config.yaml may use ~ and are relative to the config file's folder
  const fromFile = (p: string | undefined): string | undefined => (p === undefined ? undefined : path.resolve(path.dirname(where.path), expandHome(p, home)));

  const { dataDir, source: dataDirSource } = DataPathConfig.chooseDataDir({
    flag: flags.dataDir, env, configDataDir: fromFile(file.data_dir), cwd, home, fallback: instance.dataDir,
  });
  const paths = DataPathConfig.pathsFor(dataDir);
  const mediaEnv = ProductNameConfig.readEnv(env, "MEDIA_DIR");
  const mediaDir = mediaEnv ? path.resolve(cwd, expandHome(mediaEnv, home)) : fromFile(file.media.dir) ?? path.join(paths.dataDir, "media");

  // MCP and the daemon never pace below 1.5 s, whatever $ZANO_RELAY_DELAY_MS says (the CLI
  // `sync --delay-ms` flag keeps its own documented floor)
  const delay = Math.max(MIN_DELAY_MS, intFromEnv(env, "DELAY_MS") ?? file.pacing.min_delay_ms);
  const port = flags.port ?? intFromEnv(env, "HTTP_PORT") ?? file.http.port;
  if (port < 1024 || port > 65535) throw new ConfigError(`Cổng HTTP phải trong khoảng 1024–65535 (đang là ${port})`);
  const token = ProductNameConfig.readEnv(env, "HTTP_TOKEN") || file.http.token || null;
  // deliberately no env var or flag: those end up in shell history and the launchd plist (ADR-0004)
  const webhookUrl = file.notify.webhook_url || null;
  if (webhookUrl) SecretRedactionService.registerSecretUrl(webhookUrl);

  return {
    instance,
    source: { path: where.path, loaded: exists, dataDir: dataDirSource },
    paths: { ...paths, mediaDir },
    media: {
      autoDownload: file.media.auto_download,
      maxBytes: file.media.max_bytes,
      inlineImageMaxBytes: file.media.inline_image_max_bytes,
      downloadTimeoutMs: file.media.download_timeout_ms,
      allowedHosts: file.media.allowed_hosts,
    },
    send: {
      enabled: file.send.enabled,
      dryRun: file.send.dry_run,
      allowlist: file.send.allowlist,
      perMinute: file.send.per_minute,
      perHour: file.send.per_hour,
      uploadDirs: file.send.upload_dirs.map((d) => fromFile(d) ?? d),
    },
    pacing: { minDelayMs: delay },
    listener: {
      mode: file.listener.mode, catchUp: file.listener.catch_up, maxReconnects: file.listener.max_reconnects,
      stableMs: file.listener.stable_seconds * 1000,
    },
    sync: {
      enabled: file.sync.enabled, intervalMs: file.sync.interval_minutes * 60_000,
      scopes: [...new Set(file.sync.scopes)], maxPagesPerGroup: file.sync.max_pages_per_group,
    },
    http: { enabled: flags.http ?? file.http.enabled, host: HTTP_HOST, port, token },
    notify: {
      targetsFile: path.join(path.dirname(where.path), "webhook_targets.json"),
      webhookUrl,
      includeSelf: file.notify.include_self,
      debounceMs: file.notify.debounce_seconds * 1000,
      maxWaitMs: file.notify.debounce_seconds * 2000,
      conversations: file.notify.conversations === "all" ? "all" : [...new Set(file.notify.conversations)],
      timeoutMs: file.notify.timeout_seconds * 1000,
      maxAttempts: file.notify.max_attempts,
      maxAgeMs: file.notify.max_age_hours * 3_600_000,
    },
  };
}

/** Instance-specific parts of the example config; omitted = the default instance. */
export type ExampleConfigInstance = Pick<InstanceLayout, "name" | "isDefault" | "launchdLabel" | "dataDir"> & { port: number };

/**
 * The commented example written by `init-config` and `instance create` (a fresh random token, HTTP still off). For
 * the default instance, passing its layout or nothing gives the same text.
 */
function exampleConfigYaml(dataDir: string, token: string = randomBytes(32).toString("base64url"), instance?: ExampleConfigInstance): string {
  const named = instance && !instance.isDefault ? instance : null;
  const header = named
    ? `# Zano-relay, instance "${named.name}" (một tài khoản Zalo riêng; DB, phiên, cổng, nhãn launchd ${named.launchdLabel} riêng; ADR-0005).
# Lệnh cho instance này: thêm --instance ${named.name} (hoặc ZANO_RELAY_INSTANCE=${named.name}).
`
    : "";
  const defaultDir = named ? named.dataDir : "~/.local/share/zano-relay";
  const portLine = named
    ? `  # Env: ZANO_RELAY_HTTP_PORT. Cờ: --port. Mỗi instance một cổng riêng: không trùng cổng instance khác
  # (instance mặc định dùng ${DEFAULT_HTTP_PORT}); hai instance cùng bật HTTP trên một cổng thì instance mở cổng sau bị từ chối.
  port: ${named.port}`
    : `  # Env: ZANO_RELAY_HTTP_PORT. Cờ: --port
  port: ${instance?.port ?? DEFAULT_HTTP_PORT}`;
  return `${header}# Zano-relay — file cấu hình (YAML). Quyền phải là 0600: app từ chối đọc nếu người khác đọc được.
# Thứ tự ưu tiên: tham số dòng lệnh > biến môi trường > file này > mặc định.
# Đường dẫn tương đối tính từ thư mục chứa file này; dùng được ~/.

# Thư mục dữ liệu (DB, session.json, QR, media). Đường dẫn tuyệt đối: mọi lệnh, daemon và mọi agent
# dùng chung một DB dù chạy từ thư mục nào. Mặc định nếu bỏ dòng này: ${defaultDir}.
# Env ZANO_RELAY_DATA_DIR và cờ --data-dir ghi đè giá trị này.
data_dir: ${JSON.stringify(dataDir)}

media:
  # Thư mục lưu tệp đã tải. Mặc định <data_dir>/media. Env: ZANO_RELAY_MEDIA_DIR
  # dir: ~/zano-relay-data/media
  # Tự tải tệp đính kèm khi daemon nhận tin mới: off | images | all
  auto_download: off
  # Giới hạn kích thước mỗi tệp tải về (byte); vượt quá thì huỷ giữa chừng
  max_bytes: 26214400
  # get_attachment trả ảnh trực tiếp (base64) cho agent nếu ảnh ≤ mức này; lớn hơn thì chỉ trả đường dẫn
  inline_image_max_bytes: 1048576
  download_timeout_ms: 30000
  # Chỉ tải qua https từ các tên miền này (và tên miền con), và chỉ tới địa chỉ IP công khai
  # (chặn loopback/mạng nội bộ, kiểm tra lại ở mỗi lần chuyển hướng). dlfl.vn: tệp (file-stal-*.dlfl.vn) đã kiểm
  # với lưu lượng Zalo thật ngày 2026-12-09; máy chủ ảnh và video CHƯA kiểm: tệp thật bị từ chối với
  # url_not_allowed thì thêm tên miền của nó vào danh sách này.
  allowed_hosts: [zdn.vn, zadn.vn, dlfl.vn]

send:
  # Công tắc "Cho phép gửi tin qua Zalo", TẮT mặc định. Bật/tắt ở mục Tổng quan của trang cấu hình
  # (${NPX_COMMAND} web) hoặc bằng lệnh ${NPX_COMMAND} config send on|off; có hiệu lực ngay với mọi
  # agent đang chạy. Khi false, các công cụ gửi (send_message, send_image, send_file, react_to_message,
  # undo_message, mark_conversation_read) từ chối mọi lần gọi. Không công cụ MCP nào bật được.
  enabled: false
  # Khi true: kiểm tra mọi thứ, ghi nhật ký send_attempts nhưng KHÔNG gửi thật.
  dry_run: true
  # Quyền gửi theo từng hội thoại (Cho phép, Chỉ nháp, Chặn, Ẩn khỏi agent) nằm trong cơ sở dữ liệu: đặt ở mục
  # Quyền gửi của trang cấu hình hoặc bằng ${NPX_COMMAND} policy. Mặc định: mọi hội thoại Chỉ nháp, nhóm chỉ khi
  # được tag. allowlist chỉ còn để nâng cấp: lần đầu chạy bản mới, mỗi mục thành Cho phép (nhóm: Khi cần trả lời),
  # rồi không đọc nữa. Mục là zalo_thread_id, hoặc tên khi đúng một hội thoại mang tên đó ("user:" / "group:").
  allowlist: []
  #  - "4001000000000000501"      # zalo_thread_id; với nhóm luôn dùng cách này
  #  - "user:Nguyễn Văn A"
  # Giới hạn số lần gửi (tính chung mọi tiến trình dùng cùng DB)
  per_minute: 5
  per_hour: 30
  # send_image / send_file chỉ đọc tệp nằm trong các thư mục này (đường dẫn tuyệt đối hoặc ~)
  upload_dirs: []
  #  - ~/Pictures/zalo-gui

cloud_review:
  # Duyệt nháp trong "Cloud của tôi" của Zalo, TẮT mặc định. Khi bật, tiến trình nghe tin nền gửi mỗi nháp
  # agent viết vào "Cloud của tôi" (quá 5 tin trong 10 phút hoặc 20 tin trong một giờ thì gom thành một tin);
  # chủ tài khoản trả lời vào tin đó: "ok" để gửi, "huỷ" để bỏ; câu khác không gửi gì, sửa nháp trên trang.
  # Bật/tắt ở mục Nháp của trang cấu hình (${NPX_COMMAND} web); lần đầu bật, gửi dòng nối trang hiện
  # (ví dụ "Zano K7M4") vào "Cloud của tôi", rồi xác nhận trên trang đúng hội thoại đó. Có hiệu lực ngay,
  # không cần khởi động lại.
  enabled: false

pacing:
  # Khoảng cách tối thiểu giữa hai lời gọi API Zalo (ms). Mặc định và tối thiểu 1500.
  # Env: ZANO_RELAY_DELAY_MS
  min_delay_ms: 1500

listener:
  # Chỉ daemon giữ listener (mỗi tài khoản Zalo chỉ có một). MCP stdio không bao giờ mở listener.
  # daemon | off  (off: daemon chỉ phục vụ HTTP MCP, không nghe tin mới)
  mode: daemon
  # Khi kết nối (lại), xin server các tin mới hơn tin cuối đã lưu
  catch_up: true
  # Kết nối lại với backoff mũ có jitter: 5s, 10s, 20s … tối đa 10 phút. Bộ đếm và backoff chỉ về 0 khi
  # kết nối giữ được stable_seconds (5..3600); kết nối bị Zalo đóng ngay vẫn tính là một lần lỗi.
  # Bỏ cuộc (mã 3) sau max_reconnects lần lỗi liên tiếp, trừ khi listener đang bị phiên Zalo Web khác
  # chiếm (code 3003, hoặc 3 lần trong 2 phút bị đóng 1006 ngay sau khi nối): khi đó báo sự cố listener_kicked
  # và thử tiếp, chừng nào kết nối còn mở được.
  max_reconnects: 20
  stable_seconds: 60

sync:
  # Daemon tự đồng bộ định kỳ qua API HTTP (không mở thêm listener), nối tiếp từ lần trước,
  # giãn cách theo pacing và không bao giờ chạy chồng hai lượt.
  enabled: true
  # Chu kỳ (phút), tối thiểu 15. Mặc định 360 = 6 giờ.
  interval_minutes: 360
  # contacts: bạn bè, tên, ảnh đại diện | groups: nhóm và thành viên vào/ra | group_history: lịch sử nhóm
  scopes: [contacts, groups, group_history]
  # Số trang (≤50 tin/trang) lịch sử mỗi nhóm trong một lượt
  max_pages_per_group: 20

http:
  # MCP qua HTTP (Streamable HTTP), chỉ nghe trên 127.0.0.1. Cờ: --http
  enabled: false
${portLine}
  # Bearer token (bắt buộc khi bật HTTP). Env ZANO_RELAY_HTTP_TOKEN ghi đè giá trị này.
  token: "${token}"

notify:
  # Nơi nhận báo tin được thêm, sửa, tắt trên trang cấu hình (mục Kết nối, phần Báo tin) hoặc bằng lệnh
  # ping-targets, và lưu ở webhook_targets.json cạnh file này. Khoá webhook_url dưới đây là cách cũ: chỉ được đọc
  # khi chưa có file đó, và tự chuyển sang đó ở lần nghe tin kế tiếp. URL là BÍ MẬT: không dán vào lệnh shell hay chat.
  webhook_url: ""
  # Báo cả tin do chính tài khoản này gửi (từ điện thoại, máy khác)
  include_self: false
  # Gom tin của một hội thoại: gửi khi hội thoại im lặng chừng này giây, chậm nhất gấp đôi kể từ tin đầu. 5–600.
  debounce_seconds: 20
  # all = mọi hội thoại 1-1 và nhóm; hoặc danh sách zalo_thread_id (chỉ số, như send.allowlist; không nhận tên)
  conversations: all
  #  - "4001000000000000501"
  # Mỗi lần gọi chờ tối đa (giây); thử lại với độ trễ tăng dần, tối đa max_attempts lần hoặc max_age_hours giờ
  timeout_seconds: 10
  max_attempts: 20
  max_age_hours: 24
`;
}

/**
 * Write the example config. Never overwrites an existing file unless `force`. Creates missing
 * parent directories with mode 0700 (only the ones it creates); the file is always 0600.
 */
function writeExampleConfig(file: string, dataDir: string, force = false, instance?: ExampleConfigInstance): { path: string; overwritten: boolean } {
  const existed = fs.existsSync(file);
  if (existed && !force) throw new ConfigError(`${file} đã tồn tại; không ghi đè (dùng --force nếu thật sự muốn thay).`);
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) PrivateFileAdapter.ensurePrivateDir(dir);
  PrivateFileAdapter.writePrivateFile(file, exampleConfigYaml(dataDir, undefined, instance));
  return { path: file, overwritten: existed };
}

/**
 * Every key config.yaml accepts, dotted (`send.per_minute`); the docs are tested against this list.
 * @internal used by tests only
 */
function configKeys(): string[] {
  const out: string[] = [];
  const walk = (schema: z.ZodType, prefix: string): void => {
    let s: z.ZodType = schema;
    // optional / default / prefault wrappers keep the real schema in def.innerType
    for (let inner = (s.def as { innerType?: z.ZodType }).innerType; inner; inner = (s.def as { innerType?: z.ZodType }).innerType) s = inner;
    if (!(s instanceof z.ZodObject)) return;
    const shape: Record<string, z.ZodType> = s.shape;
    for (const [k, v] of Object.entries(shape)) {
      out.push(prefix + k);
      walk(v, `${prefix}${k}.`);
    }
  };
  walk(ConfigFileSchema, "");
  return out;
}

/** config.yaml: location, schema, precedence (CLI flag > env > file > default) and `init-config`. */
export const AppConfig = { resolveInstance, configPath, loadAppConfig, readConfigFileNow, setConfigValue, exampleConfigYaml, writeExampleConfig, configKeys, webhookUrlProblem } as const;
