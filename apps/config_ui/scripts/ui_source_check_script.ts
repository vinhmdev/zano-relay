/**
 * Import gate for the browser unit (ADR-0007 §15; STRUCTURE_AND_NAMING_CONSTITUTION §3), part of `npm run check`:
 *   - src/ imports nothing outside apps/config_ui/src (in particular nothing from the repo's own src/),
 *     and only the packages preact, preact/hooks and @preact/signals;
 *   - generated/ is imported only by adapters/;
 *   - interface/ never imports adapters/.
 *
 *   node scripts/ui_source_check_script.ts
 */
import fs from "node:fs";
import path from "node:path";

const ALLOWED_PACKAGES = new Set(["preact", "preact/hooks", "@preact/signals"]);
const IMPORT = /^\s*(?:import|export)\b[^"']*?from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']/gm;

const appSrc = path.resolve(import.meta.dirname, "..", "src");
const problems: string[] = [];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(full) : /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

let importCount = 0;
for (const file of sourceFiles(appSrc)) {
  const from = path.relative(appSrc, file).split(path.sep).join("/");
  if (from.startsWith("generated/")) continue;
  for (const match of fs.readFileSync(file, "utf8").matchAll(IMPORT)) {
    const specifier = match[1] ?? match[2] ?? "";
    importCount += 1;
    if (!specifier.startsWith(".")) {
      if (!ALLOWED_PACKAGES.has(specifier)) problems.push(`${from}: imports package "${specifier}"`);
      continue;
    }
    const target = path.relative(appSrc, path.resolve(path.dirname(file), specifier)).split(path.sep).join("/");
    if (target.startsWith("..")) problems.push(`${from}: imports "${specifier}", outside apps/config_ui/src`);
    if (target.startsWith("generated/") && !from.includes("/adapters/")) problems.push(`${from}: only adapters/ may import generated/`);
    if (from.includes("/interface/") && target.includes("/adapters/")) problems.push(`${from}: interface/ must not import adapters/`);
  }
}
if (importCount < 20) problems.push(`found only ${importCount} imports under ${appSrc}; is the path right?`);

if (problems.length > 0) {
  for (const problem of problems) console.error(`FAIL ${problem}`);
  process.exit(1);
}
console.log(`OK: ${importCount} imports checked under apps/config_ui/src`);
