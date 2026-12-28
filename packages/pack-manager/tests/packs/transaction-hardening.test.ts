import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { CatalogPack, NodeCatalogIndex } from "@nodetool-ai/pack-core";
import { authorizePackInstallCommand } from "../../src/commands/pack-install-authorization.js";
import { prepareInstallSelection, type InstallPacksRequest } from "../../src/packs/install-selection.js";
import { readDesiredState, writeDesiredState } from "../../src/packs/install-state.js";
import { installPacks, repairPackInstallation, type InstallerOperations } from "../../src/packs/installer.js";
import { removePacks } from "../../src/packs/removal.js";
import { activateGeneration, currentProject, FAILED_GENERATION_MARKER, keepFailedGeneration } from "../../src/packs/project.js";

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

it("rolls back the active generation pointer when persisting desired state fails", async () => {
  const f = await createBaseFixture();
  const stateDir = join(f.base, "state-dir");
  await mkdir(stateDir, { recursive: true });
  const stateFile = join(stateDir, "cli-packs.json");
  const installReq: InstallPacksRequest = { ...f.request, packs: ["fixture"], stateFile };
  const installToken = (await authorizePackInstallCommand({ request: installReq, command: "packs-add" }))!;
  await installPacks(installReq, installToken, fakeInstallOperations([]));
  const previousActive = currentProject(f.packsRoot);
  expect(previousActive).not.toBeNull();

  // Let selection, npm, and verification succeed, then replace stateFile with
  // a directory right before activation + writeDesiredState so desired-state
  // persistence fails after activateGeneration has moved current.json.
  const baseOps = fakeInstallOperations([]);
  const ops: InstallerOperations = {
    ...baseOps,
    npm: async (cwd, args, options) => {
      const result = await baseOps.npm(cwd, args, options);
      if (!args.includes("--package-lock-only")) {
        await rm(stateFile, { force: true });
        await mkdir(stateFile, { recursive: true });
      }
      return result;
    }
  };

  const removeReq: InstallPacksRequest = { ...f.request, packs: ["fixture"], stateFile };
  const removeToken = (await authorizePackInstallCommand({ request: removeReq, command: "packs-remove" }))!;
  await expect(removePacks(removeReq, removeToken, ops)).rejects.toThrow();

  // Active generation was rolled back so active and desired state stay aligned.
  expect(currentProject(f.packsRoot)).toBe(previousActive);
});

it("commits removal and desired state even when post-commit pruning of old generations fails", async () => {
  const f = await createBaseFixture();
  const warnings: string[] = [];
  const installReq: InstallPacksRequest = { ...f.request, packs: ["fixture"] };
  const installToken = (await authorizePackInstallCommand({ request: installReq, command: "packs-add" }))!;
  await installPacks(installReq, installToken, fakeInstallOperations([]));

  // Plant a stale generation whose directory is read-only so rm() inside pruneGenerations fails.
  const staleGen = join(f.packsRoot, "g-0-0000000000000001");
  const protectedChild = join(staleGen, "locked");
  await mkdir(protectedChild, { recursive: true });
  await writeFile(join(protectedChild, "file.txt"), "keep");
  await chmod(protectedChild, 0o555);
  await chmod(staleGen, 0o555);

  try {
    const removeReq: InstallPacksRequest = {
      ...f.request,
      packs: ["fixture"],
      onWarning: (warning) => warnings.push(warning)
    };
    const removeToken = (await authorizePackInstallCommand({ request: removeReq, command: "packs-remove" }))!;
    const result = await removePacks(removeReq, removeToken, fakeInstallOperations([]));

    expect(result.removed).toEqual(["fixture"]);
    // Desired state was persisted and matches the newly active generation.
    const persisted = await readDesiredState(f.stateFile);
    expect(persisted[f.packsHome]?.packs).toEqual([]);
    const active = currentProject(f.packsRoot);
    expect(active).not.toBeNull();
    const manifest = JSON.parse(await readFile(join(active!, "package.json"), "utf8")) as { nodetool: { packs: string[] } };
    expect(manifest.nodetool.packs).toEqual([]);
    if (process.getuid?.() !== 0) {
      expect(warnings.some((w) => w.includes("Failed to prune older pack generations"))).toBe(true);
    }
  } finally {
    await chmod(staleGen, 0o755).catch(() => {});
    await chmod(protectedChild, 0o755).catch(() => {});
  }
});

it("ASTRA-R2-PKG-10: failed pointer rollback never marks or prunes the active generation across consecutive failures", async () => {
  const f = await createBaseFixture();
  const installReq: InstallPacksRequest = { ...f.request, packs: ["fixture"] };
  const installToken = (await authorizePackInstallCommand({ request: installReq, command: "packs-add" }))!;
  await installPacks(installReq, installToken, fakeInstallOperations([]));
  const genA = currentProject(f.packsRoot)!;
  expect(genA).not.toBeNull();

  // Transaction 1: activates gen B, then desired-state write fails, AND rollback back to gen A also fails!
  let activateCalls = 0;
  const baseOps1 = fakeInstallOperations([]);
  const ops1: InstallerOperations = {
    ...baseOps1,
    activateGeneration: async (root, generation) => {
      activateCalls += 1;
      if (activateCalls === 1) {
        return activateGeneration(root, generation);
      }
      throw new Error("simulated pointer rollback EACCES");
    },
    writeDesiredState: async () => {
      throw new Error("simulated desired-state failure");
    }
  };

  const removeReq: InstallPacksRequest = { ...f.request, packs: ["fixture"] };
  const removeToken = (await authorizePackInstallCommand({ request: removeReq, command: "packs-remove" }))!;
  await expect(removePacks(removeReq, removeToken, ops1)).rejects.toThrow(/rollback to previous generation also failed/);

  // Gen B is still active and MUST NOT be marked with FAILED_GENERATION_MARKER.
  const genB = currentProject(f.packsRoot)!;
  expect(genB).not.toBe(genA);
  await expect(stat(join(genB, FAILED_GENERATION_MARKER))).rejects.toThrow();

  // Transaction 2: a subsequent failing install creates gen C and fails; gen B MUST stay intact!
  const ops2: InstallerOperations = {
    ...fakeInstallOperations([]),
    npm: async () => {
      throw new Error("npm offline on gen C");
    }
  };
  const retryToken = (await authorizePackInstallCommand({ request: installReq, command: "packs-add" }))!;
  await expect(installPacks(installReq, retryToken, ops2)).rejects.toThrow(/npm offline on gen C/);

  // Active generation B is still present on disk and still pointed to by current.json.
  expect(currentProject(f.packsRoot)).toBe(genB);
  expect(await stat(genB).then((s) => s.isDirectory())).toBe(true);

  // Even if keepFailedGeneration is called directly when a marker somehow exists on active genB, it refuses to delete genB.
  await writeFile(join(genB, FAILED_GENERATION_MARKER), "stray");
  const genD = join(f.packsRoot, "g-0-0000000000000099");
  await mkdir(genD, { recursive: true });
  await keepFailedGeneration(f.packsRoot, genD, new Error("other failure"));
  expect(await stat(genB).then((s) => s.isDirectory())).toBe(true);
});

it("ASTRA-R2-PKG-22: post-commit state-lock release failure warns without rolling back the active generation pointer", async () => {
  const f = await createBaseFixture();
  const installReq: InstallPacksRequest = { ...f.request, packs: ["fixture"] };
  const installToken = (await authorizePackInstallCommand({ request: installReq, command: "packs-add" }))!;
  await installPacks(installReq, installToken, fakeInstallOperations([]));
  const genA = currentProject(f.packsRoot)!;

  const warnings: string[] = [];
  const removeReq: InstallPacksRequest = {
    ...f.request,
    packs: ["fixture"],
    onWarning: (warning) => warnings.push(warning)
  };
  const removeToken = (await authorizePackInstallCommand({ request: removeReq, command: "packs-remove" }))!;
  const ops: InstallerOperations = {
    ...fakeInstallOperations([]),
    writeDesiredState: (file, value, options) =>
      writeDesiredState(file, value, {
        ...options,
        acquireLock: async () => async () => {
          // Simulate a heartbeat or lock unlink error AFTER rename(temporary, file) succeeded.
          throw new Error("simulated post-commit lock heartbeat error");
        }
      })
  };

  const result = await removePacks(removeReq, removeToken, ops);
  expect(result.removed).toEqual(["fixture"]);

  // Both current.json and desired state agree on the newly committed generation B.
  const genB = currentProject(f.packsRoot)!;
  expect(genB).not.toBe(genA);
  const persisted = await readDesiredState(f.stateFile);
  expect(persisted[f.packsHome]?.packs).toEqual([]);
  expect(
    warnings.some((w) => w.includes("simulated post-commit lock heartbeat error"))
  ).toBe(true);
});
