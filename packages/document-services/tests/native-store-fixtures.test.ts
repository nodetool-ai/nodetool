import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The golden cases of the native save of the daemon
 * (docs/plans/native-apps/daemon-native-store.md, "Verification"). The C++
 * suite tst_daemon_native_save runs every case of the file. This test derives
 * the file again from this package, so a change of the save rules here fails
 * until the file, and then the daemon, follow.
 */
interface NativeStoreFixtures {
  SAVES_FILE: string;
  derive(): Promise<{ saves: Array<{ name: string }> }>;
}

const generator = fileURLToPath(
  new URL("../../../native/daemon/tests/make-native-store-fixtures.mjs", import.meta.url)
);

describe("native store golden fixtures", () => {
  it("hold what document-services answers", async () => {
    // SAFETY: the generator is a plain script with these two exports.
    const fixtures = (await import(generator)) as NativeStoreFixtures;
    const derived = await fixtures.derive();
    const stored: unknown = JSON.parse(readFileSync(fixtures.SAVES_FILE, "utf8"));
    expect(derived.saves.length).toBeGreaterThan(20);
    // Regenerate with: node native/daemon/tests/make-native-store-fixtures.mjs --write
    expect(JSON.parse(JSON.stringify(derived))).toEqual(stored);
  }, 120_000);
});
