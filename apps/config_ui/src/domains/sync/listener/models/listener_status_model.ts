/** The background listener of one instance (contract DaemonListenerStatus, ADR-0008). */
export type ListenerState =
  | "listening" | "starting" | "waiting" | "stopped" | "not_installed" | "needs_login" | "label_used_elsewhere" | "unknown" | "unsupported";

export interface ListenerStatus {
  launchd_label: string;
  state: ListenerState;
  /** Vietnamese, from the server: what is happening and what to do */
  message: string;
  is_autostart: boolean;
  pid: number | null;
  last_exit_code: number | null;
  lease_holder: "daemon" | "listen" | "phone_sync" | null;
  lease_heartbeat_age_ms: number | null;
  last_message_at: number | null;
  can_reinstall: boolean;
  /** the build that listens now, against the page's; null: nothing listens */
  running_build: "current" | "older" | "newer" | "unknown" | null;
  /** how the owner moves the listener to the page's build */
  update_by: "reinstall" | "login" | "make" | "stop_other" | null;
  /** the Terminal command of `make` */
  update_command: string | null;
}

/** What the listener card needs from the server; ListenerApiAdapter implements it. There is no stop. */
export interface ListenerApi {
  getListenerStatus(instance: string): Promise<ListenerStatus>;
  /** Bật lại: reinstall and start; 409 session_refused / daemon_not_installed / daemon_unknown / refused. */
  reinstallListener(instance: string): Promise<ListenerStatus>;
}
