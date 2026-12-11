import { createHash } from "node:crypto";
import fs from "node:fs";
import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { DownloadError, HttpsDownloadAdapter, type DownloadPolicy } from "../../../../core/network/https_download_adapter.ts";
import { AttachmentRepository, type StoredAttachment } from "../../attachments/index.ts";
import { MediaFileRepository } from "../adapters/media_file_repository.ts";
import { MediaStoreAdapter } from "../adapters/media_store_adapter.ts";
import type { MediaDownloadScope, MediaFile } from "../models/media_file_model.ts";
import { MediaTypeService } from "../services/media_type_service.ts";

export interface DownloadAttachmentOptions {
  maxBytes: number;
  timeoutMs: number;
  /** CDN domains (media.allowed_hosts); with the default policy only https to these, on public IPs */
  allowedHosts: readonly string[];
  /** test seam: replaces the whole policy (tests admit a local server) */
  policy?: DownloadPolicy;
  now?: () => number;
}

export type DownloadOutcome =
  | { status: "downloaded" | "cached" | "deduplicated"; attachment: StoredAttachment; file: MediaFile }
  | { status: "failed"; attachment: StoredAttachment | null; reason: string; code: string };

export interface RangeDownload {
  /** files fetched or refused by this call, then at most maxFiles already-stored ones (status "cached") */
  outcomes: DownloadOutcome[];
  /** bytes fetched by this call (cached files are free) */
  downloadedBytes: number;
  /** already-stored files met on the way, listed or not; they count against neither budget */
  cachedFiles: number;
  /** null = every matching attachment was handled */
  stoppedBy: "max_files" | "max_bytes" | null;
  /** when stopped: pass as `until` to continue with the older attachments (the first one not handled is included) */
  nextUntil: number | null;
}

/** Attachments read per query while walking a range. */
const RANGE_PAGE = 100;

const sha256Hex = (s: string): string => createHash("sha256").update(s).digest("hex");

/**
 * Download one attachment into the media dir (or reuse the copy already there). Bytes are stored
 * once per sha256; `media_files` records which attachment points at which file.
 */
export class DownloadAttachmentUseCase {
  private readonly attachments: AttachmentRepository;
  private readonly files: MediaFileRepository;
  private readonly store: MediaStoreAdapter;
  private readonly opts: DownloadAttachmentOptions;
  private readonly now: () => number;

  constructor(db: Db, mediaDir: string, opts: DownloadAttachmentOptions) {
    this.attachments = new AttachmentRepository(db);
    this.files = new MediaFileRepository(db);
    this.store = new MediaStoreAdapter(mediaDir);
    this.opts = opts;
    this.now = opts.now ?? Date.now;
  }

  /** Whether an attachment has a file to fetch (links and stickers do not). */
  static downloadable(a: StoredAttachment): boolean {
    return MediaTypeService.sourceUrl(a) !== null && a.kind !== "link" && a.kind !== "sticker";
  }

  /** Whether a stored file is an image (by the type sniffed from its bytes). */
  static isImage(f: MediaFile): boolean {
    return MediaTypeService.isImage(f.mimeType);
  }

  /** Absolute path of a stored file (checked to stay inside the media dir). */
  absolutePath(f: MediaFile): string {
    return this.store.absolute(f.relPath);
  }

  bytes(f: MediaFile): Buffer {
    return this.store.read(f.relPath);
  }

  getAttachment(messageId: number, ordinal: number): StoredAttachment | null {
    return this.attachments.getAttachment(messageId, ordinal);
  }

  listAttachments(opts: Parameters<AttachmentRepository["listAttachments"]>[0]): StoredAttachment[] {
    return this.attachments.listAttachments(opts);
  }

  /** The stored file of an attachment, if it was downloaded and is still on disk. */
  stored(messageId: number, ordinal: number): MediaFile | null {
    const f = this.files.find(messageId, ordinal);
    return f && this.store.exists(f.relPath) ? f : null;
  }

  /** `capBytes` lowers the per-file cap (the remaining budget of a range download). */
  async execute(messageId: number, ordinal: number, capBytes?: number): Promise<DownloadOutcome> {
    const a = this.attachments.getAttachment(messageId, ordinal);
    if (!a) return { status: "failed", attachment: null, reason: "không có tệp đính kèm này", code: "not_found" };
    const url = MediaTypeService.sourceUrl(a);
    if (!url || a.kind === "link" || a.kind === "sticker") return { status: "failed", attachment: a, reason: `loại "${a.kind}" không có tệp để tải`, code: "not_downloadable" };
    const urlSha = sha256Hex(url);
    const existing = this.files.find(messageId, ordinal);
    if (existing && existing.sourceUrlSha256 === urlSha && this.store.exists(existing.relPath)) return { status: "cached", attachment: a, file: existing };

    let tempPath: string | null = null;
    try {
      const res = await HttpsDownloadAdapter.download(url, {
        maxBytes: Math.min(this.opts.maxBytes, capBytes ?? Infinity), timeoutMs: this.opts.timeoutMs, tempDir: this.store.tempDir(),
        policy: this.opts.policy ?? HttpsDownloadAdapter.cdnPolicy(this.opts.allowedHosts),
      });
      tempPath = res.tempPath;
      const mime = MediaTypeService.mimeOf(res.head, res.contentType);
      const placed = this.store.place(res.tempPath, res.sha256, MediaTypeService.extensionFor(mime));
      tempPath = null;
      const file = this.files.save({
        accountId: a.accountId, messageId, attachmentOrdinal: ordinal, sourceUrlSha256: urlSha, sha256: res.sha256,
        relPath: placed.relPath, mimeType: mime, sizeBytes: res.sizeBytes, downloadedAt: this.now(),
      });
      return { status: placed.deduplicated ? "deduplicated" : "downloaded", attachment: a, file };
    } catch (err) {
      if (err instanceof DownloadError) return { status: "failed", attachment: a, reason: err.message, code: err.code };
      throw err;
    } finally {
      if (tempPath) fs.rmSync(tempPath, { force: true });
    }
  }

  /**
   * Attachments of a conversation in a time range, newest first, within a file count and a byte
   * budget. Files already on disk count against neither (so calling again moves on to older files
   * instead of re-counting the same ones); a file that would overrun the byte budget stops the run
   * there. When stopped, `nextUntil` continues the walk (review round 2, nit).
   */
  async executeRange(r: { conversationId: number; since: number | null; until: number | null; kinds: readonly string[] | null; maxFiles: number; maxBytes: number }): Promise<RangeDownload> {
    const kinds = (r.kinds ?? MediaTypeService.kindsFor("all")).filter((k) => k !== "link" && k !== "sticker");
    const fetched: DownloadOutcome[] = [];
    const cached: DownloadOutcome[] = [];
    let cachedFiles = 0;
    let bytes = 0;
    const stop = (by: "max_files" | "max_bytes", a: StoredAttachment): RangeDownload =>
      ({ outcomes: [...fetched, ...cached], downloadedBytes: bytes, cachedFiles, stoppedBy: by, nextUntil: a.sentAt + 1 });
    for (let offset = 0; ; offset += RANGE_PAGE) {
      const page = this.attachments.listAttachments({ conversationId: r.conversationId, since: r.since, until: r.until, kinds, limit: RANGE_PAGE, offset });
      for (const a of page) {
        if (MediaTypeService.sourceUrl(a) === null) continue;
        const have = this.stored(a.messageId, a.ordinal);
        if (have) {
          cachedFiles++;
          if (cached.length < r.maxFiles) cached.push({ status: "cached", attachment: a, file: have });
          continue;
        }
        if (fetched.length >= r.maxFiles) return stop("max_files", a);
        const remaining = r.maxBytes - bytes;
        if (remaining <= 0) return stop("max_bytes", a);
        const o = await this.execute(a.messageId, a.ordinal, remaining);
        if (o.status === "failed" && o.code === "too_large" && remaining < this.opts.maxBytes) return stop("max_bytes", a);
        if (o.status === "downloaded" || o.status === "deduplicated") bytes += o.file.sizeBytes;
        fetched.push(o);
      }
      if (page.length < RANGE_PAGE) return { outcomes: [...fetched, ...cached], downloadedBytes: bytes, cachedFiles, stoppedBy: null, nextUntil: null };
    }
  }

  /** Every attachment of a message (optionally only the kinds of a scope), one after another. */
  async executeAll(messageId: number, scope: MediaDownloadScope = "all"): Promise<DownloadOutcome[]> {
    const kinds = MediaTypeService.kindsFor(scope);
    const out: DownloadOutcome[] = [];
    for (const a of this.attachments.attachmentsOfMessage(messageId)) {
      if (!kinds.includes(a.kind)) continue;
      out.push(await this.execute(messageId, a.ordinal));
    }
    return out;
  }

  /** Listener hook: download what the auto_download policy asks for; failures are logged, never thrown. */
  async autoDownload(messageId: number, scope: MediaDownloadScope, log: Logger): Promise<void> {
    try {
      for (const r of await this.executeAll(messageId, scope)) {
        if (r.status === "failed") log.warn(`tự tải media: tin ${messageId} #${r.attachment?.ordinal ?? "?"} lỗi ${r.code}: ${r.reason}`);
      }
    } catch (err) {
      log.warn(`tự tải media: tin ${messageId} lỗi: ${(err as Error).message}`);
    }
  }
}
