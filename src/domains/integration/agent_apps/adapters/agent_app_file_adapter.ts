import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FILE_MODE, PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import { MACHINE_NAME } from "../../../../shared/config/product_name_config.ts";
import { AgentAppError } from "../models/agent_app_model.ts";
import type { AgentAppBackup, ConnectionLogEntry } from "../models/agent_app_plan_model.ts";

/** Backups kept per file (ADR-0007 §9.3). */
const KEPT_BACKUPS = 5;
const BACKUP_ID = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/;

/** Another app's config file as it is now. */
export interface TargetFile {
  /** symlinks followed */
  path: string;
  /** null when the file does not exist */
  text: string | null;
  sha256: string | null;
  mode: number;
}

const sha256Of = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

const isInside = (file: string, root: string): boolean => file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Where a write to `file` would really land: symlinks followed, the missing tail of a new path kept. */
function realTarget(file: string): string {
  const missing: string[] = [];
  for (let at = file; ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync(at), ...missing);
    } catch (err) {
      const isMissing = (err as NodeJS.ErrnoException).code === "ENOENT" && fs.lstatSync(at, { throwIfNoEntry: false }) === undefined;
      if (!isMissing || path.dirname(at) === at) throw new AgentAppError("path_outside_home", `${file} là liên kết hỏng; Zano-relay không ghi qua liên kết này.`);
      missing.unshift(path.basename(at));
    }
  }
}

/** Resolve and read one of the fixed targets; refused when it leads out of `roots` (ADR-0007 §9.4). */
function readTarget(file: string, roots: readonly string[]): TargetFile {
  const target = realTarget(file);
  if (!roots.some((root) => fs.existsSync(root) && isInside(target, fs.realpathSync(root)))) {
    throw new AgentAppError("path_outside_home", `${file} dẫn ra ngoài thư mục người dùng (${target}); Zano-relay không ghi vào đó.`);
  }
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (stat === undefined) return { path: target, text: null, sha256: null, mode: FILE_MODE };
  if (!stat.isFile()) throw new AgentAppError("unparseable_file", `${file} không phải một tệp thường.`);
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(target);
  } catch (err) {
    throw new AgentAppError("unparseable_file", `Không đọc được ${file} (${(err as NodeJS.ErrnoException).code ?? "lỗi đọc"}).`);
  }
  const text = bytes.toString("utf8");
  // writing back text that lost bytes would damage the rest of the owner's file
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new AgentAppError("unparseable_file", `${file} không phải văn bản UTF-8; Zano-relay không sửa tệp này.`);
  return { path: target, text, sha256: sha256Of(bytes), mode: stat.mode & 0o777 };
}

const backupPath = (file: string, at: number): string => `${file}.${MACHINE_NAME}-${new Date(at).toISOString().replace(/[-:.]/g, "")}.bak`;

/** The backups Zano-relay made of `file`, newest first. Only names it writes itself count. */
function listBackups(file: string): AgentAppBackup[] {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.${MACHINE_NAME}-`;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith(".bak")) return [];
    const id = entry.name.slice(prefix.length, -".bak".length);
    const parts = BACKUP_ID.exec(id);
    if (!parts) return [];
    const [, y, mo, d, h, mi, s, ms] = parts.map(Number);
    return [{ id, path: path.join(dir, entry.name), createdAt: Date.UTC(y ?? 0, (mo ?? 1) - 1, d, h, mi, s, ms) }];
  }).sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Back up the old file (0600, the newest 5 kept), then replace it atomically: a temp file in the same folder with the
 * original mode, renamed over it. Content holding the token is written readable by its owner only.
 */
function replace(target: TargetFile, content: string, o: { backupPath: string | null; hasSecret: boolean }): void {
  if (o.backupPath !== null && target.text !== null && !PrivateFileAdapter.createPrivateFileExclusive(o.backupPath, target.text)) {
    throw new AgentAppError("refused", `Đã có tệp sao lưu ${o.backupPath}; thử lại sau một giây.`);
  }
  PrivateFileAdapter.ensurePrivateDir(path.dirname(target.path));
  const mode = o.hasSecret ? target.mode & ~0o077 : target.mode;
  const tmp = `${target.path}.${MACHINE_NAME}-${randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode: FILE_MODE, flag: "wx" });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target.path);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  for (const old of listBackups(target.path).slice(KEPT_BACKUPS)) fs.rmSync(old.path);
}

const logFile = (home: string): string => path.join(home, ".config", MACHINE_NAME, "agent_connections.log");

/** Open the log first, so a change that could not be recorded is never made; the returned function adds one line. */
function openLog(home: string): { append: (entry: ConnectionLogEntry) => void; close: () => void } {
  const file = logFile(home);
  PrivateFileAdapter.ensurePrivateDir(path.dirname(file));
  const fd = fs.openSync(file, "a", FILE_MODE);
  fs.fchmodSync(fd, FILE_MODE);
  return { append: (entry) => void fs.writeSync(fd, `${JSON.stringify(entry)}\n`), close: () => fs.closeSync(fd) };
}

/** The other apps' config files: read, backed up, replaced; and the log of every change (ADR-0007 §9.3). */
export const AgentAppFileAdapter = { readTarget, backupPath, listBackups, replace, openLog } as const;
