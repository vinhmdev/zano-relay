import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { DownloadError, HttpsDownloadAdapter } from "../../../../src/core/network/https_download_adapter.ts";
import { tempDir } from "../../../support/database_fixture.ts";
import { localOnly, startMediaServer } from "../../../support/media_server_fixture.ts";

const body = Buffer.from("x".repeat(5000));

async function setup() {
  const server = await startMediaServer({
    "/ok": { body, contentType: "image/png" },
    "/big": { body: Buffer.alloc(20_000) },
    "/big-chunked": { body: Buffer.alloc(20_000), omitLength: true },
    "/hop": { redirect: "/ok" },
    "/escape": { redirect: "http://169.254.169.254/latest" },
    "/to-localhost": { redirect: "/ok" },
    "/hang": { hang: true },
    "/missing": { status: 404 },
  });
  const tmp = tempDir();
  const opts = { maxBytes: 10_000, timeoutMs: 2000, tempDir: tmp.dir, policy: localOnly };
  return { server, tmp, opts, done: async () => { await server.close(); tmp.cleanup(); } };
}

const code = (c: string) => (err: unknown) => err instanceof DownloadError && err.code === c;
const leftovers = (dir: string) => fs.readdirSync(dir);

test("downloads into a 0600 temp file with sha256, size, type and the first bytes", async () => {
  const s = await setup();
  try {
    const r = await HttpsDownloadAdapter.download(s.server.url("/ok"), s.opts);
    assert.equal(r.sha256, createHash("sha256").update(body).digest("hex"));
    assert.equal(r.sizeBytes, 5000);
    assert.equal(r.contentType, "image/png");
    assert.equal(r.head.length, 64);
    assert.equal(fs.statSync(r.tempPath).mode & 0o777, 0o600);
    assert.deepEqual(fs.readFileSync(r.tempPath), body);
  } finally {
    await s.done();
  }
});

test("the policy is checked on the first URL and on every redirect hop", async () => {
  const s = await setup();
  try {
    await assert.rejects(HttpsDownloadAdapter.download("file:///etc/passwd", s.opts), code("url_not_allowed"));
    assert.equal((await HttpsDownloadAdapter.download(s.server.url("/hop"), s.opts)).sizeBytes, 5000);
    await assert.rejects(HttpsDownloadAdapter.download(s.server.url("/escape"), s.opts), code("url_not_allowed"));
  } finally {
    await s.done();
  }
});

test("review plausible 2 / QA D4: production policy = https to the CDN domains only, and never a loopback or private address", async () => {
  const s = await setup();
  try {
    const cdn = HttpsDownloadAdapter.cdnPolicy(["zdn.vn", "zadn.vn"]);
    // host allowlist, before any connection: http, other hosts, look-alike hosts and userinfo are refused
    for (const u of [s.server.url("/ok"), "http://f21-zpc.zdn.vn/a.jpg", "https://evil.example/a.jpg", "https://zdn.vn.evil.example/a.jpg",
      "https://evilzdn.vn/a.jpg", "https://user:pw@f21-zpc.zdn.vn/a.jpg", "https://127.0.0.1/a.jpg"]) {
      await assert.rejects(HttpsDownloadAdapter.download(u, { ...s.opts, policy: cdn }), code("url_not_allowed"), u);
    }
    assert.equal(HttpsDownloadAdapter.hostAllowed("F21-ZPC.zdn.vn.", ["zdn.vn"]), true);
    assert.equal(HttpsDownloadAdapter.hostAllowed("zadn.vn", ["zdn.vn", "zadn.vn"]), true);
    // dlfl.vn (files, seen on live traffic as file-stal-2.dlfl.vn): subdomains match, look-alikes do not
    const defaults = ["zdn.vn", "zadn.vn", "dlfl.vn"];
    for (const h of ["file-stal-2.dlfl.vn", "FILE-STAL-2.DLFL.VN.", "dlfl.vn"]) assert.equal(HttpsDownloadAdapter.hostAllowed(h, defaults), true, h);
    for (const h of ["evildlfl.vn", "dlfl.vn.evil.com", "file-stal-2.dlfl.vn.evil.com", "dlfl.vnx", "xdlfl.vn"]) {
      assert.equal(HttpsDownloadAdapter.hostAllowed(h, defaults), false, h);
    }
    const dlfl = HttpsDownloadAdapter.cdnPolicy(defaults);
    assert.equal(dlfl.allowUrl(new URL("https://file-stal-2.dlfl.vn/abc/hop-dong.pdf")), true);
    for (const u of ["https://evildlfl.vn/a.pdf", "https://dlfl.vn.evil.com/a.pdf", "http://file-stal-2.dlfl.vn/a.pdf", "https://u:p@file-stal-2.dlfl.vn/a.pdf"]) {
      assert.equal(dlfl.allowUrl(new URL(u)), false, u);
      await assert.rejects(HttpsDownloadAdapter.download(u, { ...s.opts, policy: dlfl }), code("url_not_allowed"), u);
    }
    // address check, after DNS and on every hop: a URL that passes the host check but resolves (or
    // redirects) to loopback is refused before a connection is made
    const anyHttpPublicOnly = { allowUrl: (u: URL) => u.protocol === "http:", allowAddress: HttpsDownloadAdapter.isPublicAddress };
    await assert.rejects(HttpsDownloadAdapter.download(s.server.url("/ok"), { ...s.opts, policy: anyHttpPublicOnly }), code("address_not_allowed"));
    const viaName = s.server.url("/ok").replace("127.0.0.1", "localhost");
    await assert.rejects(HttpsDownloadAdapter.download(viaName, { ...s.opts, policy: anyHttpPublicOnly }), code("address_not_allowed"));
    // the first hop is allowed, the redirect target is checked again and refused
    let hop = 0;
    const firstOnly = { allowUrl: (u: URL) => u.protocol === "http:", allowAddress: (ip: string) => hop++ === 0 && ip === "127.0.0.1" };
    await assert.rejects(HttpsDownloadAdapter.download(s.server.url("/to-localhost"), { ...s.opts, policy: firstOnly }), code("address_not_allowed"));
    assert.equal(s.server.hits["/ok"] ?? 0, 0, "nothing was fetched from a refused address");
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1"]) {
      assert.equal(HttpsDownloadAdapter.isPublicAddress(ip), false, ip);
    }
    for (const ip of ["14.225.0.1", "8.8.8.8", "2001:4860:4860::8888"]) assert.equal(HttpsDownloadAdapter.isPublicAddress(ip), true, ip);
  } finally {
    await s.done();
  }
});

test("each URL refusal says its own reason; credentials in the URL are not called a host problem (QA round 2, N3)", async () => {
  const s = await setup();
  try {
    const cdn = HttpsDownloadAdapter.cdnPolicy(["zdn.vn"]);
    const reason = async (u: string): Promise<string> => {
      const err = await HttpsDownloadAdapter.download(u, { ...s.opts, policy: cdn }).then(() => null, (e: unknown) => e as DownloadError);
      assert.equal(err?.code, "url_not_allowed", u);
      assert.doesNotMatch(err.message, /secret|pw@/, "the URL (and its credentials) never appear in the message");
      return err.message;
    };
    const creds = await reason("https://user:secret@f21.zdn.vn/a.jpg");
    assert.match(creds, /tên đăng nhập\/mật khẩu/);
    assert.doesNotMatch(creds, /allowed_hosts/);
    assert.match(await reason("http://f21.zdn.vn/a.jpg"), /Chỉ tải qua https/);
    assert.match(await reason("https://evil.example/a.jpg"), /evil\.example không nằm trong media\.allowed_hosts/);
  } finally {
    await s.done();
  }
});

test("the size cap holds from Content-Length and while streaming; nothing is left behind", async () => {
  const s = await setup();
  try {
    await assert.rejects(HttpsDownloadAdapter.download(s.server.url("/big"), s.opts), code("too_large"));
    await assert.rejects(HttpsDownloadAdapter.download(s.server.url("/big-chunked"), s.opts), code("too_large"));
    await assert.rejects(HttpsDownloadAdapter.download(s.server.url("/missing"), s.opts), code("http_status"));
    await assert.rejects(HttpsDownloadAdapter.download(s.server.url("/hang"), { ...s.opts, timeoutMs: 300 }), code("timeout"));
    assert.deepEqual(leftovers(s.tmp.dir), []);
  } finally {
    await s.done();
  }
});
