// Child process for the multi-agent test: the stdio MCP server exactly as `zano-relay mcp`
// builds it, except that the Zalo client is FakeZaloClient (no login, no network).
// env: ZANO_RELAY_CONFIG (config.yaml), PZ_FAKE_MSGID_BASE (first msgId this child hands out,
// distinct per child), PZ_EVENT_LOG (JSON lines: one per sendMessage, and the listener starts at exit).
import fs from "node:fs";
import { McpModule } from "../../src/bootstrap/mcp_module.ts";
import { DatabaseAdapter } from "../../src/core/database/database_adapter.ts";
import { LoggerAdapter } from "../../src/core/logging/logger_adapter.ts";
import { MigrationAdapter } from "../../src/core/database/migration_adapter.ts";
import { AppConfig } from "../../src/shared/config/app_config.ts";
import { FakeZaloClient } from "./zalo_client_fake.ts";

const eventLog = process.env.PZ_EVENT_LOG;
if (!eventLog) throw new Error("PZ_EVENT_LOG is required");
const note = (o: Record<string, unknown>): void => fs.appendFileSync(eventLog, JSON.stringify({ pid: process.pid, ...o }) + "\n");

const config = AppConfig.loadAppConfig();
const db = DatabaseAdapter.openDatabase(config.paths.dbFile);
MigrationAdapter.migrate(db);
const client = new FakeZaloClient();
client.nextMsgId = Number(process.env.PZ_FAKE_MSGID_BASE ?? client.nextMsgId);
const send = client.sendMessage.bind(client);
client.sendMessage = (...args) => {
  note({ event: "sendMessage", at: Date.now() });
  return send(...args);
};

await McpModule.serveStdio(McpModule.createContext({ db, config, log: LoggerAdapter.createLogger("info"), connect: async () => client }));
note({ event: "exit", listenerStarts: client.listener.started });
db.close();
