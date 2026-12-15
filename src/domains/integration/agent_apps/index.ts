/**
 * integration/agent_apps ("Kết nối"): which agent apps are on this machine, whether each already has a Zano-relay
 * entry per instance, the entry as text to paste, and adding, updating, removing or restoring it (ADR-0007 §9).
 * Machine-level: it reads every instance's config and other apps' config files (fixed paths under $HOME) and opens no
 * database. Owns the file `agent_connections.log`. The full http.token never leaves through HTTP: only the terminal
 * command `agent-app snippet` prints it.
 */
export { AgentAppHandler } from "./interface/agent_app_handler.ts";
export { AgentAppHttpHandler } from "./interface/agent_app_http_handler.ts";
export { AgentAppLocatorAdapter } from "./adapters/agent_app_locator_adapter.ts";
export type { AgentAppDeps } from "./models/agent_app_model.ts";
