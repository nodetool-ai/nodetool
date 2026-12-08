import { describe, expect, it } from "vitest";
import { runWatchLoop } from "../src/debug/watch.js";

describe("runWatchLoop", () => {
  it("discards queued reruns on stop and awaits the currently active run() before resolving (A1R6-15)", async () => {
    let triggerChange: (() => void) | null = null;
    let watcherClosed = false;
    let resolveStop!: () => void;
    const stop = new Promise<void>((res) => {
      resolveStop = res;
    });

    let resolveActiveRun!: () => void;
    let activeRunStartedResolve!: () => void;
    const activeRunStarted = new Promise<void>((res) => {
      activeRunStartedResolve = res;
    });

    const events: string[] = [];
    let runCalls = 0;

    const loopPromise = runWatchLoop({
      file: "/tmp/workflow.json",
      first: { ok: true },
      debounceMs: 5,
      watchFile: (_path, onChange) => {
        triggerChange = onChange;
        return {
          close: () => {
            watcherClosed = true;
            events.push("watcher.close");
          }
        };
      },
      stop,
      run: async () => {
        runCalls += 1;
        events.push(`run:${runCalls}:start`);
        if (runCalls === 1) {
          activeRunStartedResolve();
          await new Promise<void>((res) => {
            resolveActiveRun = res;
          });
        }
        events.push(`run:${runCalls}:end`);
        return { ok: true };
      },
      snapshot: (r) => ({
        ok: r.ok,
        status: r.ok ? "completed" : "failed",
        issues: [],
        tokens: null,
        cost: null
      }),
      log: () => undefined
    });

    // Trigger first rerun
    expect(triggerChange).not.toBeNull();
    triggerChange!();
    await activeRunStarted;

    // Queue a second rerun while the first rerun is still active
    triggerChange!();
    await new Promise((r) => setTimeout(r, 20));

    // Request stop while run #1 is still in flight
    let loopResolved = false;
    const afterLoop = loopPromise.then(() => {
      loopResolved = true;
      events.push("closeLocalDb");
    });
    resolveStop();

    // Give microtasks/timers a chance to flush: watcher must close, but loop MUST NOT resolve yet!
    await new Promise((r) => setTimeout(r, 25));
    expect(watcherClosed).toBe(true);
    expect(loopResolved).toBe(false);

    // Finish the active run -> loop resolves WITHOUT starting the queued rerun #2
    resolveActiveRun();
    await afterLoop;

    expect(runCalls).toBe(1);
    expect(events).toEqual([
      "run:1:start",
      "watcher.close",
      "run:1:end",
      "closeLocalDb"
    ]);
  });

  it("keeps an idempotent SIGINT handler installed through active run draining so a second Ctrl-C is absorbed (A1R7-16)", async () => {
    let triggerChange: (() => void) | null = null;
    let resolveActiveRun!: () => void;
    let activeRunStartedResolve!: () => void;
    const activeRunStarted = new Promise<void>((res) => {
      activeRunStartedResolve = res;
    });

    const logs: string[] = [];
    const baselineListeners = process.listenerCount("SIGINT");

    const loopPromise = runWatchLoop({
      file: "/tmp/workflow.json",
      first: { ok: true },
      debounceMs: 5,
      watchFile: (_path, onChange) => {
        triggerChange = onChange;
        return { close: () => undefined };
      },
      run: async () => {
        activeRunStartedResolve();
        await new Promise<void>((res) => {
          resolveActiveRun = res;
        });
        return { ok: true };
      },
      snapshot: (r) => ({
        ok: r.ok,
        status: r.ok ? "completed" : "failed",
        issues: [],
        tokens: null,
        cost: null
      }),
      log: (line) => logs.push(line)
    });

    expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);
    triggerChange!();
    await activeRunStarted;

    // First SIGINT stops watching, but listener MUST remain installed while active run drains
    process.emit("SIGINT");
    await new Promise((r) => setTimeout(r, 15));
    expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);

    // Second SIGINT while draining is absorbed idempotently without duplicate stop logs
    process.emit("SIGINT");
    await new Promise((r) => setTimeout(r, 15));
    expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);
    expect(logs.filter((l) => l.includes("Stopped watching"))).toHaveLength(1);

    // Once active run finishes, loop resolves and removes its SIGINT handler
    resolveActiveRun();
    await loopPromise;
    expect(process.listenerCount("SIGINT")).toBe(baselineListeners);
  });
});
