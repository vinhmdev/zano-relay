import http from "node:http";
import type { AddressInfo } from "node:net";

/** How the receiver answers one request: a status (default 200), extra headers, and an optional delay. */
export interface WebhookReply {
  status?: number;
  headers?: Record<string, string>;
  delayMs?: number;
}

export interface ReceivedWebhook {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
  raw: string;
}

export interface WebhookServer {
  /** the URL to put in notify.webhook_url (a secret-looking path, as an Orca automation URL would have) */
  url: string;
  port: number;
  received: ReceivedWebhook[];
  /** replies used in order, one per request; when empty every request gets 200 */
  replies: WebhookReply[];
  close(): Promise<void>;
}

/** Secret-looking path used by every test receiver; tests assert it never reaches a log line. */
export const WEBHOOK_SECRET_PATH = "/hooks/automation/whk_S3CRETtoken0123456789abcdef";

/**
 * A loopback HTTP server standing in for the owner's webhook (tests never touch the network). It
 * records every POST and answers from `replies`. `port` 0 picks a free one; pass a port to start a
 * receiver again at the same URL (restart tests). `onReceive` sees each request as it arrives (QA prints them).
 */
export async function startWebhookServer(port = 0, onReceive?: (r: ReceivedWebhook) => void): Promise<WebhookServer> {
  const received: ReceivedWebhook[] = [];
  const replies: WebhookReply[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const got: ReceivedWebhook = { path: req.url ?? "/", headers: req.headers, body, raw };
      received.push(got);
      onReceive?.(got);
      const r = replies.shift() ?? {};
      const send = () => {
        if (res.destroyed) return;
        res.writeHead(r.status ?? 200, { "content-type": "application/json", ...r.headers });
        res.end("{}");
      };
      if (r.delayMs) setTimeout(send, r.delayMs);
      else send();
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actual = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${actual}${WEBHOOK_SECRET_PATH}`,
    port: actual,
    received,
    replies,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** A loopback port with nothing listening (connection refused), for "receiver is down" tests. */
export async function closedPort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}
