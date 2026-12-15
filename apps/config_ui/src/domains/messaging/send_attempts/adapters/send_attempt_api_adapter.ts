import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { paths } from "../../../../generated/config_ui_api.ts";
import type { SendAttemptApi, SendAttemptFilter, SendAttemptPage } from "../models/send_attempt_model.ts";

type PageWire = paths["/instances/{instance}/send-attempts"]["get"]["responses"]["200"]["content"]["application/json"];

/** GET /instances/{instance}/send-attempts (ADR-0007 §12 item 6). */
export class SendAttemptApiAdapter implements SendAttemptApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async listSendAttempts(instance: string, filter: SendAttemptFilter, cursor: string | null): Promise<SendAttemptPage> {
    const query = new URLSearchParams({ limit: "50" });
    if (filter.action !== null) query.set("action", filter.action);
    if (filter.status !== null) query.set("status", filter.status);
    if (filter.origin !== null) query.set("origin", filter.origin);
    if (filter.conversation !== null) query.set("conversation_id", String(filter.conversation.id));
    if (cursor !== null) query.set("cursor", cursor);
    const page: PageWire = await this.apiClient.getJson<PageWire>(`/instances/${encodeURIComponent(instance)}/send-attempts?${query.toString()}`);
    return { items: page.items, next_cursor: page.next_cursor ?? null };
  }
}
