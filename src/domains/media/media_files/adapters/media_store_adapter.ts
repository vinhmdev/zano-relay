import fs from "node:fs";
import path from "node:path";
import { FILE_MODE, PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";

/** A stored path escaped the media dir (tampered row or bug): refuse instead of reading/writing outside. */
class MediaPathError extends Error {
  override name = "MediaPathError";
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const EXT_RE = /^[a-z0-9]{1,5}$/;

/**
 * Content-addressed store under the media dir: `<first 2 hex>/<sha256>.<ext>`, dirs 0700, files 0600.
 * Names come only from the hash and a whitelisted extension, never from a URL or a sender's file
 * name, and every path is checked to stay inside the media dir.
 */
export class MediaStoreAdapter {
  readonly root: string;

  constructor(mediaDir: string) {
    this.root = path.resolve(mediaDir);
  }

  /** Temp dir for in-flight downloads (same filesystem, so the final move is a rename). */
  tempDir(): string {
    const dir = path.join(this.root, ".tmp");
    PrivateFileAdapter.ensurePrivateDir(dir);
    return dir;
  }

  absolute(relPath: string): string {
    const abs = path.resolve(this.root, relPath);
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) throw new MediaPathError(`đường dẫn nằm ngoài thư mục media: ${relPath}`);
    return abs;
  }

  exists(relPath: string): boolean {
    return fs.existsSync(this.absolute(relPath));
  }

  /** Move a finished temp file into place; if the same bytes are already stored, keep that copy (dedupe). */
  place(tempPath: string, sha256: string, ext: string): { relPath: string; deduplicated: boolean } {
    if (!SHA256_RE.test(sha256) || !EXT_RE.test(ext)) throw new MediaPathError("sha256 hoặc phần mở rộng không hợp lệ");
    const relPath = `${sha256.slice(0, 2)}/${sha256}.${ext}`;
    const abs = this.absolute(relPath);
    PrivateFileAdapter.ensurePrivateDir(path.dirname(abs));
    if (fs.existsSync(abs)) {
      fs.rmSync(tempPath, { force: true });
      return { relPath, deduplicated: true };
    }
    fs.renameSync(tempPath, abs);
    fs.chmodSync(abs, FILE_MODE);
    return { relPath, deduplicated: false };
  }

  read(relPath: string): Buffer {
    return fs.readFileSync(this.absolute(relPath));
  }
}
