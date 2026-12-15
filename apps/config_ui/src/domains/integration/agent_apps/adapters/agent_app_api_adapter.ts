import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components, paths } from "../../../../generated/config_ui_api.ts";
import type { AgentApp, AgentAppApi, AgentAppBackup, AgentAppChange, AgentAppChangeResult, AgentAppId, AgentAppPlan, AgentAppSnippet, McpTransport, OrcaBotList } from "../models/agent_app_model.ts";

type AgentAppListWire = paths["/agent-apps"]["get"]["responses"]["200"]["content"]["application/json"];
type AgentAppSnippetWire = components["schemas"]["AgentAppSnippet"];
type OrcaBotListWire = components["schemas"]["OrcaBotList"];
type AppIdWire = paths["/agent-apps/{app_id}/snippet"]["get"]["parameters"]["path"]["app_id"];

type PlanWire = paths["/agent-apps/{app_id}/plans"]["post"]["responses"]["201"]["content"]["application/json"];
type ApplyWire = paths["/agent-apps/{app_id}/plans/{plan_id}/apply"]["post"]["responses"]["200"]["content"]["application/json"];
type BackupsWire = paths["/agent-apps/{app_id}/backups"]["get"]["responses"]["200"]["content"]["application/json"];

/** The /agent-apps routes; no endpoint returns the full token (ADR-0007 §9). */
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

  async planChange(appId: string, change: AgentAppChange): Promise<AgentAppPlan> {
    const plan = await this.apiClient.sendJson<PlanWire>("POST", `/agent-apps/${encodeURIComponent(appId)}/plans`, change);
    if (plan === null) throw new Error("Máy chủ không trả bản xem trước.");
    return plan;
  }

  async applyPlan(appId: string, planId: string): Promise<AgentAppChangeResult> {
    const result = await this.apiClient.sendJson<ApplyWire>("POST", `/agent-apps/${encodeURIComponent(appId)}/plans/${encodeURIComponent(planId)}/apply`);
    if (result === null) throw new Error("Máy chủ không trả kết quả.");
    return result;
  }

  async listBackups(appId: string): Promise<AgentAppBackup[]> {
    return (await this.apiClient.getJson<BackupsWire>(`/agent-apps/${encodeURIComponent(appId)}/backups`)).items;
  }
}
