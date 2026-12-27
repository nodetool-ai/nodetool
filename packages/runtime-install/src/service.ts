/**
 * Shared runtime listing, install, remove and background job orchestration
 * used by the CLI (`nodetool runtime`), the local sidecar, and the server.
 */
import { randomUUID } from "node:crypto";

import type { RuntimePackageId } from "@nodetool-ai/protocol/missing-runtime-package";

import { errorMessage } from "./host.js";
import { optionalNodeRoot } from "./paths.js";
import { ProvidedRuntimePackage } from "./packages/ProvidedRuntimePackage.js";
import { isKnownRuntimePackageId, type RuntimeRegistry } from "./packages/registry.js";
import type { RuntimeCategory, RuntimePackage, RuntimeProgress } from "./packages/types.js";

const MAX_PROGRESS_CHARS = 65_536;

export interface RuntimeRow {
  id: RuntimePackageId;
  name: string;
  installed: boolean;
  version: string;
  description: string;
  category: RuntimeCategory;
  approxSizeMB?: number;
  brokenReason?: string;
  updateAvailable?: boolean;
  dependsOn?: string[];
  installCommand: string;
}

export interface RuntimeListResult {
  root: string;
  condaEnv: string;
  packages: RuntimeRow[];
}

export interface RuntimeInstallOptions {
  reinstall?: boolean;
  signal?: AbortSignal;
  onProgress?: (line: string) => void;
  onCurrentId?: (id: RuntimePackageId) => void;
}

export interface RuntimeRemoveOptions {
  signal?: AbortSignal;
  onProgress?: (line: string) => void;
  onCurrentId?: (id: RuntimePackageId) => void;
}

export type RuntimeJobStatus = "idle" | "running" | "succeeded" | "failed" | "cancelled";
export type RuntimeJobKind = "install" | "remove";

export interface RuntimeJobSnapshot {
  jobId: string;
  kind: RuntimeJobKind | "";
  ids: RuntimePackageId[];
  currentId: RuntimePackageId | "";
  status: RuntimeJobStatus;
  progress: string;
  error: string;
  packages?: RuntimeRow[];
}

export class RuntimeJobConflictError extends Error {
  constructor(message = "Another runtime operation is already running.") {
    super(message);
    this.name = "RuntimeJobConflictError";
  }
}

export class UnknownRuntimeError extends Error {
  constructor(readonly unknownIds: readonly string[], readonly knownIds: readonly string[]) {
    super(`Unknown runtime package: ${unknownIds.join(", ")}. Known: ${knownIds.join(", ")}.`);
    this.name = "UnknownRuntimeError";
  }
}

/** Installable runtime entries supported on `registry.host.platform`. */
export function installableRuntimes(
  registry: RuntimeRegistry
): Array<{ id: RuntimePackageId; pkg: RuntimePackage }> {
  return registry.list().filter(({ pkg }) => !(pkg instanceof ProvidedRuntimePackage));
}

/** Validate `ids` against the platform's installable runtimes. */
export function validateInstallableRuntimeIds(
  registry: RuntimeRegistry,
  ids: readonly string[]
): RuntimePackageId[] {
  const known = new Set<string>(installableRuntimes(registry).map(({ id }) => id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new UnknownRuntimeError(unknown, [...known]);
  }
  return ids.filter((id): id is RuntimePackageId => isKnownRuntimePackageId(id));
}

/** Probe every installable runtime on this host and return UI/CLI rows. */
export async function listRuntimes(registry: RuntimeRegistry): Promise<RuntimeRow[]> {
  const entries = installableRuntimes(registry);
  return Promise.all(
    entries.map(async ({ id, pkg }) => {
      const status = await registry.status(id);
      const row: RuntimeRow = {
        id,
        name: pkg.name,
        installed: status.installed && !status.brokenReason,
        version: status.installedVersion ?? "",
        description: pkg.description,
        category: pkg.category,
        installCommand: `nodetool runtime add ${id}`,
      };
      if (pkg.approxSizeMB !== undefined) row.approxSizeMB = pkg.approxSizeMB;
      if (status.brokenReason) row.brokenReason = status.brokenReason;
      if (status.updateAvailable !== undefined) row.updateAvailable = status.updateAvailable;
      if (pkg.dependsOn && pkg.dependsOn.length > 0) row.dependsOn = [...pkg.dependsOn];
      return row;
    })
  );
}

function formatProgressEvent(event: RuntimeProgress): string | null {
  switch (event.type) {
    case "stage":
      return event.label;
    case "log":
      return event.line;
    case "error":
      return `Error: ${event.message}`;
    case "percent":
    case "done":
      return null;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error("Installation cancelled.");
  }
}

/**
 * Install each runtime id in `ids`, installing missing `dependsOn` runtimes first.
 * Already-installed healthy runtimes are skipped unless `reinstall` is true.
 */
export async function installRuntimeIds(
  registry: RuntimeRegistry,
  ids: readonly string[],
  options: RuntimeInstallOptions = {}
): Promise<void> {
  const validated = validateInstallableRuntimeIds(registry, ids);
  const done = new Set<RuntimePackageId>();
  const reinstall = options.reinstall === true;
  const emit = (line: string): void => {
    if (line.length > 0) options.onProgress?.(line);
  };

  let activeId: RuntimePackageId | null = null;
  const onAbort = (): void => {
    if (activeId) registry.cancel(activeId);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const installOne = async (id: RuntimePackageId, requested: boolean): Promise<void> => {
    throwIfAborted(options.signal);
    if (done.has(id)) return;
    done.add(id);

    const pkg = registry.get(id);
    if (!pkg) {
      throw new Error(`Unknown runtime package: ${id}`);
    }
    for (const dep of pkg.dependsOn ?? []) {
      if (isKnownRuntimePackageId(dep)) {
        await installOne(dep, false);
      }
    }
    throwIfAborted(options.signal);

    const status = await registry.status(id);
    throwIfAborted(options.signal);
    if (status.installed && !status.brokenReason && !(requested && reinstall)) {
      if (requested) {
        emit(`${pkg.name} is already installed.`);
      }
      return;
    }

    const size = pkg.approxSizeMB ? ` (about ${pkg.approxSizeMB} MB)` : "";
    emit(`Installing ${pkg.name}${size}`);
    options.onCurrentId?.(id);
    activeId = id;
    try {
      const op = status.installed ? "repair" : "install";
      const result = await registry.runToCompletion(id, op, (event) => {
        const line = formatProgressEvent(event);
        if (line !== null) emit(line);
      });
      throwIfAborted(options.signal);
      if (!result.success) {
        throw new Error(`Installing ${pkg.name} failed: ${result.message}`);
      }
      emit(`${pkg.name} installed.`);
    } finally {
      activeId = null;
    }
  };

  try {
    for (const id of validated) {
      await installOne(id, true);
    }
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** Uninstall each runtime id in `ids`. */
export async function removeRuntimeIds(
  registry: RuntimeRegistry,
  ids: readonly string[],
  options: RuntimeRemoveOptions = {}
): Promise<void> {
  const validated = validateInstallableRuntimeIds(registry, ids);
  const emit = (line: string): void => {
    if (line.length > 0) options.onProgress?.(line);
  };
  for (const id of validated) {
    throwIfAborted(options.signal);
    const pkg = registry.get(id);
    if (!pkg) throw new Error(`Unknown runtime package: ${id}`);
    options.onCurrentId?.(id);
    emit(`Removing ${pkg.name}`);
    await registry.uninstall(id);
    emit(`${pkg.name} removed.`);
  }
}

interface ActiveJob {
  jobId: string;
  kind: RuntimeJobKind;
  ids: RuntimePackageId[];
  currentId: RuntimePackageId | "";
  status: RuntimeJobStatus;
  progress: string;
  error: string;
  packages?: RuntimeRow[];
  abort: AbortController;
}

/**
 * Single-flight background runtime install/remove manager suitable for
 * request/response RPC transports (sidecar HTTP tRPC, server tRPC).
 */
export class RuntimeJobManager {
  private job: ActiveJob | null = null;
  private runningPromise: Promise<void> | null = null;

  constructor(private readonly getRegistry: () => RuntimeRegistry) {}

  async list(): Promise<RuntimeListResult> {
    const registry = this.getRegistry();
    const packages = await listRuntimes(registry);
    return {
      root: optionalNodeRoot(registry.host.dataDir),
      condaEnv: registry.host.condaEnvPath(),
      packages,
    };
  }

  snapshot(jobId?: string): RuntimeJobSnapshot {
    if (!this.job || (jobId && jobId !== this.job.jobId)) {
      return {
        jobId: jobId ?? "",
        kind: "",
        ids: [],
        currentId: "",
        status: "idle",
        progress: "",
        error: "",
      };
    }
    const result: RuntimeJobSnapshot = {
      jobId: this.job.jobId,
      kind: this.job.kind,
      ids: [...this.job.ids],
      currentId: this.job.currentId,
      status: this.job.status,
      progress: this.job.progress,
      error: this.job.error,
    };
    if (this.job.packages) {
      result.packages = this.job.packages;
    }
    return result;
  }

  startInstall(ids: readonly string[], options: { reinstall?: boolean } = {}): RuntimeJobSnapshot {
    return this.start("install", ids, options.reinstall === true);
  }

  startRemove(ids: readonly string[]): RuntimeJobSnapshot {
    return this.start("remove", ids, false);
  }

  cancel(jobId?: string): RuntimeJobSnapshot {
    if (!this.job || (jobId && jobId !== this.job.jobId)) {
      return this.snapshot(jobId);
    }
    if (this.job.status === "running") {
      this.job.abort.abort();
      this.job.status = "cancelled";
      this.job.error = "Installation cancelled. Refresh status before retrying.";
      this.appendProgress(this.job, "Cancelled.");
    }
    return this.snapshot(this.job.jobId);
  }

  /** Wait for the current background job to settle. Intended for tests. */
  async waitForIdle(): Promise<void> {
    await this.runningPromise;
  }

  private start(kind: RuntimeJobKind, rawIds: readonly string[], reinstall: boolean): RuntimeJobSnapshot {
    if (this.runningPromise !== null || (this.job && this.job.status === "running")) {
      throw new RuntimeJobConflictError();
    }
    const registry = this.getRegistry();
    const ids = validateInstallableRuntimeIds(registry, rawIds);
    if (ids.length === 0) {
      throw new Error("At least one runtime id is required.");
    }

    const abort = new AbortController();
    const job: ActiveJob = {
      jobId: randomUUID(),
      kind,
      ids,
      currentId: ids[0] ?? "",
      status: "running",
      progress: "",
      error: "",
      abort,
    };
    this.job = job;

    const onProgress = (line: string): void => {
      this.appendProgress(job, line);
    };
    const onCurrentId = (id: RuntimePackageId): void => {
      job.currentId = id;
    };

    let currentPromise: Promise<void> | null = null;
    const run = async (): Promise<void> => {
      try {
        if (kind === "install") {
          await installRuntimeIds(registry, ids, {
            reinstall,
            signal: abort.signal,
            onProgress,
            onCurrentId,
          });
        } else {
          await removeRuntimeIds(registry, ids, {
            signal: abort.signal,
            onProgress,
            onCurrentId,
          });
        }
        if (abort.signal.aborted) {
          job.status = "cancelled";
          if (!job.error) job.error = "Installation cancelled. Refresh status before retrying.";
        } else {
          job.status = "succeeded";
        }
      } catch (error) {
        if (abort.signal.aborted) {
          job.status = "cancelled";
          if (!job.error) job.error = "Installation cancelled. Refresh status before retrying.";
        } else {
          job.status = "failed";
          job.error = errorMessage(error);
          this.appendProgress(job, job.error);
        }
      } finally {
        try {
          job.packages = await listRuntimes(registry);
        } catch {
          // Keep the job's outcome even if refreshing the status snapshot fails.
        }
        job.currentId = "";
        if (this.runningPromise === currentPromise) {
          this.runningPromise = null;
        }
      }
    };

    currentPromise = run();
    this.runningPromise = currentPromise;
    return this.snapshot(job.jobId);
  }

  private appendProgress(job: ActiveJob, line: string): void {
    const next = job.progress.length > 0 ? `${job.progress}\n${line}` : line;
    job.progress = next.length > MAX_PROGRESS_CHARS ? next.slice(next.length - MAX_PROGRESS_CHARS) : next;
  }
}
