import { join } from "node:path";
import { getNodetoolDataDir } from "@nodetool-ai/config";
import { readCatalogIndex, readCatalogNodes, type NodeCatalogIndex } from "@nodetool-ai/pack-core";
import { RUNTIME_NPM_PACKAGES, isRuntimeNpmPackageId } from "@nodetool-ai/protocol/runtime-npm-packages";
import type { PackCommandServices, PackDoctorOptions } from "../commands/pack-management.js";
import { installWithCommandAuthorization } from "../commands/authorized-pack-install.js";
import { authorizePackInstallCommand } from "../commands/pack-install-authorization.js";
import { loadCliPackSnapshot } from "./host.js";
import { prepareInstallSelection, type InstallPacksRequest } from "./install-selection.js";
import { readDesiredFor } from "./install-state.js";
import { DEFAULT_INSTALLER_OPERATIONS, cliBoundaryFor, installPacks, type InstallerOperations } from "./installer.js";
import { inspectResolutionEnvironment } from "./resolution-environment.js";
import { listPackRows, explainPack, requestedInstallIds, restartNotice } from "./management.js";
import { reportPackInstallation } from "./doctor.js";
import { assertPackInstallProcessAllowed } from "./install-process.js";
import { inspectPackInstallLock } from "./doctor-lock.js";
import { readInstalledPacks, type InstalledPackSnapshot } from "./installed.js";
import { readInstallTree, type TreePackage } from "./install-tree.js";
import { projectPins, verifyProjectTree } from "./install-verification.js";
import { currentProject, failedGenerations, directoryBytes, otherCoreVersionProjects, projectPointerIssue, readProjectSelection } from "./project.js";
import { readdir, rm, rmdir } from "node:fs/promises";
import { acquireInstallLock } from "../install-lock.js";
import { installerNpmVersion } from "../npm-runner.js";
import { loadInstalledCommandFeature, type WorkflowPackResolver } from "../cli-feature.js";

/** Split `doctor --pack` ids into unknown ids, known packs that are not installed, and installed packs the load check can register. */
export function classifyRequestedPacks(catalog: NodeCatalogIndex, snapshot: InstalledPackSnapshot, ids: readonly string[]) {
  const unknown: string[] = [];
  const notInstalled: string[] = [];
  const installed: string[] = [];
  for (const id of new Set(ids)) {
    if (!catalog.packs.some(pack => pack.id === id)) { unknown.push(id); }
    else if (!snapshot.packs.some(pack => pack.id === id)) { notInstalled.push(id); }
    else { installed.push(id); }
  }
  return { unknown, notInstalled, installed };
}

/** Called only inside a packs command. No entrypoint or module import reads desired state. */
export interface PackCommandServiceOptions {
  readonly snapshot?: InstalledPackSnapshot;
  readonly catalog?: NodeCatalogIndex;
  readonly catalogNodes?: ReturnType<typeof readCatalogNodes>;
  readonly stateFile?: string;
  readonly operations?: InstallerOperations;
  readonly resolveWorkflowPacks?: WorkflowPackResolver;
}

export async function createPackCommandServices(context: PackCommandServiceOptions = {}): Promise<PackCommandServices> {
  const snapshot = context.snapshot ?? await loadCliPackSnapshot();
  const catalog = context.catalog ?? readCatalogIndex();
  const stateFile = context.stateFile ?? join(getNodetoolDataDir(), "cli-packs.json");
  const operations = context.operations;
  const mode = snapshot.mode;
  const managed = mode.kind === "global" || mode.kind === "local" ? mode : null;
  const desired = managed ? await readDesiredFor(stateFile, managed) : undefined;
  const request = (packs: readonly string[], runtimeLibraries: readonly string[] = [], verbose = false): InstallPacksRequest => ({ mode, packs, runtimeLibraries, catalog, stateFile, verbose });
  const tree = async (): Promise<readonly TreePackage[]> => snapshot.projectRoot ? readInstallTree(snapshot.projectRoot) : [];
  const runtimeIds = async (): Promise<ReadonlySet<string>> => {
    const installed = await tree();
    const byFolder = new Map((catalog.installPins ?? []).map(pin => [pin.installName ?? pin.name, pin]));
    return new Set(Object.entries(RUNTIME_NPM_PACKAGES).filter(([, runtime]) => runtime.packageNames.every(name => {
      const pin = byFolder.get(name);
      return pin && installed.some(entry => entry.path === `node_modules/${name}` && entry.name === pin.name && entry.version === pin.version && entry.integrity === pin.integrity);
    })).map(([id]) => id));
  };
  return {
    async list() { return listPackRows(catalog, snapshot, await runtimeIds()); },
    async why(target) { return explainPack(catalog, snapshot, target, await runtimeIds()); },
    async add(ids, options) {
      let selected = requestedInstallIds(catalog, ids);
      if (options.restore) {
        const packIds = new Set(catalog.packs.map(pack => pack.id));
        selected = { packs: (desired?.requestedPacks ?? desired?.packs ?? []).filter(id => packIds.has(id)),
          runtimeLibraries: (desired?.runtimeLibraries ?? []).filter(isRuntimeNpmPackageId) };
      } else if (options.for) {
        const resolver = context.resolveWorkflowPacks ?? (await loadInstalledCommandFeature(import.meta.url, "cli-workflow", { snapshot, catalog })).resolveWorkflowPacks;
        if (!resolver) { throw new Error("Configured cli-workflow feature does not provide workflow pack discovery"); }
        const resolved = await resolver(options.for, snapshot, catalog);
        selected = { packs: [...resolved.packs], runtimeLibraries: [...resolved.runtimeLibraries] };

      }
      if (selected.packs.length === 0 && selected.runtimeLibraries.length === 0) {
        console.log("No missing node packs or runtime libraries to install.");
        return;
      }
      assertPackInstallProcessAllowed();
      const installRequest = request(selected.packs, selected.runtimeLibraries, Boolean(options.verbose));
      const installed = await installWithCommandAuthorization({
        authorize: () => authorizePackInstallCommand({ request: installRequest,
          command: options.restore ? "packs-restore" : "packs-add", confirm: !options.yes }),
        install: authorization => installPacks(installRequest, authorization, operations)
      });
      if (!installed) { return; }
      process.stderr.write(restartNotice([...selected.packs, ...selected.runtimeLibraries]) + "\n");
    },
    async remove(ids) {
      const selected = requestedInstallIds(catalog, ids);
      const removeRequest = request(selected.packs, selected.runtimeLibraries);
      const authorization = await authorizePackInstallCommand({ request: removeRequest, command: "packs-remove" });
      if (!authorization) { throw new Error("Node pack removal was not authorized"); }
      const { removePacks } = await import("./removal.js");
      const result = await removePacks(removeRequest, authorization, operations);
      if (result.kept.length) { console.log(`Keeping required packages: ${result.kept.join(", ")}`); }
      console.log(result.removed.length ? `Removed: ${result.removed.join(", ")}` : "No installed packages were removed.");
      process.stderr.write('Running "nodetool serve" and "nodetool mcp serve" processes may fail on later lazy imports. Restart them after removing packs.\n');
    },
    async doctor(options: PackDoctorOptions) {
      const issues: Array<{ kind: string; message: string; packId?: string; hint?: string }> = [];
      const requested = classifyRequestedPacks(catalog, snapshot, options.pack ?? []);
      for (const id of requested.unknown) {
        issues.push({ kind: "unknown_pack", packId: id, message: `Unknown pack id: ${id}`, hint: "List pack ids with \"nodetool packs list\", or look one up with \"nodetool packs why <node_type|id>\"." });
      }
      for (const id of requested.notInstalled) {
        issues.push({ kind: "pack_not_installed", packId: id, message: `Pack ${id} is not installed`, hint: `Install it with "nodetool packs add ${id} --yes".` });
      }
      const baseline = { ...reportPackInstallation(snapshot), packsRoot: managed?.packsRoot ?? null, projectRoot: snapshot.projectRoot,
        reason: mode.kind === "global" || mode.kind === "local" ? null : mode.reason,
        installedPacks: snapshot.packs.map(pack => ({ id: pack.id, npm: pack.npm, version: pack.version })),
        desiredCoreVersion: desired?.coreVersion ?? null };
      issues.push(...await inspectPackInstallLock(mode));
      const warnings: Array<{ kind: string; message: string; path: string }> = [];
      let otherCoreVersions: Array<{ coreVersion: string; path: string; bytes: number }> = [];
      let resolved: string[] | undefined;
      let npmVersion: string | null = null;
      if (snapshot.resolution) {
        const environment = inspectResolutionEnvironment(snapshot.resolution);
        for (const entry of environment.shadowing) {
          warnings.push({ kind: "shadowing_package", path: entry.path, message: `${entry.name} ${entry.version ?? "(no version)"} at ${entry.path} lies above the CLI install or the pack project. Packs ignore it, but other modules on this machine can load it. Remove it unless something else needs it.` });
        }
        for (const entry of environment.mismatchedHostCopies) {
          warnings.push({ kind: "host_copy_version", path: entry.path, message: `The CLI's copy of ${entry.name} at ${entry.path} is version ${entry.version ?? "unknown"}, expected ${entry.expected ?? "any"}. Packs load the pack project's copy instead.` });
        }
      }
      if (managed) {
        for (const failed of await failedGenerations(managed.packsRoot)) {
          warnings.push({ kind: "failed_install", path: failed, message: `A failed install is kept at ${failed}. The next successful install removes it.` });
        }
        otherCoreVersions = await Promise.all((await otherCoreVersionProjects(managed.packsRoot))
          .map(async other => ({ ...other, bytes: await directoryBytes(other.path) })));
      }
      if (managed) {
        try { npmVersion = await (operations?.npmVersion ?? installerNpmVersion)(managed.packsRoot); }
        catch (error) { issues.push({ kind: "npm", message: error instanceof Error ? error.message : String(error) }); }
        const pointer = projectPointerIssue(managed.packsRoot);
        if (pointer) { issues.push({ kind: "project", message: pointer }); }
        try {
          const project = currentProject(managed.packsRoot);
          if (project) {
            const selection = await readProjectSelection(project);
            const current = await prepareInstallSelection(request([], []), "install");
            if (selection.coreVersion !== catalog.coreVersion) { throw new Error(`Pack project records core version ${selection.coreVersion}`); }
            verifyProjectTree(await readInstallTree(project), projectPins(current), catalog.coreVersion);
            const missing = current.packs.filter(pack => !snapshot.packs.some(entry => entry.id === pack.id)).map(pack => pack.id);
            if (missing.length) { throw new Error(`Selected packs are not installed: ${missing.join(", ")}`); }
          }
        } catch (error) { issues.push({ kind: "integrity", message: error instanceof Error ? error.message : String(error) }); }
        const ids = options.pack?.length ? requested.installed : options.installed ? snapshot.packs.map(pack => pack.id) : [];
        if (ids.length && snapshot.projectRoot) {
          try {
            const report = await (operations ?? DEFAULT_INSTALLER_OPERATIONS).loadCheck({ cliRoot: mode.cliRoot, cliBoundary: cliBoundaryFor(managed), projectRoot: snapshot.projectRoot }, ids);
            if (report) { resolved = report.split("\n"); }
          }
          catch (error) { issues.push({ kind: "registration", message: error instanceof Error ? error.message : String(error) }); }
        }
      }
      if (options.repair) {
        const repairRequest = request([], []);
        const authorization = await authorizePackInstallCommand({ request: repairRequest, command: "packs-repair" });
        if (!authorization) { throw new Error("Node pack repair was not authorized"); }
        const { repairPackInstallation } = await import("./repair.js");
        await repairPackInstallation(repairRequest, authorization, operations);
        process.stderr.write("Node pack installation rebuilt and verified. Restart running serve and MCP processes.\n");
        const repaired = reportPackInstallation(readInstalledPacks(mode, catalog));
        return { ...repaired, npmVersion };
      }
      return { ...baseline, healthy: baseline.healthy && issues.length === 0,
        npmVersion, issues: [...baseline.issues, ...issues], warnings, otherCoreVersions, resolved: resolved ?? null };
    },
    async prune() {
      if (!managed) { throw new Error(mode.kind === "global" || mode.kind === "local" ? "Pack projects are unavailable" : mode.reason); }
      const removed: Array<{ coreVersion: string; path: string; bytes: number }> = [];
      for (const other of await otherCoreVersionProjects(managed.packsRoot)) {
        // An install of that version holds this lock while it writes there.
        const release = await acquireInstallLock(other.path, ".nodetool-packs.lock");
        let bytes: number;
        try {
          bytes = await directoryBytes(other.path);
          for (const entry of await readdir(other.path)) {
            if (entry !== ".nodetool-packs.lock" && entry !== ".nodetool-packs.lock.guard") { await rm(join(other.path, entry), { recursive: true, force: true }); }
          }
        } finally { await release(); }
        await rmdir(other.path).catch((error: unknown) => {
          if (!(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTEMPTY" || error.code === "EEXIST" || error.code === "EBUSY"))) {
            throw error;
          }
        });
        removed.push({ ...other, bytes });
      }
      return { removed };
    }
  };
}
