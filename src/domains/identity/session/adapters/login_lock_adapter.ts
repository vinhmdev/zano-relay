import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import { ProcessLivenessAdapter } from "../../../../core/process/process_liveness_adapter.ts";

const LOCK_FILE = "login.lock";

/** Who holds the lock (the content of `<data-dir>/login.lock`). */
interface LockOwner {
  pid: number;
}

function lockFile(dataDir: string): string {
  return path.join(dataDir, LOCK_FILE);
}

function readOwner(file: string): LockOwner | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<LockOwner>;
    return typeof parsed.pid === "number" ? { pid: parsed.pid } : null;
  } catch {
    return null;
  }
}

/**
 * Move a stale lock out of the way. Two processes may both see the same stale lock; removing it by name would let the
 * slower one delete the lock the faster one has just created. So the file is renamed to a unique name (atomic: only
 * one rename of a given file succeeds), then checked: when the moved file turns out to be a live holder's lock (it was
 * replaced between our read and our rename), it is linked back (exclusive) and the caller tries again.
 */
function clearStale(file: string, isAlive: (pid: number) => boolean): void {
  const moved = `${file}.stale.${process.pid}.${randomBytes(6).toString("hex")}`;
  try {
    fs.renameSync(file, moved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return; // someone else cleared it
    throw err;
  }
  const owner = readOwner(moved);
  try {
    if (owner && isAlive(owner.pid)) fs.linkSync(moved, file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  } finally {
    fs.rmSync(moved, { force: true });
  }
}

/**
 * One QR login at a time per instance (ADR-0007 §11): `<data-dir>/login.lock` holding the pid, created with the same
 * exclusive create as the instance marker. A lock whose process is gone (or that cannot be read) is cleared
 * (clearStale) and the create is tried again. Returns the pid of the live holder when the lock is taken, null when it
 * is now ours.
 */
function acquire(dataDir: string, pid: number = process.pid, isAlive: (pid: number) => boolean = ProcessLivenessAdapter.isPidAlive): number | null {
  PrivateFileAdapter.ensurePrivateDir(dataDir);
  const file = lockFile(dataDir);
  const data = JSON.stringify({ pid });
  for (let attempt = 0; attempt < 3; attempt++) {
    if (PrivateFileAdapter.createPrivateFileExclusive(file, data)) return null;
    const owner = readOwner(file);
    if (owner && owner.pid === pid) return null;
    if (owner && isAlive(owner.pid)) return owner.pid;
    clearStale(file, isAlive);
  }
  return readOwner(file)?.pid ?? -1;
}

/** Give the lock back, only if this process holds it. */
function release(dataDir: string, pid: number = process.pid): void {
  const file = lockFile(dataDir);
  if (readOwner(file)?.pid === pid) fs.rmSync(file, { force: true });
}

/** `<data-dir>/login.lock`: one QR login at a time per instance, across processes (CLI `login` and the config UI). */
export const LoginLockAdapter = { acquire, release, lockFile } as const;
