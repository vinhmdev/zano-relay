import fs from "node:fs";
import path from "node:path";
import { ListAgentAppsUseCase } from "../../src/domains/integration/agent_apps/usecases/list_agent_apps_usecase.ts";
import type { AgentAppDeps } from "../../src/domains/integration/agent_apps/models/agent_app_model.ts";
import { isolatedHome, writeConfig } from "./home_fixture.ts";

export type AppView = { app_id: string; is_installed: boolean; install_url: string | null; writable_transports: string[]; entries: Array<{ instance: string | null; entry_name: string; status: string; transport: string | null; detail: string | null }> };

/** A throwaway $HOME with two instances (default with an http.token, cong-viec on port 8766) and no agent app installed. */
export function agentAppHome() {
  const { home } = isolatedHome();
  const token = "zr_" + "b".repeat(36) + "7e1d";
  writeConfig(path.join(home, ".config", "zano-relay", "config.yaml"), ["http:", `  token: "${token}"`].join("\n"));
  writeConfig(path.join(home, ".config", "zano-relay", "instances", "cong-viec", "config.yaml"), ["http:", "  port: 8766"].join("\n"));
  const bin = path.join(home, "bin");
  const apps = path.join(home, "Applications");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(apps, { recursive: true });
  const deps = (over: Partial<AgentAppDeps> = {}): AgentAppDeps => ({
    home, env: { PATH: "" }, nodePath: "/Users/u/.nvm/versions/node/v24.15.0/bin/node",
    binDirs: [bin], applicationDirs: [apps], listOrcaBots: () => Promise.resolve(["Bot Manager", "Google Workspace"]), ...over,
  });
  return {
    home, token, bin, apps, deps,
    /** A fake program in the test's bin folder. */
    installProgram: (name: string, script = "#!/bin/sh\nexit 0\n"): void => fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 }),
    appOf: (id: string, d: AgentAppDeps = deps()): AppView => {
      const found = ListAgentAppsUseCase.execute(d).find((a) => a.app_id === id) as AppView | undefined;
      if (!found) throw new Error(`no app ${id}`);
      return found;
    },
  };
}
