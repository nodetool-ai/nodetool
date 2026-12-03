import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkGuestExport, checkGuestExports } from "../check-guest-exports.mjs";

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
  assert.equal(summary.results.length, 9);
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
