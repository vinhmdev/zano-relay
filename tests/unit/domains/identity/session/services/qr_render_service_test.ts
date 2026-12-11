import { test } from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { QrRenderService } from "../../../../../../src/domains/identity/session/services/qr_render_service.ts";

const { renderQrPng } = QrRenderService;

test("QR PNG is rendered to terminal blocks by sampling modules", () => {
  // synthetic 25×25-module code with a finder pattern at top-left, 4 px per module, 8 px quiet zone
  const modules = 25;
  const px = 4;
  const size = modules * px + 16;
  const png = new PNG({ width: size, height: size });
  const darkAt = (c: number, r: number) => {
    const inFinder = (x: number, y: number) => x < 7 && y < 7 && (x === 0 || y === 0 || x === 6 || y === 6 || (x >= 2 && x <= 4 && y >= 2 && y <= 4));
    return inFinder(c, r) || inFinder(modules - 1 - c, r) || inFinder(c, modules - 1 - r) || (c + r) % 3 === 0 && c > 8 && r > 8;
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = Math.floor((x - 8) / px);
    const r = Math.floor((y - 8) / px);
    const dark = x >= 8 && y >= 8 && c < modules && r < modules && darkAt(c, r);
    const i = (y * size + x) * 4;
    png.data[i] = png.data[i + 1] = png.data[i + 2] = dark ? 0 : 255;
    png.data[i + 3] = 255;
  }
  const art = renderQrPng(PNG.sync.write(png));
  assert.ok(art);
  const lines = art.split("\n");
  assert.equal(lines.length, Math.ceil((modules + 4) / 2));
  assert.equal(lines[0]?.length, modules + 4);
  // the quiet zone row is fully "light"
  assert.equal(lines[0], "█".repeat(modules + 4));
});
