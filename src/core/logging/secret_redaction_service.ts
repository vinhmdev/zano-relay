/**
 * Redaction of secrets before anything reaches a log line or the terminal.
 * Session cookies, imei and encryption keys are equivalent to a password for the
 * Zalo account, so they are masked both as object keys and inside free text.
 * The webhook URL (`notify.webhook_url`) is a capability URL: whoever knows it can wake the
 * owner's bot. It is masked as a key, after a `webhook_url` label in text, and, once config is
 * loaded, wherever its exact text appears (registerSecretUrl).
 */

const SECRET_KEYS = new Set([
  "cookie",
  "cookies",
  "imei",
  "secretkey",
  "zpw_enk",
  "zpw_sek",
  "zpsid",
  "zlogin_session",
  "token",
  "access_token",
  "refresh_token",
  "value",
  "password",
  "cipherkey",
  "key",
  "authorization",
  "http_token",
  "webhook_url",
  "webhookurl",
]);

const MASK = "[REDACTED]";

/** Cookie-like `name=value` pairs and `key: value` secrets inside free text. */
const TEXT_PATTERNS: RegExp[] = [
  // an HTTP bearer credential anywhere in text, e.g. a logged request header or a pasted curl line
  /(\bBearer[ \t]+)([A-Za-z0-9._~+/=-]+)/gi,
  // an Authorization value with its scheme (Basic, Digest, …)
  /("?\bauthorization"?\s*[:=]\s*)("[^"]*"|[A-Za-z]+[ \t]+[^\s,;}"]+|[^\s,;}"]+)/gi,
  /(\b(?:zpw_sek|zpsid|zpdid|zlogin_session|zoaw_sek|__zi|__zi-legacy|_zlang)=)([^;\s"']+)/gi,
  /("?\b(?:imei|secretKey|zpw_enk|cookie|token|http_token|webhook_url|webhookUrl)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
];

/**
 * Secret URLs seen at runtime (the configured webhook URL), each with the texts to replace: the
 * full URL as written and as parsed (normalised), and its path + query alone (some errors print
 * only the request path). Process-wide on purpose: errors reach the terminal through several
 * paths (logger, `main`, launchd), and every one of them calls redactText.
 */
const secretTexts = new Map<string, string>();

/**
 * `https://host/[REDACTED]`: scheme and host stay readable (which service is being called), the
 * path, query, fragment and any user:password never are. An unparsable value is masked whole.
 */
function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}/${MASK}`;
  } catch {
    return MASK;
  }
}

/**
 * `https://host/…9f2c`: like maskUrl, plus the last four characters of the whole URL, so two secret URLs on one host
 * can be told apart (ADR-0007 §10). Never more than four characters of the secret part.
 */
function maskUrlWithTail(url: string): string {
  try {
    const u = new URL(url);
    const secret = `${u.pathname}${u.search}${u.hash}`;
    return secret.length > 8 ? `${u.protocol}//${u.host}/…${u.href.slice(-4)}` : `${u.protocol}//${u.host}/…`;
  } catch {
    return MASK;
  }
}

/** Mask this URL (and its path + query) in every later redactText call. Empty values are ignored. */
function registerSecretUrl(url: string): void {
  const raw = url.trim();
  if (!raw) return;
  const masked = maskUrl(raw);
  secretTexts.set(raw, masked);
  try {
    const u = new URL(raw);
    secretTexts.set(u.href, masked);
    const tail = `${u.pathname}${u.search}`;
    // a bare "/" or a short path is not a secret by itself and would mask unrelated text
    if (tail.length >= 8) secretTexts.set(tail, MASK);
  } catch {
    // unparsable: only the raw text is known
  }
}

function redactText(input: string): string {
  let out = input;
  // longest first, so a full URL is replaced before its own path
  for (const [secret, masked] of [...secretTexts].sort((a, b) => b[0].length - a[0].length)) out = out.split(secret).join(masked);
  for (const pattern of TEXT_PATTERNS) out = out.replace(pattern, `$1${MASK}`);
  return out;
}

function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[…]";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    if (value instanceof Error) {
      return { name: value.name, message: redactText(value.message) };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEYS.has(k.toLowerCase()) ? MASK : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

export const SecretRedactionService = { redact, redactText, maskUrl, maskUrlWithTail, registerSecretUrl } as const;
