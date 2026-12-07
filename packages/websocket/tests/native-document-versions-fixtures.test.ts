import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The golden cases of one document version in the daemon
 * (docs/plans/native-apps/daemon-native-store.md, gap C4). The C++ suite
 * tst_daemon_document_versions runs every step of the file through its store.
 * This test derives the file again from the `versions` procedures of the
 * routers of this package and from the version models, so a change of a rule
 * there fails until the file, and then the daemon, follow.
 */
interface DocumentVersionFixtures {
  FILE: string;
  derive(): Promise<{ scenarios: Array<{ name: string; steps: unknown[] }> }>;
}

const generator = fileURLToPath(
  new URL("../../../native/daemon/tests/make-document-versions-fixtures.mjs", import.meta.url)
);

describe("native document version golden fixtures", () => {
  it("hold what the version procedures of the server answer", async () => {
    // SAFETY: the generator is a plain script with these two exports.
    const fixtures = (await import(generator)) as DocumentVersionFixtures;
    const derived = await fixtures.derive();
    const stored: unknown = JSON.parse(readFileSync(fixtures.FILE, "utf8"));
    const steps = derived.scenarios.reduce((count, scenario) => count + scenario.steps.length, 0);
    expect(derived.scenarios.length).toBeGreaterThan(15);
    expect(steps).toBeGreaterThan(100);
    // Regenerate with: node native/daemon/tests/make-document-versions-fixtures.mjs --write
    expect(JSON.parse(JSON.stringify(derived))).toEqual(stored);
  }, 120_000);
});
