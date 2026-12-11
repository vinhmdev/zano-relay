/**
 * Import-direction rules for src/ (see docs/decisions/ADR-0001-adopt-structure-constitution.md) and apps/config_ui/ (ADR-0007 §15);
 * the hygiene rules (no cycles, nothing unresolvable) also cover tests/ and scripts/.
 *
 *   bootstrap → domains (index.ts only) → shared → core
 *
 * Inside a feature: interface → usecases → (adapters | services) → models; interface reaches only usecases
 * and models; adapters never call services.
 * Across features: only through the other feature's index.ts; models, services and adapters
 * may take types from another feature but never runtime values.
 *
 * Run: npm run boundaries   (depcruise src tests scripts; part of `make check`)
 */
const FEATURE = "^src/domains/([^/]+)/([^/]+)/";
const ANY_FEATURE_INDEX = "^src/domains/[^/]+/[^/]+/index\\.ts$";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // ---------- hygiene ----------
    {
      name: "no-circular",
      severity: "error",
      comment: "Import cycles make load order matter and hide ownership.",
      from: {},
      to: { circular: true },
    },
    {
      name: "not-to-unresolvable",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "not-to-dev-dependency",
      severity: "error",
      comment: "Production code must not import devDependencies (they are absent after npm ci --omit=dev).",
      from: { path: "^src/" },
      to: { dependencyTypes: ["npm-dev"], dependencyTypesNot: ["type-only"] },
    },
    {
      name: "zca-js-only-in-client-adapter",
      severity: "error",
      comment: "zca-js (unofficial API) is loaded at runtime in exactly one place; everything else uses the ZaloClient interface. "
        + "The adapter's own test also loads zca-js's Listener, to reproduce the library's socket behaviour with a real one.",
      from: { pathNot: "^(src|tests/unit)/domains/identity/session/adapters/zca_client_adapter(_test)?\\.ts$" },
      to: { path: "node_modules/zca-js/", dependencyTypesNot: ["type-only"] },
    },

    // ---------- the browser unit (ADR-0007 §15) ----------
    {
      name: "config-ui-imports-nothing-from-server",
      severity: "error",
      comment: "apps/config_ui runs in the browser: it talks to the server only over the HTTP contract (contracts/), never by importing src/.",
      from: { path: "^apps/config_ui/" },
      to: { path: "^(src|tests|scripts)/" },
    },
    {
      name: "server-imports-nothing-from-config-ui",
      severity: "error",
      comment: "The server serves dist/ui as static files; it never imports browser code.",
      from: { path: "^(src|tests|scripts)/" },
      to: { path: "^apps/" },
    },

    // ---------- layer matrix: bootstrap → domains → shared → core ----------
    {
      name: "core-is-a-leaf",
      severity: "error",
      comment: "core/ knows nothing about the app: no shared, domains or bootstrap.",
      from: { path: "^src/core/" },
      to: { path: "^src/(shared|domains|bootstrap)/|^src/cli\\.ts$" },
    },
    {
      name: "shared-not-to-domains",
      severity: "error",
      comment: "shared/ holds contracts used by several domains; it must not depend on any of them.",
      from: { path: "^src/shared/" },
      to: { path: "^src/(domains|bootstrap)/|^src/cli\\.ts$" },
    },
    {
      name: "domains-not-to-bootstrap",
      severity: "error",
      comment: "Only bootstrap wires features together; features never import it.",
      from: { path: "^src/domains/" },
      to: { path: "^src/bootstrap/|^src/cli\\.ts$" },
    },
    {
      name: "bootstrap-uses-feature-entrypoints",
      severity: "error",
      comment: "bootstrap registers features through their index.ts, never their internals.",
      from: { path: "^src/(bootstrap/|cli\\.ts$)" },
      to: { path: "^src/domains/", pathNot: ANY_FEATURE_INDEX },
    },
    {
      name: "entry-shim-only-to-bootstrap",
      severity: "error",
      comment: "src/cli.ts is the bin shim: it calls bootstrap and nothing else.",
      from: { path: "^src/cli\\.ts$" },
      to: { path: "^src/", pathNot: "^src/bootstrap/" },
    },

    // ---------- across features ----------
    {
      name: "cross-feature-only-via-index",
      severity: "error",
      comment: "Another feature is reached only through its index.ts (its public surface).",
      from: { path: FEATURE },
      to: { path: "^src/domains/[^/]+/[^/]+/", pathNot: ["^src/domains/$1/$2/", ANY_FEATURE_INDEX] },
    },
    {
      name: "cross-feature-types-only-below-usecases",
      severity: "error",
      comment: "models, services and adapters may borrow another feature's types, but only usecases/interface/index may call into it.",
      from: { path: `${FEATURE}(models|services|adapters)/` },
      to: { path: ANY_FEATURE_INDEX, pathNot: "^src/domains/$1/$2/", dependencyTypesNot: ["type-only"] },
    },

    // ---------- across domains ----------
    {
      name: "notification-is-a-consumer",
      severity: "error",
      comment: "ADR-0004 / domain-map: notification reads identity, messaging and sync; nothing but reporting may import it "
        + "(bootstrap wires it into the listener and get_sync_status). no-circular sees module cycles only; this keeps the "
        + "sync ⇄ notification domain cycle out.",
      from: { path: "^src/domains/", pathNot: "^src/domains/(notification|reporting)/" },
      to: { path: "^src/domains/notification/" },
    },

    // ---------- inside a feature: interface → usecases → adapters → services → models ----------
    {
      name: "models-are-leaves",
      severity: "error",
      from: { path: `${FEATURE}models/` },
      to: { path: "^src/domains/$1/$2/(services|adapters|usecases|interface)/|^src/domains/$1/$2/index\\.ts$" },
    },
    {
      name: "services-below-adapters",
      severity: "error",
      comment: "services are pure logic: no I/O adapters, no orchestration.",
      from: { path: `${FEATURE}services/` },
      to: { path: "^src/domains/$1/$2/(adapters|usecases|interface)/|^src/domains/$1/$2/index\\.ts$" },
    },
    {
      name: "adapters-below-usecases",
      severity: "error",
      from: { path: `${FEATURE}adapters/` },
      to: { path: "^src/domains/$1/$2/(usecases|interface)/|^src/domains/$1/$2/index\\.ts$" },
    },
    {
      name: "adapters-not-to-services",
      severity: "error",
      comment: "Constitution §3.1: adapters import models, shared and core only; a usecase runs the service and hands the adapter its result.",
      from: { path: `${FEATURE}adapters/` },
      to: { path: "^src/domains/$1/$2/services/" },
    },
    {
      name: "usecases-below-interface",
      severity: "error",
      from: { path: `${FEATURE}usecases/` },
      to: { path: "^src/domains/$1/$2/interface/|^src/domains/$1/$2/index\\.ts$" },
    },
    {
      name: "interface-not-to-adapters",
      severity: "error",
      comment: "Delivery code goes through usecases; it never touches persistence or wire adapters directly.",
      from: { path: `${FEATURE}interface/` },
      to: { path: "^src/domains/$1/$2/adapters/" },
    },
    {
      name: "interface-not-to-services",
      severity: "error",
      comment: "Delivery code calls usecases and reads models (ADR-0001 §3.1); domain logic in services is reached through a usecase.",
      from: { path: `${FEATURE}interface/` },
      to: { path: "^src/domains/$1/$2/services/" },
    },
    {
      name: "pure-layers-no-io",
      severity: "error",
      comment: "models and services are I/O-free: no core adapters and no Node I/O modules (pure core services such as TimeService are allowed, ADR-0001 §5).",
      from: { path: `${FEATURE}(models|services)/` },
      to: {
        path: ["^src/core/[^/]+/[^/]+_adapter\\.ts$", "^src/shared/[^/]+/[^/]+_adapter\\.ts$", "^(node:)?(fs|fs/promises|net|http|https|http2|child_process|sqlite|dgram|tls|worker_threads)$"],
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "interface-not-to-own-index",
      severity: "error",
      comment: "A feature's own files import each other directly; index.ts is for outsiders (avoids cycles).",
      from: { path: `${FEATURE}interface/` },
      to: { path: "^src/domains/$1/$2/index\\.ts$" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // tests/ and scripts/ are cruised too: every rule is scoped to src/ except hygiene (cycles, unresolvable)
    exclude: { path: "^dist/" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".js", ".mjs", ".cjs", ".json", ".d.ts"],
    },
    reporterOptions: { text: { highlightFocused: true } },
  },
};
