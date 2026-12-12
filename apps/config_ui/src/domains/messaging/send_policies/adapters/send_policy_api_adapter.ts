import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components, paths } from "../../../../generated/config_ui_api.ts";
import type {
  ConversationPolicyFilter, ConversationPolicyPage, ConversationPolicyRow, ConversationPolicyUpdate, PolicyChange, SendPolicyApi, SendPolicyDefaults,
} from "../models/send_policy_model.ts";

type RowWire = components["schemas"]["ConversationPolicyRow"];
type PageWire = paths["/instances/{instance}/conversations"]["get"]["responses"]["200"]["content"]["application/json"];
type UpdateWire = components["schemas"]["ConversationPolicyUpdate"];
type ChangesWire = paths["/instances/{instance}/policy-changes"]["get"]["responses"]["200"]["content"]["application/json"];
type SettingsWire = components["schemas"]["SendSettings"];
type SettingsUpdateWire = components["schemas"]["SendSettingsUpdate"];

const base = (instance: string): string => `/instances/${encodeURIComponent(instance)}`;

const toDefaults = (s: SettingsWire): SendPolicyDefaults => ({
  version: s.version, default_user_mode: s.default_user_mode, default_group_mode: s.default_group_mode, default_group_trigger: s.default_group_trigger,
  is_send_enabled: s.is_send_enabled, is_allowlist_ignored: s.config.is_allowlist_ignored === true,
  config: { is_dry_run: s.config.is_dry_run, per_minute: s.config.per_minute, per_hour: s.config.per_hour, config_file: s.config.config_file },
});

/** GET /conversations, PUT and DELETE /conversations/{id}/policy, GET /policy-changes, GET and PUT /send-settings (ADR-0007 §12 item 5). */
export class SendPolicyApiAdapter implements SendPolicyApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async listConversations(instance: string, filter: ConversationPolicyFilter, cursor: string | null): Promise<ConversationPolicyPage> {
    const query = new URLSearchParams({ limit: "50" });
    if (filter.query.trim() !== "") query.set("query", filter.query.trim());
    if (filter.threadType !== null) query.set("thread_type", filter.threadType);
    if (filter.mode !== null) query.set("mode", filter.mode);
    if (filter.isHiddenOnly) query.set("is_hidden_from_mcp", "true");
    if (cursor !== null) query.set("cursor", cursor);
    const page: PageWire = await this.apiClient.getJson<PageWire>(`${base(instance)}/conversations?${query.toString()}`);
    return { items: page.items, total: page.total ?? page.items.length, next_cursor: page.next_cursor ?? null };
  }

  async setPolicy(instance: string, conversationId: number, update: ConversationPolicyUpdate): Promise<ConversationPolicyRow> {
    const body: UpdateWire = update;
    const row = await this.apiClient.sendJson<RowWire>("PUT", `${base(instance)}/conversations/${conversationId}/policy`, body);
    if (row === null) throw new Error("Máy chủ không trả quyền gửi.");
    return row;
  }

  async listChanges(instance: string, cursor: string | null): Promise<{ items: PolicyChange[]; next_cursor: string | null }> {
    const query = new URLSearchParams({ limit: "50" });
    if (cursor !== null) query.set("cursor", cursor);
    const page: ChangesWire = await this.apiClient.getJson<ChangesWire>(`${base(instance)}/policy-changes?${query.toString()}`);
    return { items: page.items, next_cursor: page.next_cursor ?? null };
  }

  async getDefaults(instance: string): Promise<SendPolicyDefaults> {
    return toDefaults(await this.apiClient.getJson<SettingsWire>(`${base(instance)}/send-settings`));
  }

  async setDefaults(instance: string, update: { version: number; default_user_mode: SendPolicyDefaults["default_user_mode"]; default_group_mode: SendPolicyDefaults["default_group_mode"]; default_group_trigger: SendPolicyDefaults["default_group_trigger"] }): Promise<SendPolicyDefaults> {
    const body: SettingsUpdateWire = update;
    const saved = await this.apiClient.sendJson<SettingsWire>("PUT", `${base(instance)}/send-settings`, body);
    return saved === null ? this.getDefaults(instance) : toDefaults(saved);
  }
}
