/** A downloaded attachment on disk. Stored in `media_files`; bytes are stored once per sha256. */
export interface MediaFile {
  id: number;
  accountId: number;
  messageId: number;
  attachmentOrdinal: number;
  sourceUrlSha256: string;
  sha256: string;
  /** relative to the media dir */
  relPath: string;
  mimeType: string;
  sizeBytes: number;
  downloadedAt: number;
}

/** Which attachments a download run may fetch. */
export type MediaDownloadScope = "images" | "all";
