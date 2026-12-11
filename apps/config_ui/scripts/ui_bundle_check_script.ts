/**
 * Bundle gate for the config UI (ADR-0007 §15), run after `npm run build`:
 *   - <repo>/dist/ui holds exactly index.html, one hashed JS file and one hashed CSS file;
 *   - JS + CSS together are at most 60 KB gzip;
 *   - index.html has no inline script or style (the page's CSP is `default-src 'self'`);
 *   - nothing from the mock server reached the bundle.
 *
 *   node scripts/ui_bundle_check_script.ts [dist-ui-dir]
 */
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const BUDGET_BYTES = 60 * 1024;
const MOCK_MARKERS = ["zano-relay-config-ui-mock", "__mock/link", "MOCK_INSTANCE", "zr_mock_", "Nguyễn Văn An"];

const distDir = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, "..", "..", "..", "dist", "ui"));
const problems: string[] = [];

function listFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [path.relative(distDir, full).split(path.sep).join("/")];
  });
}

if (!fs.existsSync(distDir)) {
  console.error(`${distDir} does not exist; run npm run build first`);
  process.exit(1);
}

const files = listFiles(distDir).sort();
const jsFiles = files.filter((file) => /^assets\/[\w-]+-[\w-]{8}\.js$/.test(file));
const cssFiles = files.filter((file) => /^assets\/[\w-]+-[\w-]{8}\.css$/.test(file));
const others = files.filter((file) => file !== "index.html" && !jsFiles.includes(file) && !cssFiles.includes(file));
if (!files.includes("index.html")) problems.push("index.html is missing");
if (jsFiles.length !== 1) problems.push(`expected exactly one hashed JS file, found ${jsFiles.length}`);
if (cssFiles.length !== 1) problems.push(`expected exactly one hashed CSS file, found ${cssFiles.length}`);
if (others.length > 0) problems.push(`unexpected files: ${others.join(", ")}`);

console.log(`dist: ${distDir}`);
console.log("file                                   raw bytes   gzip bytes");
let gzipTotal = 0;
for (const file of files) {
  const content = fs.readFileSync(path.join(distDir, file));
  const gzipBytes = gzipSync(content, { level: 9 }).length;
  if (file !== "index.html") gzipTotal += gzipBytes;
  console.log(`${file.padEnd(38)} ${String(content.length).padStart(9)}   ${String(gzipBytes).padStart(10)}`);
  const text = content.toString("utf8");
  for (const marker of MOCK_MARKERS) if (text.includes(marker)) problems.push(`${file} contains mock marker "${marker}"`);
}
console.log(`JS + CSS gzip total: ${gzipTotal} bytes (${(gzipTotal / 1024).toFixed(1)} KB) of ${BUDGET_BYTES / 1024} KB budget`);
if (gzipTotal > BUDGET_BYTES) problems.push(`JS + CSS gzip ${gzipTotal} bytes is over the ${BUDGET_BYTES} byte budget`);

const html = fs.existsSync(path.join(distDir, "index.html")) ? fs.readFileSync(path.join(distDir, "index.html"), "utf8") : "";
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) problems.push("index.html has an inline <script> (blocked by the CSP)");
if (/<style[\s>]/i.test(html) || /\sstyle=/i.test(html)) problems.push("index.html has inline styles (blocked by the CSP)");

if (problems.length > 0) {
  for (const problem of problems) console.error(`FAIL ${problem}`);
  process.exit(1);
}
console.log("OK");
