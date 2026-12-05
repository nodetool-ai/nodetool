#!/usr/bin/env node
/**
 * Verifies that every guest-safe subpath export bundles cleanly under esbuild
 * without pulling in forbidden server/Node-only modules (`postgres`,
 * `drizzle-orm/postgres-js`, DB migrations, `@1password/sdk`, `Secret`,
 * `@nodetool-ai/game-runtime`, `zod` where forbidden, unapproved Node builtins
 * — including bare builtins such as `"child_process"` — or unapproved externals).
 *
 * Usage:
 *   node scripts/check-guest-exports.mjs
 */

import { builtinModules } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { PROVIDER_GUEST_RESOLVE_OPTIONS } from "../native/providers/guest/build.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Bare Node builtin module names (without the `node:` prefix). */
const BARE_NODE_BUILTINS = new Set(
  builtinModules.map((m) => (m.startsWith("node:") ? m.slice("node:".length) : m))
);

/**
 * Normalize a Node builtin specifier (bare `"child_process"` or `"node:child_process"`)
 * to its canonical `"node:<name>"` form, or return `null` if it is not a Node builtin.
 */
export function normalizeNodeBuiltin(specifier) {
  if (specifier.startsWith("node:")) {
    return specifier;
  }
  if (BARE_NODE_BUILTINS.has(specifier)) {
    return `node:${specifier}`;
  }
  return null;
}

/**
 * Per-export policy for guest-safe subpath exports (T13, T14, T16).
 *
 * Temporary allowlist entries note the exact upstream dependency chain so
 * follow-up tracks can tighten them as remaining `node:*` and `zod` edges are
 * removed.
 */
export const GUEST_EXPORT_POLICIES = [
  {
    specifier: "@nodetool-ai/models/db-sqlite",
    allowedNodeBuiltins: [
      "node:async_hooks"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    allowZod: false
  },
  {
    specifier: "@nodetool-ai/models/reads",
    allowedNodeBuiltins: [
      "node:async_hooks",
      "node:crypto",
      "node:util"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    // Transitively reaches zod via @nodetool-ai/protocol (run-trace, creative, api-schemas/js-scripts)
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/models/documents",
    allowedNodeBuiltins: [
      "node:async_hooks",
      "node:crypto",
      "node:util",
      "node:fs",
      "node:path"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    // Transitively reaches zod via @nodetool-ai/protocol (run-trace, creative, api-schemas/js-scripts)
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/runtime/providers",
    allowedNodeBuiltins: [
      "node:fs",
      "node:os",
      "node:path"
    ],
    allowedExternals: [
      // Optional codec reached via dynamic import("./media/index.js") in media-loader.ts
      "node-av"
    ],
    // Transitively reaches zod via @nodetool-ai/protocol (run-trace, messages, missing-runtime-package)
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/runtime/chat",
    allowedNodeBuiltins: [
      "node:fs",
      "node:os",
      "node:path"
    ],
    allowedExternals: [
      // Optional codec reached via dynamic import("./media/index.js") in media-loader.ts
      "node-av"
    ],
    // Publicly re-exports zodToJsonSchema from @nodetool-ai/protocol/zod-schema
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/runtime/workspace",
    allowedNodeBuiltins: [
      "node:crypto",
      "node:fs",
      "node:fs/promises",
      "node:http",
      "node:https",
      "node:os",
      "node:path",
      "node:url"
    ],
    allowedExternals: [],
    allowZod: false
  },
  {
    specifier: "@nodetool-ai/runtime/media-ref",
    allowedNodeBuiltins: [
      "node:crypto",
      "node:fs",
      "node:fs/promises",
      "node:http",
      "node:https",
      "node:os",
      "node:path",
      "node:url"
    ],
    allowedExternals: [],
    // Transitively reaches zod via @nodetool-ai/protocol (missing-runtime-package, run-trace) and @nodetool-ai/config/optional-modules
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/config/paths",
    allowedNodeBuiltins: [],
    allowedExternals: [],
    allowZod: false
  },
  {
    specifier: "@nodetool-ai/config/types",
    allowedNodeBuiltins: [],
    allowedExternals: [],
    allowZod: false
  },
  {
    specifier: "@nodetool-ai/protocol/guest",
    allowedNodeBuiltins: [],
    allowedExternals: [],
    // Protocol message, run-trace, and sandbox-package schemas use zod.
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/chat/guest",
    allowedNodeBuiltins: [],
    allowedExternals: [],
    // Transitively reaches zod via @nodetool-ai/protocol/guest and @nodetool-ai/agents/chat-loop.
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/agents/chat-loop",
    allowedNodeBuiltins: [],
    allowedExternals: [],
    // Tool base class uses zod for parameter validation.
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/agents/guest",
    allowedNodeBuiltins: [],
    allowedExternals: [],
    // Tool base class and @nodetool-ai/protocol/guest use zod.
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/asset-services/folder-locks",
    allowedNodeBuiltins: [
      "node:async_hooks",
      "node:crypto",
      "node:fs/promises",
      "node:os",
      "node:path",
      "node:timers/promises"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    allowZod: false
  },
  {
    specifier: "@nodetool-ai/asset-services/project-asset-file",
    allowedNodeBuiltins: [
      "node:crypto",
      "node:fs",
      "node:fs/promises",
      "node:http",
      "node:https",
      "node:os",
      "node:path",
      "node:url"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    allowZod: false
  },
  {
    specifier: "@nodetool-ai/document-services/module",
    allowedNodeBuiltins: [
      "node:async_hooks",
      "node:crypto",
      "node:util"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    // Validates document save payloads with zod and compiled schema checks.
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/document-services/settings-module",
    allowedNodeBuiltins: [
      "node:async_hooks",
      "node:crypto"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    // Validates settings mutation payloads with zod.
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/document-services/reads",
    allowedNodeBuiltins: [
      "node:async_hooks",
      "node:crypto",
      "node:util"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    // Transitively reaches zod via @nodetool-ai/models/reads.
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/service-module",
    allowedNodeBuiltins: [],
    allowedExternals: [],
    allowZod: false
  },
  {
    specifier: "@nodetool-ai/service-module/guest",
    allowedNodeBuiltins: [],
    allowedExternals: [],
    allowZod: false
  }
];

/**
 * Forbidden module specifiers and bundled file path patterns.
 */
const ALWAYS_FORBIDDEN_SPECIFIERS = [
  { label: "postgres", test: (p) => p === "postgres" || p.startsWith("postgres/") },
  { label: "drizzle-orm/postgres-js", test: (p) => p === "drizzle-orm/postgres-js" || p.startsWith("drizzle-orm/postgres-js/") },
  { label: "@nodetool-ai/database-postgres", test: (p) => p === "@nodetool-ai/database-postgres" || p.startsWith("@nodetool-ai/database-postgres/") },
  { label: "@1password/sdk", test: (p) => p === "@1password/sdk" || p.startsWith("@1password/sdk/") },
  { label: "@nodetool-ai/models/secret", test: (p) => p === "@nodetool-ai/models/secret" },
  { label: "@nodetool-ai/game-runtime", test: (p) => p === "@nodetool-ai/game-runtime" || p.startsWith("@nodetool-ai/game-runtime/") },
  { label: "migrations", test: (p) => p === "drizzle-orm/migrator" || /(^|\/)migrations(\/|\.|$)/.test(p) }
];

const ALWAYS_FORBIDDEN_INPUT_PATHS = [
  { label: "postgres", pattern: /(^|\/)node_modules\/postgres\// },
  { label: "drizzle-orm/postgres-js", pattern: /(^|\/)node_modules\/drizzle-orm\/postgres-js\// },
  { label: "database-postgres", pattern: /(^|\/)packages\/database-postgres\// },
  { label: "db-postgres", pattern: /(^|\/)packages\/models\/(src|dist)\/db-postgres\./ },
  { label: "schema-pg", pattern: /(^|\/)packages\/models\/(src|dist)\/schema-pg(\/|\.)/ },
  { label: "migrations", pattern: /(^|\/)(packages\/(models|database-sqlite|database-postgres)\/(src|dist)\/migrations(\/|\.)|node_modules\/drizzle-orm\/migrator)/ },
  { label: "@1password/sdk", pattern: /(^|\/)node_modules\/@1password\/sdk\// },
  { label: "Secret", pattern: /(^|\/)packages\/models\/(src|dist)\/(models\/)?secret\./ },
  { label: "@nodetool-ai/game-runtime", pattern: /(^|\/)packages\/game-runtime\// }
];

function isZodSpecifier(specifier) {
  return specifier === "zod" || specifier.startsWith("zod/");
}

function isZodInputPath(inputPath) {
  return /(^|\/)node_modules\/zod\//.test(inputPath);
}

function isUnpackedSourceInput(inputPath) {
  return (
    /(^|\/)packages\/[^/]+\/src\//.test(inputPath) ||
    /(^|\/)src\/.+\.(?:[cm]?ts|tsx)$/.test(inputPath)
  );
}

export const DEV_GUEST_RESOLVE_OPTIONS = {
  platform: PROVIDER_GUEST_RESOLVE_OPTIONS.platform,
  mainFields: [...PROVIDER_GUEST_RESOLVE_OPTIONS.mainFields],
  conditions: [...PROVIDER_GUEST_RESOLVE_OPTIONS.conditions]
};
export const DIST_GUEST_RESOLVE_OPTIONS = {
  platform: PROVIDER_GUEST_RESOLVE_OPTIONS.platform,
  mainFields: [...PROVIDER_GUEST_RESOLVE_OPTIONS.mainFields],
  conditions: PROVIDER_GUEST_RESOLVE_OPTIONS.conditions.filter((c) => c !== "nodetool-dev")
};

async function auditGuestBundlePass(policy, {
  resolveDir,
  platform,
  mainFields,
  conditions,
  targetLabel,
  forbidSrcInputs,
  allowedNodeBuiltins,
  allowedExternals,
  allowZod,
  addViolation
}) {
  const prefix = targetLabel ? `[${targetLabel}] ` : "";
  let result;
  try {
    result = await build({
      stdin: {
        contents: `export * from ${JSON.stringify(policy.specifier)};`,
        resolveDir,
        loader: "js"
      },
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      // Shared verbatim with native/providers/guest/build.mjs so the audit
      // resolves the exact same dependency graph as the actual guest bundle.
      platform,
      mainFields,
      conditions,
      logLevel: "silent",
      plugins: [
        {
          name: "guest-export-guard",
          setup(b) {
            b.onResolve({ filter: /.*/ }, (args) => {
              const p = args.path;

              // Externalize always-forbidden specifiers so post-treeshake audit catches live edges cleanly.
              for (const rule of ALWAYS_FORBIDDEN_SPECIFIERS) {
                if (rule.test(p)) {
                  return { path: p, external: true };
                }
              }

              // Externalize zod when disallowed so esbuild does not fail or mask it, then audit post-treeshake.
              if (!allowZod && isZodSpecifier(p)) {
                return { path: p, external: true };
              }

              // Normalize and externalize both `node:*` and bare Node builtins (e.g. "child_process").
              const normalizedBuiltin = normalizeNodeBuiltin(p);
              if (normalizedBuiltin !== null) {
                return { path: normalizedBuiltin, external: true };
              }

              // Allow explicitly approved native/optional externals.
              if (allowedExternals.has(p)) {
                return { path: p, external: true };
              }

              return null;
            });
          }
        }
      ]
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    addViolation(`${prefix}esbuild bundle failed: ${detail}`);
    return { inputCount: 0 };
  }

  const outputs = Object.values(result.metafile?.outputs ?? {});
  const liveInputs = new Set();

  // 0. Audit every resolved input in metafile.inputs before filtering by
  //    bytesInOutput > 0 so zero-byte type/re-export barrels still fail the
  //    packed dist publishability check if they resolve outside dist/.
  if (forbidSrcInputs) {
    for (const rawInput of Object.keys(result.metafile?.inputs ?? {})) {
      if (rawInput.startsWith("<")) continue;
      const normalized = rawInput.replaceAll("\\", "/");
      if (isUnpackedSourceInput(normalized)) {
        addViolation(`${prefix}packed dist resolution hit source file "${normalized}" without nodetool-dev`);
      }
    }
  }

  for (const output of outputs) {
    // 1. Audit every external import surviving into the bundled output.
    for (const imp of output.imports ?? []) {
      if (!imp.external) continue;
      const p = imp.path;

      let matchedForbidden = false;
      for (const rule of ALWAYS_FORBIDDEN_SPECIFIERS) {
        if (rule.test(p)) {
          addViolation(`${prefix}forbidden import "${p}" (${rule.label})`);
          matchedForbidden = true;
        }
      }
      if (matchedForbidden) continue;

      if (!allowZod && isZodSpecifier(p)) {
        addViolation(`${prefix}forbidden import "${p}" (zod)`);
        continue;
      }

      const normalizedBuiltin = normalizeNodeBuiltin(p);
      if (normalizedBuiltin !== null) {
        if (!allowedNodeBuiltins.has(normalizedBuiltin)) {
          addViolation(`${prefix}unapproved node builtin "${normalizedBuiltin}"`);
        }
        continue;
      }

      if (!allowedExternals.has(p)) {
        addViolation(`${prefix}unapproved external import "${p}"`);
      }
    }

    // 2. Audit every bundled module contributing bytes to the output.
    for (const [rawInput, info] of Object.entries(output.inputs ?? {})) {
      if (!info || info.bytesInOutput <= 0) continue;
      const normalized = rawInput.replaceAll("\\", "/");
      liveInputs.add(normalized);
      for (const rule of ALWAYS_FORBIDDEN_INPUT_PATHS) {
        if (rule.pattern.test(normalized)) {
          addViolation(`${prefix}bundled forbidden module "${normalized}" (${rule.label})`);
        }
      }
      if (!allowZod && isZodInputPath(normalized)) {
        addViolation(`${prefix}bundled forbidden module "${normalized}" (zod)`);
      }
    }
  }

  return { inputCount: liveInputs.size };
}

/**
 * Bundle a single guest-safe export policy with esbuild (matching the guest
 * module builder's browser remapping and `nodetool-guest` condition rules) and
 * return any violations found across live bundled inputs and remaining external
 * imports.
 *
 * Package exports are audited twice by default: once with `nodetool-dev`
 * (source) and once without `nodetool-dev` (packed `dist/`), catching both
 * missing compiled files and `nodetool-guest` entries that accidentally point
 * into `src/` in published packages.
 */
export async function checkGuestExport(policy, options = {}) {
  const resolveDir = options.resolveDir ?? REPO_ROOT;
  const allowedNodeBuiltins = new Set(
    (policy.allowedNodeBuiltins ?? []).map((b) => normalizeNodeBuiltin(b) ?? b)
  );
  const allowedExternals = new Set(policy.allowedExternals ?? []);
  const allowZod = policy.allowZod === true;

  const violations = [];
  const seenViolations = new Set();
  const addViolation = (message) => {
    if (!seenViolations.has(message)) {
      seenViolations.add(message);
      violations.push(message);
    }
  };

  if (options.conditions) {
    const pass = await auditGuestBundlePass(policy, {
      resolveDir,
      platform: options.platform ?? DEV_GUEST_RESOLVE_OPTIONS.platform,
      mainFields: options.mainFields ?? DEV_GUEST_RESOLVE_OPTIONS.mainFields,
      conditions: options.conditions,
      targetLabel: options.targetLabel ?? "",
      forbidSrcInputs: options.forbidSrcInputs ?? !options.conditions.includes("nodetool-dev"),
      allowedNodeBuiltins,
      allowedExternals,
      allowZod,
      addViolation
    });
    return {
      specifier: policy.specifier,
      ok: violations.length === 0,
      inputCount: pass.inputCount,
      violations
    };
  }

  const devPass = await auditGuestBundlePass(policy, {
    resolveDir,
    platform: options.platform ?? DEV_GUEST_RESOLVE_OPTIONS.platform,
    mainFields: options.mainFields ?? DEV_GUEST_RESOLVE_OPTIONS.mainFields,
    conditions: DEV_GUEST_RESOLVE_OPTIONS.conditions,
    targetLabel: "",
    forbidSrcInputs: false,
    allowedNodeBuiltins,
    allowedExternals,
    allowZod,
    addViolation
  });

  const shouldAuditDist = options.auditDist ?? !policy.specifier.startsWith(".");
  let distInputCount;
  if (shouldAuditDist) {
    const distPass = await auditGuestBundlePass(policy, {
      resolveDir,
      platform: options.platform ?? DIST_GUEST_RESOLVE_OPTIONS.platform,
      mainFields: options.mainFields ?? DIST_GUEST_RESOLVE_OPTIONS.mainFields,
      conditions: DIST_GUEST_RESOLVE_OPTIONS.conditions,
      targetLabel: "dist",
      forbidSrcInputs: true,
      allowedNodeBuiltins,
      allowedExternals,
      allowZod,
      addViolation
    });
    distInputCount = distPass.inputCount;
  }

  return {
    specifier: policy.specifier,
    ok: violations.length === 0,
    inputCount: devPass.inputCount,
    ...(distInputCount !== undefined ? { distInputCount } : {}),
    violations
  };
}

/**
 * Run the guest-export check across all configured policies.
 */
export async function checkGuestExports(policies = GUEST_EXPORT_POLICIES, options = {}) {
  const results = [];
  for (const policy of policies) {
    results.push(await checkGuestExport(policy, options));
  }
  return {
    ok: results.every((r) => r.ok),
    results
  };
}

async function main() {
  const summary = await checkGuestExports();
  for (const r of summary.results) {
    if (r.ok) {
      const distNote = r.distInputCount !== undefined ? `, ${r.distInputCount} dist inputs` : "";
      console.log(`check:guest-exports: ok ${r.specifier} (${r.inputCount} inputs${distNote})`);
    } else {
      console.error(`check:guest-exports: FAIL ${r.specifier}`);
      for (const v of r.violations) {
        console.error(`  - ${v}`);
      }
    }
  }
  if (!summary.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
