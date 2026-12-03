#!/usr/bin/env node
/**
 * Verifies that every guest-safe subpath export bundles cleanly under esbuild
 * `platform: "neutral"` without pulling in forbidden server/Node-only modules
 * (`postgres`, `drizzle-orm/postgres-js`, DB migrations, `@1password/sdk`,
 * `Secret`, `@nodetool-ai/game-runtime`, `zod` where forbidden, or unapproved
 * `node:*` builtins).
 *
 * Usage:
 *   node scripts/check-guest-exports.mjs
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Per-export policy for guest-safe subpath exports (T13, T14, T16).
 *
 * Temporary allowlist entries are marked with `TODO(T15)` / `TODO(T17)` so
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
    // TODO(T15/T17): transitively reaches zod via @nodetool-ai/protocol and @nodetool-ai/app-runtime
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/models/documents",
    allowedNodeBuiltins: [
      "node:async_hooks",
      "node:crypto",
      "node:util",
      // TODO(T15): move project.ts / asset.ts / workspace.ts filesystem access onto Env
      "node:fs",
      "node:path"
    ],
    allowedExternals: [
      "better-sqlite3"
    ],
    // TODO(T15/T17): transitively reaches zod via @nodetool-ai/protocol and @nodetool-ai/app-runtime
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/runtime/providers",
    allowedNodeBuiltins: [
      "node:crypto",
      "node:util",
      // TODO(T15): remove direct Node builtins from provider helpers / media-loader
      "node:child_process",
      "node:fs",
      "node:fs/promises",
      "node:os",
      "node:path",
      "node:readline",
      "node:stream",
      "node:stream/promises"
    ],
    allowedExternals: [
      // Optional codec reached via dynamic import("./media/index.js") in media-loader.ts
      "node-av"
    ],
    // TODO(T15/T17): transitively reaches zod via @nodetool-ai/protocol
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/runtime/chat",
    allowedNodeBuiltins: [
      "node:crypto",
      // TODO(T15): remove direct Node builtins from chat helpers / media-loader
      "node:fs",
      "node:fs/promises",
      "node:http",
      "node:https",
      "node:os",
      "node:path",
      "node:url"
    ],
    allowedExternals: [
      // Optional codec reached via dynamic import("./media/index.js") in media-loader.ts
      "node-av"
    ],
    // TODO(T15/T17): transitively reaches zod via @nodetool-ai/protocol
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/runtime/workspace",
    allowedNodeBuiltins: [
      "node:crypto",
      // TODO(T15): runtime-core barrel pulls in Node fs/http helpers
      "node:fs",
      "node:fs/promises",
      "node:http",
      "node:https",
      "node:os",
      "node:path",
      "node:url"
    ],
    allowedExternals: [],
    // TODO(T15/T17): transitively reaches zod via @nodetool-ai/runtime-core -> @nodetool-ai/protocol
    allowZod: true
  },
  {
    specifier: "@nodetool-ai/runtime/media-ref",
    allowedNodeBuiltins: [
      "node:crypto",
      // TODO(T15): media-ref-bytes / external-media-fetch pull in Node fs/http helpers
      "node:fs",
      "node:fs/promises",
      "node:http",
      "node:https",
      "node:os",
      "node:path",
      "node:url"
    ],
    allowedExternals: [],
    // TODO(T15/T17): transitively reaches zod via @nodetool-ai/protocol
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

/**
 * Bundle a single guest-safe export policy with esbuild `platform: "neutral"`
 * and return any violations found.
 */
export async function checkGuestExport(policy, options = {}) {
  const resolveDir = options.resolveDir ?? REPO_ROOT;
  const allowedNodeBuiltins = new Set(policy.allowedNodeBuiltins ?? []);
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
      platform: "neutral",
      mainFields: ["module", "main"],
      conditions: ["nodetool-dev", "import", "module", "default"],
      logLevel: "silent",
      plugins: [
        {
          name: "guest-export-guard",
          setup(b) {
            b.onResolve({ filter: /.*/ }, (args) => {
              const p = args.path;

              // Check always-forbidden specifiers first.
              for (const rule of ALWAYS_FORBIDDEN_SPECIFIERS) {
                if (rule.test(p)) {
                  addViolation(`forbidden import "${p}" (${rule.label})`);
                  return { path: p, external: true };
                }
              }

              // Check zod specifier when disallowed.
              if (!allowZod && isZodSpecifier(p)) {
                addViolation(`forbidden import "${p}" (zod)`);
                return { path: p, external: true };
              }

              // Check node:* builtins.
              if (p.startsWith("node:")) {
                if (!allowedNodeBuiltins.has(p)) {
                  addViolation(`unapproved node builtin "${p}"`);
                }
                return { path: p, external: true };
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
    addViolation(`esbuild bundle failed: ${detail}`);
    return {
      specifier: policy.specifier,
      ok: false,
      violations
    };
  }

  const inputs = Object.keys(result.metafile?.inputs ?? {});
  for (const rawInput of inputs) {
    const normalized = rawInput.replaceAll("\\", "/");
    for (const rule of ALWAYS_FORBIDDEN_INPUT_PATHS) {
      if (rule.pattern.test(normalized)) {
        addViolation(`bundled forbidden module "${normalized}" (${rule.label})`);
      }
    }
    if (!allowZod && isZodInputPath(normalized)) {
      addViolation(`bundled forbidden module "${normalized}" (zod)`);
    }
  }

  return {
    specifier: policy.specifier,
    ok: violations.length === 0,
    inputCount: inputs.length,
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
      console.log(`check:guest-exports: ok ${r.specifier} (${r.inputCount} inputs)`);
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
