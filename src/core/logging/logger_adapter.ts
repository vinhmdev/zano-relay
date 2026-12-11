import { SecretRedactionService } from "./secret_redaction_service.ts";

const { redact, redactText } = SecretRedactionService;

export type LogLevel = "debug" | "info" | "warn" | "error";
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, meta?: unknown): void;
  info(msg: string, meta?: unknown): void;
  warn(msg: string, meta?: unknown): void;
  error(msg: string, meta?: unknown): void;
}

/** Logs to stderr (stdout stays clean for `export`/`stats --json`), always redacted. */
function createLogger(level: LogLevel = "info", sink: (line: string) => void = (l) => process.stderr.write(l + "\n")): Logger {
  const write = (lvl: LogLevel, msg: string, meta?: unknown) => {
    if (ORDER[lvl] < ORDER[level]) return;
    const ts = new Date().toISOString();
    let line = `${ts} ${lvl.toUpperCase().padEnd(5)} ${redactText(msg)}`;
    if (meta !== undefined) line += " " + JSON.stringify(redact(meta));
    sink(line);
  };
  return {
    debug: (m, x) => write("debug", m, x),
    info: (m, x) => write("info", m, x),
    warn: (m, x) => write("warn", m, x),
    error: (m, x) => write("error", m, x),
  };
}

const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

/** Redacting stderr logger. */
export const LoggerAdapter = { createLogger, silentLogger } as const;
