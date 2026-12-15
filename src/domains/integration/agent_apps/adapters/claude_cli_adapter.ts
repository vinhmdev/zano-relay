import { execFile } from "node:child_process";
import type { AgentAppDeps } from "../models/agent_app_model.ts";
import path from "node:path";

const TIMEOUT_MS = 30_000;

/**
 * Run one `claude mcp …` call: an argument array, no shell, from $HOME so no project's own config is read. null when it
 * ended well, else the first line it printed.
 */
function run(program: string, args: readonly string[], d: Pick<AgentAppDeps, "home" | "env" | "nodePath" | "binDirs">): Promise<string | null> {
  const env = { ...d.env, HOME: d.home, PATH: [d.env.PATH ?? "", path.dirname(d.nodePath), ...d.binDirs, "/usr/bin", "/bin"].filter((dir) => dir !== "").join(path.delimiter) };
  return new Promise((resolve) => {
    execFile(program, [...args], { cwd: d.home, env, timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) resolve(null);
      else if (err.killed === true) resolve(`không trả lời sau ${TIMEOUT_MS / 1000} giây`);
      else resolve(`${stderr}\n${stdout}`.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? `mã thoát ${String(err.code ?? "không rõ")}`);
    });
  });
}

export const ClaudeCliAdapter = { run } as const;
