import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

/**
 * Create a directory (recursively). Only the directories created here are set to 0700;
 * a directory that already exists (the user's Desktop, /tmp, an existing data dir) is never
 * chmod-ed. Returns the directories that were created, outermost first.
 */
function ensurePrivateDir(dir: string): string[] {
  const target = path.resolve(dir);
  const first = fs.mkdirSync(target, { recursive: true, mode: DIR_MODE });
  if (first === undefined) return [];
  const created: string[] = [];
  for (let d = target; ; d = path.dirname(d)) {
    created.unshift(d);
    if (d === first || path.dirname(d) === d) break;
  }
  for (const d of created) fs.chmodSync(d, DIR_MODE);
  return created;
}

/** Group/other permission bits of an existing directory, or null when it is private (or missing). */
function looseDirMode(dir: string): string | null {
  try {
    const mode = fs.statSync(dir).mode & 0o777;
    return mode & 0o077 ? mode.toString(8).padStart(4, "0") : null;
  } catch {
    return null;
  }
}

/**
 * Write a file atomically with mode 0600: a temp file in the same directory, then rename. If any step fails the temp
 * file is removed and the target keeps its old content. The parent directory's mode is left alone.
 */
function writePrivateFile(file: string, data: string | Uint8Array): void {
  ensurePrivateDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: FILE_MODE });
    fs.chmodSync(tmp, FILE_MODE);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  fs.chmodSync(file, FILE_MODE);
}

/** Make sure an existing file is 0600 (no-op when missing). */
function tightenFile(file: string): void {
  if (fs.existsSync(file)) fs.chmodSync(file, FILE_MODE);
}

function fileMode(file: string): string {
  return (fs.statSync(file).mode & 0o777).toString(8).padStart(4, "0");
}

/**
 * Create `file` (mode 0600) with `data` only if it does not exist yet; false when it already does. Atomic between
 * processes: the content is written to a unique temp file first and hard-linked into place (link fails with EEXIST
 * rather than overwriting), so the file appears complete and two concurrent creators cannot both win. The parent
 * directory must exist.
 */
function createPrivateFileExclusive(file: string, data: string | Uint8Array): boolean {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data, { mode: FILE_MODE, flag: "wx" });
  try {
    fs.chmodSync(tmp, FILE_MODE);
    fs.linkSync(tmp, file);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Owner-only files and directories (0600 / 0700). */
export const PrivateFileAdapter = { ensurePrivateDir, looseDirMode, writePrivateFile, createPrivateFileExclusive, tightenFile, fileMode } as const;
