import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { NodeCatalogIndex } from "@nodetool-ai/pack-core";

let afterLockRelease: ((target: string) => Promise<void>) | null = null;

vi.mock("../../src/install-lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/install-lock.js")>();
  return {
    ...actual,
    acquireInstallLock: async (target: string, filename: string, options?: Parameters<typeof actual.acquireInstallLock>[2]) => {
      const release = await actual.acquireInstallLock(target, filename, options);
      return async () => {
        await release();
        if (afterLockRelease) {
          await afterLockRelease(target);
        }
      };
    }
  };
});

import { createPackCommandServices } from "../../src/packs/command-service.js";
import { readInstalledPacks } from "../../src/packs/installed.js";

const roots: string[] = [];
afterEach(async () => {
  afterLockRelease = null;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const catalog: NodeCatalogIndex = { schemaVersion: 1, coreVersion: "1.0.0", owners: {}, packs: [], installPins: [] };

async function setupPruneFixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "pack-prune-")));
  roots.push(base);
  const cliRoot = join(base, "cli");
  await mkdir(cliRoot, { recursive: true });
  await writeFile(join(cliRoot, "package.json"), JSON.stringify({ name: "@nodetool-ai/cli", version: "1.0.0" }));
  const packsHome = join(base, "packs");
  const packsRoot = join(packsHome, "1.0.0");
  const oldRoot = join(packsHome, "0.9.0");
  const oldGen = join(oldRoot, "g-0-0000000000000000");
  await mkdir(oldGen, { recursive: true });
  await writeFile(join(oldRoot, "current.json"), JSON.stringify({ schemaVersion: 1, generation: "g-0-0000000000000000" }));
  await writeFile(join(oldGen, "package.json"), JSON.stringify({ name: "nodetool-packs", nodetool: { coreVersion: "0.9.0", packs: [], runtimeLibraries: [] } }));
  const mode = { kind: "global" as const, cliRoot, packsRoot, legacyInstallRoot: cliRoot, coreVersion: "1.0.0", pathStyle: "posix" as const };
  const services = await createPackCommandServices({
    snapshot: readInstalledPacks(mode, catalog),
    catalog,
    stateFile: join(base, "cli-packs.json")
  });
  return { services, oldRoot, oldGen };
}

it("removes an empty old core version directory when no concurrent writer arrives", async () => {
  const { services, oldRoot } = await setupPruneFixture();
  const result = await services.prune();
  expect(result.removed).toHaveLength(1);
  expect(result.removed[0]?.coreVersion).toBe("0.9.0");
  await expect(stat(oldRoot)).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not recursively wipe files created by a concurrent installer after lock release", async () => {
  const { services, oldRoot, oldGen } = await setupPruneFixture();
  const concurrentGen = join(oldRoot, "g-1-1111111111111111");
  const concurrentFile = join(concurrentGen, "package.json");
  afterLockRelease = async (target: string) => {
    if (target === oldRoot) {
      await mkdir(concurrentGen, { recursive: true });
      await writeFile(concurrentFile, '{"concurrent":true}');
      await writeFile(join(oldRoot, ".nodetool-packs.lock"), '{"token":"concurrent"}');
    }
  };

  await services.prune();

  await expect(stat(oldGen)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(concurrentFile, "utf8")).toBe('{"concurrent":true}');
  expect(await readFile(join(oldRoot, ".nodetool-packs.lock"), "utf8")).toBe('{"token":"concurrent"}');
});
