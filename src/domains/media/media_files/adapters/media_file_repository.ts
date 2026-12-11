import type { Db } from "../../../../core/database/database_adapter.ts";
import type { MediaFile } from "../models/media_file_model.ts";

type Row = Record<string, unknown>;

const toMediaFile = (r: Row): MediaFile => ({
  id: Number(r.id), accountId: Number(r.account_id), messageId: Number(r.message_id), attachmentOrdinal: Number(r.attachment_ordinal),
  sourceUrlSha256: String(r.source_url_sha256), sha256: String(r.sha256), relPath: String(r.rel_path), mimeType: String(r.mime_type),
  sizeBytes: Number(r.size_bytes), downloadedAt: Number(r.downloaded_at),
});

/** Owns `media_files`. */
export class MediaFileRepository {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  find(messageId: number, ordinal: number): MediaFile | null {
    const r = this.db.prepare("SELECT * FROM media_files WHERE message_id = ? AND attachment_ordinal = ?").get(messageId, ordinal) as Row | undefined;
    return r ? toMediaFile(r) : null;
  }

  save(f: Omit<MediaFile, "id">): MediaFile {
    const r = this.db.prepare(`
      INSERT INTO media_files (account_id, message_id, attachment_ordinal, source_url_sha256, sha256, rel_path, mime_type, size_bytes, downloaded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (message_id, attachment_ordinal) DO UPDATE SET source_url_sha256 = excluded.source_url_sha256, sha256 = excluded.sha256,
        rel_path = excluded.rel_path, mime_type = excluded.mime_type, size_bytes = excluded.size_bytes, downloaded_at = excluded.downloaded_at
      RETURNING *`).get(f.accountId, f.messageId, f.attachmentOrdinal, f.sourceUrlSha256, f.sha256, f.relPath, f.mimeType, f.sizeBytes, f.downloadedAt) as Row;
    return toMediaFile(r);
  }
}
