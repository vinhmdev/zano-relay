import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { McpModule } from "../../src/bootstrap/mcp_module.ts";
import type { Db } from "../../src/core/database/database_adapter.ts";
import { LoggerAdapter } from "../../src/core/logging/logger_adapter.ts";
import { AppConfig, type ResolvedConfig } from "../../src/shared/config/app_config.ts";
import type { McpToolContext } from "../../src/shared/mcp/mcp_tool_context_model.ts";
import { ContactMapper } from "../../src/domains/directory/contacts/index.ts";
import { SaveAccountUseCase } from "../../src/domains/identity/account/index.ts";
import { MessageMapper } from "../../src/domains/messaging/messages/index.ts";
import { RunAccountSyncUseCase } from "../../src/domains/sync/account_sync/usecases/run_account_sync_usecase.ts";
import { IngestPayloadUseCase } from "../../src/domains/sync/ingest/index.ts";
import { MSG, OWN_ID, SELF_PROFILE, T0, userMsg } from "../fixtures/zalo_payload_fixture.ts";
import { writeConfig } from "./home_fixture.ts";
import { FakeZaloClient } from "./zalo_client_fake.ts";

/** Load a config.yaml written into `dir` (mode 0600), as the app would. */
export function loadTestConfig(dir: string, yaml: string): ResolvedConfig {
  const file = writeConfig(path.join(dir, "config.yaml"), `data_dir: ./data\n${yaml}`);
  return AppConfig.loadAppConfig({ config: file }, { env: {}, home: dir, cwd: dir });
}

/** A photo message whose full-size URL points at `url` (the local media server in tests). */
export function photoAt(msgId: string, url: string, tsOffset = 0) {
  return userMsg(msgId, {
    msgType: "chat.photo", ts: String(T0 + 900_000 + tsOffset),
    content: { title: "", description: "", href: url, thumb: "", childnumber: 0, action: "", params: JSON.stringify({ width: 3, height: 2 }), type: "" },
  });
}

/**
 * A small archive: the account, friends, both groups with members and group history (via the
 * real sync against FakeZaloClient), plus 1-1 messages as the listener would store them.
 */
export async function seedArchive(db: Db, extra: Parameters<typeof MessageMapper.fromZaloMessage>[0][] = []): Promise<number> {
  const client = new FakeZaloClient();
  await new RunAccountSyncUseCase(db, client, LoggerAdapter.silentLogger, { delayMs: 1 }, { sleep: async () => {} }).run();
  const accountId = new SaveAccountUseCase(db).upsertAccount(ContactMapper.fromUser(SELF_PROFILE, "self"), true);
  const ingest = new IngestPayloadUseCase(db, accountId);
  for (const m of [MSG.text(), MSG.selfText(), MSG.reply(), MSG.groupText(), MSG.groupFromStranger(), ...extra]) {
    ingest.message(MessageMapper.fromZaloMessage(m, "listen", OWN_ID));
  }
  return accountId;
}

/** Tool context with a fake Zalo client, an instant pacer sleep (delays recorded) and silent logs. */
export function testContext(db: Db, config: ResolvedConfig, over: Partial<Parameters<typeof McpModule.createContext>[0]> = {}): { ctx: McpToolContext; client: FakeZaloClient; delays: number[] } {
  const client = new FakeZaloClient();
  const delays: number[] = [];
  const ctx = McpModule.createContext({
    db, config, log: LoggerAdapter.silentLogger, connect: async () => client,
    sleep: async (ms) => { delays.push(ms); }, ...over,
  });
  return { ctx, client, delays };
}

/** An MCP client connected to a fresh server over an in-memory transport. */
export async function connectInMemory(ctx: McpToolContext): Promise<Client> {
  const server = McpModule.createServer(ctx);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(clientSide);
  return client;
}

export interface ToolCall {
  isError: boolean;
  data: Record<string, unknown>;
  result: CallToolResult;
}

/** Call a tool and return its structured result (the same JSON as the text content). */
export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolCall> {
  const result = await client.callTool({ name, arguments: args }) as CallToolResult;
  const text = result.content.find((c) => c.type === "text");
  let data = result.structuredContent;
  if (!data && text && text.type === "text") {
    // a handler that throws comes back as plain text (the SDK's tool error), not JSON
    try {
      data = JSON.parse(text.text) as Record<string, unknown>;
    } catch {
      data = { error: text.text };
    }
  }
  return { isError: result.isError === true, data: data ?? {}, result };
}

export const SEND_ON = (allow: string[], extra = "") => `send:
  enabled: true
  dry_run: false
  allowlist: ${JSON.stringify(allow)}
  per_minute: 3
  per_hour: 30
${extra}`;
