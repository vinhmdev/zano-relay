import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { paths } from "../../../../generated/config_ui_api.ts";
import type { UiProcess } from "../models/ui_process_model.ts";

type ShutdownWire = paths["/shutdown"]["post"]["responses"]["202"]["content"]["application/json"];

/** POST /api/v1/shutdown: the page's "Tắt trang" (ADR-0007 §1 as amended). */
export class UiProcessApiAdapter implements UiProcess {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async shutdown(): Promise<string> {
    const answer = await this.apiClient.sendJson<ShutdownWire>("POST", "/shutdown", {});
    return answer?.message ?? "Đã tắt trang cấu hình.";
  }
}
