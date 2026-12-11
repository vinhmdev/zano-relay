import { createHash, randomUUID } from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { FILE_MODE } from "../filesystem/private_file_adapter.ts";

export type DownloadErrorCode = "url_not_allowed" | "address_not_allowed" | "too_large" | "timeout" | "http_status" | "too_many_redirects" | "network";

/** A download refused or failed; `code` says why. The message never contains the URL (it may carry tokens). */
export class DownloadError extends Error {
  override name = "DownloadError";
  readonly code: DownloadErrorCode;
  constructor(code: DownloadErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Where a download may go. Both checks run on the first URL and again on every redirect; the
 * address check runs on every IP the host resolves to, at connect time (no DNS-rebinding gap).
 */
export interface DownloadPolicy {
  allowUrl(url: URL): boolean;
  allowAddress(ip: string): boolean;
}

/** Loopback, private, link-local, CGNAT, multicast, documentation and other non-public ranges. */
const NON_PUBLIC = new net.BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) NON_PUBLIC.addSubnet(a, n, "ipv4");
for (const [a, n] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32]] as const) {
  NON_PUBLIC.addSubnet(a, n, "ipv6");
}

/** true for a public unicast address (an IPv4-mapped IPv6 address is judged by its IPv4 part). */
function isPublicAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
  const v4 = mapped?.[1] ?? (net.isIPv4(bare) ? bare : null);
  if (v4) return !NON_PUBLIC.check(v4, "ipv4");
  if (net.isIPv6(bare)) return !/^::ffff:/i.test(bare) && !NON_PUBLIC.check(bare, "ipv6");
  return false;
}

/** `host` equals one of `suffixes` or is a subdomain of one (case-insensitive, no partial labels). */
function hostAllowed(host: string, suffixes: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return suffixes.some((s) => {
    const x = s.toLowerCase().replace(/^\.|\.$/g, "");
    return h === x || h.endsWith(`.${x}`);
  });
}

/** The production policy: https to an allowed host, and only public addresses. */
function cdnPolicy(allowedHosts: readonly string[]): DownloadPolicy {
  return {
    allowUrl: (u) => u.protocol === "https:" && !u.username && !u.password && hostAllowed(u.hostname, allowedHosts),
    allowAddress: isPublicAddress,
  };
}

export interface DownloadOptions {
  /** hard cap, enforced from Content-Length and again while streaming */
  maxBytes: number;
  /** whole request including body */
  timeoutMs: number;
  /** directory for the temp file (put it on the same filesystem as the final place, for rename) */
  tempDir: string;
  maxRedirects?: number;
  /** where requests may go (see cdnPolicy) */
  policy: DownloadPolicy;
}

export interface DownloadResult {
  /** 0600 temp file inside tempDir; the caller moves or deletes it */
  tempPath: string;
  sha256: string;
  sizeBytes: number;
  /** Content-Type header as sent (untrusted) */
  contentType: string | null;
  /** first bytes, for type sniffing */
  head: Buffer;
}

const HEAD_BYTES = 64;

const ADDRESS_HINT = "chỉ địa chỉ công khai; chặn loopback/mạng nội bộ";
const refuseAddress = (ip: string): DownloadError => new DownloadError("address_not_allowed", `Địa chỉ ${ip} không được phép (${ADDRESS_HINT})`);

/** Why `policy.allowUrl` said no, in words the owner can act on (never the URL itself: it may carry tokens). */
function urlRefusal(u: URL): string {
  if (u.username || u.password) return "URL có kèm tên đăng nhập/mật khẩu (user:pass@…): không tải, để không gửi thông tin đăng nhập đi";
  if (u.protocol !== "https:") return `Chỉ tải qua https (URL dùng ${u.protocol})`;
  return `Máy chủ ${u.hostname} không nằm trong media.allowed_hosts (chỉ CDN Zalo; thêm host vào config nếu là tệp Zalo thật)`;
}

/** One GET without following redirects; the connection only opens to addresses the policy allows. */
function get(url: URL, policy: DownloadPolicy, signal: AbortSignal): Promise<http.IncomingMessage> {
  const lookup: net.LookupFunction = (hostname, options, cb) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return cb(err, "", 0);
      const bad = addrs.find((a) => !policy.allowAddress(a.address));
      if (bad || addrs.length === 0) return cb(refuseAddress(bad?.address ?? "?"), "", 0);
      if (options.all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, addrs);
      const first = addrs[0] as dns.LookupAddress;
      cb(null, first.address, first.family);
    });
  };
  return new Promise((resolve, reject) => {
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(literal) && !policy.allowAddress(literal)) return reject(refuseAddress(literal));
    const mod = url.protocol === "https:" ? https : http;
    // no cookies, no credentials, no keep-alive pool shared with anything else
    const req = mod.request(url, { method: "GET", lookup, signal, agent: false, headers: { accept: "*/*", "user-agent": "zano-relay" } }, resolve);
    req.on("error", reject);
    req.end();
  });
}

/**
 * Download one URL to a private temp file: only where `policy` allows (URL and resolved addresses,
 * re-checked on every redirect), no cookies or credentials sent, size capped while streaming,
 * overall timeout. On any failure the temp file is removed.
 */
async function download(url: string, opts: DownloadOptions): Promise<DownloadResult> {
  const signal = AbortSignal.timeout(opts.timeoutMs);
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new DownloadError("url_not_allowed", "URL không hợp lệ");
  }
  let res: http.IncomingMessage;
  for (let hop = 0; ; hop++) {
    if (!opts.policy.allowUrl(current)) {
      throw new DownloadError("url_not_allowed", urlRefusal(current));
    }
    try {
      res = await get(current, opts.policy, signal);
    } catch (err) {
      if (err instanceof DownloadError) throw err;
      throw signal.aborted ? new DownloadError("timeout", `Quá thời gian tải (${opts.timeoutMs} ms)`) : new DownloadError("network", `Lỗi mạng: ${(err as Error).message}`);
    }
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      if (hop >= (opts.maxRedirects ?? 3)) throw new DownloadError("too_many_redirects", "Quá nhiều lần chuyển hướng");
      current = new URL(res.headers.location, current);
      continue;
    }
    break;
  }
  const status = res.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    res.resume();
    throw new DownloadError("http_status", `Máy chủ trả về HTTP ${status}`);
  }
  const declared = Number(res.headers["content-length"] ?? NaN);
  if (Number.isFinite(declared) && declared > opts.maxBytes) {
    res.destroy();
    throw new DownloadError("too_large", `Tệp ${declared} byte vượt giới hạn ${opts.maxBytes} byte`);
  }

  const tempPath = path.join(opts.tempDir, `.download-${process.pid}-${randomUUID()}.part`);
  const fd = fs.openSync(tempPath, "wx", FILE_MODE);
  const hash = createHash("sha256");
  const heads: Buffer[] = [];
  let headLen = 0;
  let size = 0;
  try {
    for await (const chunk of res as AsyncIterable<Buffer>) {
      size += chunk.byteLength;
      if (size > opts.maxBytes) throw new DownloadError("too_large", `Tệp vượt giới hạn ${opts.maxBytes} byte (dừng giữa chừng)`);
      hash.update(chunk);
      if (headLen < HEAD_BYTES) {
        heads.push(Buffer.from(chunk.subarray(0, HEAD_BYTES - headLen)));
        headLen += Math.min(chunk.byteLength, HEAD_BYTES - headLen);
      }
      fs.writeSync(fd, chunk);
    }
    fs.closeSync(fd);
  } catch (err) {
    fs.closeSync(fd);
    fs.rmSync(tempPath, { force: true });
    res.destroy();
    if (err instanceof DownloadError) throw err;
    throw signal.aborted ? new DownloadError("timeout", `Quá thời gian tải (${opts.timeoutMs} ms)`) : new DownloadError("network", `Lỗi khi đọc dữ liệu: ${(err as Error).message}`);
  }
  return { tempPath, sha256: hash.digest("hex"), sizeBytes: size, contentType: res.headers["content-type"] ?? null, head: Buffer.concat(heads) };
}

/** Bounded downloads to private temp files, only to allowed CDN hosts on public addresses. */
export const HttpsDownloadAdapter = { download, cdnPolicy, hostAllowed, isPublicAddress } as const;
