import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { LoginStateFormatService } from "../../../../shared/format/login_state_format_service.ts";
import type { InstanceApi, InstanceStatus } from "../models/instance_status_model.ts";
import type { SessionCheckState, SessionFileState } from "../models/instance_summary_model.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import { DAEMON_LABELS, DAEMON_TONES } from "./instance_switcher_screen.tsx";
import { ListenerStatusScreen, type ListenerApi } from "../../../sync/listener/index.ts";
import { SendSwitchScreen, type SendSettingsApi } from "../../../messaging/send_settings/index.ts";

export interface InstanceStatusScreenProps {
  instance: string;
  instanceApi: InstanceApi;
  /** "Cần đăng nhập lại" opens the Đăng nhập screen */
  onOpenLogin?: () => void;
  /** "Mở Nháp" opens the Nháp screen */
  onOpenDrafts?: () => void;
  /** "Làm mới" also reloads what the header shows for every instance (QA F4) */
  onRefresh?: () => void;
  /** the background listener card under the session (ADR-0008) */
  listenerApi?: ListenerApi;
  /** the send switch "Cho phép gửi tin qua Zalo", first on the screen (ADR-0010) */
  sendSettingsApi?: SendSettingsApi;
}

/** Who holds the one connection that receives new messages, in words (the lease of ADR-0002). */
const LEASE_LABELS: Record<"daemon" | "listen" | "phone_sync", string> = {
  daemon: "Tiến trình nền",
  listen: "Lệnh nghe tin trong Terminal",
  phone_sync: "Việc kéo lịch sử từ điện thoại",
};

/** "Đang chạy" for a pill from "đang chạy" in a sentence. */
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const SESSION_LABELS: Record<SessionFileState, string> = {
  // only the file: never "Đã đăng nhập" from it alone (QA F4)
  saved: "Có phiên đã lưu",
  no_session: "Chưa đăng nhập",
  fake: "Phiên giả (chạy thử)",
  invalid: "Phiên hỏng",
};

/**
 * What Zalo said about a saved session (QA F4), for a server without login_state; `missing` falls back to the file
 * labels above. The LoginState wording only: never "Đã đăng nhập", which says nothing about the daemon (QA 51b7e43 F3).
 */
const CHECK_LABELS: Record<Exclude<SessionCheckState, "missing">, { label: string; tone: string }> = {
  valid: { label: "Có phiên đã lưu", tone: "ok" },
  refused: { label: "Đã bị đăng xuất", tone: "bad" },
  unknown: { label: "Có phiên đã lưu, chưa kiểm tra với Zalo", tone: "warn" },
};

function sessionBadge(session: InstanceStatus["session"]): { label: string; tone: string } {
  // the server's one state (QA F4): never "logged in" from the file alone
  if (session.login_state !== undefined) return { label: session.login_state.text, tone: LoginStateFormatService.tone(session.login_state) };
  if (session.state !== undefined && session.state !== "missing") return CHECK_LABELS[session.state];
  if (session.file_state === undefined) return { label: "—", tone: "neutral" };
  return { label: SESSION_LABELS[session.file_state], tone: session.file_state === "saved" ? "ok" : "warn" };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

function Fact({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div class="facts__row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Tổng quan: the send switch, daemon, session, last sync, webhook, drafts (ADR-0007 §12.2, ADR-0010). */
export function InstanceStatusScreen({ instance, instanceApi, onOpenLogin, onOpenDrafts, onRefresh, listenerApi, sendSettingsApi }: InstanceStatusScreenProps) {
  const [status, setStatus] = useState<InstanceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    let isCancelled = false;
    setError(null);
    instanceApi.getInstanceStatus(instance).then(
      (loaded) => !isCancelled && setStatus(loaded),
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
    };
  }, [instance, instanceApi, reloadCount]);

  const header = (
    <div class="screen__head">
      <h2 class="screen__title">Tổng quan</h2>
      <button
        type="button"
        class="button"
        onClick={() => {
          setReloadCount((count) => count + 1);
          onRefresh?.();
        }}
      >
        Làm mới
      </button>
    </div>
  );

  if (status === null) {
    return (
      <section class="screen">
        {header}
        {error === null ? <p class="muted">Đang tải…</p> : <p class="notice notice--bad">{error}</p>}
      </section>
    );
  }

  const daemonState = status.daemon.state ?? "unknown";
  // why "chưa cài" / "không rõ" when launchd does have a job with this label, as the CLI says it (QA f61147f finding 4);
  // the label and the launchctl command are technical, so they sit behind Chi tiết (owner rule 12/12/2026)
  const launchdLabel = status.daemon.launchd_label ?? null;
  const isLabelUsedElsewhere = daemonState === "not_installed" && status.daemon.is_label_used_elsewhere === true;
  const daemonReason = isLabelUsedElsewhere
    ? // installing boots out whatever job holds the label: never offered as the fix here (QA 51b7e43 finding 2)
      "Tên dịch vụ của instance này đang thuộc một bản cài khác trên máy (cấu hình hoặc thư mục dữ liệu khác), nên trang không đụng tới nó."
    : daemonState === "unknown" && status.daemon.is_job_unreadable === true
      ? "Không đọc được dịch vụ này đang chạy cấu hình nào, nên trang không khởi động lại nó."
      : null;
  const daemonItems: DetailItem[] = [
    ...(launchdLabel !== null ? [{ label: "Tên dịch vụ trong launchd", value: launchdLabel }] : []),
    ...(isLabelUsedElsewhere && launchdLabel !== null
      ? [{ label: "Lệnh xem dịch vụ đó (chạy trong Terminal)", value: `launchctl print gui/$(id -u)/${launchdLabel}`, copyLabel: "Sao chép lệnh" }]
      : []),
  ];
  const streak = status.session.login_unavailable_streak ?? 0;
  const incidentSince = status.session.open_incident_since ?? null;
  const incident = status.session.incident ?? null;
  // an incident that is not a lost session (e.g. listener_kicked) carries its own advice; never "go log in"
  const isSoftIncident = incident !== null && incident.is_session_lost === false;
  const webhook = status.webhook;
  const pendingDraftCount = status.pending_draft_count ?? 0;
  const isRefused = status.session.login_state?.code === "logged_out" || status.session.state === "refused";
  const badge = sessionBadge(status.session);

  return (
    <section class="screen">
      {header}
      {error !== null && <p class="notice notice--bad">{error}</p>}
      {isRefused && (
        <div class="notice notice--bad stack" role="alert" data-testid="relogin-needed">
          <p>
            <strong>Cần đăng nhập lại.</strong> Zalo đã huỷ phiên đã lưu (bị đăng xuất hoặc hết hạn) lúc{" "}
            {DateTimeFormatService.formatAt(status.session.refused_at)}, nên tiến trình nền không nhận được tin nhắn.
          </p>
          {onOpenLogin !== undefined && (
            <div class="actions">
              <button type="button" class="button button--primary" onClick={onOpenLogin}>
                Đăng nhập lại
              </button>
            </div>
          )}
        </div>
      )}
      {incidentSince !== null && !isSoftIncident && !isRefused && (
        <p class="notice notice--bad" role="alert">
          Mất phiên Zalo từ {DateTimeFormatService.formatAt(incidentSince)}. Vào mục Đăng nhập để quét mã QR lại.
        </p>
      )}
      {isSoftIncident && (
        <p class="notice notice--warn" role="alert">
          Sự cố từ {DateTimeFormatService.formatAt(incident.since ?? incidentSince)}: {incident.advice ?? incident.reason}
        </p>
      )}
      <div class="grid">
        {sendSettingsApi !== undefined && <SendSwitchScreen key={`${instance}:${reloadCount}`} instance={instance} sendSettingsApi={sendSettingsApi} />}
        <div class="card">
          <h3 class="card__title">Tiến trình nền</h3>
          <dl class="facts">
            <Fact label="Trạng thái">
              <span class={`pill pill--${DAEMON_TONES[daemonState]}`}>{capitalize(DAEMON_LABELS[daemonState])}</span>
              {daemonReason !== null && (
                <span class="block muted small" data-testid="daemon-reason">
                  {daemonReason}
                </span>
              )}
            </Fact>
            <Fact label="Đang nhận tin">
              {status.daemon.lease_holder === null || status.daemon.lease_holder === undefined
                ? "Không ai"
                : LEASE_LABELS[status.daemon.lease_holder]}
            </Fact>
            <Fact label="Tín hiệu gần nhất">
              {status.daemon.lease_heartbeat_age_ms === null || status.daemon.lease_heartbeat_age_ms === undefined
                ? "—"
                : `${DateTimeFormatService.formatDuration(status.daemon.lease_heartbeat_age_ms)} trước`}
            </Fact>
          </dl>
          {daemonItems.length > 0 && <DetailDisclosureScreen summary="Chi tiết tiến trình nền" items={daemonItems} testId="daemon-details" />}
        </div>

        <div class="card">
          <h3 class="card__title">Đăng nhập</h3>
          <dl class="facts">
            <Fact label="Phiên">
              <span class={`pill pill--${badge.tone}`} data-testid="session-state">
                {badge.label}
              </span>
            </Fact>
            <Fact label="Tài khoản">
              {status.account?.display_name ?? "—"}
              {status.account?.zalo_uid !== undefined && (
                <DetailDisclosureScreen kind="info" summary="Mã tài khoản Zalo" items={[{ label: "Mã tài khoản Zalo", value: status.account.zalo_uid }]} />
              )}
            </Fact>
            <Fact label={isSoftIncident ? "Sự cố" : "Sự cố mất phiên"}>
              <span data-testid="incident-row">
                {incidentSince !== null
                  ? `từ ${DateTimeFormatService.formatAt(incidentSince)}`
                  : // logged out with no incident in the DB (e.g. refused at the daemon's start): the refusal, not "không có" (QA 51b7e43 F1)
                    status.session.login_state?.code === "logged_out"
                    ? `Zalo huỷ phiên lúc ${DateTimeFormatService.formatAt(status.session.login_state.refused_at ?? status.session.refused_at)}`
                    : "không có"}
              </span>
            </Fact>
            <Fact label="Không tới được Zalo">{streak > 0 ? `${streak} lần liên tiếp` : "không"}</Fact>
          </dl>
        </div>
        {listenerApi !== undefined && <ListenerStatusScreen instance={instance} listenerApi={listenerApi} />}

        <div class="card">
          <h3 class="card__title">Đồng bộ</h3>
          <dl class="facts">
            <Fact label="Lần xong gần nhất">{DateTimeFormatService.formatAt(status.last_sync_finished_at)}</Fact>
            <Fact label="Cách đây">{DateTimeFormatService.formatAgo(status.last_sync_finished_at)}</Fact>
          </dl>
        </div>

        <div class="card">
          <h3 class="card__title">Báo tin (webhook)</h3>
          <dl class="facts">
            <Fact label="Nơi nhận">{webhook?.is_configured === true ? "Đã có" : "Chưa có"}</Fact>
            <Fact label="Đang chờ gửi">{webhook?.pending_delivery_count ?? 0}</Fact>
            <Fact label="Gửi lỗi">
              <span class={(webhook?.failed_delivery_count ?? 0) > 0 ? "text-bad" : ""}>{webhook?.failed_delivery_count ?? 0}</span>
            </Fact>
          </dl>
        </div>

        {status.is_draft_feature_ready !== false && <div class="card">
          <h3 class="card__title">Nháp</h3>
          <dl class="facts">
            <Fact label="Đang chờ duyệt">
              <span class={`pill pill--${pendingDraftCount > 0 ? "warn" : "neutral"}`}>{pendingDraftCount}</span>
            </Fact>
          </dl>
          <p class="muted small">Tin agent gửi được giữ lại chờ duyệt; chủ tài khoản gửi, sửa hoặc bỏ ở mục Nháp.</p>
          {onOpenDrafts !== undefined && (
            <div class="actions">
              <button type="button" class="button button--small" onClick={onOpenDrafts}>
                Mở Nháp
              </button>
            </div>
          )}
        </div>}
      </div>
    </section>
  );
}
