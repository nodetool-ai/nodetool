import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The golden scenarios of Markdown document versions in the daemon
 * (docs/plans/native-apps/daemon.md, 7.8). The C++ suite
 * tst_daemon_text_versions runs every step of the file. This test derives the
 * file again from this package, so a change of the version rules here fails
 * until the file, and then the daemon, follow.
 */
interface TextVersionFixtures {
  FILE: string;
  derive(): Promise<{ scenarios: Array<{ name: string; steps: unknown[] }> }>;
}

const generator = fileURLToPath(
  new URL(
    "../../../native/daemon/tests/make-text-versions-fixtures.mjs",
    import.meta.url
  )
);

describe("native text version golden fixtures", () => {
  it("hold what asset-services answers", async () => {
    // SAFETY: the generator is a plain script with these two exports.
    const fixtures = (await import(generator)) as TextVersionFixtures;
    const derived = await fixtures.derive();
    const stored: unknown = JSON.parse(readFileSync(fixtures.FILE, "utf8"));
    const steps = derived.scenarios.reduce(
      (count, scenario) => count + scenario.steps.length,
      0
    );
    expect(steps).toBeGreaterThan(60);
    // Regenerate with: node native/daemon/tests/make-text-versions-fixtures.mjs --write
    expect(JSON.parse(JSON.stringify(derived))).toEqual(stored);
  }, 120_000);
});
