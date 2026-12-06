import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import {
  DEV_GUEST_RESOLVE_OPTIONS,
  DIST_GUEST_RESOLVE_OPTIONS,
  GUEST_EXPORT_POLICIES,
  checkGuestExport,
  checkGuestExports
} from "../check-guest-exports.mjs";
import { PROVIDER_GUEST_RESOLVE_OPTIONS } from "../../native/providers/guest/build.mjs";

test("checkGuestExports passes on all real workspace guest-safe subpath exports", async () => {
  const summary = await checkGuestExports();
  assert.equal(
    summary.ok,
    true,
    `Expected all workspace guest exports to pass, got failures:\n${JSON.stringify(
      summary.results.filter((r) => !r.ok),
      null,
      2
    )}`
  );
  assert.equal(summary.results.length, 20);
  // Bundles every guest export with esbuild, which takes several seconds on
  // a shared CI runner.
}, 60_000);

test("production policies forbid node:child_process in runtime/providers and forbid zod in runtime/workspace", () => {
  const providersPolicy = GUEST_EXPORT_POLICIES.find(
    (p) => p.specifier === "@nodetool-ai/runtime/providers"
  );
  assert.ok(providersPolicy, "missing @nodetool-ai/runtime/providers policy");
  assert.equal(
    providersPolicy.allowedNodeBuiltins.includes("node:child_process"),
    false,
    "@nodetool-ai/runtime/providers must not allow node:child_process"
  );

  const workspacePolicy = GUEST_EXPORT_POLICIES.find(
    (p) => p.specifier === "@nodetool-ai/runtime/workspace"
  );
  assert.ok(workspacePolicy, "missing @nodetool-ai/runtime/workspace policy");
  assert.equal(
    workspacePolicy.allowZod,
    false,
    "@nodetool-ai/runtime/workspace must not allow zod"
  );

  const chatRuntimePolicy = GUEST_EXPORT_POLICIES.find(
    (p) => p.specifier === "@nodetool-ai/runtime/chat"
  );
  assert.ok(chatRuntimePolicy, "missing @nodetool-ai/runtime/chat policy");
  for (const forbidden of ["node:http", "node:https", "node:fs/promises", "node:crypto", "node:url"]) {
    assert.equal(
      chatRuntimePolicy.allowedNodeBuiltins.includes(forbidden),
      false,
      `@nodetool-ai/runtime/chat must not allow ${forbidden}`
    );
  }

  for (const zeroBuiltinSpec of [
    "@nodetool-ai/protocol/guest",
    "@nodetool-ai/chat/guest",
    "@nodetool-ai/agents/guest",
    "@nodetool-ai/agents/chat-loop",
    "@nodetool-ai/service-module",
    "@nodetool-ai/service-module/guest"
  ]) {
    const policy = GUEST_EXPORT_POLICIES.find((p) => p.specifier === zeroBuiltinSpec);
    assert.ok(policy, `missing ${zeroBuiltinSpec} policy`);
    assert.deepEqual(policy.allowedNodeBuiltins, [], `${zeroBuiltinSpec} must allow zero node builtins`);
    assert.deepEqual(policy.allowedExternals, [], `${zeroBuiltinSpec} must allow zero externals`);
  }

  const folderLocksPolicy = GUEST_EXPORT_POLICIES.find(
    (p) => p.specifier === "@nodetool-ai/asset-services/folder-locks"
  );
  assert.ok(folderLocksPolicy, "missing @nodetool-ai/asset-services/folder-locks policy");
  assert.equal(folderLocksPolicy.allowZod, false);
  assert.equal(folderLocksPolicy.allowedNodeBuiltins.includes("node:http"), false);
  assert.equal(folderLocksPolicy.allowedNodeBuiltins.includes("node:https"), false);
});

test("production policies reject unapproved dynamic bare builtins and forbidden imports", async () => {
  const providersPolicy = GUEST_EXPORT_POLICIES.find(
    (p) => p.specifier === "@nodetool-ai/runtime/providers"
  );
  const workspacePolicy = GUEST_EXPORT_POLICIES.find(
    (p) => p.specifier === "@nodetool-ai/runtime/workspace"
  );
  const dir = mkdtempSync(join(tmpdir(), "guest-exports-prod-policy-"));
  try {
    writeFileSync(
      join(dir, "bad-providers.mjs"),
      'export async function run() { try { await import("child_process"); } catch {} }\n',
      "utf8"
    );
    const badProviders = await checkGuestExport(
      { ...providersPolicy, specifier: "./bad-providers.mjs" },
      { resolveDir: dir }
    );
    assert.equal(badProviders.ok, false);
    assert.ok(
      badProviders.violations.some((v) => /child_process/.test(v)),
      `Expected child_process violation, got: ${JSON.stringify(badProviders.violations)}`
    );

    writeFileSync(
      join(dir, "bad-workspace.mjs"),
      'import { z } from "zod"; export const s = z.string();\n',
      "utf8"
    );
    const badWorkspace = await checkGuestExport(
      { ...workspacePolicy, specifier: "./bad-workspace.mjs" },
      { resolveDir: dir }
    );
    assert.equal(badWorkspace.ok, false);
    assert.ok(
      badWorkspace.violations.some((v) => /zod/.test(v)),
      `Expected zod violation, got: ${JSON.stringify(badWorkspace.violations)}`
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DISALLOWED_FIXTURES = [
  {
    name: "postgres",
    code: 'import postgres from "postgres"; export const pg = postgres;\n',
    expectedPattern: /postgres/
  },
  {
    name: "zod",
    code: 'import { z } from "zod"; export const schema = z.string();\n',
    expectedPattern: /zod/
  },
  {
    name: "migrations",
    code: 'import { migrate } from "drizzle-orm/migrator"; export const run = migrate;\n',
    expectedPattern: /migrations/
  },
  {
    name: "unapproved node:* builtin",
    code: 'import { execSync } from "node:child_process"; export const run = execSync;\n',
    expectedPattern: /unapproved node builtin "node:child_process"/
  },
  {
    name: "bare dynamic node builtin inside try/catch",
    code: 'export async function run() { try { await import("child_process"); } catch {} }\n',
    expectedPattern: /unapproved node builtin "node:child_process"/
  }
];

for (const fixture of DISALLOWED_FIXTURES) {
  test(`checkGuestExport fails when a fixture imports ${fixture.name}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "guest-exports-test-"));
    try {
      writeFileSync(join(dir, "entry.mjs"), fixture.code, "utf8");
      const result = await checkGuestExport(
        {
          specifier: "./entry.mjs",
          allowedNodeBuiltins: ["node:crypto"],
          allowedExternals: [],
          allowZod: false
        },
        { resolveDir: dir }
      );
      assert.equal(result.ok, false, `Expected fixture importing ${fixture.name} to fail`);
      assert.ok(
        result.violations.some((v) => fixture.expectedPattern.test(v)),
        `Expected violation matching ${fixture.expectedPattern}, got: ${JSON.stringify(result.violations)}`
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("checkGuestExport passes nodetool-guest and audits packed dist separately (A2-3 / A2-7)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guest-exports-cond-dist-"));
  const makePkg = (name, pkgJson, files) => {
    const pkgDir = join(dir, "node_modules", name);
    mkdirSync(join(pkgDir, "src"), { recursive: true });
    mkdirSync(join(pkgDir, "dist"), { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify(pkgJson, null, 2), "utf8");
    for (const [rel, content] of Object.entries(files)) {
      writeFileSync(join(pkgDir, rel), content, "utf8");
    }
  };
  try {
    // 1. Forbidden dependency only in the nodetool-guest branch is caught.
    makePkg(
      "fake-guest-bad-dep",
      {
        name: "fake-guest-bad-dep",
        type: "module",
        imports: {
          "#cost": {
            "nodetool-guest": {
              "nodetool-dev": "./src/cost-guest.ts",
              default: "./dist/cost-guest.js"
            },
            "nodetool-dev": "./src/cost.ts",
            default: "./dist/cost.js"
          }
        },
        exports: {
          ".": {
            "nodetool-dev": "./src/index.ts",
            import: "./dist/index.js",
            default: "./dist/index.js"
          }
        }
      },
      {
        "src/index.ts": 'export { calc } from "#cost";\n',
        "dist/index.js": 'export { calc } from "#cost";\n',
        "src/cost.ts": "export const calc = () => 1;\n",
        "dist/cost.js": "export const calc = () => 1;\n",
        "src/cost-guest.ts": 'import { execSync } from "node:child_process"; export const calc = () => execSync("true");\n',
        "dist/cost-guest.js": 'import { execSync } from "node:child_process"; export const calc = () => execSync("true");\n'
      }
    );
    const badDep = await checkGuestExport(
      { specifier: "fake-guest-bad-dep", allowedNodeBuiltins: [], allowedExternals: [], allowZod: false },
      { resolveDir: dir }
    );
    assert.equal(badDep.ok, false);
    assert.ok(
      badDep.violations.some((v) => /unapproved node builtin "node:child_process"/.test(v)),
      `Expected node:child_process violation in nodetool-guest branch, got: ${JSON.stringify(badDep.violations)}`
    );

    // 2. Direct string nodetool-guest -> ./src/*.ts leaks into packed dist audit (A2-3).
    makePkg(
      "fake-guest-src-leak",
      {
        name: "fake-guest-src-leak",
        type: "module",
        imports: {
          "#cost": {
            "nodetool-guest": "./src/cost-guest.ts",
            "nodetool-dev": "./src/cost.ts",
            default: "./dist/cost.js"
          }
        },
        exports: {
          ".": {
            "nodetool-dev": "./src/index.ts",
            import: "./dist/index.js",
            default: "./dist/index.js"
          }
        }
      },
      {
        "src/index.ts": 'export { calc } from "#cost";\n',
        "dist/index.js": 'export { calc } from "#cost";\n',
        "src/cost.ts": "export const calc = () => 1;\n",
        "dist/cost.js": "export const calc = () => 1;\n",
        "src/cost-guest.ts": "export const calc = () => 0;\n"
      }
    );
    const srcLeak = await checkGuestExport(
      { specifier: "fake-guest-src-leak", allowedNodeBuiltins: [], allowedExternals: [], allowZod: false },
      { resolveDir: dir }
    );
    assert.equal(srcLeak.ok, false);
    assert.ok(
      srcLeak.violations.some((v) => /\[dist\].*hit source file.*cost-guest\.ts/.test(v)),
      `Expected dist source-file violation, got: ${JSON.stringify(srcLeak.violations)}`
    );

    // 3. Missing compiled dist/cost-guest.js fails the packed dist audit.
    makePkg(
      "fake-guest-missing-dist",
      {
        name: "fake-guest-missing-dist",
        type: "module",
        imports: {
          "#cost": {
            "nodetool-guest": {
              "nodetool-dev": "./src/cost-guest.ts",
              default: "./dist/cost-guest.js"
            },
            "nodetool-dev": "./src/cost.ts",
            default: "./dist/cost.js"
          }
        },
        exports: {
          ".": {
            "nodetool-dev": "./src/index.ts",
            import: "./dist/index.js",
            default: "./dist/index.js"
          }
        }
      },
      {
        "src/index.ts": 'export { calc } from "#cost";\n',
        "dist/index.js": 'export { calc } from "#cost";\n',
        "src/cost.ts": "export const calc = () => 1;\n",
        "dist/cost.js": "export const calc = () => 1;\n",
        "src/cost-guest.ts": "export const calc = () => 0;\n"
      }
    );
    const missingDist = await checkGuestExport(
      { specifier: "fake-guest-missing-dist", allowedNodeBuiltins: [], allowedExternals: [], allowZod: false },
      { resolveDir: dir }
    );
    assert.equal(missingDist.ok, false);
    assert.ok(
      missingDist.violations.some((v) => /\[dist\].*esbuild bundle failed/.test(v)),
      `Expected dist bundle failure for missing compiled file, got: ${JSON.stringify(missingDist.violations)}`
    );

    // 4. Nested nodetool-guest with compiled dist/cost-guest.js passes both dev and dist.
    makePkg(
      "fake-guest-valid",
      {
        name: "fake-guest-valid",
        type: "module",
        imports: {
          "#cost": {
            "nodetool-guest": {
              "nodetool-dev": "./src/cost-guest.ts",
              default: "./dist/cost-guest.js"
            },
            "nodetool-dev": "./src/cost.ts",
            default: "./dist/cost.js"
          }
        },
        exports: {
          ".": {
            "nodetool-dev": "./src/index.ts",
            import: "./dist/index.js",
            default: "./dist/index.js"
          }
        }
      },
      {
        "src/index.ts": 'export { calc } from "#cost";\n',
        "dist/index.js": 'export { calc } from "#cost";\n',
        "src/cost.ts": "export const calc = () => 1;\n",
        "dist/cost.js": "export const calc = () => 1;\n",
        "src/cost-guest.ts": "export const calc = () => 0;\n",
        "dist/cost-guest.js": "export const calc = () => 0;\n"
      }
    );
    const valid = await checkGuestExport(
      { specifier: "fake-guest-valid", allowedNodeBuiltins: [], allowedExternals: [], allowZod: false },
      { resolveDir: dir }
    );
    assert.equal(valid.ok, true, `Expected valid nested nodetool-guest pkg to pass, got: ${JSON.stringify(valid)}`);
    assert.ok(valid.distInputCount > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkGuestExport shares exact provider guest esbuild resolver settings (A2R-5)", () => {
  assert.deepEqual(DEV_GUEST_RESOLVE_OPTIONS, PROVIDER_GUEST_RESOLVE_OPTIONS);
  assert.deepEqual(DEV_GUEST_RESOLVE_OPTIONS.mainFields, ["module", "main"]);
  assert.equal(DEV_GUEST_RESOLVE_OPTIONS.conditions.includes("module"), false);
  assert.deepEqual(DIST_GUEST_RESOLVE_OPTIONS, {
    platform: PROVIDER_GUEST_RESOLVE_OPTIONS.platform,
    mainFields: PROVIDER_GUEST_RESOLVE_OPTIONS.mainFields,
    conditions: PROVIDER_GUEST_RESOLVE_OPTIONS.conditions.filter((c) => c !== "nodetool-dev")
  });
});

test("checkGuestExport catches zero-byte type-only src barrel in packed dist audit (A2R-6)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guest-exports-zero-byte-src-"));
  try {
    const pkgDir = join(dir, "node_modules", "fake-types-src-leak");
    mkdirSync(join(pkgDir, "src"), { recursive: true });
    mkdirSync(join(pkgDir, "dist"), { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify(
        {
          name: "fake-types-src-leak",
          type: "module",
          exports: {
            "./types": {
              "nodetool-dev": "./src/types.ts",
              import: "./src/types.ts",
              default: "./src/types.ts"
            }
          }
        },
        null,
        2
      ),
      "utf8"
    );
    // Pure type-only TypeScript module contributes 0 runtime bytes to the esbuild output.
    writeFileSync(
      join(pkgDir, "src/types.ts"),
      "export interface OnlyType { id: string; }\nexport type Alias = OnlyType;\n",
      "utf8"
    );

    const result = await checkGuestExport(
      {
        specifier: "fake-types-src-leak/types",
        allowedNodeBuiltins: [],
        allowedExternals: [],
        allowZod: false
      },
      { resolveDir: dir }
    );
    assert.equal(result.ok, false, `Expected zero-byte type-only src barrel to fail dist audit, got: ${JSON.stringify(result)}`);
    assert.ok(
      result.violations.some((v) => /\[dist\].*hit source file.*types\.ts/.test(v)),
      `Expected dist source-file violation for types.ts, got: ${JSON.stringify(result.violations)}`
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
