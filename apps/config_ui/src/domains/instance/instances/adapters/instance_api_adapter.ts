import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components, paths } from "../../../../generated/config_ui_api.ts";
import type { InstanceApi, InstanceStatus } from "../models/instance_status_model.ts";
import type { InstanceList } from "../models/instance_summary_model.ts";

type InstanceListWire = paths["/instances"]["get"]["responses"]["200"]["content"]["application/json"];
type InstanceStatusWire = components["schemas"]["InstanceStatus"];

/** GET /instances and GET /instances/{instance}/status. */
export class InstanceApiAdapter implements InstanceApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async listInstances(): Promise<InstanceList> {
    const body = await this.apiClient.getJson<InstanceListWire>("/instances");
    return { instances: body.instances, startInstance: body.start_instance };
  }

  async getInstanceStatus(instance: string): Promise<InstanceStatus> {
    const status: InstanceStatusWire = await this.apiClient.getJson<InstanceStatusWire>(
      `/instances/${encodeURIComponent(instance)}/status`,
    );
    return status;
  }
}
