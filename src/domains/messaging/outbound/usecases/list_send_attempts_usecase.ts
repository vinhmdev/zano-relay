import type { Db } from "../../../../core/database/database_adapter.ts";
import { SendAttemptRepository } from "../adapters/send_attempt_repository.ts";
import type { SendAttempt, SendAttemptFilter } from "../models/send_attempt_model.ts";

/** One page of the send log; `nextBeforeId` null = nothing older. */
export interface SendAttemptPage {
  attempts: SendAttempt[];
  nextBeforeId: number | null;
}

/** The send log, newest first: every write Zano-relay tried, whoever asked and however it ended. Read-only. */
function execute(db: Db, filter: SendAttemptFilter, beforeId: number | null, limit: number): SendAttemptPage {
  const rows = new SendAttemptRepository(db).list(filter, beforeId, limit + 1);
  const attempts = rows.slice(0, limit);
  return { attempts, nextBeforeId: rows.length > limit ? (attempts.at(-1)?.id ?? null) : null };
}

export const ListSendAttemptsUseCase = { execute } as const;
