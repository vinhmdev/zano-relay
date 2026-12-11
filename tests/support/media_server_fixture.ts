import http from "node:http";
import type { AddressInfo } from "node:net";
import type { DownloadPolicy } from "../../src/core/network/https_download_adapter.ts";

/** Routes of the local media server: a fixed body, or a stream that never ends, or a redirect. */
export type MediaRoute =
  | { body: Buffer; contentType?: string; omitLength?: boolean }
  | { redirect: string }
  | { hang: true }
  | { status: number };

/**
 * A local HTTP server standing in for Zalo's CDN (tests never touch the network). Every request
 * is counted per path, so dedupe can be proven by "fetched once".
 */
export async function startMediaServer(routes: Record<string, MediaRoute>): Promise<{ url: (p: string) => string; hits: Record<string, number>; close: () => Promise<void> }> {
  const hits: Record<string, number> = {};
  const server = http.createServer((req, res) => {
    const p = (req.url ?? "/").split("?")[0] ?? "/";
    hits[p] = (hits[p] ?? 0) + 1;
    const r = routes[p];
    if (!r) return void res.writeHead(404).end();
    if ("redirect" in r) return void res.writeHead(302, { location: r.redirect }).end();
    if ("status" in r) return void res.writeHead(r.status).end();
    if ("hang" in r) return void res.writeHead(200, { "content-type": "application/octet-stream" }).write("partial");
    const headers: Record<string, string> = { "content-type": r.contentType ?? "application/octet-stream" };
    if (!r.omitLength) headers["content-length"] = String(r.body.length);
    res.writeHead(200, headers);
    // chunked writes so the streaming cap is exercised even without Content-Length
    const half = Math.floor(r.body.length / 2);
    res.write(r.body.subarray(0, half));
    res.end(r.body.subarray(half));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: (p) => `http://127.0.0.1:${port}${p}`,
    hits,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/**
 * Download policy for tests: only this local server over http on 127.0.0.1. Production uses
 * HttpsDownloadAdapter.cdnPolicy (https to media.allowed_hosts, public addresses only).
 */
export const localOnly: DownloadPolicy = {
  allowUrl: (u) => u.protocol === "http:" && u.hostname === "127.0.0.1",
  allowAddress: (ip) => ip === "127.0.0.1",
};
