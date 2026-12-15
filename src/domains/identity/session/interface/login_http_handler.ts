import { z } from "zod";
import type { LaunchdKnownState } from "../../../../core/process/launchd_adapter.ts";
import { ProductNameConfig } from "../../../../shared/config/product_name_config.ts";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import { ListAccountsUseCase } from "../../account/index.ts";
import { LoginInProgressError, SessionStillValidError, type QrLoginState } from "../models/qr_login_state_model.ts";
import type { SessionCheck } from "../models/session_check_model.ts";
import { CheckSessionUseCase } from "../usecases/check_session_usecase.ts";
import { LogoutUseCase } from "../usecases/logout_usecase.ts";
import { DaemonStillRunningError, type DaemonStopResult } from "../models/daemon_stop_result_model.ts";
import { RunQrLoginUseCase, type QrLoginDriver } from "../usecases/run_qr_login_usecase.ts";

const { json, parseBody } = UiResponseService;

export interface LoginHttpDeps {
  /** test seam: the QR login itself (default zca-js) */
  driver?: QrLoginDriver;
  /**
   * The instance's **own** launchd job (read-only; ADR-0007 §17: a job with the label that runs another config or data
   * dir is not loaded here, `isLabelUsedElsewhere`), and `launchctl kickstart -k` (null result = no launchd here)
   */
  launchdJob(ctx: UiInstanceContext): Promise<{ state: LaunchdKnownState | null; isLabelUsedElsewhere: boolean; isJobUnreadable: boolean }>;
  kickstart(label: string): Promise<{ code: number } | null>;
  /** whether Zalo accepts the saved session and the one login state (composed in bootstrap; QA F4) */
  loginState?(ctx: UiInstanceContext): Promise<Record<string, unknown>>;
  /** the session check status shows, for the no-force gate (composed in bootstrap; QA F4 nit) */
  sessionCheck?: (ctx: UiInstanceContext) => SessionCheck;
  /**
   * The background listener's autostart (ADR-0008, composed in bootstrap): `afterLogin` installs and starts the
   * instance's launchd job once a QR login here succeeded (so the page no longer offers a manual restart), and
   * `stopDaemon` stops and removes it before `POST /logout` deletes the session. Absent: no autostart (tests, or a
   * server without launchd), and logout only deletes the session.
   */
  autostart?: {
    afterLogin(ctx: UiInstanceContext): Promise<void>;
    stopDaemon(ctx: UiInstanceContext): Promise<DaemonStopResult>;
  };
}

const StartLogin = z.object({ force: z.boolean().default(false) }).strict();

/** The account in the instance's database, as the contract's Account. */
function accountOf(ctx: UiInstanceContext): { zalo_uid: string; display_name: string | null } | null {
  const a = ListAccountsUseCase.execute(ctx.db)[0];
  return a ? { zalo_uid: a.zaloUid, display_name: a.name } : null;
}

/** `session_backup_file` is always null: no copy of the old session is kept (owner decision 2026-12-11). */
const describeLogin = (s: QrLoginState): Record<string, unknown> => ({
  status: s.status, qr_renewed_at: s.qrRenewedAt, reason: s.reason, scanned_by: s.scannedBy, session_backup_file: null,
});

/**
 * Đăng nhập (ADR-0007 §11): GET/POST `/login`, GET `/login/qr` (PNG, only while waiting for a scan) and POST
 * `/daemon/restart` (`launchctl kickstart -k` of the instance's launchd job, offered after a login so the daemon reads
 * the new session). One QR login per instance at a time.
 */
function routes(deps: LoginHttpDeps): UiRoute[] {
  const logins = new Map<string, RunQrLoginUseCase>();
  const check = deps.sessionCheck;
  const loginOf = (ctx: UiInstanceContext): RunQrLoginUseCase => {
    let l = logins.get(ctx.name);
    if (!l) {
      l = new RunQrLoginUseCase(ctx.config.paths, ctx.db, ctx.log, {
        signal: ctx.signal, now: ctx.now, ...(deps.driver ? { driver: deps.driver } : {}),
        // the next sync logs in with the new session file; the background listener starts on it (ADR-0008)
        onSucceeded: () => {
          ctx.resetZalo();
          if (deps.autostart) ctx.track(deps.autostart.afterLogin(ctx));
        },
        ...(check ? { sessionCheck: () => check(ctx) } : {}),
      });
      logins.set(ctx.name, l);
    }
    return l;
  };
  const isInstalled = async (ctx: UiInstanceContext): Promise<boolean> => (await deps.launchdJob(ctx)).state?.loaded ?? false;
  const isRefused = (ctx: UiInstanceContext): boolean =>
    (check?.(ctx) ?? CheckSessionUseCase.check(ctx.config.paths.dataDir, ctx.config.paths.sessionFile)).state === "refused";
  const stateOf = async (ctx: UiInstanceContext): Promise<Record<string, unknown>> => ({
    session_state: CheckSessionUseCase.execute(ctx.config.paths.sessionFile),
    ...(await deps.loginState?.(ctx)),
    account: accountOf(ctx),
    login: describeLogin(loginOf(ctx).current()),
    // a daemon restarted on a session Zalo refused cannot log in: log in again first (QA f61147f finding 1); with the
    // autostart the login itself (re)starts the background listener, so there is nothing to offer (ADR-0008)
    can_restart_daemon: !deps.autostart && (await isInstalled(ctx)) && !isRefused(ctx),
  });

  return [
    { method: "GET", path: "/login", handle: async (_req, ctx) => json(await stateOf(ctx)) },
    {
      method: "POST", path: "/login", handle: async (req, ctx) => {
        const { force } = parseBody(StartLogin, req.body);
        const login = loginOf(ctx);
        try {
          login.start(force);
        } catch (err) {
          if (err instanceof LoginInProgressError) throw new UiHttpError(409, "login_in_progress", err.message);
          if (err instanceof SessionStillValidError) throw new UiHttpError(409, "session_valid_use_force", err.message);
          throw err;
        }
        const pending = login.pending();
        if (pending) ctx.track(pending);
        return json(await stateOf(ctx), 202);
      },
    },
    {
      method: "GET", path: "/login/qr", handle: (_req, ctx) => {
        const png = loginOf(ctx).qrPng();
        if (!png) throw new UiHttpError(404, "not_found", "Không có mã QR đang chờ quét (chưa bắt đầu đăng nhập, đã quét, hoặc đã hết hạn).");
        return { status: 200, binary: { body: png, contentType: "image/png" } };
      },
    },
    {
      // Đăng xuất (ADR-0008): the background listener stops and is removed, then session.json is deleted, and a sync or
      // phone pull this page runs on the session is stopped; the database stays. Refused while a QR login of this
      // instance runs (here or in the CLI).
      method: "POST", path: "/logout", handle: async (_req, ctx) => {
        if (loginOf(ctx).pending()) throw new UiHttpError(409, "login_in_progress", "Đang đăng nhập bằng mã QR: chờ xong hoặc hết hạn rồi mới đăng xuất.");
        let out: { hadSession: boolean; daemon: DaemonStopResult | null };
        try {
          out = await LogoutUseCase.execute(ctx.config.paths, async () => (await deps.autostart?.stopDaemon(ctx)) ?? null);
        } catch (err) {
          if (err instanceof LoginInProgressError) throw new UiHttpError(409, "login_in_progress", err.message);
          // launchd still runs the daemon: session.json stays, the page says so and the owner tries again (review finding 1)
          if (err instanceof DaemonStillRunningError) throw new UiHttpError(409, "busy", err.message);
          throw err;
        }
        const { hadSession, daemon } = out;
        logins.delete(ctx.name);
        // a sync or phone pull this page runs on the session stops now, not when it would have ended
        ctx.endSession();
        ctx.log.info(`Đăng xuất instance ${ctx.name}: ${hadSession ? "đã xoá phiên" : "không có phiên"}.`);
        return json({
          had_session: hadSession, is_daemon_removed: daemon?.isRemoved ?? false, daemon_message: daemon?.message ?? null,
          ...(await stateOf(ctx)),
        });
      },
    },
    {
      method: "POST", path: "/daemon/restart", handle: async (_req, ctx) => {
        const label = ctx.config.instance.launchdLabel;
        const job = await deps.launchdJob(ctx);
        if (job.isJobUnreadable) {
          // loaded, but which config it runs cannot be read: unknown, so never restarted (fail closed, ADR-0007 §17)
          throw new UiHttpError(409, "daemon_unknown", `Không đọc được nhãn launchd ${label} chạy config nào `
            + `(launchctl print lỗi hoặc không cho biết đủ tham số), nên không khởi động lại nó. Xem: launchctl print gui/$(id -u)/${label}`);
        }
        if (!job.state?.loaded) {
          // a job with this label that runs another config (another HOME, --config, --data-dir) is never touched (QA F1),
          // and never install advice: installing boots out whatever job holds the label (QA 51b7e43 finding 2). Otherwise
          // the advice is what the Nghe tin mới card offers in the same state (daemon_launchd_module describe): the CLI
          // daemon without launchd, a QR login without a usable session, else Bật lại (POST …/daemon/install, ADR-0008).
          const hasSession = CheckSessionUseCase.execute(ctx.config.paths.sessionFile) === "saved";
          throw new UiHttpError(409, "daemon_not_installed", job.isLabelUsedElsewhere
            ? `Tiến trình nền của instance này chưa được cài: nhãn launchd ${label} đang được một bản cài khác dùng (config hoặc thư mục dữ liệu `
              + `khác, vd. HOME khác), nên trang không đụng tới job đó. Xem: launchctl print gui/$(id -u)/${label}.`
            : job.state === null
              ? "Máy này không có launchd (nghe tin nền tự động chỉ có trên macOS), nên không có tiến trình nền nào để khởi động lại. "
                + `Chạy tay: ${ProductNameConfig.cliCommand("daemon", ctx.config.instance)}.`
              : !hasSession || isRefused(ctx)
                ? `Tiến trình nền (launchd ${label}) chưa được cài, nên không có gì để khởi động lại. Đăng nhập bằng mã QR trước: `
                  + "tiến trình nền tự cài khi đăng nhập xong."
                : `Tiến trình nền (launchd ${label}) chưa được cài, nên không có gì để khởi động lại. Bấm Bật lại ở thẻ Nghe tin mới để cài và chạy nó.`);
        }
        if (isRefused(ctx)) {
          // the rule of can_restart_daemon: a daemon restarted on a session Zalo refused cannot log in (QA 51b7e43)
          throw new UiHttpError(409, "session_refused", "Zalo đã từ chối phiên đã lưu, nên khởi động lại tiến trình nền không giúp được gì. "
            + "Đăng nhập lại bằng mã QR trước, rồi khởi động lại.");
        }
        const res = await deps.kickstart(label);
        if (!res || res.code !== 0) {
          throw new UiHttpError(409, "refused", `launchctl kickstart -k gui/<uid>/${label} không thành công (mã ${res?.code ?? "?"}). Xem log của daemon.`);
        }
        ctx.log.info(`Đã khởi động lại tiến trình nền ${label} (launchctl kickstart -k).`);
        const after = (await deps.launchdJob(ctx)).state;
        return json({ launchd_label: label, exit_code: res.code, running: after?.running ?? null, pid: after?.pid ?? null }, 202);
      },
    },
  ];
}

export const LoginHttpHandler = { routes } as const;
