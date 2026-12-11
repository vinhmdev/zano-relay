import fs from "node:fs";
import path from "node:path";
import { OutboundRefusedError } from "../models/send_attempt_model.ts";

/** A file send_image / send_file may upload: its resolved path and bytes. */
export interface UploadFile {
  real: string;
  bytes: Buffer;
}

/**
 * Read a file for upload, only from inside the configured upload dirs. Both the file and every dir
 * are resolved with realpath first, so a symlink or `..` cannot reach outside them.
 */
function read(p: string, uploadDirs: readonly string[], maxBytes: number): UploadFile {
  if (uploadDirs.length === 0) throw new OutboundRefusedError("chưa cấu hình send.upload_dirs (thư mục được phép gửi tệp)");
  let real: string;
  try {
    real = fs.realpathSync(p);
  } catch {
    throw new OutboundRefusedError("không đọc được tệp");
  }
  const inside = uploadDirs.some((d) => {
    let root: string;
    try {
      root = fs.realpathSync(d);
    } catch {
      return false;
    }
    return real.startsWith(root + path.sep);
  });
  if (!inside) throw new OutboundRefusedError("tệp không nằm trong send.upload_dirs");
  const st = fs.statSync(real);
  if (!st.isFile()) throw new OutboundRefusedError("không phải tệp thường");
  if (st.size === 0) throw new OutboundRefusedError("tệp rỗng");
  if (st.size > maxBytes) throw new OutboundRefusedError(`tệp lớn hơn giới hạn ${maxBytes} byte`);
  return { real, bytes: fs.readFileSync(real) };
}

export const UploadFileAdapter = { read } as const;
