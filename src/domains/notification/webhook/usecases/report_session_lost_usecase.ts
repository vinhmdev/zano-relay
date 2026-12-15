import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { SessionIncidentRepository } from "../adapters/session_incident_repository.ts";
import { WebhookDeliveryRepository } from "../adapters/webhook_delivery_repository.ts";
import type { SessionLostReason } from "../../../identity/session/index.ts";
import type { PingTarget } from "../models/ping_target_model.ts";
import type { SessionIncident } from "../models/session_incident_model.ts";
import { NotificationRuleService, type ListenerRecovery } from "../services/notification_rule_service.ts";

/**
 * One notification per session incident: `open` starts an incident and queues its `zalo.session_lost`
 * notification, one row per enabled target that wants it, only when no incident is open yet, so reconnect attempts and launchd restarts with
 * the same dead session add nothing. `resolve` (the listener connected again, or for `listener_kicked`
 * stayed connected) closes it and cancels its notification if that was never delivered: it is no longer true.
 */
export class ReportSessionLostUseCase {
  private readonly db: Db;
  private readonly incidents: SessionIncidentRepository;
  private readonly deliveries: WebhookDeliveryRepository;
  private readonly targets: () => readonly PingTarget[];

  /** `targets`: the targets in force when an incident opens. */
  constructor(db: Db, targets: () => readonly PingTarget[], now: () => number = Date.now) {
    this.db = db;
    this.targets = targets;
    this.incidents = new SessionIncidentRepository(db, now);
    this.deliveries = new WebhookDeliveryRepository(db, now);
  }

  /**
   * Returns the new incident, or null when one was already open. One exception: an open *soft* incident
   * (`login_unavailable`, `listener_kicked`: its notification said "still retrying by itself") is
   * replaced by an incident of any other reason: it is resolved, its notification cancelled if it is
   * still pending, and the new one is notified, so the owner learns what changed (e.g. log in again).
   */
  open(reason: SessionLostReason): SessionIncident | null {
    return DatabaseAdapter.transaction(this.db, () => {
      const current = this.incidents.openIncident();
      if (current) {
        if (!NotificationRuleService.isSoftReason(current.reason) || reason === current.reason) return null;
        for (const i of this.incidents.resolveOpenIncidents()) {
          this.deliveries.cancelPending({ deliveryId: NotificationRuleService.sessionLostDeliveryId(i.id) }, `thay bằng sự cố mất phiên mới (${reason})`);
        }
      }
      const incident = this.incidents.insertIncident(reason);
      const payload = NotificationRuleService.sessionLostNotification(incident.id, reason, incident.openedAt);
      // a session belongs to one account; with several in the database the notification names none of them
      const accounts = ListAccountsUseCase.execute(this.db);
      const accountId = accounts.length === 1 ? accounts[0]?.id ?? null : null;
      for (const t of this.targets()) {
        if (t.isEnabled && t.events.includes("zalo.session_lost")) this.deliveries.enqueue({ targetId: t.targetId, payload, accountId, conversationId: null });
      }
      return incident;
    });
  }

  /** The delivery_id of the open incident's notification, or null when no incident is open. */
  currentDeliveryId(): string | null {
    const open = this.incidents.openIncident();
    return open ? NotificationRuleService.sessionLostDeliveryId(open.id) : null;
  }

  /**
   * Close the open incidents this listener event ends (NotificationRuleService.isResolvedBy): a connect
   * ends every reason but `listener_kicked`, a stable connection ends `listener_kicked`. Returns them.
   */
  resolve(event: ListenerRecovery): SessionIncident[] {
    return DatabaseAdapter.transaction(this.db, () => {
      const closed = this.incidents.resolveOpenIncidents((r) => NotificationRuleService.isResolvedBy(r, event));
      for (const i of closed) this.deliveries.cancelPending({ deliveryId: NotificationRuleService.sessionLostDeliveryId(i.id) }, "phiên đã kết nối lại trước khi gửi được");
      return closed;
    });
  }
}
