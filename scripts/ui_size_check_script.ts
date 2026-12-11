/**
 * Size budget of the config UI (ADR-0007 §15): the JS + CSS in dist/ui must stay ≤ 60 KB gzip.
 *
 *   node scripts/ui_size_check_script.ts [dist/ui]
 *
 * Exits 1 over budget, or when apps/config_ui exists but dist/ui was not built. Without apps/config_ui it skips.
 */
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const BUDGET_BYTES = 60 * 1024;
const root = path.resolve(import.meta.dirname, "..");
const dir = path.resolve(process.argv[2] ?? path.join(root, "dist", "ui"));

function files(d: string): string[] {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]));
}

if (!fs.existsSync(dir)) {
  if (fs.existsSync(path.join(root, "apps", "config_ui"))) {
    process.stderr.write(`ui size: ${path.relative(root, dir)} chưa có; chạy npm run build trước.\n`);
    process.exit(1);
  }
  process.stdout.write("ui size: chưa có apps/config_ui → bỏ qua.\n");
  process.exit(0);
}
const assets = files(dir).filter((f) => /\.(m?js|css)$/.test(f));
let total = 0;
for (const f of assets) {
  const size = gzipSync(fs.readFileSync(f), { level: 9 }).length;
  total += size;
  process.stdout.write(`  ${(size / 1024).toFixed(1).padStart(6)} KB  ${path.relative(dir, f)}\n`);
}
const line = `ui size: ${(total / 1024).toFixed(1)} KB gzip (JS + CSS), ngân sách ${BUDGET_BYTES / 1024} KB`;
if (total > BUDGET_BYTES) {
  process.stderr.write(`✖ ${line}: vượt ngân sách.\n`);
  process.exit(1);
}
process.stdout.write(`✔ ${line}\n`);
