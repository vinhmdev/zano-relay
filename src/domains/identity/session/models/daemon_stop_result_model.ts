/**
 * What stopping the instance's background listener did, as Đăng xuất needs it (ADR-0008). `isStillRunning`: launchd
 * still had the job after the bootout and the wait, or could not say, so the daemon may still use (and refresh)
 * session.json. `isStopRequested`: the bootout was sent, so a listener kept by a refused logout may still stop.
 */
export interface DaemonStopResult {
  isRemoved: boolean;
  isStillRunning: boolean;
  isStopRequested: boolean;
  /** one Vietnamese line for the owner */
  message: string;
}

/**
 * The background listener did not stop, so logout kept session.json (review finding 1): deleting it under a running
 * daemon would let the daemon write it again, and the owner would think they were logged out.
 */
export class DaemonStillRunningError extends Error {
  override name = "DaemonStillRunningError";
}
