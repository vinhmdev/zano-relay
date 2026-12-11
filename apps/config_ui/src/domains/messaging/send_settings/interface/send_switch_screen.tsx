import { useEffect, useRef, useState } from "preact/hooks";
import type { SendSettings, SendSettingsApi } from "../models/send_settings_model.ts";

export interface SendSwitchScreenProps {
  instance: string;
  sendSettingsApi: SendSettingsApi;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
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
          <p class="muted small">Công tắc chung cho mọi agent kết nối qua MCP: gửi tin, gửi ảnh và tệp, thả cảm xúc, thu hồi, đánh dấu đã đọc.</p>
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
            ? `Agent gửi được tới hội thoại trong send.allowlist (${allowlistCount} hội thoại), tối đa ${settings.config.per_minute} tin/phút và ${settings.config.per_hour} tin/giờ.`
            : "Agent không gửi được gì: mọi công cụ gửi đều bị từ chối và được ghi lại."}
        </p>
      )}

      {isConfirming && (
        <div class="notice notice--warn stack" role="alertdialog" aria-labelledby="send-switch-confirm" data-testid="send-switch-confirm">
          <p id="send-switch-confirm">
            <strong>Bật gửi tin qua Zalo?</strong> Agent sẽ gửi được tin thay bạn tới {allowlistCount} hội thoại trong send.allowlist, ngay lập tức,
            kể cả agent đang chạy.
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
        <p class="notice notice--warn small" data-testid="send-switch-dry-run">
          Đang chạy thử (send.dry_run: true): agent gọi gửi nhưng chưa có tin nào đi thật. Muốn gửi thật, đặt send.dry_run: false trong file bên dưới rồi khởi
          động lại agent.
        </p>
      )}
      {settings !== null && isOn && allowlistCount === 0 && (
        <p class="notice notice--warn small" data-testid="send-switch-empty-allowlist">
          send.allowlist đang trống nên agent chưa gửi được tới hội thoại nào. Thêm zalo_thread_id vào send.allowlist trong file bên dưới rồi khởi động lại
          agent.
        </p>
      )}
      {problem !== null && (
        <p class="notice notice--bad small" role="alert" data-testid="send-switch-problem">
          Không đọc được file cấu hình nên gửi tin đang bị chặn và công tắc chưa đổi được: {problem}
        </p>
      )}
      {error !== null && <p class="notice notice--bad">{error}</p>}
      {saveError !== null && (
        <p class="notice notice--bad" role="alert">
          {saveError}
        </p>
      )}

      {settings !== null && (
        <p class="muted small">
          Có hiệu lực ngay với mọi agent đang chạy, không cần khởi động lại. Lưu ở send.enabled trong{" "}
          <span class="mono wrap">{settings.config.config_file}</span>
          {settings.cli_command !== undefined && (
            <>
              ; đổi từ dòng lệnh: <code class="wrap">{settings.cli_command}</code>
            </>
          )}
          .
        </p>
      )}
    </div>
  );
}
