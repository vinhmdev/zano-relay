/** Metadata of a file / photo / video / voice / sticker / link carried by a message. Stored in `attachments`. */
export interface Attachment {
  ordinal: number;
  kind: string;
  url: string | null;
  thumbUrl: string | null;
  hdUrl: string | null;
  fileName: string | null;
  fileExt: string | null;
  fileSize: number | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  checksum: string | null;
  raw: unknown;
}
