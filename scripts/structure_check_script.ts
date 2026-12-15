/**
 * Structure and naming gate (part of `make check`): placement, vocabulary and alignment rules from
 * docs/decisions/ADR-0001-adopt-structure-constitution.md that dependency-cruiser cannot express.
 *
 *   node scripts/structure_check_script.ts [root]
 *
 * Exits 1 and lists every problem when a rule is broken. Import direction lives in .dependency-cruiser.cjs.
 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, ".."));
const problems: string[] = [];
const fail = (file: string, msg: string): void => {
  problems.push(`${file}: ${msg}`);
};

/** Ratified role suffixes and the folder each one may live in (ADR-0001 §4). */
const ROLE_FOLDERS: Record<string, readonly string[]> = {
  models: ["model"],
  services: ["service", "engine"],
  usecases: ["usecase"],
  adapters: ["repository", "adapter", "mapper"],
  interface: ["handler"],
};
const CORE_ROLES = ["service", "engine", "adapter"];
const SHARED_ROLES = ["model", "config", "adapter", "service"];
const BOOTSTRAP_ROLES = ["module"];
const DOMAINS = ["identity", "directory", "messaging", "media", "sync", "notification", "reporting", "integration"];
const SRC_TOP = ["bootstrap", "core", "shared", "domains", "cli.ts"];
const BANNED_DIRS = new Set(["util", "utils", "helper", "helpers", "common", "misc", "manager", "managers", "data", "types", "lib", "stuff"]);
/** Shims that must keep their name because something outside src/ points at them (docs/known-violations.md). */
const KNOWN_SHIMS = new Set(["src/cli.ts"]);
const SNAKE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
/** Words whose PascalCase form is not just a capitalised first letter. */
const PASCAL_WORDS: Record<string, string> = { usecase: "UseCase" };

const rel = (p: string): string => path.relative(root, p).split(path.sep).join("/");

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      checkDirName(full);
      out.push(...walk(full));
    } else out.push(full);
  }
  return out;
}

function checkDirName(dir: string): void {
  const name = path.basename(dir);
  if (!SNAKE.test(name)) fail(rel(dir), `directory name must be snake_case`);
  if (BANNED_DIRS.has(name)) fail(rel(dir), `"${name}" is a banned grab-bag folder; name the concept instead`);
}

function pascal(stem: string): string {
  return stem.split("_").map((w) => PASCAL_WORDS[w] ?? w.charAt(0).toUpperCase() + w.slice(1)).join("");
}

/** The symbol a file must export: name without the role for models, otherwise the full PascalCase name. */
function primarySymbol(stem: string, role: string): string {
  return role === "model" ? pascal(stem.slice(0, -"_model".length)) : pascal(stem);
}

function exportedNames(source: string): Set<string> {
  const names = new Set<string>();
  const re = /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:const|let|class|function|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of source.matchAll(re)) if (m[1]) names.add(m[1]);
  return names;
}

function checkSourceFile(file: string, allowedRoles: readonly string[]): void {
  const r = rel(file);
  const stem = path.basename(file, ".ts");
  const role = allowedRoles.find((s) => stem.endsWith(`_${s}`));
  if (!role) {
    fail(r, `file name must end in one of: ${allowedRoles.map((s) => `_${s}`).join(", ")}`);
    return;
  }
  const want = primarySymbol(stem, role);
  if (!exportedNames(fs.readFileSync(file, "utf8")).has(want)) fail(r, `primary export must be named ${want} (matches the file name)`);
}

// ---------- src/ ----------
const srcDir = path.join(root, "src");
for (const entry of fs.readdirSync(srcDir)) {
  if (!SRC_TOP.includes(entry)) fail(`src/${entry}`, `top level of src/ is limited to ${SRC_TOP.join(", ")}`);
}
for (const file of walk(srcDir)) {
  const r = rel(file);
  if (KNOWN_SHIMS.has(r)) continue;
  if (!file.endsWith(".ts")) {
    fail(r, "only .ts files belong in src/");
    continue;
  }
  const stem = path.basename(file, ".ts");
  if (!SNAKE.test(stem)) fail(r, "file name must be snake_case");
  const parts = r.split("/"); // src, layer, ...
  const layer = parts[1];
  if (layer === "core") {
    if (parts.length !== 4) fail(r, "core files live at src/core/<concern>/<file>.ts");
    checkSourceFile(file, CORE_ROLES);
  } else if (layer === "shared") {
    if (parts.length !== 4) fail(r, "shared files live at src/shared/<concern>/<file>.ts");
    checkSourceFile(file, SHARED_ROLES);
  } else if (layer === "bootstrap") {
    if (parts.length !== 3) fail(r, "bootstrap files live directly in src/bootstrap/");
    checkSourceFile(file, BOOTSTRAP_ROLES);
  } else if (layer === "domains") {
    const [, , domain, feature, folder, leaf] = parts;
    if (!domain || !DOMAINS.includes(domain)) {
      fail(r, `unknown domain; ratified domains are ${DOMAINS.join(", ")} (add one through an ADR)`);
      continue;
    }
    if (!feature || parts.length < 5) {
      fail(r, "domain files live under src/domains/<domain>/<feature>/");
      continue;
    }
    if (parts.length === 5) {
      if (folder !== "index.ts") fail(r, "only index.ts may sit at the root of a feature");
      else {
        const src = fs.readFileSync(file, "utf8");
        if (/^\s*(export\s+)?(async\s+)?(function|class)\s/m.test(src)) fail(r, "index.ts is an entrypoint: re-exports and owned-table constants only, no logic");
      }
      continue;
    }
    const roles = folder ? ROLE_FOLDERS[folder] : undefined;
    if (!roles) {
      fail(r, `feature sub-folders are limited to ${Object.keys(ROLE_FOLDERS).join(", ")}`);
      continue;
    }
    if (parts.length !== 6 || !leaf) {
      fail(r, `no nesting below ${folder}/`);
      continue;
    }
    checkSourceFile(file, roles);
  }
}
for (const domain of fs.existsSync(path.join(srcDir, "domains")) ? fs.readdirSync(path.join(srcDir, "domains")) : []) {
  const domainDir = path.join(srcDir, "domains", domain);
  if (!fs.statSync(domainDir).isDirectory()) continue;
  for (const feature of fs.readdirSync(domainDir)) {
    const featureDir = path.join(domainDir, feature);
    if (fs.statSync(featureDir).isDirectory() && !fs.existsSync(path.join(featureDir, "index.ts"))) {
      fail(rel(featureDir), "every feature has exactly one entrypoint: index.ts");
    }
  }
}

// ---------- interface → another feature's adapters, laundered through its index.ts ----------
// dependency-cruiser sees `interface → other/index.ts` and allows it; this rule looks through the
// index to where each imported value is defined. Delivery code reaches other features through their
// usecases (or models/services), never their repositories (review plausible 7).
const INDEX_REEXPORT = /export\s*\{([^}]*)\}\s*from\s*["']\.\/([a-z_]+)\//g;
const NAMED_IMPORT = /import\s*(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+\/index\.ts)["']/g;
const names = (list: string): Array<{ name: string; typeOnly: boolean }> => list.split(",").map((x) => x.trim()).filter(Boolean)
  .map((x) => ({ typeOnly: x.startsWith("type "), name: (x.replace(/^type\s+/, "").split(/\s+as\s+/)[0] ?? "").trim() }));
for (const file of walk(path.join(srcDir, "domains")).filter((f) => rel(f).split("/")[4] === "interface")) {
  const source = fs.readFileSync(file, "utf8");
  for (const imp of source.matchAll(NAMED_IMPORT)) {
    const index = path.resolve(path.dirname(file), imp[3] ?? "");
    if (path.dirname(index) === path.dirname(path.dirname(file)) || !fs.existsSync(index)) continue;
    const folderOf = new Map<string, string>();
    for (const ex of fs.readFileSync(index, "utf8").matchAll(INDEX_REEXPORT)) for (const n of names(ex[1] ?? "")) folderOf.set(n.name, ex[2] ?? "");
    for (const n of names(imp[2] ?? "")) {
      if (imp[1] || n.typeOnly) continue;
      if (folderOf.get(n.name) === "adapters") fail(rel(file), `imports ${n.name} from ${rel(index)}, which re-exports it from adapters/; go through a usecase of that feature`);
    }
  }
}

// ---------- tests/ ----------
const testsDir = path.join(root, "tests");
const TEST_ROOTS = ["unit", "integration", "fixtures", "support"];
for (const entry of fs.existsSync(testsDir) ? fs.readdirSync(testsDir) : []) {
  if (!TEST_ROOTS.includes(entry)) fail(`tests/${entry}`, `top level of tests/ is limited to ${TEST_ROOTS.join(", ")}`);
}
for (const file of walk(testsDir)) {
  const r = rel(file);
  const stem = path.basename(file, ".ts");
  if (!file.endsWith(".ts") || !SNAKE.test(stem)) {
    fail(r, "test files are snake_case .ts");
    continue;
  }
  const [, kind, ...rest] = r.split("/");
  const source = fs.readFileSync(file, "utf8");
  if (kind === "unit" || kind === "integration") {
    if (!stem.endsWith("_test")) {
      fail(r, "files under tests/unit and tests/integration end in _test.ts");
      continue;
    }
    // mirror rule: tests/<kind>/<path>/<name>_test.ts tests src/<path>/<name>.ts
    const mirrored = path.join(srcDir, ...rest.slice(0, -1), `${stem.slice(0, -"_test".length)}.ts`);
    if (!fs.existsSync(mirrored)) fail(r, `does not mirror a source file (expected ${rel(mirrored)})`);
  } else {
    if (!/_(fixture|fake)$/.test(stem)) fail(r, "test support files end in _fixture.ts or _fake.ts");
    if (/from\s+["']node:test["']/.test(source)) fail(r, "support files must not declare tests (no node:test import)");
  }
}

// ---------- scripts/ ----------
for (const file of walk(path.join(root, "scripts"))) {
  const stem = path.basename(file, ".ts");
  if (!file.endsWith(".ts") || !SNAKE.test(stem) || !stem.endsWith("_script")) fail(rel(file), "scripts are snake_case and end in _script.ts");
}

// ---------- apps/config_ui/: the browser unit (ADR-0007 §15) ----------
// A second unit root beside src/: src/bootstrap/*_module.tsx, src/core/<concern>/<file>, src/shared/<concern>/<file>,
// src/domains/<domain>/<feature>/{index.ts, interface: _screen, adapters: _api_adapter, models: _model,
// services: _service, usecases: _usecase}/ and src/generated/ (from the contract, any name). The page adds two
// UI-only domains to the server's: instance (switcher, overview) and integration (agent apps). Files outside
// apps/config_ui/src (index.html, configs, its own tests/ and scripts/) follow the unit's own check:source.
// Import direction (nothing from the server's src/) is in .dependency-cruiser.cjs.
const appsDir = path.join(root, "apps");
const APP_UNITS = ["config_ui"];
const APP_SRC_TOP = ["bootstrap", "core", "domains", "shared", "generated"];
const APP_DOMAINS = [...DOMAINS, "instance", "integration"];
const APP_CORE_ROLES = ["adapter", "repository", "service"];
const APP_ROLE_FOLDERS: Record<string, readonly string[]> = {
  interface: ["screen"], adapters: ["api_adapter"], models: ["model"], services: ["service"], usecases: ["usecase"],
};
const APP_EXT = /\.(ts|tsx|css)$/;
for (const entry of fs.existsSync(appsDir) ? fs.readdirSync(appsDir) : []) {
  if (!APP_UNITS.includes(entry)) fail(`apps/${entry}`, `apps/ holds only the ratified units: ${APP_UNITS.join(", ")} (add one through an ADR)`);
}
const appSrc = path.join(appsDir, "config_ui", "src");
for (const file of walk(appSrc).filter((f) => !f.includes(`${path.sep}node_modules${path.sep}`))) {
  const r = rel(file);
  const parts = r.split("/").slice(3); // apps, config_ui, src
  const top = parts[0] ?? "";
  if (!APP_SRC_TOP.includes(top)) {
    fail(r, `top level of apps/config_ui/src is limited to ${APP_SRC_TOP.join(", ")}`);
    continue;
  }
  if (top === "generated") continue;
  if (!APP_EXT.test(file)) {
    fail(r, "apps/config_ui/src holds .ts, .tsx and .css files");
    continue;
  }
  const stem = path.basename(file).replace(APP_EXT, "");
  if (!SNAKE.test(stem)) fail(r, "file name must be snake_case");
  if (file.endsWith(".css")) continue;
  const roleFile = (roles: readonly string[]): void => {
    const role = roles.find((x) => stem.endsWith(`_${x}`));
    if (!role) fail(r, `file name must end in one of: ${roles.map((x) => `_${x}`).join(", ")}`);
    else if (!exportedNames(fs.readFileSync(file, "utf8")).has(primarySymbol(stem, role))) fail(r, `primary export must be named ${primarySymbol(stem, role)} (matches the file name)`);
  };
  if (top === "bootstrap") {
    if (parts.length !== 2) fail(r, "bootstrap files live directly in apps/config_ui/src/bootstrap/");
    roleFile(["module"]);
  } else if (top === "shared") {
    if (parts.length !== 3) fail(r, "shared files live at apps/config_ui/src/shared/<concern>/<file>");
  } else if (top === "core") {
    if (parts.length !== 3) fail(r, "core files live at apps/config_ui/src/core/<concern>/<file>");
    roleFile(APP_CORE_ROLES);
  } else {
    const [, domain, , folder] = parts;
    if (!domain || !APP_DOMAINS.includes(domain)) fail(r, `unknown domain; the page's domains are ${APP_DOMAINS.join(", ")}`);
    else if (parts.length === 4 && folder === "index.ts") continue;
    else if (parts.length !== 5 || !folder || !APP_ROLE_FOLDERS[folder]) fail(r, `files live at apps/config_ui/src/domains/<domain>/<feature>/{index.ts,${Object.keys(APP_ROLE_FOLDERS).join(",")}}/<file>`);
    else roleFile(APP_ROLE_FOLDERS[folder] ?? []);
  }
}

// ---------- contracts/: API contracts shared by the units (ADR-0007 §15) ----------
for (const file of walk(path.join(root, "contracts"))) {
  const name = path.basename(file);
  if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*\.(openapi\.yaml|schema\.json)$/.test(name)) fail(rel(file), "contracts are snake_case <name>.openapi.yaml or <name>.schema.json");
}

if (problems.length > 0) {
  process.stderr.write(`structure check: ${problems.length} problem(s)\n${problems.map((p) => `  ✖ ${p}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write("✔ structure check passed (placement, naming, alignment, test mirroring)\n");
