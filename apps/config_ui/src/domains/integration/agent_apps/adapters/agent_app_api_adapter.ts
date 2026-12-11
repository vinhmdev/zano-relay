import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components, paths } from "../../../../generated/config_ui_api.ts";
import type { AgentApp, AgentAppApi, AgentAppId, AgentAppSnippet, McpTransport, OrcaBotList } from "../models/agent_app_model.ts";

type AgentAppListWire = paths["/agent-apps"]["get"]["responses"]["200"]["content"]["application/json"];
type AgentAppSnippetWire = components["schemas"]["AgentAppSnippet"];
type OrcaBotListWire = components["schemas"]["OrcaBotList"];
type AppIdWire = paths["/agent-apps/{app_id}/snippet"]["get"]["parameters"]["path"]["app_id"];

/** GET /agent-apps, GET /agent-apps/{app_id}/snippet and GET /agent-apps/orca/bots (read-only; no endpoint returns the full token). */
export class AgentAppApiAdapter implements AgentAppApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async listAgentApps(): Promise<AgentApp[]> {
    const body = await this.apiClient.getJson<AgentAppListWire>("/agent-apps");
    return body.apps;
  }

  async getSnippet(appId: AgentAppId, instance: string, transport: McpTransport, bot?: string): Promise<AgentAppSnippet> {
    const wireAppId: AppIdWire = appId;
    const query = new URLSearchParams({ instance, transport, ...(bot !== undefined ? { bot } : {}) });
    const snippet: AgentAppSnippetWire = await this.apiClient.getJson<AgentAppSnippetWire>(
      `/agent-apps/${encodeURIComponent(wireAppId)}/snippet?${query.toString()}`,
    );
    return snippet;
  }

  async listOrcaBots(): Promise<OrcaBotList> {
    const bots: OrcaBotListWire = await this.apiClient.getJson<OrcaBotListWire>("/agent-apps/orca/bots");
    return bots;
  }
}
