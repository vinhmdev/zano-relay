import { PNG } from "pngjs";

/**
 * Render the QR PNG that Zalo returns into terminal half-block characters.
 *
 * zca-js gives the QR only as a PNG (base64); `data.code` is a polling token, not the QR
 * payload, so we sample the image instead of re-encoding. The module size is measured
 * from the top-left finder pattern (7 modules wide); if that fails we return null and
 * the caller points the user at the saved PNG instead.
 */
function renderQrPng(png: Buffer): string | null {
  const img = PNG.sync.read(png);
  const { width, height, data } = img;
  const dark = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const i = (y * width + x) * 4;
    const a = data[i + 3] ?? 255;
    if (a < 128) return false;
    const lum = 0.299 * (data[i] ?? 255) + 0.587 * (data[i + 1] ?? 255) + 0.114 * (data[i + 2] ?? 255);
    return lum < 128;
  };
  // first dark pixel scanning rows top-down
  let top = -1;
  let left = -1;
  outer: for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (dark(x, y)) { top = y; left = x; break outer; }
    }
  }
  if (top < 0) return null;
  let run = 0;
  while (dark(left + run, top)) run++;
  const module = run / 7;
  if (module < 1) return null;
  // bounding box of dark pixels
  let right = left;
  let bottom = top;
  for (let y = top; y < height; y++) for (let x = 0; x < width; x++) if (dark(x, y)) { if (x > right) right = x; if (y > bottom) bottom = y; }
  const cols = Math.round((right - left + 1) / module);
  const rows = Math.round((bottom - top + 1) / module);
  if (cols < 21 || rows < 21 || cols > 200) return null;
  const cell = (c: number, r: number): boolean => {
    if (c < 0 || r < 0 || c >= cols || r >= rows) return false;
    return dark(Math.floor(left + (c + 0.5) * module), Math.floor(top + (r + 0.5) * module));
  };
  // 2-module quiet zone; each output char covers 2 rows: upper/lower half blocks.
  const lines: string[] = [];
  for (let r = -2; r < rows + 2; r += 2) {
    let line = "";
    for (let c = -2; c < cols + 2; c++) {
      const up = cell(c, r);
      const down = cell(c, r + 1);
      // light background terminal-agnostic: print "white" modules as blocks
      line += !up && !down ? "█" : !up && down ? "▀" : up && !down ? "▄" : " ";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

export const QrRenderService = { renderQrPng } as const;
