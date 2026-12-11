import fs from "node:fs";
import path from "node:path";
import { PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import type { SessionVerdict } from "../models/session_check_model.ts";

const FILE_NAME = "session-check.json";

const fileOf = (dataDir: string): string => path.join(dataDir, FILE_NAME);

/** The last verdict, or null (none yet, or a file that cannot be read: a verdict is never worth an error). */
function read(dataDir: string): SessionVerdict | null {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(dataDir), "utf8")) as Partial<SessionVerdict>;
    if ((raw.verdict !== "accepted" && raw.verdict !== "refused") || typeof raw.at !== "number") return null;
    return { verdict: raw.verdict, at: raw.at, reason: typeof raw.reason === "string" ? raw.reason : null };
  } catch {
    return null;
  }
}

/** Replace the verdict (0600, like session.json beside it). Never throws: logging in matters more than the record. */
function write(dataDir: string, verdict: SessionVerdict): boolean {
  try {
    PrivateFileAdapter.writePrivateFile(fileOf(dataDir), `${JSON.stringify(verdict)}\n`);
    return true;
  } catch {
    return false;
  }
}

/**
 * `<data dir>/session-check.json`: what Zalo said the last time a process logged in with the saved session (QA F4).
 * Written by every login (daemon, listen, sync, the config UI, a QR login), read by status without logging in.
 */
export const SessionCheckRepository = { read, write, FILE_NAME } as const;
