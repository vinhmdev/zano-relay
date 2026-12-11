import { test } from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { ImageProbeService } from "../../../../src/core/media/image_probe_service.ts";

const { format, dimensions } = ImageProbeService;

/** Minimal baseline JPEG header: SOI, APP0, SOF0 (height 48, width 64). */
const jpeg = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x30, 0x00, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
]);

test("PNG, JPEG, GIF and WebP are recognised from bytes, with their pixel size", () => {
  const png = PNG.sync.write(new PNG({ width: 3, height: 2 }));
  assert.equal(format(png), "png");
  assert.deepEqual(dimensions(png), { width: 3, height: 2 });
  assert.equal(format(jpeg), "jpeg");
  assert.deepEqual(dimensions(jpeg), { width: 64, height: 48 });
  const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([0x0a, 0x00, 0x05, 0x00])]);
  assert.equal(format(gif), "gif");
  assert.deepEqual(dimensions(gif), { width: 10, height: 5 });
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "latin1");
  webp.write("WEBP", 8, "latin1");
  webp.write("VP8X", 12, "latin1");
  webp.writeUIntLE(99, 24, 3);
  webp.writeUIntLE(49, 27, 3);
  assert.equal(format(webp), "webp");
  assert.deepEqual(dimensions(webp), { width: 100, height: 50 });
});

test("anything else, or a header cut short, gives null instead of throwing", () => {
  assert.equal(format(Buffer.from("%PDF-1.7")), null);
  assert.equal(dimensions(Buffer.from("hello")), null);
  assert.equal(dimensions(jpeg.subarray(0, 12)), null);
  assert.equal(dimensions(PNG.sync.write(new PNG({ width: 1, height: 1 })).subarray(0, 20)), null);
});
