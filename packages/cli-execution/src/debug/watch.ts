/**
 * The watch loop `nodetool debug --watch` and `nodetool app build --watch`
 * share: re-run on save, diff the new run against the last one, print only what
 * moved.
 *
 * The loop owns the awkward parts — debouncing an editor's write burst, never
 * running two passes at once, surviving a run that throws — and nothing else.
 * What a run means is the caller's: it supplies `run` and a projection into
 * {@link RunSnapshot}, which is what the differ compares. The watcher and the
 * stop signal are injectable so the loop is testable without touching the file
 * system or the process.
 */
import { watch } from "node:fs";
import { diffRuns, formatDiff, type RunSnapshot } from "./diff.js";

/** Minimal shape of `fs.watch`, narrowed to what the loop uses. */
export type FileWatcher = (
  path: string,
  onChange: () => void
) => { close: () => void };

export interface WatchLoopInit<T> {
  /** The file whose saves trigger a re-run. */
  file: string;
  /** The run already performed, so the first diff has something to compare to. */
  first: T;
  run: () => Promise<T>;
  snapshot: (result: T) => RunSnapshot;
  /** Label for the status transition line, e.g. `server` or `stage`. */
  statusLabel?: string;
  log: (line: string) => void;
  /** Resolves to stop watching. Defaults to the first SIGINT. */
  stop?: Promise<void>;
  debounceMs?: number;
  watchFile?: FileWatcher;
}

const defaultWatcher: FileWatcher = (path, onChange) => watch(path, onChange);

/** Watch `file`, re-running and diffing until the stop signal resolves. */
export async function runWatchLoop<T>(init: WatchLoopInit<T>): Promise<void> {
  const log = init.log;
  log(`\nWatching ${init.file} — edit to re-run, Ctrl-C to stop.`);

  let previous = init.snapshot(init.first);
  let running = false;
  let pending = false;
  let stopped = false;
  let activeRun: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const rerun = (): Promise<void> => {
    if (stopped) {
      return Promise.resolve();
    }
    if (running) {
      pending = true;
      return activeRun ?? Promise.resolve();
    }
    running = true;
    const pass = (async () => {
      while (!stopped) {
        try {
          const next = init.snapshot(await init.run());
          if (!stopped) {
            const diff = diffRuns(previous, next);
            previous = next;
            log(`\n── re-run @ ${new Date().toLocaleTimeString()} ──`);
            log(formatDiff(diff, init.statusLabel));
          }
        } catch (e) {
          log(`Re-run failed: ${String(e)}`);
        }
        if (!pending || stopped) {
          pending = false;
          break;
        }
        pending = false;
      }
    })();
    const tracked = pass.finally(() => {
      running = false;
      if (activeRun === tracked) {
        activeRun = null;
      }
    });
    activeRun = tracked;
    return tracked;
  };

  const debounceMs = init.debounceMs ?? 200;
  const watcher = (init.watchFile ?? defaultWatcher)(init.file, () => {
    if (stopped) return;
    // Debounce editor write bursts (one save → several change events).
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!stopped) {
        void rerun();
      }
    }, debounceMs);
  });

  // Keep an idempotent SIGINT listener installed until any active run finishes
  // draining so a second Ctrl-C cannot terminate the CLI mid-drain (`A1R7-16`).
  let defaultSigintHandler: (() => void) | null = null;
  const stopSignal =
    init.stop ??
    new Promise<void>((resolve) => {
      let triggered = false;
      defaultSigintHandler = () => {
        if (triggered) return;
        triggered = true;
        log("\nStopped watching.");
        resolve();
      };
      process.on("SIGINT", defaultSigintHandler);
    });

  try {
    await stopSignal;
    // Discard queued reruns and wait for the currently active `run()` promise to
    // settle BEFORE resolving so callers (e.g. `closeLocalDb()`) never close the
    // database underneath an in-flight watch pass (`A1R6-15`).
    stopped = true;
    pending = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    watcher.close();
    if (activeRun) {
      await activeRun;
    }
  } finally {
    if (defaultSigintHandler) {
      process.off("SIGINT", defaultSigintHandler);
      defaultSigintHandler = null;
    }
  }
}
