import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components, paths } from "../../../../generated/config_ui_api.ts";
import type { Draft, DraftApi, DraftDetail, DraftListView, DraftPage, DraftSendResult } from "../models/draft_model.ts";

type DraftPageWire = paths["/instances/{instance}/drafts"]["get"]["responses"]["200"]["content"]["application/json"];
type DraftDetailWire = components["schemas"]["DraftDetail"];
type DraftSendResultWire = components["schemas"]["DraftSendResult"];
type DraftWire = components["schemas"]["Draft"];

const draftsPath = (instance: string): string => `/instances/${encodeURIComponent(instance)}/drafts`;

/** GET /instances/{instance}/drafts, GET …/drafts/{id}, POST …/send and …/discard (ADR-0007 §7.5). */
export class DraftApiAdapter implements DraftApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async listDrafts(instance: string, view: DraftListView, cursor: string | null): Promise<DraftPage> {
    const query = new URLSearchParams({ view });
    if (cursor !== null) query.set("cursor", cursor);
    const page: DraftPageWire = await this.apiClient.getJson<DraftPageWire>(`${draftsPath(instance)}?${query.toString()}`);
    return { items: page.items, next_cursor: page.next_cursor ?? null };
  }

  async getDraft(instance: string, draftId: number): Promise<DraftDetail> {
    const detail: DraftDetailWire = await this.apiClient.getJson<DraftDetailWire>(`${draftsPath(instance)}/${draftId}`);
    return detail;
  }

  async sendDraft(instance: string, draftId: number, body: { version: number; text: string; confirm_stale: boolean }): Promise<DraftSendResult> {
    const result = await this.apiClient.sendJson<DraftSendResultWire>("POST", `${draftsPath(instance)}/${draftId}/send`, body);
    if (result === null) throw new Error("Máy chủ không trả kết quả gửi.");
    return result;
  }

  async discardDraft(instance: string, draftId: number, body: { version: number; reason?: string }): Promise<Draft> {
    const draft = await this.apiClient.sendJson<DraftWire>("POST", `${draftsPath(instance)}/${draftId}/discard`, body);
    if (draft === null) throw new Error("Máy chủ không trả nháp.");
    return draft;
  }
}
