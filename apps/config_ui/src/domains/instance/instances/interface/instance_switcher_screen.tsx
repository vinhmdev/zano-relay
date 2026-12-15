import { LoginStateFormatService } from "../../../../shared/format/login_state_format_service.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DaemonState, InstanceSummary } from "../models/instance_summary_model.ts";

export interface InstanceSwitcherScreenProps {
  instances: readonly InstanceSummary[];
  selectedName: string | null;
  onSelect: (name: string) => void;
}

export const DAEMON_LABELS: Record<DaemonState, string> = {
  running: "đang chạy",
  waiting: "đang chờ",
  stopped: "đã dừng",
  not_installed: "chưa cài",
  unknown: "không rõ",
};

export const DAEMON_TONES: Record<DaemonState, string> = {
  running: "ok",
  waiting: "warn",
  stopped: "bad",
  not_installed: "neutral",
  unknown: "neutral",
};

function optionLabel(item: InstanceSummary): string {
  const name = item.is_default ? `${item.name} (mặc định)` : item.name;
  if (!item.is_openable) return `${name} — không mở được`;
  const display = item.account?.display_name;
  const label = display === undefined || display === null ? name : `${name} — ${display}`;
  if (item.is_upgrade_needed === true) return `${label} — cần nâng cấp`;
  return item.login_state?.code === "logged_out" || item.session_check_state === "refused" ? `${label} — cần đăng nhập lại` : label;
}

/** Header switcher: every API path names its instance, so choosing one reloads every screen (ADR-0007 §2). */
export function InstanceSwitcherScreen({ instances, selectedName, onSelect }: InstanceSwitcherScreenProps) {
  const selected = instances.find((item) => item.name === selectedName) ?? null;
  const broken = instances.filter((item) => !item.is_openable);
  const daemonState = selected?.daemon_state ?? "unknown";
  const pendingDraftCount = selected?.pending_draft_count ?? 0;
  return (
    <div class="switcher">
      <label class="switcher__label">
        <span class="switcher__caption">Instance (mỗi instance một tài khoản Zalo)</span>
        <select
          class="switcher__select"
          value={selectedName ?? ""}
          onChange={(event) => onSelect(event.currentTarget.value)}
        >
          {instances.map((item) => (
            <option key={item.name} value={item.name} disabled={!item.is_openable}>
              {optionLabel(item)}
            </option>
          ))}
        </select>
      </label>
      {selected !== null && (
        <div class="switcher__meta">
          <span class={`dot dot--${DAEMON_TONES[daemonState]}`} title={`Tiến trình nền: ${DAEMON_LABELS[daemonState]}`}>
            Tiến trình nền: {DAEMON_LABELS[daemonState]}
          </span>
          {selected.login_state !== undefined && (
            <span class={`pill pill--${LoginStateFormatService.tone(selected.login_state)}`} data-testid="switcher-login-state">
              {selected.login_state.text}
            </span>
          )}
          {pendingDraftCount > 0 && <span class="pill pill--warn">Nháp chờ duyệt: {pendingDraftCount}</span>}
          {selected.account?.zalo_uid !== undefined && (
            <DetailDisclosureScreen
              kind="info"
              summary="Chi tiết instance"
              items={[
                { label: "Tên instance", value: selected.name },
                { label: "Mã tài khoản Zalo", value: selected.account.zalo_uid },
              ]}
            />
          )}
        </div>
      )}
      {broken.length > 0 && (
        <div class="switcher__broken">
          <span>{broken.length} instance không mở được (lỗi cấu hình).</span>
          <DetailDisclosureScreen
            summary="Xem lỗi"
            items={broken.map((item) => ({ label: `Instance “${item.name}”`, value: item.error ?? "Lỗi cấu hình.", isCode: false }))}
          />
        </div>
      )}
    </div>
  );
}
