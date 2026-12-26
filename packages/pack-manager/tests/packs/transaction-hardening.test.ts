import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { CatalogPack, NodeCatalogIndex } from "@nodetool-ai/pack-core";
import { authorizePackInstallCommand } from "../../src/commands/pack-install-authorization.js";
import { prepareInstallSelection, type InstallPacksRequest } from "../../src/packs/install-selection.js";
import { readDesiredState } from "../../src/packs/install-state.js";
import { repairPackInstallation, type InstallerOperations } from "../../src/packs/installer.js";
import { removePacks } from "../../src/packs/removal.js";
import { currentProject } from "../../src/packs/project.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const pack: CatalogPack = {
  id: "fixture",
  kind: "node-pack",
  npm: { name: "@nodetool-ai/fixture-nodes", version: "1.0.0", integrity: "sha512-fixture" },
  registrar: "register",
  provides: [],
  requires: [],
  runtimeLibraries: [],
  secrets: [],
  scriptAllowlist: [],
  installBytes: 1,
  nodeCount: 1
};
const catalog: NodeCatalogIndex = { schemaVersion: 1, coreVersion: "1.0.0", owners: {}, packs: [pack], installPins: [] };

async function createBaseFixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "pack-tx-hardening-")));
  roots.push(base);
  const cliRoot = join(base, "cli");
  await mkdir(cliRoot, { recursive: true });
  await writeFile(join(cliRoot, "package.json"), JSON.stringify({ name: "@nodetool-ai/cli", version: "1.0.0" }));
  const packsHome = join(base, "packs");
  const packsRoot = join(packsHome, "1.0.0");
  const stateFile = join(base, "cli-packs.json");
  const mode = { kind: "global" as const, cliRoot, packsRoot, legacyInstallRoot: cliRoot, coreVersion: "1.0.0", pathStyle: "posix" as const };
  const request: InstallPacksRequest = { mode, packs: [], runtimeLibraries: [], catalog, stateFile };
  return { base, cliRoot, packsHome, packsRoot, stateFile, mode, request };
}

function fakeInstallOperations(seenLockfiles: boolean[]): InstallerOperations {
  return {
    npmVersion: async () => "11.21.0",
    npm: async (cwd, args) => {
      if (args.includes("--package-lock-only")) {
        const hasLock = await stat(join(cwd, "package-lock.json")).then(() => true, () => false);
        seenLockfiles.push(hasLock);
        const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
        const packages: Record<string, { version: string; integrity: string }> = {};
        if (manifest.dependencies?.["@nodetool-ai/fixture-nodes"]) {
          packages["node_modules/@nodetool-ai/fixture-nodes"] = { version: "1.0.0", integrity: "sha512-fixture" };
        }
        await writeFile(join(cwd, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
        return { stdout: "", stderr: "" };
      }
      const manifest = JSON.parse(await readFile(join(cwd, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
      const packages: Record<string, { version: string; integrity: string }> = {};
      if (manifest.dependencies?.["@nodetool-ai/fixture-nodes"]) {
        const target = join(cwd, "node_modules", "@nodetool-ai", "fixture-nodes");
        await mkdir(target, { recursive: true });
        await writeFile(join(target, "package.json"), JSON.stringify({ name: "@nodetool-ai/fixture-nodes", version: "1.0.0" }));
        packages["node_modules/@nodetool-ai/fixture-nodes"] = { version: "1.0.0", integrity: "sha512-fixture" };
      }
      await mkdir(join(cwd, "node_modules"), { recursive: true });
      await writeFile(join(cwd, "node_modules", ".package-lock.json"), JSON.stringify({ packages }));
      return { stdout: "", stderr: "" };
    },
    loadCheck: async () => ""
  };
}

it("packs remove does not wipe cli-packs.json when no pack project exists for the current core version", async () => {
  const f = await createBaseFixture();
  const savedDesired = {
    [f.packsHome]: {
      root: f.packsHome,
      coreVersion: "0.9.0",
      packs: ["fixture"],
      requestedPacks: ["fixture"],
      runtimeLibraries: []
    }
  };
  await writeFile(f.stateFile, JSON.stringify(savedDesired));
  const removeRequest: InstallPacksRequest = { ...f.request, packs: ["fixture"] };
  const token = (await authorizePackInstallCommand({ request: removeRequest, command: "packs-remove" }))!;
  const npm = vi.fn();
  const result = await removePacks(removeRequest, token, {
    npmVersion: async () => "11.21.0",
    npm,
    loadCheck: async () => ""
  });

  expect(npm).not.toHaveBeenCalled();
  expect(result.removed).toEqual([]);
  expect(result.desired).toEqual(savedDesired[f.packsHome]);
  expect(await readDesiredState(f.stateFile)).toEqual(savedDesired);
});

it("repair recovers when the active generation has corrupt package.json and does not copy corrupt package-lock.json", async () => {
  const f = await createBaseFixture();
  const damagedGen = "g-0-0000000000000000";
  const damagedDir = join(f.packsRoot, damagedGen);
  await mkdir(damagedDir, { recursive: true });
  await writeFile(join(f.packsRoot, "current.json"), JSON.stringify({ schemaVersion: 1, generation: damagedGen }));
  await writeFile(join(damagedDir, "package.json"), "{corrupt json");
  await writeFile(join(damagedDir, "package-lock.json"), "{corrupt lockfile");
  await writeFile(f.stateFile, JSON.stringify({
    [f.packsHome]: {
      root: f.packsHome,
      coreVersion: "1.0.0",
      packs: ["fixture"],
      requestedPacks: ["fixture"],
      runtimeLibraries: []
    }
  }));

  // Non-repair selection still fails on corrupt package.json so doctor detects it.
  await expect(prepareInstallSelection(f.request, "install")).rejects.toThrow();

  const seenLockfiles: boolean[] = [];
  const token = (await authorizePackInstallCommand({ request: f.request, command: "packs-repair" }))!;
  const desired = await repairPackInstallation(f.request, token, fakeInstallOperations(seenLockfiles));

  expect(desired.packs).toEqual(["fixture"]);
  expect(seenLockfiles).toEqual([false]);
  const repaired = currentProject(f.packsRoot);
  expect(repaired).not.toBeNull();
  expect(repaired).not.toBe(damagedDir);
  const manifest = JSON.parse(await readFile(join(repaired!, "package.json"), "utf8")) as { nodetool: { packs: string[] } };
  expect(manifest.nodetool.packs).toEqual(["fixture"]);
});

it("repair also recovers when the active generation package.json has invalid schema or wrong coreVersion", async () => {
  for (const manifestContent of [
    JSON.stringify({ name: "wrong-name" }),
    JSON.stringify({ name: "nodetool-packs", nodetool: { coreVersion: "0.8.0", packs: ["fixture"], runtimeLibraries: [] } })
  ]) {
    const f = await createBaseFixture();
    const damagedGen = "g-0-0000000000000000";
    const damagedDir = join(f.packsRoot, damagedGen);
    await mkdir(damagedDir, { recursive: true });
    await writeFile(join(f.packsRoot, "current.json"), JSON.stringify({ schemaVersion: 1, generation: damagedGen }));
    await writeFile(join(damagedDir, "package.json"), manifestContent);
    await writeFile(f.stateFile, JSON.stringify({
      [f.packsHome]: {
        root: f.packsHome,
        coreVersion: "1.0.0",
        packs: ["fixture"],
        requestedPacks: ["fixture"],
        runtimeLibraries: []
      }
    }));

    const seenLockfiles: boolean[] = [];
    const token = (await authorizePackInstallCommand({ request: f.request, command: "packs-repair" }))!;
    const desired = await repairPackInstallation(f.request, token, fakeInstallOperations(seenLockfiles));
    expect(desired.packs).toEqual(["fixture"]);
    expect(seenLockfiles).toEqual([false]);
  }
});
