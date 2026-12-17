/**
 * The library indexer's process (docs/plans/library-search.md, D13 and D14).
 *
 * The server forks its own entry with `NODETOOL_PROCESS_ROLE=search-indexer`,
 * so extraction (PDF parsing, Word files, large documents) never blocks the
 * event loop that serves requests. The child shares the database, which is
 * the queue, and exits when the server goes away. A wake over IPC tells it
 * that a write left work, so a saved file is indexed in seconds instead of on
 * the next poll.
 *
 * `NODETOOL_SEARCH_INDEXER` picks the mode:
 * - `child` (default): the server supervises one indexer child.
 * - `external`: another process runs the indexer, such as a worker machine.
 * - `off`: no indexer. The server reconciles metadata itself, and file
 *   content is not indexed.
 */

import { fork, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { setPriority, constants as osConstants } from "node:os";
import { createLogger, getDefaultDbPath, getPostgresDatabaseUrl } from "@nodetool-ai/config";
import { classifySqliteTarget } from "@nodetool-ai/config/writer-lock";
import { closeDb, initDb, initPostgresDb } from "@nodetool-ai/models";
import {
  IN_PROCESS_EMBEDDING_PROVIDERS,
  runLibraryIndexer,
  setLibraryEmbedder,
  setLibraryEnricher,
  setLibraryIndexerWake,
  setLibraryQueryEmbedder,
  setProjectFileSource,
  wakeLibraryIndexer,
  type EmbeddingSpace
} from "@nodetool-ai/search-services";
import { embedWithProvider, providerLibraryEmbedder } from "./search-embedder.js";
import { providerLibraryEnricher } from "./search-enricher.js";
import { localProjectFileSource } from "./search-project-files.js";

const log = createLogger("nodetool.search.indexer");

export const SEARCH_INDEXER_ROLE = "search-indexer";

export type SearchIndexerMode = "child" | "external" | "off";

export function searchIndexerMode(env: NodeJS.ProcessEnv = process.env): SearchIndexerMode {
  const value = env["NODETOOL_SEARCH_INDEXER"]?.trim().toLowerCase();
  if (value === "external" || value === "off") return value;
  return "child";
}

export function isSearchIndexerProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["NODETOOL_PROCESS_ROLE"] === SEARCH_INDEXER_ROLE;
}

/** Restart delays after the child exits, by consecutive failure. */
const RESTART_DELAYS_MS = [1_000, 5_000, 30_000, 120_000];
/** A child that ran this long resets the restart backoff. */
const HEALTHY_RUN_MS = 60_000;

/** How long the server waits for the indexer to embed a query. The first call may load the model. */
const QUERY_EMBED_TIMEOUT_MS = 20_000;

export interface SearchIndexerSupervisor {
  /** Stop the indexer child and wait for it to exit so its SQLite handle is closed. */
  stop(timeoutMs?: number): Promise<void> | void;
  /** Cancel any scheduled restart timer immediately (called as soon as shutdown or lock loss begins, A1R4-10). */
  cancelPendingRestart?: () => void;
  /** Whether a search indexer child process is currently alive (`A1R5-5`). */
  isRunning?: () => boolean;
  /** Subscribe to the current child's exit event so teardown can finish after an EPERM stop failure (`A1R5-5`). */
  onChildExit?: (listener: () => void) => () => void;
  /** A query vector from the indexer process, or null when it is not running or too slow. */
  embedQuery(text: string, space: EmbeddingSpace, userId: string): Promise<number[] | null>;
}

export interface SuperviseSearchIndexerOptions {
  /**
   * Canonical resolved disk path of the server's SQLite database. Passed as
   * `DB_PATH` (with `DATABASE_URL` explicitly set to `""` so dotenv cannot
   * reload a conflicting `.env` value) so the child opens the exact same
   * database file as the server.
   */
  readonly dbPath?: string;
  /**
   * Guard checked immediately BEFORE every fork (initial start AND restart
   * timer callback). Must return `true` only when shutdown has NOT begun and
   * `writer.lock` is still alive (`A1R4-10`).
   */
  readonly canStart?: () => boolean;
  /** Optional fork override for deterministic testing. */
  readonly forkProcess?: typeof fork;
  /** Optional restart backoff delays (ms) override for deterministic testing. */
  readonly restartDelaysMs?: readonly number[];
}

/**
 * Build the child environment for the forked search indexer process.
 * Sets `DATABASE_URL: ""` explicitly when pinning `dbPath` so `.env` loading
 * inside the forked process cannot resurrect a conflicting `DATABASE_URL` (`A1R3-13`).
 */
export function buildSearchIndexerEnv(
  baseEnv: NodeJS.ProcessEnv,
  dbPath?: string
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    NODETOOL_PROCESS_ROLE: SEARCH_INDEXER_ROLE
  };
  if (dbPath) {
    env["DB_PATH"] = dbPath;
    env["DATABASE_URL"] = "";
  }
  return env;
}

/**
 * Send `SIGTERM`, escalate to `SIGKILL` after `timeoutMs`, and ALWAYS await
 * the child's actual `exit`/`close` event before resolving (propagating any
 * non-`ESRCH` kill error) so callers never release discovery while the child's
 * SQLite handle is still open (`A1R3-5`).
 */
export function terminateSearchIndexerChild(
  target: Pick<ChildProcess, "pid" | "exitCode" | "signalCode" | "kill" | "once" | "off">,
  timeoutMs = 2_000
): Promise<void> {
  if (target.exitCode !== null || target.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise<void>((resolveExit, rejectExit) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      target.off("exit", finish);
      target.off("close", finish);
    };
    const finish = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveExit();
    };
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectExit(err instanceof Error ? err : new Error(String(err)));
    };
    const sendSignal = (signal: NodeJS.Signals): boolean => {
      if (target.exitCode !== null || target.signalCode !== null) {
        finish();
        return false;
      }
      try {
        const ok = target.kill(signal);
        if (!ok && target.exitCode === null && target.signalCode === null && target.pid !== undefined) {
          // Node's `ChildProcess.kill()` can return `false` without throwing.
          // Probe via `process.kill` to distinguish `ESRCH` (already dead) from
          // a real signal delivery error (e.g. `EPERM`).
          try {
            process.kill(target.pid, signal);
          } catch (probeErr) {
            if ((probeErr as NodeJS.ErrnoException).code === "ESRCH") {
              finish();
              return false;
            }
            fail(probeErr);
            return false;
          }
        }
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ESRCH") {
          finish();
          return false;
        }
        fail(err);
        return false;
      }
    };

    target.once("exit", finish);
    target.once("close", finish);

    if (target.exitCode !== null || target.signalCode !== null) {
      finish();
      return;
    }

    timer = setTimeout(() => {
      timer = null;
      // Escalate to SIGKILL, then KEEP awaiting the child's actual exit/close
      // event rather than resolving immediately (`A1R3-5`).
      sendSignal("SIGKILL");
    }, timeoutMs);

    sendSignal("SIGTERM");
  });
}

interface EmbedQueryMessage {
  type: "embed-query";
  id: number;
  text: string;
  space: EmbeddingSpace;
  userId: string;
}

interface EmbeddedMessage {
  type: "embedded";
  id: number;
  vector: number[] | null;
  error?: string;
}

function isEmbedded(message: unknown): message is EmbeddedMessage {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === "embedded" &&
    typeof (message as { id?: unknown }).id === "number"
  );
}

function isEmbedQuery(message: unknown): message is EmbedQueryMessage {
  if (typeof message !== "object" || message === null) return false;
  const value = message as Partial<EmbedQueryMessage>;
  return (
    value.type === "embed-query" &&
    typeof value.id === "number" &&
    typeof value.text === "string" &&
    typeof value.userId === "string" &&
    typeof value.space?.provider === "string" &&
    typeof value.space?.model === "string"
  );
}

/**
 * How this server embeds a search query (D13). A hosted model is called from
 * here. A local model runs only in the indexer process, so the query goes
 * there; without that process the search falls back to words.
 */
export function installLibraryQueryEmbedder(indexer: SearchIndexerSupervisor | null): void {
  setLibraryQueryEmbedder(async (text, space, userId) => {
    if (IN_PROCESS_EMBEDDING_PROVIDERS.has(space.provider)) {
      return indexer ? indexer.embedQuery(text, space, userId) : null;
    }
    const [vector] = await embedWithProvider([text], space, userId);
    return vector ?? null;
  });
}

/**
 * The file the indexer child runs: the indexer's own entry in source, compiled
 * and flattened layouts, so the child does not load the whole server. A layout
 * without one forks this process's own entry, which branches on
 * `NODETOOL_PROCESS_ROLE`.
 */
export function searchIndexerEntry(
  base: string = import.meta.url,
  fallback: string | undefined = process.argv[1]
): string | undefined {
  for (const name of [
    "search-indexer-main.ts",
    "search-indexer-main.js",
    "search-indexer.mjs"
  ]) {
    const candidate = new URL(name, base);
    if (existsSync(candidate)) return fileURLToPath(candidate);
  }
  return fallback;
}

/**
 * Fork the indexer child and keep it running. Writes in this process wake it.
 * The child is killed when the server stops.
 */
export function superviseSearchIndexer(
  options: SuperviseSearchIndexerOptions = {}
): SearchIndexerSupervisor {
  const entry = searchIndexerEntry();
  const forkFn = options.forkProcess ?? fork;
  const restartDelays = options.restartDelaysMs ?? RESTART_DELAYS_MS;
  const canStart = options.canStart;
  let child: ChildProcess | null = null;
  let stopPromise: Promise<void> | null = null;
  let stopped = false;
  let failures = 0;
  let restartTimer: NodeJS.Timeout | null = null;
  let nextQueryId = 0;
  const waiting = new Map<number, (vector: number[] | null) => void>();
  const childExitListeners = new Set<() => void>();
  const notifyChildExit = (): void => {
    for (const listener of [...childExitListeners]) {
      try {
        listener();
      } catch {
        // ignore listener errors
      }
    }
  };
  const settleAll = (): void => {
    for (const resolve of waiting.values()) resolve(null);
    waiting.clear();
  };
  const clearRestartTimer = (): void => {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const start = (): void => {
    if (stopped || !entry) return;
    if (canStart && !canStart()) {
      clearRestartTimer();
      return;
    }
    const startedAt = Date.now();
    const env = buildSearchIndexerEnv(process.env, options.dbPath);
    const spawned = forkFn(entry, process.argv.slice(2), {
      env,
      execArgv: process.execArgv,
      stdio: ["ignore", "inherit", "inherit", "ipc"]
    });
    child = spawned;
    spawned.on("message", (message: unknown) => {
      if (!isEmbedded(message)) return;
      if (message.error) log.debug("Library query not embedded", { error: message.error });
      waiting.get(message.id)?.(Array.isArray(message.vector) ? message.vector : null);
    });
    spawned.on("error", (error) => {
      log.warn("Library indexer process error", { error: error.message });
    });
    spawned.on("exit", (code, signal) => {
      if (child === spawned) child = null;
      settleAll();
      notifyChildExit();
      if (stopped || (canStart && !canStart())) {
        clearRestartTimer();
        return;
      }
      failures = Date.now() - startedAt >= HEALTHY_RUN_MS ? 0 : failures + 1;
      const delay = restartDelays[Math.min(failures, restartDelays.length - 1)]!;
      log.warn("Library indexer process exited; restarting", { code, signal, delay_ms: delay });
      clearRestartTimer();
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (stopped || (canStart && !canStart())) {
          return;
        }
        start();
      }, delay);
      restartTimer.unref?.();
    });
    log.info("Library indexer process started", { pid: spawned.pid });
  };

  setLibraryIndexerWake(() => {
    if (child?.connected) {
      child.send({ type: "wake" }, (error) => {
        if (error) log.debug("Library indexer wake not delivered", { error: error.message });
      });
    }
  });
  start();

  return {
    cancelPendingRestart(): void {
      clearRestartTimer();
    },
    isRunning(): boolean {
      return Boolean(child && child.exitCode === null && child.signalCode === null);
    },
    onChildExit(listener: () => void): () => void {
      childExitListeners.add(listener);
      return () => {
        childExitListeners.delete(listener);
      };
    },
    embedQuery(text, space, userId): Promise<number[] | null> {
      const target = child;
      if (!target?.connected) return Promise.resolve(null);
      const id = (nextQueryId += 1);
      return new Promise<number[] | null>((resolve) => {
        const timer = setTimeout(() => finish(null), QUERY_EMBED_TIMEOUT_MS);
        timer.unref?.();
        const finish = (vector: number[] | null): void => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(vector);
        };
        waiting.set(id, finish);
        const message: EmbedQueryMessage = { type: "embed-query", id, text, space, userId };
        target.send(message, (error) => {
          if (error) finish(null);
        });
      });
    },
    stop(timeoutMs = 2_000): Promise<void> {
      stopped = true;
      settleAll();
      setLibraryIndexerWake(null);
      clearRestartTimer();
      if (stopPromise) {
        return stopPromise;
      }
      const target = child;
      if (!target || target.exitCode !== null || target.signalCode !== null) {
        child = null;
        return Promise.resolve();
      }
      // Keep `child` intact until termination is CONFIRMED via exit/close, and
      // propagate termination failures (e.g. EPERM) so the server refuses to
      // release discovery or writer.lock while SQLite is still open (`A1R4-5`).
      const pending = terminateSearchIndexerChild(target, timeoutMs).then(
        () => {
          if (child === target) {
            child = null;
          }
          if (stopPromise === pending) {
            stopPromise = null;
          }
        },
        (err) => {
          if (stopPromise === pending) {
            stopPromise = null;
          }
          throw err;
        }
      );
      stopPromise = pending;
      return pending;
    }
  };
}

/** Embed a query for the server and send the vector back. */
async function answerQuery(message: EmbedQueryMessage): Promise<void> {
  let reply: EmbeddedMessage;
  try {
    const [vector] = await embedWithProvider([message.text], message.space, message.userId);
    reply = { type: "embedded", id: message.id, vector: vector ?? null };
  } catch (error) {
    reply = {
      type: "embedded",
      id: message.id,
      vector: null,
      error: error instanceof Error ? error.message : String(error)
    };
  }
  process.send?.(reply);
}

/**
 * The child's whole life: open the database, run the indexer until the server
 * disconnects or a signal arrives, then exit.
 */
export async function runSearchIndexerProcess(): Promise<never> {
  try {
    // Indexing yields the CPU to the server and to running workflows.
    setPriority(osConstants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // Lowering priority is best effort; some containers refuse it.
  }
  const postgresUrl = getPostgresDatabaseUrl();
  if (postgresUrl) {
    await initPostgresDb(postgresUrl);
  } else {
    // The server ran the migrations before it forked this process.
    const target = classifySqliteTarget(getDefaultDbPath());
    if (target.transient) {
      log.info("Skipping child search indexer for transient SQLite database");
      process.exit(0);
    }
    const dbPath = target.rawDiskPath;
    mkdirSync(dirname(dbPath), { recursive: true });
    initDb(dbPath);
  }
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  // The server's exit closes the IPC channel. No orphan indexer outlives it.
  process.on("disconnect", stop);

  // Local models load here, never in the server (D13).
  setLibraryEmbedder(providerLibraryEmbedder);
  setLibraryEnricher(providerLibraryEnricher);
  setProjectFileSource(localProjectFileSource);
  const running = runLibraryIndexer({ signal: controller.signal });
  process.on("message", (message: unknown) => {
    if (isEmbedQuery(message)) {
      void answerQuery(message);
      return;
    }
    if (message && typeof message === "object" && (message as { type?: unknown }).type === "wake") {
      // runLibraryIndexer installed its own wake handler; route the server's to it.
      wakeLibraryIndexer();
    }
  });
  try {
    await running;
    await closeDb().catch(() => undefined);
    process.exit(0);
  } catch (error) {
    await closeDb().catch(() => undefined);
    log.error("Library indexer stopped on an error", error instanceof Error ? error : new Error(String(error)));
    process.exit(1);
  }
}
