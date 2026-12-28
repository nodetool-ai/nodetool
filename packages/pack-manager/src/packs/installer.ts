import { spawn } from "node:child_process";
import { copyFile, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireInstallLock } from "../install-lock.js";
import { installerNpmVersion, runInstallerNpm } from "../npm-runner.js";
import { prepareInstallSelection, type InstallPacksRequest, type DesiredPackState, type InstallSelection, type PackOperation } from "./install-selection.js";
import { assertLiveInstallAuthorization, assertInstallAuthorizationScope, type InstallAuthorization } from "../commands/pack-install-authorization.js";
import { projectPins, verifyProjectTree } from "./install-verification.js";
import { DesiredStatePostCommitError, writeDesiredState } from "./install-state.js";
import { readInstallTree, type TreePackage } from "./install-tree.js";
import { activateGeneration, createGeneration, currentProject, keepFailedGeneration, otherCoreVersionProjects, projectManifest, pruneGenerations } from "./project.js";
import { z } from "zod";
import { isRuntimePackageId, missingRuntimePackageDetails } from "@nodetool-ai/protocol/missing-runtime-package";

export type { DesiredPackState, InstallPacksRequest } from "./install-selection.js";

/** The pack project a load check imports from, beside the CLI that imports it. */
export interface LoadCheckTarget {
  readonly cliRoot: string;
  /** The outermost directory the CLI's own dependencies may resolve from. See `PackResolution.cliBoundary`. */
  readonly cliBoundary: string;
  readonly projectRoot: string;
}

export interface InstallerOperations {
  readonly npmVersion: typeof installerNpmVersion;
  readonly npm: typeof runInstallerNpm;
  /** Resolves with a report of the copies each pack's host-shared dependencies resolved to. */
  readonly loadCheck: (target: LoadCheckTarget, packs: readonly string[], signal?: AbortSignal) => Promise<string | void>;
  /** Optional override for persisting desired pack state (for testing commit/cleanup boundaries). */
  readonly writeDesiredState?: typeof writeDesiredState;
  /** Optional override for switching the active generation pointer (for testing rollback failures). */
  readonly activateGeneration?: typeof activateGeneration;
}

export interface PackTransactionResult {
  readonly desired: DesiredPackState;
  readonly selection: InstallSelection;
}

function childLoadCheck(target: LoadCheckTarget, packs: readonly string[], signal?: AbortSignal): Promise<string> {
  const entry = fileURLToPath(new URL("./installer-load-check.js", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, target.cliRoot, target.cliBoundary, target.projectRoot, ...packs], {
      shell: false, stdio: ["ignore", "pipe", "pipe"], signal
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) { resolve(stdout.trim()); }
      else { reject(new Error(`Pack load check failed (${String(code)}): ${[stderr.trim(), stdout.trim()].filter(Boolean).join("\n")}`)); }
    });
  });
}

/** The outermost directory the CLI's own dependencies may resolve from in a managed install mode. */
export function cliBoundaryFor(mode: { readonly kind: "global" | "local"; readonly cliRoot: string; readonly legacyInstallRoot: string }): string {
  return mode.kind === "local" ? mode.legacyInstallRoot : mode.cliRoot;
}

const plannedLockSchema = z.object({ packages: z.record(z.string(), z.object({
  name: z.string().optional(), version: z.string().optional(), integrity: z.string().optional(), link: z.boolean().optional()
})) });

/**
 * The tree npm plans for a generation, read from the lockfile that
 * `npm install --package-lock-only` writes before any tarball is fetched.
 * Null when npm wrote no lockfile.
 */
export async function readPlannedTree(generation: string): Promise<readonly TreePackage[] | null> {
  let raw: string;
  try { raw = await readFile(join(generation, "package-lock.json"), "utf8"); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") { return null; }
    throw error;
  }
  const result: TreePackage[] = [];
  for (const [path, entry] of Object.entries(plannedLockSchema.parse(JSON.parse(raw)).packages)) {
    if (!path.startsWith("node_modules/")) { continue; }
    if (entry.link) { throw new Error(`Installer refuses linked package ${path}`); }
    if (!entry.version) { throw new Error(`Planned package has no version: ${path}`); }
    const name = entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    result.push({ path, name, version: entry.version, integrity: entry.integrity, realPath: join(generation, path) });
  }
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

export const DEFAULT_INSTALLER_OPERATIONS: InstallerOperations = {
  npmVersion: installerNpmVersion, npm: runInstallerNpm, loadCheck: childLoadCheck
};

/** Add packs and runtime libraries to the pack project. Requires a live command authorization. */
export async function installPacks(request: InstallPacksRequest, authorization: InstallAuthorization, operations: InstallerOperations = DEFAULT_INSTALLER_OPERATIONS): Promise<DesiredPackState> {
  return (await runPackTransaction(request, authorization, operations, "install")).desired;
}

/** Rebuild the pack project from its recorded selection plus the desired set. */
export async function repairPackInstallation(request: InstallPacksRequest, authorization: InstallAuthorization, operations: InstallerOperations = DEFAULT_INSTALLER_OPERATIONS): Promise<DesiredPackState> {
  return (await runPackTransaction(request, authorization, operations, "repair")).desired;
}

/**
 * Build the next pack project generation and switch to it. npm installs into
 * a fresh directory from the previous lockfile and the new package.json.
 * Verification, allowlisted scripts and a fresh-process load check run there.
 * Only then does the pointer move. Any failure leaves the active generation
 * untouched and keeps the new directory, marked failed, for inspection until
 * the next successful install prunes it. The CLI's directory is never written.
 */
export async function runPackTransaction(request: InstallPacksRequest, authorization: InstallAuthorization, operations: InstallerOperations, operation: PackOperation): Promise<PackTransactionResult> {
  const { mode } = request;
  if (mode.kind !== "global" && mode.kind !== "local") { throw new Error(mode.reason); }
  assertLiveInstallAuthorization(authorization);
  const initial = await prepareInstallSelection(request, operation);
  assertInstallAuthorizationScope(authorization, initial, operation, request);
  const release = await acquireInstallLock(mode.packsRoot, ".nodetool-packs.lock", { signal: request.signal });
  try {
    const selection = await prepareInstallSelection(request, operation);
    assertInstallAuthorizationScope(authorization, selection, operation, request);
    let pins;
    try { pins = projectPins(selection); }
    catch (error) { throw error instanceof Error ? withRuntimeLibraryFallback(error, selection.runtimeLibraries) : error; }
    const desired = desiredAfter(selection);
    const sameIds = (left: readonly string[], right: readonly string[]): boolean => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
    const unchanged = operation !== "repair" && selection.current !== null &&
      sameIds(selection.requested.packs, selection.active.packs) && sameIds(selection.requested.runtimeLibraries, selection.active.runtimeLibraries) &&
      selection.packs.every((pack) => selection.installedIds.includes(pack.id));
    if (operation === "remove" && selection.current === null) {
      return { desired: selection.previous, selection };
    }
    const warn = request.onWarning ?? ((warning: string) => process.stderr.write(`${warning}\n`));
    const persistDesiredState = operations.writeDesiredState ?? writeDesiredState;
    const switchActiveGeneration = operations.activateGeneration ?? activateGeneration;
    const onStateCleanupError = (cleanupErr: unknown): void => {
      const detail = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
      warn(`Failed to clean up desired-state lock after commit: ${detail}`);
    };
    if (unchanged) {
      try {
        await persistDesiredState(request.stateFile, desired, { onCleanupError: onStateCleanupError });
      } catch (err) {
        if (err instanceof DesiredStatePostCommitError) {
          onStateCleanupError(err.cause ?? err);
        } else {
          throw err;
        }
      }
      return { desired, selection };
    }
    await operations.npmVersion(selection.root, request.signal, request.onWarning);
    const generation = await createGeneration(selection.root);
    let activated = false;
    try {
      await writeFile(join(generation, "package.json"), JSON.stringify(projectManifest(selection.requested, pins.roots), null, 2) + "\n");
      if (selection.current && operation !== "repair") {
        await copyFile(join(selection.current, "package-lock.json"), join(generation, "package-lock.json")).catch((error: unknown) => {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) { throw error; }
        });
      }
      // Pre-flight: resolve the tree without downloading it, and reject a wrong version or pin in seconds.
      await operations.npm(generation, ["install", "--package-lock-only"], { signal: request.signal, onWarning: request.onWarning });
      const planned = await readPlannedTree(generation);
      if (planned) { verifyProjectTree(planned, pins, selection.coreVersion); }
      await operations.npm(generation, ["install"], { signal: request.signal, onWarning: request.onWarning });
      verifyProjectTree(await readInstallTree(generation), pins, selection.coreVersion);
      for (const pin of selection.scripts) {
        await operations.npm(generation, ["rebuild", pin.name], { rebuild: true, signal: request.signal, onWarning: request.onWarning });
      }
      const ids = selection.packs.map((pack) => pack.id);
      if (ids.length) {
        const report = await operations.loadCheck({ cliRoot: mode.cliRoot, cliBoundary: cliBoundaryFor(mode), projectRoot: generation }, ids, request.signal);
        if (report && request.verbose) { process.stderr.write(`${report}\n`); }
      }
      // Commit boundary: active generation pointer and desired-state file must
      // remain consistent. If persisting desired state fails before committing,
      // roll back the pointer before marking the generation failed. Post-commit
      // lock cleanup errors are reported as warnings without rolling back.
      await switchActiveGeneration(selection.root, generation);
      activated = true;
      try {
        await persistDesiredState(request.stateFile, desired, { onCleanupError: onStateCleanupError });
      } catch (stateErr) {
        if (stateErr instanceof DesiredStatePostCommitError) {
          onStateCleanupError(stateErr.cause ?? stateErr);
        } else {
          throw stateErr;
        }
      }
    } catch (cause) {
      let failure: unknown = cause;
      let generationStillActive = false;
      if (activated) {
        try {
          if (selection.current !== null) {
            await switchActiveGeneration(selection.root, selection.current);
          } else {
            await unlink(join(selection.root, "current.json")).catch((error: unknown) => {
              if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) { throw error; }
            });
          }
        } catch (rollbackError) {
          const causeMessage = cause instanceof Error ? cause.message : String(cause);
          const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
          failure = new Error(`${causeMessage} (rollback to previous generation also failed: ${rollbackMessage})`, { cause });
          try {
            generationStillActive = currentProject(selection.root) === generation;
          } catch {
            // Pointer is unreadable; conservatively treat the new generation as still active.
            generationStillActive = true;
          }
        }
      }
      if (generationStillActive) {
        warn(`Generation ${generation} remains active after rollback failed and was not marked as failed.`);
      } else {
        await keepFailedGeneration(selection.root, generation, failure);
        warn(`The failed install is kept for inspection at ${generation} until the next successful install.`);
      }
      throw failure;
    }
    // Post-commit maintenance: failures here cannot undo the committed install
    // or removal, so report them as warnings without failing the transaction.
    try {
      await pruneGenerations(selection.root, [generation, selection.current]);
    } catch (pruneError) {
      const detail = pruneError instanceof Error ? pruneError.message : String(pruneError);
      warn(`Failed to prune older pack generations: ${detail}`);
    }
    try {
      const others = await otherCoreVersionProjects(selection.root);
      if (others.length) {
        warn(
          `Pack projects of other core versions remain: ${others.map(other => other.coreVersion).join(", ")}. ` +
          "Remove them with \"nodetool packs prune\" once no other CLI install uses those versions.");
      }
    } catch (enumError) {
      const detail = enumError instanceof Error ? enumError.message : String(enumError);
      warn(`Failed to check pack projects of other core versions: ${detail}`);
    }
    return { desired, selection };
  } finally { await release(); }
}

function desiredAfter(selection: InstallSelection): DesiredPackState {
  const requested = new Set(selection.requested.packs);
  return { root: selection.stateKey, coreVersion: selection.coreVersion, packs: selection.packs.map((pack) => pack.id),
    runtimeLibraries: [...selection.runtimeLibraries], requestedPacks: [...selection.requested.packs],
    managedPacks: selection.packs.filter((pack) => !requested.has(pack.id)).map((pack) => pack.id) };
}

/**
 * A refused runtime library can still be installed outside the managed tree.
 * Put that command in the refusal, so the user does not need a second error.
 */
function withRuntimeLibraryFallback(error: Error, libraries: readonly string[]): Error {
  const commands = libraries
    .filter(isRuntimePackageId)
    .map((id) => missingRuntimePackageDetails(id, id).bringYourOwn)
    .filter((command): command is string => Boolean(command));
  if (commands.length === 0) return error;
  return new Error(`${error.message}\nInstall it outside the managed tree instead:\n${commands.map((c) => `  ${c}`).join("\n")}`, { cause: error });
}
