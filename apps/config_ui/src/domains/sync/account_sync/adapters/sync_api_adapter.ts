import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components, paths } from "../../../../generated/config_ui_api.ts";
import type { PhoneSyncRequest, PhoneSyncRequestList, SyncApi, SyncOverview, SyncRun, SyncScope } from "../models/sync_overview_model.ts";

type SyncOverviewWire = components["schemas"]["SyncOverview"];
type SyncRunWire = components["schemas"]["SyncRun"];
type PhoneSyncRequestWire = components["schemas"]["PhoneSyncRequest"];
type PhoneSyncRequestListWire = components["schemas"]["PhoneSyncRequestList"];
type StartSyncRunRequest = paths["/instances/{instance}/sync-runs"]["post"]["requestBody"]["content"]["application/json"];
type PhoneSyncRequestBody = paths["/instances/{instance}/phone-sync-requests"]["post"]["requestBody"]["content"]["application/json"];

const instancePath = (instance: string): string => `/instances/${encodeURIComponent(instance)}`;

function requireBody<T>(body: T | null, what: string): T {
  if (body === null) throw new Error(`Máy chủ không trả về ${what}.`);
  return body;
}

/** GET …/sync, POST/GET …/sync-runs, GET/POST …/phone-sync-requests, GET …/phone-sync-requests/{id}. */
export class SyncApiAdapter implements SyncApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async getSyncOverview(instance: string): Promise<SyncOverview> {
    const overview: SyncOverviewWire = await this.apiClient.getJson<SyncOverviewWire>(`${instancePath(instance)}/sync`);
    return overview;
  }

  async startSyncRun(instance: string, scope: SyncScope): Promise<SyncRun> {
    const request: StartSyncRunRequest = { scope };
    const run = await this.apiClient.sendJson<SyncRunWire>("POST", `${instancePath(instance)}/sync-runs`, request);
    return requireBody(run, "lần đồng bộ");
  }

  async getSyncRun(instance: string, runId: number): Promise<SyncRun> {
    const run: SyncRunWire = await this.apiClient.getJson<SyncRunWire>(`${instancePath(instance)}/sync-runs/${runId}`);
    return run;
  }

  async requestPhoneSync(instance: string, since: string): Promise<PhoneSyncRequest> {
    const request: PhoneSyncRequestBody = { since };
    const created = await this.apiClient.sendJson<PhoneSyncRequestWire>("POST", `${instancePath(instance)}/phone-sync-requests`, request);
    return requireBody(created, "yêu cầu đồng bộ từ điện thoại");
  }

  async getPhoneSyncRequests(instance: string): Promise<PhoneSyncRequestList> {
    const list: PhoneSyncRequestListWire = await this.apiClient.getJson<PhoneSyncRequestListWire>(`${instancePath(instance)}/phone-sync-requests`);
    return { open_request: list.open_request ?? null, recent_requests: list.recent_requests };
  }

  async getPhoneSyncRequest(instance: string, requestId: number): Promise<PhoneSyncRequest> {
    const found: PhoneSyncRequestWire = await this.apiClient.getJson<PhoneSyncRequestWire>(
      `${instancePath(instance)}/phone-sync-requests/${requestId}`,
    );
    return found;
  }
}
