import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The golden cases of settings.v1 in the daemon
 * (docs/plans/native-apps/daemon.md, 7.3). The C++ suite tst_daemon_settings
 * runs every step of the file. This test derives the file again from
 * settings-module.ts, so a change of the settings rules here fails until the
 * file, and then the daemon, follow. It also fails when the catalog header the
 * daemon lists from differs from settingCatalog().
 */
interface SettingsFixtures {
  FILE: string;
  derive(): Promise<{ cases: Array<{ name: string; steps: unknown[] }> }>;
}
interface CatalogHeader {
  TARGET: string;
  render(): string;
}

const generator = fileURLToPath(
  new URL("../../../native/daemon/tests/make-settings-fixtures.mjs", import.meta.url)
);
const catalogGenerator = fileURLToPath(
  new URL("../../../scripts/generate-daemon-settings-catalog.mjs", import.meta.url)
);

describe("native settings golden fixtures", () => {
  it("hold what settings-module.ts answers", async () => {
    // SAFETY: the generator is a plain script with these two exports.
    const fixtures = (await import(generator)) as SettingsFixtures;
    const derived = await fixtures.derive();
    const stored: unknown = JSON.parse(readFileSync(fixtures.FILE, "utf8"));
    const steps = derived.cases.reduce((count, item) => count + item.steps.length, 0);
    expect(steps).toBeGreaterThan(40);
    // Regenerate with: node native/daemon/tests/make-settings-fixtures.mjs --write
    expect(JSON.parse(JSON.stringify(derived))).toEqual(stored);
  }, 120_000);

  it("list from a catalog header that matches settingCatalog()", async () => {
    // SAFETY: the generator is a plain script with these two exports.
    const header = (await import(catalogGenerator)) as CatalogHeader;
    const text = header.render();
    expect(text).toContain("kCatalog");
    // Regenerate with: node scripts/generate-daemon-settings-catalog.mjs
    expect(readFileSync(header.TARGET, "utf8")).toBe(text);
  });
});
