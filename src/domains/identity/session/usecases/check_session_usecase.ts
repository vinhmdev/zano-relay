import { SessionCheckRepository } from "../adapters/session_check_repository.ts";
import { SessionFileRepository } from "../adapters/session_file_repository.ts";
import type { SessionCheck, SessionEvidence } from "../models/session_check_model.ts";
import { SessionExpiredError } from "../models/session_file_model.ts";
import type { SessionState } from "../models/session_state_model.ts";

/** Read the session file only (never Zalo): is a real session saved? Its content is never returned. */
function execute(sessionFile: string): SessionState {
  try {
    const s = SessionFileRepository.loadSession(sessionFile);
    if (!s) return "no_session";
    return SessionFileRepository.isFakeSession(s) ? "fake" : "saved";
  } catch (err) {
    if (err instanceof SessionExpiredError) return "invalid";
    throw err;
  }
}

/** Incident reasons that mean Zalo ended the session itself: log in again (ADR-0004 advice). */
const REFUSING_REASONS = new Set(["login_failed", "kicked", "no_session"]);

/**
 * Does Zalo accept the saved session (QA F4)? Never logs in: it reads session.json (its `savedAt`), the last verdict
 * a login got (session-check.json, written by every login with the saved session) and the caller's other evidence.
 * A refusal counts only when it came after the session was saved, and is cleared only by a newer success: a newer
 * session saved, a login accepted, or the listener connected after it.
 */
function check(dataDir: string, sessionFile: string, evidence: SessionEvidence = {}): SessionCheck {
  const none = { refusedAt: null, refusedReason: null, acceptedAt: null };
  let savedAt: number;
  try {
    const s = SessionFileRepository.loadSession(sessionFile);
    if (!s || SessionFileRepository.isFakeSession(s)) return { state: "missing", ...none };
    savedAt = s.savedAt;
  } catch (err) {
    if (err instanceof SessionExpiredError) return { state: "missing", ...none };
    throw err;
  }
  const verdict = SessionCheckRepository.read(dataDir);
  const refusal = [
    ...(verdict?.verdict === "refused" ? [{ at: verdict.at, reason: verdict.reason ?? "login_failed" }] : []),
    ...(evidence.refusals ?? []).filter((r) => REFUSING_REASONS.has(r.reason)),
  ].filter((r) => r.at >= savedAt).sort((a, b) => b.at - a.at)[0];
  const accepts = [...(verdict?.verdict === "accepted" ? [verdict.at] : []), ...(evidence.acceptedAt ?? [])];
  const acceptedAt = accepts.length > 0 ? Math.max(...accepts) : null;
  if (refusal && (acceptedAt === null || refusal.at > acceptedAt)) return { state: "refused", refusedAt: refusal.at, refusedReason: refusal.reason, acceptedAt: null };
  if (acceptedAt !== null) return { state: "valid", ...none, acceptedAt };
  return { state: "unknown", ...none };
}

/** A QR login just got this session from Zalo: it is accepted (the earlier refusal, if any, is over). */
function recordQrLogin(dataDir: string, at: number = Date.now()): void {
  SessionCheckRepository.write(dataDir, { verdict: "accepted", at, reason: null });
}

export const CheckSessionUseCase = { execute, check, recordQrLogin } as const;
