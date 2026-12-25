/**
 * Dreamina jobs that were submitted but never collected.
 *
 * Dreamina runs and bills a job whether or not anyone waits for it. When the
 * provider stops waiting (its timeout, a lost connection, a cancelled caller), the
 * job keeps running and its result would be lost, and the caller's retry
 * would pay for the same clip again. So each submit is recorded under a
 * fingerprint of its request, and a later identical request polls the
 * recorded job instead of submitting a new one. A record is dropped when its
 * job is collected or has definitely failed, and expires after a day, when
 * Dreamina's history may no longer hold it.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createLogger, getNodetoolDataDir } from "@nodetool-ai/config";

const log = createLogger("nodetool.runtime.providers.dreamina");

/** A record older than this is ignored and dropped. */
const MAX_AGE_MS = 24 * 60 * 60_000;

/** A job on Dreamina, by the id it was submitted under. */
export interface DreaminaJob {
  submitId: string;
  /** The canvas that holds the job. Only jobs submitted through the CLI have one. */
  projectId?: string;
}

interface PendingJob extends DreaminaJob {
  at: number;
}

/** Where the provider keeps its uncollected jobs. */
export interface DreaminaPendingStore {
  /** The job recorded for `key`, or null when none is recorded or it expired. */
  find(key: string): DreaminaJob | null;
  add(key: string, job: DreaminaJob): void;
  /** Delete `key`, or only when its recorded `submitId` matches `expectedSubmitId`. */
  remove(key: string, expectedSubmitId?: string): void;
}

/** A store held in memory only. Tests use it to keep the user's data directory untouched. */
export function memoryPendingStore(): DreaminaPendingStore {
  const jobs = new Map<string, PendingJob>();
  return {
    find: (key) => {
      const job = jobs.get(key);
      if (!job || Date.now() - job.at > MAX_AGE_MS) return null;
      return job;
    },
    add: (key, job) => void jobs.set(key, { ...job, at: Date.now() }),
    remove: (key, expectedSubmitId) => {
      const current = jobs.get(key);
      if (!current) return;
      if (expectedSubmitId !== undefined && current.submitId !== expectedSubmitId) return;
      jobs.delete(key);
    }
  };
}

/**
 * A store in one JSON file, so a job survives a server restart. Each change
 * rewrites the file through a rename. Only a missing file (`ENOENT`) counts as
 * empty; unreadable or corrupt files fail closed so a caller never silently
 * double-spends, and `add()` propagates write failures before submit.
 */
export function filePendingStore(path = join(getNodetoolDataDir(), "dreamina-pending.json")): DreaminaPendingStore {
  const read = (): Record<string, PendingJob> => {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return {};
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Could not read Dreamina pending jobs at ${path}: ${reason}. Fix or remove the file before generating again to avoid duplicate charges`,
        { cause: error }
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Dreamina pending jobs file at ${path} is corrupt: ${reason}. Inspect or remove the file before generating again to avoid duplicate charges`,
        { cause: error }
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(
        `Dreamina pending jobs file at ${path} is corrupt: expected a JSON object. Inspect or remove the file before generating again to avoid duplicate charges`
      );
    }
    const now = Date.now();
    return Object.fromEntries(
      Object.entries(parsed as Record<string, PendingJob>).filter(
        ([, job]) => job && typeof job === "object" && typeof job.submitId === "string" && typeof job.at === "number" && now - job.at <= MAX_AGE_MS
      )
    );
  };
  const write = (jobs: Record<string, PendingJob>): void => {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(jobs));
    try {
      renameSync(temporary, path);
    } catch (error) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // Best-effort cleanup of temp file.
      }
      throw error;
    }
  };
  return {
    find: (key) => read()[key] ?? null,
    add: (key, job) => {
      const jobs = read();
      jobs[key] = { ...job, at: Date.now() };
      try {
        write(jobs);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Could not record Dreamina pending job before submit (${path}): ${reason}`, { cause: error });
      }
    },
    remove: (key, expectedSubmitId) => {
      try {
        const jobs = read();
        const current = jobs[key];
        if (!current) return;
        if (expectedSubmitId !== undefined && current.submitId !== expectedSubmitId) return;
        delete jobs[key];
        write(jobs);
      } catch (error) {
        log.warn("Could not remove Dreamina pending job", { path, key, error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
}

let pendingStore: DreaminaPendingStore | null = null;

/** Replace the store of uncollected jobs. Tests use this to keep the data directory untouched. */
export function setDreaminaPendingStore(store: DreaminaPendingStore | null): void {
  pendingStore = store;
}

export function pendingJobs(): DreaminaPendingStore {
  return (pendingStore ??= filePendingStore());
}

/**
 * The fingerprint of a request: every value that changes what Dreamina
 * renders. Binary inputs count by their content hash, so two calls with the
 * same frames match even though each uploads them again.
 */
export function pendingJobKey(fields: Record<string, unknown>, inputs: Array<Uint8Array | undefined>): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify(fields));
  for (const input of inputs) {
    hash.update(input ? createHash("sha256").update(input).digest("hex") : "-");
  }
  return hash.digest("hex");
}
