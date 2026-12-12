import type { Db } from "../../../../core/database/database_adapter.ts";
import { TextMatchService } from "../../../../core/text/text_match_service.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { ConversationRepository, type Conversation } from "../../conversations/index.ts";
import type { SendMode, SendPolicy } from "../models/send_policy_model.ts";
import { GetSendPolicyUseCase } from "./get_send_policy_usecase.ts";

/** Which conversations the Quyền gửi list shows; every field left out matches all. */
export interface ConversationPolicyFilter {
  threadType?: ThreadType;
  /** name, accent- and case-insensitive, or part of the Zalo thread id */
  query?: string;
  mode?: SendMode;
  isExplicit?: boolean;
  isHiddenFromMcp?: boolean;
}

/** One conversation with the policy that applies to it, as the page and `policy list` show it. */
export interface ConversationPolicyView {
  conversation: Conversation;
  policy: SendPolicy;
  /** the conversation's own row; null when it has none (the defaults apply, shown to agents) */
  version: number | null;
  /** the owner's own "Cloud của tôi": agents never write there, whatever its mode */
  isOwnerCloud: boolean;
}

/** Every stored conversation with its effective send mode, group trigger and "Ẩn khỏi agent", newest activity first. */
export class ListConversationPoliciesUseCase {
  private readonly db: Db;
  private readonly policies: GetSendPolicyUseCase;

  constructor(db: Db) {
    this.db = db;
    this.policies = new GetSendPolicyUseCase(db);
  }

  execute(filter: ConversationPolicyFilter = {}): ConversationPolicyView[] {
    const owners = new Map(ListAccountsUseCase.execute(this.db).map((a) => [a.id, a.zaloUid]));
    const versions = this.policies.rowVersions();
    const resolvers = new Map<number, ReturnType<GetSendPolicyUseCase["forAccount"]>>();
    const query = filter.query?.trim() ?? "";
    const views: ConversationPolicyView[] = [];
    const all = new ConversationRepository(this.db).allConversations(filter.threadType)
      .sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0) || b.id - a.id);
    for (const c of all) {
      if (query !== "" && TextMatchService.matchScore(query, c.name) <= 0 && !c.zaloThreadId.includes(query)) continue;
      let policyOf = resolvers.get(c.accountId);
      if (!policyOf) {
        policyOf = this.policies.forAccount(c.accountId);
        resolvers.set(c.accountId, policyOf);
      }
      const policy = policyOf(c.threadType, c.zaloThreadId);
      if (filter.mode !== undefined && policy.mode !== filter.mode) continue;
      if (filter.isExplicit !== undefined && policy.isExplicitMode !== filter.isExplicit) continue;
      if (filter.isHiddenFromMcp !== undefined && policy.isHiddenFromMcp !== filter.isHiddenFromMcp) continue;
      views.push(this.view(c, policy, versions.get(`${c.accountId}:${c.threadType}:${c.zaloThreadId}`) ?? null, owners.get(c.accountId) ?? null));
    }
    return views;
  }

  /** One conversation by its local id, or null when there is none. */
  get(conversationId: number): ConversationPolicyView | null {
    const c = new ConversationRepository(this.db).getConversation(conversationId);
    if (!c) return null;
    const key = { accountId: c.accountId, threadType: c.threadType, zaloThreadId: c.zaloThreadId };
    const owner = ListAccountsUseCase.execute(this.db).find((a) => a.id === c.accountId)?.zaloUid ?? null;
    return this.view(c, this.policies.execute(key), this.policies.rowVersion(key), owner);
  }

  private view(c: Conversation, policy: SendPolicy, version: number | null, ownerUid: string | null): ConversationPolicyView {
    return { conversation: c, policy, version, isOwnerCloud: c.threadType === "user" && c.zaloThreadId === ownerUid };
  }
}
