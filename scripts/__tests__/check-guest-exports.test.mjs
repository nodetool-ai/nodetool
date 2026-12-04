import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  GUEST_EXPORT_POLICIES,
  checkGuestExport,
  checkGuestExports
} from "../check-guest-exports.mjs";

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
});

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
