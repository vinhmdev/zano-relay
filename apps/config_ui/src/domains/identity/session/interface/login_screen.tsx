import { useEffect, useRef, useState } from "preact/hooks";
import { ApiRequestError } from "../../../../core/http/api_client_adapter.ts";
import { DateTimeFormatService } from "../../../../shared/format/date_time_format_service.ts";
import { LoginStateFormatService } from "../../../../shared/format/login_state_format_service.ts";
import type { DaemonRestartResult, LoginApi, LoginState, LoginStatus, LogoutResult, SessionCheckState, SessionFileState } from "../models/login_state_model.ts";
import { LOGIN_TERMINAL_STATUSES } from "../models/login_state_model.ts";
import { DetailDisclosureScreen } from "../../../../shared/interface/detail_disclosure_screen.tsx";
import type { DetailItem } from "../../../../shared/interface/detail_disclosure_screen.tsx";

export interface LoginScreenProps {
  instance: string;
  loginApi: LoginApi;
  /** GET …/login every 2 s while a login runs (ADR-0007 §11). */
  pollIntervalMs?: number;
  /** The login state may have changed: a QR login succeeded or the daemon was restarted (QA F4). */
  onSessionChanged?: () => void;
  /** GET …/login this often once no login runs, and when the tab becomes visible again (QA 51b7e43 finding 5). */
  statusCheckIntervalMs?: number;
}

const SESSION_LABELS: Record<SessionFileState, string> = {
  // only the file: never "Đã đăng nhập" from it alone (QA F4)
  saved: "Có phiên đã lưu",
  no_session: "Chưa đăng nhập",
  fake: "Phiên giả (chạy thử)",
  invalid: "Phiên hỏng, cần đăng nhập lại",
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

function sessionBadge(state: LoginState): { label: string; tone: string } {
  // the server's one state (QA F4): never "logged in" from the file alone
  if (state.login_state !== undefined) return { label: state.login_state.text, tone: LoginStateFormatService.tone(state.login_state) };
  const check = state.session_check_state;
  if (check !== undefined && check !== "missing") return CHECK_LABELS[check];
  return { label: SESSION_LABELS[state.session_state], tone: state.session_state === "saved" ? "ok" : "warn" };
}

function restartText(result: DaemonRestartResult): string {
  if (result.running === true) return "Đã khởi động lại tiến trình nền, đang chạy với phiên mới.";
  return "Đã yêu cầu khởi động lại tiến trình nền; nó đang khởi động, xem Tổng quan sau vài giây.";
}

/** The launchd label, pid and exit code of a restart: technical, behind Chi tiết (owner rule 12/12/2026). */
function restartItems(result: DaemonRestartResult): DetailItem[] {
  return [
    ...(result.launchd_label !== null && result.launchd_label !== undefined ? [{ label: "Tên dịch vụ trong launchd", value: result.launchd_label }] : []),
    ...(typeof result.pid === "number" ? [{ label: "Mã tiến trình (pid)", value: String(result.pid), canCopy: false }] : []),
    ...(result.running !== true && result.exit_code !== null && result.exit_code !== undefined
      ? [{ label: "Mã kết quả của launchctl", value: String(result.exit_code), canCopy: false }]
      : []),
  ];
}

const STATUS_LABELS: Record<LoginStatus, string> = {
  idle: "Chưa bắt đầu",
  waiting_scan: "Đang chờ quét mã",
  scanned: "Đã quét, chờ xác nhận trên điện thoại",
  succeeded: "Đăng nhập thành công",
  expired: "Mã QR đã hết hạn",
  failed: "Đăng nhập thất bại",
};

const STATUS_TONES: Record<LoginStatus, string> = {
  idle: "neutral",
  waiting_scan: "info",
  scanned: "info",
  succeeded: "ok",
  expired: "warn",
  failed: "bad",
};

type RestartResult = { kind: "requested"; result: DaemonRestartResult } | { kind: "error"; message: string } | null;

/** Đăng xuất (ADR-0008): asked once, then running, then what the server did. */
type LogoutStep = { kind: "idle" } | { kind: "confirm" } | { kind: "running" } | { kind: "done"; result: LogoutResult } | { kind: "error"; message: string };

function logoutText(result: LogoutResult): string {
  const session = result.had_session ? "Đã đăng xuất và xoá phiên Zalo đã lưu." : "Không có phiên đã lưu để xoá.";
  return [session, result.daemon_message, "Tin nhắn đã lưu vẫn còn."].filter((part) => part !== null && part !== "").join(" ");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Đã có lỗi không rõ.";
}

/** Đăng nhập: the Zalo QR in the page, live status, regenerate, then the daemon restart (ADR-0007 §11). */
export function LoginScreen({ instance, loginApi, pollIntervalMs = 2000, onSessionChanged, statusCheckIntervalMs = 15_000 }: LoginScreenProps) {
  const [loginState, setLoginState] = useState<LoginState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isForceAsked, setIsForceAsked] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [restartResult, setRestartResult] = useState<RestartResult>(null);
  const [isRestarting, setIsRestarting] = useState(false);
  const [logoutStep, setLogoutStep] = useState<LogoutStep>({ kind: "idle" });
  const isMounted = useRef(true);
  /** a login ran in this page (not one that had already succeeded before it opened): its success restarts the daemon */
  const sawLoginRun = useRef(false);
  const hasAutoRestarted = useRef(false);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  useEffect(() => {
    loginApi.getLoginState(instance).then(
      (state) => isMounted.current && setLoginState(state),
      (error: unknown) => isMounted.current && setLoadError(messageOf(error)),
    );
  }, [instance, loginApi]);

  const status = loginState?.login.status ?? null;
  const isPolling = status !== null && !LOGIN_TERMINAL_STATUSES.includes(status);

  // Poll while the login runs; stops on a terminal status and on unmount (the cleanup clears the pending timer).
  useEffect(() => {
    if (!isPolling) return undefined;
    let isCancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      timer = setTimeout(() => {
        loginApi.getLoginState(instance).then(
          (state) => {
            if (isCancelled) return;
            setLoginState(state);
            setLoadError(null);
          },
          (error: unknown) => {
            if (isCancelled) return;
            setLoadError(messageOf(error));
            if (!(error instanceof ApiRequestError && error.status === 401)) tick();
          },
        );
      }, pollIntervalMs);
    };
    tick();
    return () => {
      isCancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [isPolling, loginState, instance, loginApi, pollIntervalMs]);

  // Once no login runs, re-read the state now and then and when the tab is shown again, so a session Zalo refuses while
  // the owner stays here shows up without a tab switch; a changed login state reloads the switcher too (QA 51b7e43 finding 5).
  const hasState = loginState !== null;
  const loginCode = loginState?.login_state?.code ?? null;
  const loginCodeRef = useRef(loginCode);
  loginCodeRef.current = loginCode;
  useEffect(() => {
    if (!hasState || isPolling) return undefined;
    let isCancelled = false;
    const refresh = (): void => {
      loginApi.getLoginState(instance).then(
        (state) => {
          if (isCancelled) return;
          const isChanged = (state.login_state?.code ?? null) !== loginCodeRef.current;
          setLoginState(state);
          if (isChanged) onSessionChanged?.();
        },
        () => undefined,
      );
    };
    const timer = setInterval(refresh, statusCheckIntervalMs);
    const onVisible = (): void => {
      if (globalThis.document?.visibilityState === "visible") refresh();
    };
    globalThis.document?.addEventListener("visibilitychange", onVisible);
    return () => {
      isCancelled = true;
      clearInterval(timer);
      globalThis.document?.removeEventListener("visibilitychange", onVisible);
    };
  }, [hasState, isPolling, instance, loginApi, statusCheckIntervalMs]);

  // Fetch the QR while waiting for a scan, again whenever the server renews it.
  const qrRenewedAt = loginState?.login.qr_renewed_at ?? null;
  useEffect(() => {
    if (status !== "waiting_scan") {
      setQrDataUrl(null);
      return undefined;
    }
    let isCancelled = false;
    loginApi.getQrDataUrl(instance).then(
      (dataUrl) => {
        if (isCancelled) return;
        setQrDataUrl(dataUrl);
        setQrError(null);
      },
      (error: unknown) => !isCancelled && setQrError(messageOf(error)),
    );
    return () => {
      isCancelled = true;
    };
  }, [status, qrRenewedAt, instance, loginApi]);

  const startLogin = (isForced: boolean): void => {
    setIsStarting(true);
    setActionError(null);
    setRestartResult(null);
    loginApi.startLogin(instance, isForced).then(
      (state) => {
        if (!isMounted.current) return;
        setIsForceAsked(false);
        setLoginState(state);
        setIsStarting(false);
      },
      (error: unknown) => {
        if (!isMounted.current) return;
        setIsStarting(false);
        if (error instanceof ApiRequestError && error.code === "session_valid_use_force") {
          setIsForceAsked(true);
          return;
        }
        if (error instanceof ApiRequestError && error.code === "login_in_progress") {
          loginApi.getLoginState(instance).then((state) => isMounted.current && setLoginState(state), () => undefined);
        }
        setActionError(messageOf(error));
      },
    );
  };

  const restartDaemon = (): void => {
    setIsRestarting(true);
    loginApi.restartDaemon(instance).then(
      (result) => {
        if (!isMounted.current) return;
        setIsRestarting(false);
        setRestartResult({ kind: "requested", result });
        onSessionChanged?.();
        // the card above shows the daemon's part of the login state too
        loginApi.getLoginState(instance).then((state) => isMounted.current && setLoginState(state), () => undefined);
      },
      (error: unknown) => {
        if (!isMounted.current) return;
        setIsRestarting(false);
        setRestartResult({ kind: "error", message: messageOf(error) });
      },
    );
  };

  const logout = (): void => {
    setLogoutStep({ kind: "running" });
    setActionError(null);
    setRestartResult(null);
    loginApi.logout(instance).then(
      (result) => {
        if (!isMounted.current) return;
        setLogoutStep({ kind: "done", result });
        setLoginState(result);
        onSessionChanged?.();
      },
      (error: unknown) => isMounted.current && setLogoutStep({ kind: "error", message: messageOf(error) }),
    );
  };

  // A succeeded login changed the saved session: whoever shows the login state elsewhere reloads it.
  useEffect(() => {
    if (status === "succeeded") onSessionChanged?.();
    // once per change of status; a new callback identity is not a new login
  }, [status]);

  // After a login that ran in this page succeeds, restart the daemon at once so it uses the new session (QA F4).
  if (status === "waiting_scan" || status === "scanned") sawLoginRun.current = true;
  const canRestart = loginState?.can_restart_daemon === true;
  useEffect(() => {
    if (status !== "succeeded" || !sawLoginRun.current || !canRestart || hasAutoRestarted.current) return;
    hasAutoRestarted.current = true;
    restartDaemon();
    // restartDaemon is recreated each render; the refs make this run once per login
  }, [status, canRestart]);

  if (loginState === null) {
    return (
      <section class="screen" aria-busy={loadError === null}>
        <h2 class="screen__title">Đăng nhập</h2>
        {loadError === null ? <p class="muted">Đang tải…</p> : <p class="notice notice--bad">{loadError}</p>}
      </section>
    );
  }

  const isLoggedIn = loginState.session_state === "saved";
  const isRefused = loginState.login_state?.code === "logged_out" || loginState.session_check_state === "refused";
  // the session check wins over a past result: a login that succeeded before Zalo refused the session is over (QA f61147f finding 1)
  const loginStatus = isRefused && loginState.login.status === "succeeded" ? "idle" : loginState.login.status;
  const account = loginState.account ?? null;
  const badge = sessionBadge(loginState);

  return (
    <section class="screen">
      <h2 class="screen__title">Đăng nhập</h2>

      <div class="card">
        <h3 class="card__title">Phiên Zalo</h3>
        <dl class="facts">
          <div class="facts__row">
            <dt>Trạng thái</dt>
            <dd>
              <span class={`pill pill--${badge.tone}`} data-testid="session-state">
                {badge.label}
              </span>
            </dd>
          </div>
          <div class="facts__row">
            <dt>Tài khoản</dt>
            <dd>
              {account?.display_name ?? "—"}
              {account?.zalo_uid !== undefined && (
                <DetailDisclosureScreen kind="info" summary="Mã tài khoản Zalo" items={[{ label: "Mã tài khoản Zalo", value: account.zalo_uid }]} />
              )}
            </dd>
          </div>
        </dl>
      </div>

      {isRefused && loginStatus === "idle" && (
        <div class="notice notice--bad stack" role="alert">
          <p>
            <strong>Cần đăng nhập lại.</strong> Zalo đã huỷ phiên đã lưu (bị đăng xuất hoặc hết hạn) lúc{" "}
            {DateTimeFormatService.formatAt(loginState.session_refused_at)}; tiến trình nền không vào được Zalo.
          </p>
          <div class="actions">
            <button type="button" class="button button--primary" disabled={isStarting} onClick={() => startLogin(true)}>
              {isStarting ? "Đang bắt đầu…" : "Đăng nhập lại bằng mã QR"}
            </button>
          </div>
        </div>
      )}

      <div class="card">
        <h3 class="card__title">Đăng nhập bằng mã QR</h3>
        <p class="login__status" aria-live="polite">
          <span class={`pill pill--${STATUS_TONES[loginStatus]}`} data-testid="login-status">
            {STATUS_LABELS[loginStatus]}
          </span>
        </p>

        {loginStatus === "waiting_scan" && (
          <div class="login__qr-block">
            <div class="login__qr-frame">
              {qrDataUrl === null ? (
                <span class="muted">{qrError ?? "Đang lấy mã QR…"}</span>
              ) : (
                <img class="login__qr" src={qrDataUrl} alt="Mã QR đăng nhập Zalo" width={240} height={240} />
              )}
            </div>
            <ol class="login__steps">
              <li>Mở Zalo trên điện thoại.</li>
              <li>
                Bấm biểu tượng <strong>Quét mã QR</strong> rồi quét mã bên cạnh.
              </li>
              <li>Bấm xác nhận đăng nhập trên điện thoại.</li>
            </ol>
            <p class="muted small">Mã tự làm mới khoảng mỗi 100 giây; trang tự cập nhật.</p>
          </div>
        )}

        {loginStatus === "scanned" && (
          <p class="notice notice--info">
            Đã quét mã{typeof loginState.login.scanned_by === "string" && loginState.login.scanned_by !== "" ? ` bằng tài khoản ${loginState.login.scanned_by}` : ""}.
            Hãy bấm xác nhận đăng nhập trên điện thoại.
          </p>
        )}

        {loginStatus === "succeeded" && (
          <div class="stack">
            <p class="notice notice--ok">
              Đăng nhập thành công{typeof account?.display_name === "string" ? ` với tài khoản ${account.display_name}` : ""}.
            </p>
            {!canRestart && (
              <p class="muted small" data-testid="listener-autostart-note">
                Nghe tin nhắn mới tự bật và chạy ngầm, kể cả khi đóng trang này. Xem ở thẻ Nghe tin mới trong Tổng quan.
              </p>
            )}
            {canRestart && restartResult?.kind !== "requested" && (
              <div class="stack">
                <p>{isRestarting ? "Đang khởi động lại tiến trình nền để dùng phiên mới…" : "Tiến trình nền cần khởi động lại để dùng phiên mới."}</p>
                <div class="actions">
                  <button type="button" class="button button--primary" disabled={isRestarting} onClick={restartDaemon}>
                    {isRestarting ? "Đang gửi yêu cầu…" : "Khởi động lại tiến trình nền"}
                  </button>
                </div>
              </div>
            )}
            {restartResult?.kind === "requested" && (
              <div class="notice notice--ok stack">
                {/* only the sentence is live; the details beside it are not read out again when opened (review b9d0863 #10) */}
                <p role="status">{restartText(restartResult.result)}</p>
                {restartItems(restartResult.result).length > 0 && (
                  <DetailDisclosureScreen summary="Chi tiết khởi động lại" items={restartItems(restartResult.result)} />
                )}
              </div>
            )}
            {restartResult?.kind === "error" && (
              <p class="notice notice--bad" role="alert">
                Không khởi động lại được: {restartResult.message}
              </p>
            )}
          </div>
        )}

        {loginStatus === "expired" && (
          <div class="stack">
            <p class="notice notice--warn">Mã QR đã hết hạn trước khi được quét.</p>
            <div class="actions">
              <button type="button" class="button button--primary" disabled={isStarting} onClick={() => startLogin(isLoggedIn)}>
                {isStarting ? "Đang tạo mã…" : "Tạo mã mới"}
              </button>
            </div>
          </div>
        )}

        {loginStatus === "failed" && (
          <div class="stack">
            <p class="notice notice--bad">{loginState.login.reason ?? "Đăng nhập không thành công."}</p>
            <div class="actions">
              <button type="button" class="button button--primary" disabled={isStarting} onClick={() => startLogin(isLoggedIn)}>
                Thử lại
              </button>
            </div>
          </div>
        )}

        {loginStatus === "idle" && !isForceAsked && !isRefused && (
          <div class="actions">
            <button type="button" class="button button--primary" disabled={isStarting} onClick={() => startLogin(false)}>
              {isStarting ? "Đang bắt đầu…" : isLoggedIn ? "Đăng nhập lại" : "Đăng nhập bằng mã QR"}
            </button>
          </div>
        )}

        {isForceAsked && (
          <div class="notice notice--warn stack" role="alert">
            <p>
              Tài khoản đang đăng nhập. Đăng nhập lại có thể làm tiến trình nền mất phiên Zalo hiện tại; sau đó cần khởi động
              lại tiến trình nền.
            </p>
            <div class="actions">
              <button type="button" class="button button--danger" disabled={isStarting} onClick={() => startLogin(true)}>
                Vẫn đăng nhập lại
              </button>
              <button type="button" class="button" onClick={() => setIsForceAsked(false)}>
                Thôi
              </button>
            </div>
          </div>
        )}

        {actionError !== null && (
          <p class="notice notice--bad" role="alert">
            {actionError}
          </p>
        )}
        {loadError !== null && <p class="notice notice--bad">{loadError}</p>}
      </div>

      {((isLoggedIn && !isPolling) || logoutStep.kind === "done") && (
        <div class="card" data-testid="logout-card">
          <h3 class="card__title">Đăng xuất</h3>
          {logoutStep.kind === "done" ? (
            <p class="notice notice--ok" role="status">
              {logoutText(logoutStep.result)}
            </p>
          ) : logoutStep.kind === "confirm" || logoutStep.kind === "running" ? (
            <div class="notice notice--warn stack" role="alert">
              <p>Đăng xuất sẽ dừng nghe tin nhắn mới và xoá phiên Zalo trên máy này. Tin nhắn đã lưu vẫn còn; muốn dùng lại thì quét mã QR.</p>
              <div class="actions">
                <button type="button" class="button button--danger" disabled={logoutStep.kind === "running"} onClick={logout}>
                  {logoutStep.kind === "running" ? "Đang đăng xuất…" : "Vẫn đăng xuất"}
                </button>
                <button type="button" class="button" disabled={logoutStep.kind === "running"} onClick={() => setLogoutStep({ kind: "idle" })}>
                  Thôi
                </button>
              </div>
            </div>
          ) : (
            <div class="stack">
              <p class="muted small">Dừng nghe tin nhắn mới và xoá phiên Zalo trên máy này.</p>
              <div class="actions">
                <button type="button" class="button" onClick={() => setLogoutStep({ kind: "confirm" })}>
                  Đăng xuất
                </button>
              </div>
            </div>
          )}
          {logoutStep.kind === "error" && (
            <p class="notice notice--bad" role="alert">
              Không đăng xuất được: {logoutStep.message}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
