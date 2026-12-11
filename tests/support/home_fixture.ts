import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Point HOME at a fresh temp dir and drop every ZANO_RELAY_* variable, so config lookup (~/.config/zano-relay/config.yaml) and env precedence never see the developer's real setup.
 * node:test runs each test file in its own process, so this affects only the calling file.
 * The dir (configs, fake session.json files of the instance tests) is removed when that process
 * exits, whether or not the file calls `cleanup` itself (QA: leftover zr-home-* dirs under $TMPDIR).
 */
export function isolatedHome(): { home: string; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "zr-home-"));
  process.env.HOME = home;
  for (const k of Object.keys(process.env)) if (k.startsWith("ZANO_RELAY_")) delete process.env[k];
  const cleanup = () => fs.rmSync(home, { recursive: true, force: true });
  process.once("exit", cleanup);
  return { home, cleanup };
}

/** Write a config.yaml with mode 0600 (the app refuses anything looser). */
export function writeConfig(file: string, yaml: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, yaml, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}
