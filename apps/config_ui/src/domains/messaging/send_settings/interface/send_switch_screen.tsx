import { useEffect, useRef, useState } from "preact/hooks";
import type { SendSettings, SendSettingsApi } from "../models/send_settings_model.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";

export interface SendSwitchScreenProps {
  instance: string;
  sendSettingsApi: SendSettingsApi;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

/** What switching on does now; says so when no message would really go out yet (dry run, no allowed conversation; QA F3). */
function confirmText(isDryRun: boolean, allowlistCount: number): string {
  if (isDryRun) return "Đang chạy thử: agent gọi gửi được nhưng chưa có tin nào đi thật.";
  if (allowlistCount === 0) return "Chưa có hội thoại nào được phép gửi, nên agent vẫn chưa gửi được tới ai.";
  return `Agent sẽ gửi được tin thay chủ tài khoản tới ${allowlistCount} hội thoại được phép, ngay lập tức, kể cả agent đang chạy.`;
}

/**
 * The send switch "Cho phép gửi tin qua Zalo" (ADR-0010), at the top of Tổng quan: on/off with the current state,
 * saved as `send.enabled` in the instance's config.yaml. Turning it on asks once more on the card (never a browser
 * dialog); turning it off is immediate. Every agent reads it at its next write, so nothing restarts. What still stops a
 * real message when it is on (dry run, an empty allowlist) is said next to it.
 */
export function SendSwitchScreen({ instance, sendSettingsApi }: SendSwitchScreenProps) {
  const [settings, setSettings] = useState<SendSettings | null>(null);
  /** could not load (the page's own reload shows a stopped server); a refused save is `saveError`, an alert */
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const isMounted = useRef(true);
  const switchButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    isMounted.current = true;
    let isCancelled = false;
    setSettings(null);
    setError(null);
    setIsConfirming(false);
    sendSettingsApi.getSendSettings(instance).then(
      (loaded) => !isCancelled && setSettings(loaded),
      (failure: unknown) => !isCancelled && setError(messageOf(failure)),
    );
    return () => {
      isCancelled = true;
      isMounted.current = false;
    };
  }, [instance, sendSettingsApi]);

  // keyboard and screen-reader users land on the question when it opens, and back on the switch when it closes
  useEffect(() => {
    if (isConfirming) confirmButton.current?.focus();
    else if (wasConfirming.current) switchButton.current?.focus();
    wasConfirming.current = isConfirming;
  }, [isConfirming]);

  const save = (isEnabled: boolean): void => {
    setIsSaving(true);
    setSaveError(null);
    sendSettingsApi.setSendEnabled(instance, isEnabled).then(
      (next) => {
        if (!isMounted.current) return;
        setIsSaving(false);
        setIsConfirming(false);
        setSettings(next);
      },
      (failure: unknown) => {
        if (!isMounted.current) return;
        setIsSaving(false);
        setIsConfirming(false);
        setSaveError(messageOf(failure));
      },
    );
  };

  const isOn = settings?.is_send_enabled === true;
  const problem = settings?.config_problem ?? null;
  const allowlistCount = settings?.allowlist_count ?? 0;
  /** the instance's config.yaml, for every "change it in the file" hint (owner rule 12/12/2026: behind Chi tiết) */
  const fileItems: DetailItem[] = settings === null ? [] : [{ label: "File cấu hình", value: settings.config.config_file, copyLabel: "Sao chép đường dẫn" }];
  const toggle = (): void => {
    if (settings === null || isSaving) return;
    if (isOn) save(false);
    else setIsConfirming(true);
  };

  return (
    <div class={`card send-switch${isOn ? " send-switch--on" : ""}`} data-testid="send-switch-card">
      <div class="send-switch__head">
        <div class="send-switch__text">
          <h3 class="card__title" id="send-switch-label">
            Cho phép gửi tin qua Zalo
          </h3>
          <p class="muted small">Một công tắc cho mọi agent đã kết nối: gửi tin, gửi ảnh và tệp, thả cảm xúc, thu hồi, đánh dấu đã đọc.</p>
        </div>
        <div class="send-switch__control">
          <span class={`pill pill--${isOn ? "ok" : "neutral"}`} data-testid="send-switch-state">
            {settings === null ? "…" : isOn ? "Đang bật" : "Đang tắt"}
          </span>
          <button
            type="button"
            role="switch"
            ref={switchButton}
            class="switch"
            aria-checked={isOn}
            aria-labelledby="send-switch-label"
            disabled={settings === null || isSaving || problem !== null}
            onClick={toggle}
            data-testid="send-switch"
          >
            <span class="switch__knob" aria-hidden="true" />
          </button>
        </div>
      </div>

      {settings === null && error === null && <p class="muted">Đang tải…</p>}
      {settings !== null && problem === null && (
        <p class="small" data-testid="send-switch-meaning">
          {isOn
            ? `Agent gửi được tới ${allowlistCount} hội thoại được phép, tối đa ${settings.config.per_minute} tin mỗi phút và ${settings.config.per_hour} tin mỗi giờ.`
            : "Agent không gửi được gì: mỗi lần thử gửi đều bị từ chối và được ghi lại."}
        </p>
      )}

      {isConfirming && (
        <div class="notice notice--warn stack" role="alertdialog" aria-labelledby="send-switch-confirm" data-testid="send-switch-confirm">
          <p id="send-switch-confirm">
            <strong>Bật gửi tin qua Zalo?</strong> {confirmText(settings?.config.is_dry_run === true, allowlistCount)}
          </p>
          <div class="actions">
            <button type="button" ref={confirmButton} class="button button--primary" disabled={isSaving} onClick={() => save(true)}>
              {isSaving ? "Đang bật…" : "Bật gửi tin"}
            </button>
            <button type="button" class="button" disabled={isSaving} onClick={() => setIsConfirming(false)}>
              Huỷ
            </button>
          </div>
        </div>
      )}

      {settings !== null && isOn && settings.config.is_dry_run && (
        <div class="notice notice--warn small" data-testid="send-switch-dry-run">
          <p>Đang chạy thử: agent gọi gửi nhưng chưa có tin nào đi thật.</p>
          <DetailDisclosureScreen summary="Cách gửi thật" items={fileItems}>
            Trong file cấu hình, đổi send.dry_run thành false, rồi khởi động lại agent.
          </DetailDisclosureScreen>
        </div>
      )}
      {settings !== null && isOn && allowlistCount === 0 && (
        <div class="notice notice--warn small" data-testid="send-switch-empty-allowlist">
          <p>Chưa có hội thoại nào được phép gửi, nên agent chưa gửi được tới ai.</p>
          <DetailDisclosureScreen summary="Cách thêm hội thoại" items={fileItems}>
            Trong file cấu hình, thêm mã hội thoại (zalo_thread_id) vào send.allowlist, rồi khởi động lại agent.
          </DetailDisclosureScreen>
        </div>
      )}
      {problem !== null && (
        <div class="notice notice--bad small" data-testid="send-switch-problem">
          <p role="alert">Không đọc được file cấu hình, nên gửi tin đang bị chặn và chưa đổi được công tắc.</p>
          <DetailDisclosureScreen summary="Xem lỗi" items={[{ label: "Lỗi", value: problem, isCode: false }, ...fileItems]} />
        </div>
      )}
      {error !== null && <p class="notice notice--bad">{error}</p>}
      {saveError !== null && (
        <p class="notice notice--bad" role="alert">
          {saveError}
        </p>
      )}

      {settings !== null && (
        <div class="muted small">
          <p>Đổi là có hiệu lực ngay với mọi agent đang chạy, không cần khởi động lại.</p>
          <DetailDisclosureScreen
            items={[
              ...fileItems,
              { label: "Khoá trong file cấu hình", value: "send.enabled", canCopy: false },
              ...(settings.cli_command !== undefined ? [{ label: "Đổi bằng lệnh (chạy trong Terminal)", value: settings.cli_command, copyLabel: "Sao chép lệnh" }] : []),
            ]}
            summary="Chi tiết công tắc"
            testId="send-switch-details"
          />
        </div>
      )}
    </div>
  );
}
