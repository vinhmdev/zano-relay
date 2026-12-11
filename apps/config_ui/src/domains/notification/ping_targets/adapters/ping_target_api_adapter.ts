import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { paths } from "../../../../generated/config_ui_api.ts";
import type { PingTargetApi, PingTargetList } from "../models/ping_target_model.ts";

type PingTargetListWire = paths["/instances/{instance}/ping-targets"]["get"]["responses"]["200"]["content"]["application/json"];

/** GET /instances/{instance}/ping-targets (read-only in phase A). */
export class PingTargetApiAdapter implements PingTargetApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async listPingTargets(instance: string): Promise<PingTargetList> {
    const list: PingTargetListWire = await this.apiClient.getJson<PingTargetListWire>(
      `/instances/${encodeURIComponent(instance)}/ping-targets`,
    );
    return list;
  }
}
