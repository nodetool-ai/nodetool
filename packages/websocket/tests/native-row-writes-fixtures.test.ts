import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The golden cases of the row writes and the project writes of the daemon
 * (docs/plans/native-apps/daemon.md, 7.6). The C++ suite tst_daemon_rows_write
 * runs every step of the file through its store. This test derives the file
 * again from document-services, the models and project-services, so a change
 * of a write rule there fails until the file, and then the daemon, follow. It
 * is in this package because this package depends on all three.
 */
interface RowWriteFixtures {
  FILE: string;
  derive(): Promise<{ scenarios: Array<{ name: string; steps: unknown[] }> }>;
}

const generator = fileURLToPath(
  new URL("../../../native/daemon/tests/make-row-writes-fixtures.mjs", import.meta.url)
);

describe("native row write golden fixtures", () => {
  it("hold what the TypeScript write rules answer", async () => {
    // SAFETY: the generator is a plain script with these two exports.
    const fixtures = (await import(generator)) as RowWriteFixtures;
    const derived = await fixtures.derive();
    const stored: unknown = JSON.parse(readFileSync(fixtures.FILE, "utf8"));
    const steps = derived.scenarios.reduce((count, scenario) => count + scenario.steps.length, 0);
    expect(derived.scenarios.length).toBeGreaterThan(10);
    expect(steps).toBeGreaterThan(100);
    // Regenerate with: node native/daemon/tests/make-row-writes-fixtures.mjs --write
    expect(JSON.parse(JSON.stringify(derived))).toEqual(stored);
  }, 120_000);
});
