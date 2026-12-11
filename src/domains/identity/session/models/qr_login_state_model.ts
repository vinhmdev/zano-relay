/** Where a QR login started from the config UI stands (contract LoginState.login.status). */
export type QrLoginStatus = "idle" | "waiting_scan" | "scanned" | "succeeded" | "expired" | "failed";

/** A QR login of one instance as the config UI polls it. The PNG is kept in memory only while it can be scanned. */
export interface QrLoginState {
  status: QrLoginStatus;
  /** when the QR shown now was made (it is renewed about every 100 s) */
  qrRenewedAt: number | null;
  /** the display name Zalo reported when the code was scanned */
  scannedBy: string | null;
  /** why it failed or expired, in Vietnamese */
  reason: string | null;
  /** the account that logged in (Zalo uid) */
  ownId: string | null;
}

/** Another QR login of this instance is running (this process or another one holds `login.lock`). */
export class LoginInProgressError extends Error {
  override name = "LoginInProgressError";
}

/** A valid session exists and the caller did not ask to replace it (`force`). */
export class SessionStillValidError extends Error {
  override name = "SessionStillValidError";
}
