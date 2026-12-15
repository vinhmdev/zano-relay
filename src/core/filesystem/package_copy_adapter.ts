import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ProcessLivenessAdapter } from "../process/process_liveness_adapter.ts";
import { PrivateFileAdapter } from "./private_file_adapter.ts";

/**
 * A self-contained copy of a Node package: its published files (package.json `files`) and the node_modules folders of
 * its runtime dependency closure (`dependencies`, `optionalDependencies` and `peerDependencies` that are present),
 * at the same relative paths, so Node resolves them exactly as it did in the source. Domain-agnostic: it knows npm's
 * layout, nothing about what the package does.
 */
export interface PackageCopy {
  /** `<version>-<12 hex>`: changes whenever a published file or a dependency's version changes */
  id: string;
  /** the copy's root folder (`<targetRoot>/<id>`) */
  dir: string;
  /** the package's own folder inside the copy (= dir for a checkout, `dir/node_modules/<name>` for an npm install) */
  packageDir: string;
  /** false when a complete copy with this id was already there */
  isNew: boolean;
}

/** Written last into a finished copy: a folder without it is an interrupted copy and is never used. */
const COMPLETE_MARKER = ".complete";

/** `<targetRoot>/.lock`: one process at a time makes a copy and points a job at it, or prunes (review finding 2). */
const LOCK_FILE = ".lock";
/**
 * A lock held this long is taken over even if its process lives (a hung holder), and an interrupted copy
 * (`.<id>.tmp-<pid>`) younger than this is never pruned: another process may still be writing it. A copy takes seconds.
 */
const STALE_MS = 5 * 60_000;
const TMP_COPY = /^\..+\.tmp-\d+$/;

interface PackageJson {
  name?: string;
  version?: string;
  files?: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const readJson = (file: string): PackageJson => JSON.parse(fs.readFileSync(file, "utf8")) as PackageJson;

/**
 * The folder the package's node_modules tree hangs from: the checkout itself, or the folder that holds the
 * `node_modules` the package was installed into (npx: `~/.npm/_npx/<hash>`).
 */
function baseOf(packageDir: string): string {
  const parent = path.dirname(packageDir);
  if (path.basename(parent) === "node_modules") return path.dirname(parent);
  if (path.basename(parent).startsWith("@") && path.basename(path.dirname(parent)) === "node_modules") return path.dirname(path.dirname(parent));
  return packageDir;
}

/** Node's lookup of `name` from `fromDir`, walking up to `base` only; null when it is not installed there. */
function resolveFrom(fromDir: string, name: string, base: string): string | null {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    if (dir === base || path.dirname(dir) === dir || !dir.startsWith(base)) return null;
  }
}

/** Every dependency folder the package needs at run time (absolute, under base). A missing required dependency throws. */
function dependencyClosure(packageDir: string, base: string): string[] {
  const seen = new Set<string>();
  const queue = [packageDir];
  while (queue.length > 0) {
    const dir = queue.shift() ?? "";
    const pkg = readJson(path.join(dir, "package.json"));
    const required = Object.keys(pkg.dependencies ?? {});
    const optional = [...Object.keys(pkg.optionalDependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})];
    for (const [name, isRequired] of [...required.map((n) => [n, true] as const), ...optional.map((n) => [n, false] as const)]) {
      const found = resolveFrom(dir, name, base);
      if (!found) {
        if (isRequired) throw new Error(`Thiếu thư viện ${name} (cần cho ${pkg.name ?? dir}) trong ${base}/node_modules: chạy npm install rồi thử lại.`);
        continue;
      }
      if (seen.has(found)) continue;
      seen.add(found);
      queue.push(found);
    }
  }
  return [...seen].sort();
}

/** The package's own published entries (package.json `files` plus package.json), relative to packageDir. */
function publishedEntries(packageDir: string): string[] {
  const pkg = readJson(path.join(packageDir, "package.json"));
  const entries = (pkg.files ?? []).filter((f) => fs.existsSync(path.join(packageDir, f)));
  return ["package.json", ...entries.filter((f) => f !== "package.json")];
}

/** Every file under `p` (or p itself), sorted, relative to `root`. */
function filesUnder(root: string, p: string): string[] {
  const full = path.join(root, p);
  const st = fs.statSync(full);
  if (!st.isDirectory()) return [p];
  return fs.readdirSync(full).sort().flatMap((child) => filesUnder(root, path.join(p, child)));
}

/** `<version>-<12 hex>` over the package's published files and each dependency's name@version. */
function fingerprint(packageDir: string, dependencies: readonly string[]): string {
  const hash = createHash("sha256");
  for (const rel of publishedEntries(packageDir).flatMap((e) => filesUnder(packageDir, e))) {
    hash.update(`${rel}\0`);
    hash.update(fs.readFileSync(path.join(packageDir, rel)));
  }
  for (const dep of dependencies) {
    const pkg = readJson(path.join(dep, "package.json"));
    hash.update(`dep:${pkg.name ?? ""}@${pkg.version ?? ""}\0`);
  }
  const version = readJson(path.join(packageDir, "package.json")).version ?? "0.0.0";
  return `${version.replace(/[^0-9A-Za-z.-]/g, "_")}-${hash.digest("hex").slice(0, 12)}`;
}

/** The id a copy of this package would get (`PackageCopy.id`), without copying anything: equal ids run the same code. */
function identify(packageDir: string): string {
  const source = fs.realpathSync(packageDir);
  return fingerprint(source, dependencyClosure(source, baseOf(source)));
}

/**
 * The same over the package's own published files only. For a folder whose dependencies come from a lock file: npm
 * ignores a dependency's lock file, so an npx install of the same build has other transitive versions.
 */
function identifyOwnFiles(packageDir: string): string {
  return fingerprint(fs.realpathSync(packageDir), []);
}

/** Copy one folder, following symlinks, leaving out its own node_modules (closure members are copied on their own). */
function copyTree(from: string, to: string): void {
  fs.cpSync(from, to, {
    recursive: true, dereference: true, errorOnExist: false, force: true,
    filter: (src) => src === from || !path.relative(from, src).split(path.sep).includes("node_modules"),
  });
}

/**
 * Make sure `<targetRoot>/<id>` holds a complete copy of the package at `packageDir` (the folder with its
 * package.json) and return it. A complete copy is reused as is. A new one is written to a temporary folder next to it
 * and renamed into place, so a copy is either complete or absent. Throws when a required dependency is missing.
 */
function ensureCopy(packageDir: string, targetRoot: string): PackageCopy {
  const source = fs.realpathSync(packageDir);
  const base = baseOf(source);
  const deps = dependencyClosure(source, base);
  for (const dep of deps) if (!dep.startsWith(`${base}${path.sep}`)) throw new Error(`Thư viện ${dep} nằm ngoài ${base}: không chép được.`);
  const id = fingerprint(source, deps);
  const dir = path.join(targetRoot, id);
  const packageDirInCopy = path.join(dir, path.relative(base, source));
  if (fs.existsSync(path.join(dir, COMPLETE_MARKER))) return { id, dir, packageDir: packageDirInCopy, isNew: false };

  fs.mkdirSync(targetRoot, { recursive: true, mode: 0o700 });
  const tmp = path.join(targetRoot, `.${id}.tmp-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    const tmpPackage = path.join(tmp, path.relative(base, source));
    for (const entry of publishedEntries(source)) copyTree(path.join(source, entry), path.join(tmpPackage, entry));
    for (const dep of deps) copyTree(dep, path.join(tmp, path.relative(base, dep)));
    fs.writeFileSync(path.join(tmp, COMPLETE_MARKER), `${id}\n`, { mode: 0o600 });
    // another process may have finished the same copy meanwhile: keep that one
    if (fs.existsSync(path.join(dir, COMPLETE_MARKER))) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { id, dir, packageDir: packageDirInCopy, isNew: false };
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  return { id, dir, packageDir: packageDirInCopy, isNew: true };
}

/**
 * Remove every copy under `targetRoot` whose id is not in `keepIds`, and any interrupted copy (a `.<id>.tmp-<pid>`
 * folder) older than the stale age. Returns the removed folder names. Only folders directly under targetRoot are
 * touched. Callers hold withRuntimeLock, so a copy another process has just made is in its plist before this runs.
 */
function pruneCopies(targetRoot: string, keepIds: ReadonlySet<string>, now: number = Date.now()): string[] {
  if (!fs.existsSync(targetRoot)) return [];
  const removed: string[] = [];
  for (const name of fs.readdirSync(targetRoot)) {
    if (keepIds.has(name)) continue;
    const full = path.join(targetRoot, name);
    const stat = fs.statSync(full);
    if (!stat.isDirectory()) continue;
    if (TMP_COPY.test(name) && now - stat.mtimeMs < STALE_MS) continue;
    fs.rmSync(full, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

/** Who holds `<targetRoot>/.lock`, and since when. */
interface LockOwner {
  pid: number;
  at: number;
}

function readOwner(file: string): LockOwner | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<LockOwner>;
    return typeof parsed.pid === "number" && typeof parsed.at === "number" ? { pid: parsed.pid, at: parsed.at } : null;
  } catch {
    return null;
  }
}

/** Move a stale lock aside atomically (a rename succeeds once), so two processes never both clear it and both create one. */
function clearStale(file: string, seen: LockOwner | null): void {
  const moved = `${file}.stale.${process.pid}.${randomBytes(6).toString("hex")}`;
  try {
    fs.renameSync(file, moved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  const owner = readOwner(moved);
  try {
    // replaced between our read and our rename: a new holder's lock, put it back
    if (owner && (owner.pid !== seen?.pid || owner.at !== seen.at)) fs.linkSync(moved, file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  } finally {
    fs.rmSync(moved, { force: true });
  }
}

export interface RuntimeLockOptions {
  isAlive?: (pid: number) => boolean;
  now?: () => number;
  /** how long to wait for a live holder before giving up (default 2 min) */
  timeoutMs?: number;
  pollMs?: number;
}

/** In this process: one holder at a time per root (the file lock is per process). */
const heldRoots = new Map<string, Promise<unknown>>();

/**
 * Run `work` while holding `<targetRoot>/.lock`, across processes (two `web`, a CLI `logout` and a `web`): making a
 * copy and writing the plist that runs it, or pruning, never interleave (review finding 2). A lock whose process is
 * gone, that cannot be read, or that is older than the stale age is taken over; a live fresh one is waited for.
 */
function withRuntimeLock<T>(targetRoot: string, work: () => T | Promise<T>, o: RuntimeLockOptions = {}): Promise<T> {
  const before = heldRoots.get(targetRoot) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(() => holdFileLock(targetRoot, work, o));
  heldRoots.set(targetRoot, next);
  void next.catch(() => undefined).finally(() => {
    if (heldRoots.get(targetRoot) === next) heldRoots.delete(targetRoot);
  });
  return next;
}

async function holdFileLock<T>(targetRoot: string, work: () => T | Promise<T>, o: RuntimeLockOptions): Promise<T> {
  const isAlive = o.isAlive ?? ProcessLivenessAdapter.isPidAlive;
  const now = o.now ?? Date.now;
  const timeoutMs = o.timeoutMs ?? 2 * 60_000;
  const pollMs = o.pollMs ?? 200;
  fs.mkdirSync(targetRoot, { recursive: true, mode: 0o700 });
  const file = path.join(targetRoot, LOCK_FILE);
  const mine: LockOwner = { pid: process.pid, at: now() };
  for (const started = now(); ;) {
    mine.at = now();
    if (PrivateFileAdapter.createPrivateFileExclusive(file, JSON.stringify(mine))) break;
    const owner = readOwner(file);
    if (owner === null || !isAlive(owner.pid) || now() - owner.at >= STALE_MS) {
      clearStale(file, owner);
      continue;
    }
    if (now() - started >= timeoutMs) {
      throw new Error(`Tiến trình pid ${owner.pid} đang giữ bản chép chạy nền ở ${targetRoot}; thử lại sau ít phút.`);
    }
    await delay(pollMs);
  }
  try {
    return await work();
  } finally {
    const owner = readOwner(file);
    if (owner?.pid === mine.pid && owner.at === mine.at) fs.rmSync(file, { force: true });
  }
}

/** Self-contained package copies: ensure one, prune the rest, under one lock across processes. */
export const PackageCopyAdapter = { ensureCopy, identify, identifyOwnFiles, pruneCopies, withRuntimeLock } as const;
