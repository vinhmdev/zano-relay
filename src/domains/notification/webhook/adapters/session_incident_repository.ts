import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import type { SessionLostReason } from "../../../identity/session/index.ts";
import type { SessionIncident } from "../models/session_incident_model.ts";

type Row = Record<string, unknown>;

const toIncident = (r: Row): SessionIncident => ({
  id: Number(r.id), reason: String(r.reason) as SessionLostReason, openedAt: Number(r.opened_at), resolvedAt: SqlValueService.intOrNull(r.resolved_at),
});

/** Owns `session_incidents`: at most one open incident; callers hold the transaction (BEGIN IMMEDIATE). */
export class SessionIncidentRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  openIncident(): SessionIncident | null {
    const r = this.db.prepare("SELECT * FROM session_incidents WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 1").get() as Row | undefined;
    return r ? toIncident(r) : null;
  }

  insertIncident(reason: SessionLostReason): SessionIncident {
    const t = this.now();
    return toIncident(this.db.prepare("INSERT INTO session_incidents (reason, opened_at) VALUES (?, ?) RETURNING *").get(reason, t) as Row);
  }

  /** Close every open incident whose reason `which` accepts (default: all); returns them. */
  resolveOpenIncidents(which: (reason: SessionLostReason) => boolean = () => true): SessionIncident[] {
    const open = (this.db.prepare("SELECT * FROM session_incidents WHERE resolved_at IS NULL ORDER BY id").all() as Row[]).map(toIncident);
    const t = this.now();
    const close = this.db.prepare("UPDATE session_incidents SET resolved_at = ? WHERE id = ? RETURNING *");
    return open.filter((i) => which(i.reason)).map((i) => toIncident(close.get(t, i.id) as Row));
  }
}
