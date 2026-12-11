/**
 * The one login state the server computes for every surface (contract LoginStateView, QA F4: the same text as
 * `zano-relay instance status`), and the badge tone the page gives each code. Pure.
 */
export type LoginStateCode =
  | "not_logged_in"
  | "logged_out"
  | "connected"
  | "running_not_connected"
  | "saved_stopped"
  | "saved_not_installed"
  | "saved_unknown";

export interface LoginStateView {
  code: LoginStateCode;
  text: string;
  refused_at?: number | null;
}

const TONES: Record<LoginStateCode, "ok" | "warn" | "bad" | "neutral"> = {
  connected: "ok",
  logged_out: "bad",
  not_logged_in: "warn",
  running_not_connected: "warn",
  saved_stopped: "warn",
  saved_not_installed: "neutral",
  saved_unknown: "neutral",
};

export const LoginStateFormatService = {
  /** pill tone: only a connected listener is green; refused by Zalo is red */
  tone(state: LoginStateView): string {
    return TONES[state.code];
  },
};
