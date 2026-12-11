import { ImageProbeService, type ImageFormat } from "../../../../core/media/image_probe_service.ts";
import type { MediaDownloadScope } from "../models/media_file_model.ts";

/** Extension for every mime type we keep; anything else is stored as .bin (never a sender-chosen extension). */
const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/heic": "heic",
  "video/mp4": "mp4", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/amr": "amr",
  "application/pdf": "pdf", "application/zip": "zip", "text/plain": "txt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/msword": "doc", "application/vnd.ms-excel": "xls",
};

const MIME_BY_FORMAT: Record<ImageFormat, string> = { jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" };

/** Magic numbers (sniffed bytes beat the server's Content-Type). */
function sniff(head: Buffer): string | null {
  const img = ImageProbeService.format(head);
  if (img) return MIME_BY_FORMAT[img];
  if (head.length >= 5 && head.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

/** Final mime type: sniffed if recognisable, else the declared type if it is one we know, else octet-stream. */
function mimeOf(head: Buffer, declared: string | null): string {
  const sniffed = sniff(head);
  if (sniffed) return sniffed;
  const d = (declared ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  // an "image" the bytes do not confirm is not trusted as an image (it would be inlined to the agent)
  if (d in EXT_BY_MIME && !d.startsWith("image/")) return d;
  return "application/octet-stream";
}

const extensionFor = (mime: string): string => EXT_BY_MIME[mime] ?? "bin";
const isImage = (mime: string): boolean => mime.startsWith("image/");

/** Attachment kinds worth downloading per scope (links are web pages, stickers have no file). */
function kindsFor(scope: MediaDownloadScope): string[] {
  return scope === "images" ? ["photo", "gif"] : ["photo", "gif", "file", "video", "voice"];
}

/** The best URL of an attachment: full size first. */
function sourceUrl(a: { hdUrl: string | null; url: string | null; thumbUrl: string | null }): string | null {
  return a.hdUrl ?? a.url ?? a.thumbUrl;
}

/** Pure rules about media types and what to download. */
export const MediaTypeService = { sniff, mimeOf, extensionFor, isImage, kindsFor, sourceUrl } as const;
