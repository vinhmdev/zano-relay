/**
 * A QR-looking PNG for the mock (black modules, three finder squares, quiet zone). It is not a scannable code: the
 * mock never logs in to Zalo. Deterministic per seed, so a renewed QR looks different.
 */
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const MODULES = 29;
const QUIET = 4;
const SCALE = 8;

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, crc]);
}

function isFinder(x: number, y: number): boolean | null {
  for (const [ox, oy] of [
    [0, 0],
    [MODULES - 7, 0],
    [0, MODULES - 7],
  ] as const) {
    const dx = x - ox;
    const dy = y - oy;
    if (dx >= -1 && dx <= 7 && dy >= -1 && dy <= 7) {
      if (dx < 0 || dy < 0 || dx > 6 || dy > 6) return false;
      const ring = Math.min(dx, dy, 6 - dx, 6 - dy);
      return ring !== 1;
    }
  }
  return null;
}

export function createQrPngFake(seed: string): Uint8Array {
  let bits = createHash("sha256").update(seed).digest();
  while (bits.length * 8 < MODULES * MODULES) bits = Buffer.concat([bits, createHash("sha256").update(bits).digest()]);
  const size = (MODULES + 2 * QUIET) * SCALE;
  const rows: Buffer[] = [];
  for (let py = 0; py < size; py += 1) {
    const row = Buffer.alloc(1 + size, 255);
    row[0] = 0;
    const my = Math.floor(py / SCALE) - QUIET;
    for (let px = 0; px < size; px += 1) {
      const mx = Math.floor(px / SCALE) - QUIET;
      if (mx < 0 || my < 0 || mx >= MODULES || my >= MODULES) continue;
      const finder = isFinder(mx, my);
      const index = my * MODULES + mx;
      const isDark = finder ?? (((bits[index >> 3] ?? 0) >> (index & 7)) & 1) === 1;
      if (isDark) row[1 + px] = 0;
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 0; // grayscale
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return new Uint8Array(png);
}
