import { useEffect, useRef, useState } from "preact/hooks";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import type { ListenerApi, ListenerState, ListenerStatus } from "../models/listener_status_model.ts";
import { ListenerBuildNoticeScreen } from "./listener_build_notice_screen.tsx";

export interface ListenerStatusScreenProps {
  instance: string;
  listenerApi: ListenerApi;
  /** how often the card re-reads launchd and the lease (default 5 s) */
  pollIntervalMs?: number;
}

const BADGES: Record<ListenerState, { label: string; tone: string }> = {
  listening: { label: "Đang nghe tin", tone: "ok" },
  starting: { label: "Đang khởi động", tone: "warn" },
  waiting: { label: "Đang chờ", tone: "warn" },
  stopped: { label: "Đã dừng", tone: "bad" },
  not_installed: { label: "Chưa bật", tone: "bad" },
  needs_login: { label: "Cần đăng nhập", tone: "warn" },
  label_used_elsewhere: { label: "Bản cài khác", tone: "neutral" },
  unknown: { label: "Không rõ", tone: "neutral" },
  unsupported: { label: "Không hỗ trợ", tone: "neutral" },
};

/** States in which the card offers Bật lại (the listener should run but does not). */
const NEEDS_RESTART: readonly ListenerState[] = ["stopped", "not_installed"];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

/**
 * The background listener card (ADR-0008): "Đang nghe tin" with when the last message arrived, or what is wrong and a
 * "Bật lại" button. It never offers to stop or disable the listener: only Đăng xuất does that.
 */
export function ListenerStatusScreen({ instance, listenerApi, pollIntervalMs = 5_000 }: ListenerStatusScreenProps) {
  const [status, setStatus] = useState<ListenerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isRestarting, setIsRestarting] = useState(false);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    let isCancelled = false;
    setStatus(null);
    const load = (): void => {
      listenerApi.getListenerStatus(instance).then(
        (loaded) => {
          if (isCancelled) return;
          setStatus(loaded);
          setError(null);
        },
        (failure: unknown) => !isCancelled && setError(messageOf(failure)),
      );
    };
    load();
    const timer = setInterval(load, pollIntervalMs);
    return () => {
      isCancelled = true;
      isMounted.current = false;
      clearInterval(timer);
    };
  }, [instance, listenerApi, pollIntervalMs]);

  const restart = (): void => {
    setIsRestarting(true);
    setError(null);
    listenerApi.reinstallListener(instance).then(
      (next) => {
        if (!isMounted.current) return;
        setIsRestarting(false);
        setStatus(next);
      },
      (failure: unknown) => {
        if (!isMounted.current) return;
        setIsRestarting(false);
        setError(messageOf(failure));
      },
    );
  };

  const badge = status === null ? null : BADGES[status.state];
  return (
    <div class="card" data-testid="listener-card">
      <h3 class="card__title">Nghe tin mới</h3>
      {status === null && error === null && <p class="muted">Đang tải…</p>}
      {status !== null && badge !== null && (
        <div class="stack">
          <p>
            <span class={`pill pill--${badge.tone}`} data-testid="listener-state">
              {badge.label}
            </span>
          </p>
          {status.state === "listening" ? (
            <p class="small" data-testid="listener-last-message">
              {status.last_message_at === null
                ? "Chưa nhận tin nào từ khi bật."
                : `Tin cuối nhận lúc ${DateTimeFormatService.formatAt(status.last_message_at)} (${DateTimeFormatService.formatAgo(status.last_message_at)}).`}
            </p>
          ) : (
            <p class={`small${NEEDS_RESTART.includes(status.state) ? " text-bad" : ""}`} role={NEEDS_RESTART.includes(status.state) ? "alert" : undefined}>
              {status.message}
            </p>
          )}
          {status.state === "listening" && <p class="muted small">{status.message}</p>}
          <ListenerBuildNoticeScreen status={status} isRestarting={isRestarting} onRestart={restart}>
            Tin mới vẫn được lưu, nhưng vài thay đổi trên trang có thể chưa có tác dụng với nó.
          </ListenerBuildNoticeScreen>
          {NEEDS_RESTART.includes(status.state) && status.can_reinstall && (
            <div class="actions">
              <button type="button" class="button button--primary" disabled={isRestarting} onClick={restart}>
                {isRestarting ? "Đang bật…" : "Bật lại"}
              </button>
            </div>
          )}
        </div>
      )}
      {error !== null && (
        <p class="notice notice--bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
