import type { Db } from "../../../../core/database/database_adapter.ts";
import { MessageSearchRepository } from "../adapters/message_search_repository.ts";
import type { MessageSearchFilter } from "../models/message_search_filter_model.ts";
import { SearchQueryService } from "../services/search_query_service.ts";

/** FTS search: "dep" matches "đẹp", "da nang" matches "Đà Nẵng". */
function execute(db: Db, query: string, limit: number, includeUndone: boolean, opts: MessageSearchFilter = {}): Array<Record<string, unknown>> {
  const fts = SearchQueryService.toFtsQuery(query);
  if (!fts) return [];
  return new MessageSearchRepository(db).searchMessages(fts, limit, includeUndone, opts);
}

export const SearchMessagesUseCase = { execute } as const;
