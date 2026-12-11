import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrivateFileAdapter } from "../../core/filesystem/private_file_adapter.ts";
import { AppConfig, ConfigError, type ResolvedConfig } from "./app_config.ts";
import { DataPathConfig, DB_FILE_NAME } from "./data_path_config.ts";
import { DEFAULT_INSTANCE, InstanceConfig, type InstanceLayout } from "./instance_config.ts";
import { NPX_COMMAND } from "./product_name_config.ts";

/** `<data-dir>/instance.json`: which instance owns the data dir (ADR-0005). */
const MARKER_FILE = "instance.json";

/** Another known instance, resolved from its own config file only (no flags, no env: as launchd runs it). */
export interface KnownInstance {
  name: string;
  layout: InstanceLayout;
  /** null when its config.yaml could not be read (`problem` says why) */
  config: ResolvedConfig | null;
  problem: string | null;
}

/** Which of an instance's folders a clash is about. */
export type InstancePlace = "data" | "media";

export interface InstanceClash {
  other: string;
  kind: "data_dir" | "media_dir" | "port";
  /** the other instance's folder (or the port) */
  value: string;
  /** this instance's folder involved, and which one (folder clashes only) */
  mine?: { place: InstancePlace; path: string };
  /** which of the other instance's folders `value` is (folder clashes only) */
  theirs?: InstancePlace;
  /**
   * true: this instance is the one in the wrong place and must not start. false: the other instance is (this one owns
   * the folder or the port), or nobody can tell from config (two named instances on one port: the bind check
   * decides), so this one only warns.
   */
  refuse: boolean;
  /** port clashes: who keeps the port, this instance (the default), the other (the default), or whoever binds first */
  portKeeper?: "mine" | "theirs" | "bind";
  /** the config file to edit to resolve it: this instance's when `refuse`, else the other's */
  fixIn: string;
}

function markerFile(dataDir: string): string {
  return path.join(dataDir, MARKER_FILE);
}

/** The instance named in the data dir's marker; null when there is no marker. A broken marker is a ConfigError. */
function readMarker(dataDir: string): string | null {
  const file = markerFile(dataDir);
  if (!fs.existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new ConfigError(`${file} không đọc được (${(err as Error).message}); file này ghi instance sở hữu thư mục dữ liệu. Sửa lại hoặc xoá nếu chắc chắn.`);
  }
  const name = (parsed as { instance?: unknown } | null)?.instance;
  if (typeof name !== "string" || !name) throw new ConfigError(`${file} thiếu trường "instance"; sửa lại hoặc xoá nếu chắc chắn.`);
  return name;
}

/** A data dir that already holds a database or a session. */
function holdsData(dataDir: string): boolean {
  return [DB_FILE_NAME, "session.json"].some((f) => fs.existsSync(path.join(dataDir, f)));
}

/**
 * Make sure this instance may use `dataDir`, before anything opens it (ADR-0005, "one data dir, one instance"):
 * - a marker naming another instance → ConfigError;
 * - no marker: the default instance uses it as before and writes nothing (its data dir predates instances); a named
 *   instance refuses a data dir that already holds a database or a session (it belongs to the default instance or to
 *   a setup made by hand), and otherwise creates the dir (0700) and writes its marker (0600).
 */
function claimDataDir(instance: Pick<InstanceLayout, "name" | "isDefault">, dataDir: string): void {
  const owner = readMarker(dataDir);
  if (owner !== null) {
    assertOwner(owner, instance.name, dataDir);
    return;
  }
  if (instance.isDefault) return;
  if (holdsData(dataDir)) {
    throw new ConfigError(`Thư mục dữ liệu ${dataDir} đã có DB hoặc session.json nhưng không có ${MARKER_FILE}: đó là dữ liệu của instance mặc định `
      + `hoặc một thư mục dựng tay, instance "${instance.name}" không nhận. Chọn data_dir khác cho instance này.`);
  }
  PrivateFileAdapter.ensurePrivateDir(dataDir);
  // exclusive create: if another process claimed the dir since readMarker, its marker stands and is checked again
  const marker = `${JSON.stringify({ instance: instance.name, created_at: new Date().toISOString() }, null, 2)}\n`;
  if (!PrivateFileAdapter.createPrivateFileExclusive(markerFile(dataDir), marker)) {
    const winner = readMarker(dataDir);
    if (winner === null) throw new ConfigError(`${markerFile(dataDir)} vừa được tạo rồi lại mất; chạy lại lệnh.`);
    assertOwner(winner, instance.name, dataDir);
  }
}

/** The marker names `owner`; anything but `name` is refused. */
function assertOwner(owner: string, name: string, dataDir: string): void {
  if (owner === name) return;
  throw new ConfigError(`Thư mục dữ liệu ${dataDir} thuộc instance "${owner}" (${markerFile(dataDir)}), không phải "${name}". `
    + `Hai instance không được dùng chung một thư mục dữ liệu: sửa data_dir / --data-dir / $ZANO_RELAY_DATA_DIR của instance "${name}".`);
}

/**
 * A named instance exists once `instance create` wrote its config file. Without one (a typo such as
 * `make stats NAME=cong-vec`, or an env left over) a command would run on defaults and the data-dir claim would create
 * a new instance on the default port, and `instance status` would describe an instance that is not there; refuse
 * instead (ConfigError, exit 78), before anything is created. The default instance always exists.
 */
function assertCreated(instance: Pick<InstanceLayout, "name" | "isDefault" | "configFile">): void {
  if (instance.isDefault || fs.existsSync(instance.configFile)) return;
  throw new ConfigError(`Instance "${instance.name}" chưa có (không có ${instance.configFile}); không tạo gì cả. `
    + `Tạo bằng: make instance-create NAME=${instance.name} (hoặc ${NPX_COMMAND} instance create ${instance.name}); xem các instance đang có: make instances.`);
}

/** Folder names under `root` that are valid instance names (sorted). */
function namesIn(root: string): string[] {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && InstanceConfig.nameProblem(e.name) === null && e.name !== DEFAULT_INSTANCE)
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** `default` first, then every named instance that has a config folder or a data dir under the standard roots. */
function knownInstanceNames(home: string = os.homedir()): string[] {
  const { configRoot, dataRoot } = InstanceConfig.instanceRoots(home);
  return [DEFAULT_INSTANCE, ...[...new Set([...namesIn(configRoot), ...namesIn(dataRoot)])].sort()];
}

/** Resolve one instance from its own config file, ignoring this process's flags and env. */
function loadInstance(name: string, home: string = os.homedir()): KnownInstance {
  const layout = InstanceConfig.layoutFor(name, home);
  try {
    return { name, layout, config: AppConfig.loadAppConfig({ instance: name }, { env: {}, home, cwd: home }), problem: null };
  } catch (err) {
    return { name, layout, config: null, problem: (err as Error).message };
  }
}

/** `child` is `parent` or lies inside it. */
function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** The marker's instance, or null when there is none or it cannot be read (the claim step reports a broken one). */
function markerOwner(dataDir: string): string | null {
  try {
    return readMarker(dataDir);
  } catch {
    return null;
  }
}

/**
 * How much right an instance has to one of its folders when it overlaps another instance's (ADR-0005 §3): the default
 * instance's folders come first (they predate instances and hold the owner's live account), then a named instance's
 * data dir where `instance create` put it (and a media dir inside that data dir), then anything a config points
 * elsewhere (custom `data_dir`, `media.dir`, $ZANO_RELAY_MEDIA_DIR).
 */
function placeRank(c: ResolvedConfig, place: InstancePlace): number {
  if (c.instance.isDefault) return 2;
  const dataDir = path.resolve(c.paths.dataDir);
  const dataRank = dataDir === path.resolve(c.instance.dataDir) ? 1 : 0;
  return place === "data" || isInside(path.resolve(c.paths.mediaDir), dataDir) ? dataRank : 0;
}

/** `a` and `b` are the same folder or one lies inside the other. */
function overlaps(a: string, b: string): boolean {
  return isInside(a, b) || isInside(b, a);
}

/**
 * The standard layout nests on purpose (ADR-0006): the default instance's standard data dir
 * (~/.local/share/zano-relay) holds the named instances' tree (`instances/`). A folder inside that tree is not a clash
 * with the default instance's data dir, as long as the default keeps its standard data dir.
 */
function nestsByLayout(outer: ResolvedConfig, inner: string, home: string): boolean {
  const standard = DataPathConfig.defaultDataDir(home);
  return outer.instance.isDefault && path.resolve(outer.paths.dataDir) === standard && isInside(inner, InstanceConfig.instanceRoots(home).dataRoot);
}

/**
 * The config-level check across known instances (ADR-0005 §3, ADR-0006). Instances whose config cannot be read are
 * skipped.
 * - same data dir: the instance its marker names owns it (no marker: the default instance, whose data dir predates
 *   markers); every other instance on it is refused.
 * - otherwise overlapping folders (a data dir inside or around another instance's data or media dir: `data_dir`; two
 *   media dirs: `media_dir`), except the standard nesting of `instances/` in the default's data dir: the instance with
 *   the lower `placeRank` is refused, the other warns. Two exceptions decided by the data-dir marker:
 *   - the default instance's data dir inside a named instance's data dir that the named instance's marker owns: the
 *     default is in the wrong place (it is never refused, it warns about its own config) and the named one warns;
 *   - two data dirs of equal rank (both set by hand), one inside the other: the instance whose marker is in the outer
 *     folder keeps running with a warning, the nested one is refused; without that marker both are refused.
 * - same HTTP port, only when this process serves HTTP and the other instance has HTTP enabled: a named instance on
 *   the default instance's port is refused (the default keeps its port); between two named instances config cannot
 *   tell which one is right, so both warn, whoever binds first runs and the bind check refuses the other.
 */
function findClashes(current: ResolvedConfig, opts: { servesHttp: boolean; home?: string }): InstanceClash[] {
  const home = opts.home ?? os.homedir();
  const me = current.instance.name;
  const mine = { data: path.resolve(current.paths.dataDir), media: path.resolve(current.paths.mediaDir) };
  const out: InstanceClash[] = [];
  for (const name of knownInstanceNames(home)) {
    if (name === me) continue;
    const other = loadInstance(name, home).config;
    if (!other) continue;
    const theirs = { data: path.resolve(other.paths.dataDir), media: path.resolve(other.paths.mediaDir) };
    const folder = (kind: InstanceClash["kind"], minePlace: InstancePlace, theirPlace: InstancePlace, refuse: boolean): InstanceClash => ({
      other: name, kind, value: theirs[theirPlace], mine: { place: minePlace, path: mine[minePlace] }, theirs: theirPlace,
      refuse, fixIn: refuse ? current.source.path : other.source.path,
    });
    if (theirs.data === mine.data) {
      // with one data dir the media dirs usually overlap too; this clash already says it
      const owner = markerOwner(mine.data) ?? (current.instance.isDefault ? me : other.instance.isDefault ? name : null);
      out.push(folder("data_dir", "data", "data", owner !== me));
    } else {
      // first match wins. A data dir inside (or around) another instance's data dir, or inside a media dir, is about
      // where the database and session live: `data_dir`. Media dirs that overlap, or a media dir put inside another
      // instance's data dir, are about downloads: `media_dir`. The standard `instances/` nesting is not a match.
      const mineInTheirs = isInside(mine.data, theirs.data) && !nestsByLayout(other, mine.data, home);
      const theirsInMine = isInside(theirs.data, mine.data) && !nestsByLayout(current, theirs.data, home);
      const checks: [InstanceClash["kind"], InstancePlace, InstancePlace, boolean][] = [
        ["data_dir", "data", "data", mineInTheirs || theirsInMine],
        ["data_dir", "data", "media", isInside(mine.data, theirs.media)],
        ["data_dir", "media", "data", isInside(theirs.data, mine.media)],
        ["media_dir", "media", "media", overlaps(mine.media, theirs.media)],
        ["media_dir", "data", "media", isInside(theirs.media, mine.data) && !nestsByLayout(current, theirs.media, home)],
        ["media_dir", "media", "data", isInside(mine.media, theirs.data) && !nestsByLayout(other, mine.media, home)],
      ];
      const hit = checks.find((c) => c[3]);
      if (hit) {
        const [kind, m, t] = hit;
        const mineRank = placeRank(current, m);
        const theirRank = placeRank(other, t);
        let refuse = mineRank <= theirRank;
        if (kind === "data_dir" && m === "data" && t === "data") {
          if (current.instance.isDefault && mineInTheirs && markerOwner(theirs.data) === name) refuse = true; // E2: the default is the one misplaced
          else if (other.instance.isDefault && theirsInMine && markerOwner(mine.data) === me) refuse = false; // E2, seen from the named owner
          else if (mineRank === theirRank && theirsInMine && markerOwner(mine.data) === me) refuse = false; // E1: this one is the marked outer folder
        }
        out.push(folder(kind, m, t, refuse));
      }
    }
    if (opts.servesHttp && other.http.enabled && other.http.port === current.http.port) {
      const refuse = other.instance.isDefault;
      const portKeeper = refuse ? "theirs" : current.instance.isDefault ? "mine" : "bind";
      out.push({ other: name, kind: "port", value: String(current.http.port), refuse, portKeeper, fixIn: refuse ? current.source.path : other.source.path });
    }
  }
  return out;
}

const PLACE_NAME: Record<InstancePlace, string> = { data: "thư mục dữ liệu", media: "thư mục media" };
const PLACE_SETTING: Record<InstancePlace, string> = {
  data: "data_dir / --data-dir / $ZANO_RELAY_DATA_DIR", media: "media.dir / $ZANO_RELAY_MEDIA_DIR",
};

/** One line per clash, in Vietnamese, naming the config file to edit. */
function describeClash(c: InstanceClash): string {
  // what happens to the other instance when this one is not the one refused: the default instance is never refused
  const theyAre = c.other === DEFAULT_INSTANCE ? "và chỉ bị cảnh báo (instance mặc định không bao giờ bị từ chối)" : "và sẽ bị từ chối";
  if (c.kind === "port") {
    if (c.refuse) return `instance mặc định cũng bật HTTP trên cổng ${c.value} và được giữ cổng đó; đổi http.port của instance này (${c.fixIn})`;
    return c.portKeeper === "mine"
      ? `instance "${c.other}" cũng bật HTTP trên cổng ${c.value} và sẽ bị từ chối (instance mặc định giữ cổng này); đổi http.port trong ${c.fixIn}`
      : `instance "${c.other}" cũng bật HTTP trên cổng ${c.value}; instance nào mở cổng trước sẽ chạy, instance kia bị từ chối lúc mở cổng. Đổi http.port trong ${c.fixIn}`;
  }
  const mine = c.mine ?? { place: "data" as const, path: c.value };
  const theirs = c.theirs ?? "data";
  if (mine.path === c.value && mine.place === "data" && theirs === "data") {
    return c.refuse
      ? `instance "${c.other}" cũng dùng thư mục dữ liệu ${c.value} (của instance đó); sửa ${PLACE_SETTING.data} của instance này (${c.fixIn})`
      : `instance "${c.other}" cũng trỏ vào thư mục dữ liệu ${c.value} của instance này ${theyAre}; sửa data_dir trong ${c.fixIn}`;
  }
  if (mine.place === "media" && theirs === "media") {
    return c.refuse
      ? `instance "${c.other}" cũng dùng thư mục media ${c.value}; sửa ${PLACE_SETTING.media} của instance này (${c.fixIn})`
      : `instance "${c.other}" để media.dir trùng thư mục media của instance này (${c.value}) ${theyAre}; sửa media.dir trong ${c.fixIn}`;
  }
  return c.refuse
    ? `${PLACE_NAME[mine.place]} ${mine.path} của instance này nằm trong hoặc chứa ${PLACE_NAME[theirs]} ${c.value} của instance "${c.other}"; sửa ${PLACE_SETTING[mine.place]} của instance này (${c.fixIn})`
    : `instance "${c.other}" để ${PLACE_NAME[theirs]} ${c.value} nằm trong hoặc chứa ${PLACE_NAME[mine.place]} ${mine.path} của instance này ${theyAre}; sửa ${theirs === "data" ? "data_dir" : "media.dir"} trong ${c.fixIn}`;
}

/**
 * Refuse to start a named instance that is in another instance's place (ConfigError, exit 78); every other clash is a
 * warning, so a mistake in one instance's config never stops the instance it points at. The default instance is never
 * refused here (it predates instances and runs the owner's 24/7 daemon): its data dir stays protected by the marker
 * check and its port by the bind check.
 */
function assertNoClash(current: ResolvedConfig, opts: { servesHttp: boolean; home?: string; warn: (msg: string) => void }): void {
  const clashes = findClashes(current, opts);
  const refused = current.instance.isDefault ? [] : clashes.filter((c) => c.refuse);
  if (refused.length > 0) {
    throw new ConfigError(`Instance "${current.instance.name}" trùng với instance khác:\n${refused.map((c) => `  - ${describeClash(c)}`).join("\n")}`);
  }
  const who = current.instance.isDefault ? "Instance mặc định" : `Instance "${current.instance.name}"`;
  for (const c of clashes) opts.warn(`${who}: ${describeClash(c)}.`);
}

/** HTTP ports configured by known instances other than `except` (for picking a free one in `instance create`). */
function configuredPorts(except: string, home?: string): Map<number, string> {
  const ports = new Map<number, string>();
  for (const name of knownInstanceNames(home)) {
    if (name === except) continue;
    const c = loadInstance(name, home).config;
    if (c) ports.set(c.http.port, name);
  }
  return ports;
}

/** Instances on this machine: the data-dir marker, the list of known instances and the checks between them. */
export const InstanceRegistryAdapter = {
  markerFile, readMarker, claimDataDir, assertCreated, knownInstanceNames, loadInstance, findClashes, assertNoClash, configuredPorts,
} as const;
