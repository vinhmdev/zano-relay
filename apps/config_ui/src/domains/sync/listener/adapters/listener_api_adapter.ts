import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components } from "../../../../generated/config_ui_api.ts";
import type { ListenerApi, ListenerStatus } from "../models/listener_status_model.ts";

type ListenerStatusWire = components["schemas"]["DaemonListenerStatus"];

const instancePath = (instance: string): string => `/instances/${encodeURIComponent(instance)}`;

/** GET /instances/{instance}/daemon and POST …/daemon/install (ADR-0008). */
export class ListenerApiAdapter implements ListenerApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async getListenerStatus(instance: string): Promise<ListenerStatus> {
    const status: ListenerStatusWire = await this.apiClient.getJson<ListenerStatusWire>(`${instancePath(instance)}/daemon`);
    return status;
  }

  async reinstallListener(instance: string): Promise<ListenerStatus> {
    const status = await this.apiClient.sendJson<ListenerStatusWire>("POST", `${instancePath(instance)}/daemon/install`);
    return status ?? (await this.getListenerStatus(instance));
  }
}
