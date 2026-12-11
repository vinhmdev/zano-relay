import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";

/**
 * What came back from one POST: an HTTP status, or no response at all. `aborted`: the caller's stop
 * signal ended it (the process is stopping), which says nothing about the receiver.
 */
export type WebhookHttpResult =
  | { kind: "response"; httpStatus: number; retryAfter: string | null }
  | { kind: "no_response"; timedOut: boolean; aborted: boolean; error: string };

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const USER_AGENT = "zano-relay-webhook/0.1";

/** The error text without the URL: the cause chain of a fetch error can repeat it. */
function describeError(err: unknown, url: string): string {
  const parts: string[] = [];
  for (let e: unknown = err, depth = 0; e && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const msg = (e as { message?: unknown }).message;
    const code = (e as { code?: unknown }).code;
    parts.push([typeof code === "string" ? code : null, typeof msg === "string" ? msg : typeof e === "string" ? e : "lỗi không rõ"].filter(Boolean).join(" "));
  }
  const masked = SecretRedactionService.maskUrl(url);
  return SecretRedactionService.redactText(parts.join(": ").split(url).join(masked));
}

/**
 * POST one JSON body to the webhook. Never follows a redirect, never reads more of the response than
 * its status and Retry-After, and gives up after `timeoutMs`, or at once when `signal` aborts (even
 * if the fetch implementation ignores its signal). Errors never contain the URL.
 */
async function post(url: string, body: string, opts: {
  timeoutMs: number; event: string; deliveryId: string; fetch?: FetchLike; signal?: AbortSignal;
  /** which instance and account sent it (ADR-0005); the account header is left out when the account is unknown */
  instance: string; accountZaloUid: string | null;
}): Promise<WebhookHttpResult> {
  const doFetch: FetchLike = opts.fetch ?? ((u, init) => fetch(u, init));
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  let onAbort: (() => void) | null = null;
  const ended = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const res = await Promise.race([doFetch(url, {
      method: "POST",
      redirect: "manual",
      signal,
      headers: {
        "content-type": "application/json",
        "user-agent": USER_AGENT,
        "x-zano-relay-event": opts.event,
        "x-zano-relay-delivery": opts.deliveryId,
        "x-zano-relay-instance": opts.instance,
        ...(opts.accountZaloUid ? { "x-zano-relay-account": opts.accountZaloUid } : {}),
      },
      body,
    }), ended]);
    await res.body?.cancel().catch(() => undefined);
    return { kind: "response", httpStatus: res.status, retryAfter: res.headers.get("retry-after") };
  } catch (err) {
    if (opts.signal?.aborted) return { kind: "no_response", timedOut: false, aborted: true, error: "dừng giữa chừng (tiến trình đang dừng)" };
    const timedOut = timeout.aborted || (err as { name?: unknown }).name === "TimeoutError";
    return { kind: "no_response", timedOut, aborted: false, error: timedOut ? `hết thời gian chờ ${opts.timeoutMs} ms` : describeError(err, url) };
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** The webhook's HTTP client (fetch, POST only). */
export const WebhookHttpAdapter = { post } as const;
