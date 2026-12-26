/**
 * Regression tests for the automation-nodes trigger fixes.
 */
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamingInputs, StreamingOutputs } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  FileWatchTriggerNode,
  IntervalTriggerNode,
  ManualTriggerNode,
  ScheduleTriggerNode,
  WaitNode
} from "@nodetool-ai/automation-nodes";

function collectOutputs(): {
  outputs: StreamingOutputs;
  emitted: Array<[string, unknown]>;
} {
  const emitted: Array<[string, unknown]> = [];
  const outputs: StreamingOutputs = {
    async emit(slot, value) {
      emitted.push([slot, value]);
    },
    async emitGroup(values) {
      for (const [slot, value] of Object.entries(values)) {
        emitted.push([slot, value]);
      }
    },
    async forward() {},
    async drop() {},
    complete() {}
  };
  return { outputs, emitted };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("WaitNode — timeout 0 passes through without waiting", () => {
  it("returns the input immediately when timeout is 0", async () => {
    const node = new WaitNode();
    node.assign({ timeout_seconds: 0, input: "hello" });
    const start = Date.now();
    const result = await node.process();
    expect(Date.now() - start).toBeLessThan(500);
    expect(result.data).toBe("hello");
    expect(result.waited_seconds as number).toBeLessThan(0.5);
  });

  it("aborts immediately and clears its timer when context.signal aborts", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const context = { signal: controller.signal } as unknown as ProcessingContext;

    const node = new WaitNode();
    node.assign({ timeout_seconds: 60, input: "hello" });

    const pending = node.process(context);
    expect(vi.getTimerCount()).toBe(1);

    controller.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects immediately when context.signal is already aborted even with timeout 0", async () => {
    const controller = new AbortController();
    controller.abort(new Error("already cancelled"));
    const context = { signal: controller.signal } as unknown as ProcessingContext;

    const node = new WaitNode();
    node.assign({ timeout_seconds: 0, input: "hello" });
    await expect(node.process(context)).rejects.toThrow("already cancelled");
  });
});

describe("ManualTriggerNode — AbortSignal cancellation", () => {
  it("does not emit a synthetic event when aborted while waiting or after inbox closes", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const node = new ManualTriggerNode({
      name: "cancel_me",
      timeout_seconds: 60
    });
    const { outputs, emitted } = collectOutputs();

    const stalledInputs = {
      any: async function* () {
        await new Promise(() => {});
        yield ["data", null] as [string, unknown];
      },
      stream: async function* () {},
      first: async () => undefined,
      signal: controller.signal
    } as unknown as StreamingInputs;

    const runPromise = node.run(stalledInputs, outputs);
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();
    await runPromise;

    expect(vi.getTimerCount()).toBe(0);
    expect(emitted).toHaveLength(0);
  });

  it("suppresses the fallback event when inbox closes due to cancellation", async () => {
    const controller = new AbortController();
    const node = new ManualTriggerNode({ name: "cancel_on_close" });
    const { outputs, emitted } = collectOutputs();

    let releaseInbox!: () => void;
    const inputs = {
      any: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            await new Promise<void>((resolve) => {
              releaseInbox = resolve;
            });
            return { value: undefined, done: true as const };
          }
        })
      }),
      stream: async function* () {},
      first: async () => undefined,
      signal: controller.signal
    } as unknown as StreamingInputs;

    const runPromise = node.run(inputs, outputs, {
      signal: controller.signal
    } as unknown as ProcessingContext);
    await Promise.resolve();

    controller.abort();
    releaseInbox();
    await runPromise;

    expect(emitted).toHaveLength(0);
  });
});

describe("IntervalTrigger — emit_on_start=false respects the interval under drift compensation", () => {
  it("waits a full interval before the first tick rather than firing immediately", async () => {
    const node = new IntervalTriggerNode();
    node.assign({
      interval_seconds: 0.2,
      initial_delay_seconds: 0,
      emit_on_start: false,
      include_drift_compensation: true,
      max_events: 1
    });
    const start = Date.now();
    const events: Array<Record<string, unknown>> = [];
    for await (const event of node.genProcess()) {
      events.push(event);
    }
    const elapsed = Date.now() - start;
    expect(events).toHaveLength(1);
    expect(events[0].tick).toBe(1);
    // Pre-fix the first tick fired in ~1ms; it must now wait ~one interval.
    expect(elapsed).toBeGreaterThanOrEqual(150);
  });

  it("stops immediately and clears pending timers on AbortSignal", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const context = { signal: controller.signal } as unknown as ProcessingContext;

    const node = new IntervalTriggerNode({
      interval_seconds: 60,
      initial_delay_seconds: 10,
      emit_on_start: true,
      max_events: 0
    });

    const gen = node.genProcess(context);
    const nextPromise = gen.next();
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();
    const res = await nextPromise;
    expect(res.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("ScheduleTriggerNode — AbortSignal cancellation", () => {
  it("stops waiting immediately and clears pending timers on AbortSignal", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const controller = new AbortController();
    const context = { signal: controller.signal } as unknown as ProcessingContext;

    const node = new ScheduleTriggerNode({
      cron_expr: "0 8 * * *",
      cron_tz: "UTC",
      max_events: 0
    });

    const gen = node.genProcess(context);
    const nextPromise = gen.next();
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();
    const res = await nextPromise;
    expect(res.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("FileWatchTriggerNode — single-file watch and AbortSignal", () => {
  it("emits the exact file path without duplicating basename when watching a single file", async () => {
    const tmpDir = await mkdtemp(path.join(tmpdir(), "nt-fw-single-"));
    const filePath = path.join(tmpDir, "config.json");
    await writeFile(filePath, '{"v":1}');

    try {
      const node = new FileWatchTriggerNode();
      node.assign({
        path: filePath,
        recursive: false,
        patterns: ["*.json"],
        ignore_patterns: [],
        events: ["modified", "created", "deleted"],
        debounce_seconds: 0,
        max_events: 1
      });

      const gen = node.genProcess();
      const nextEvent = gen.next();
      await new Promise((r) => setTimeout(r, 150));

      await writeFile(filePath, '{"v":2}');
      const result = await nextEvent;

      expect(result.done).toBe(false);
      expect(result.value?.path).toBe(filePath);
      expect(result.value?.is_directory).toBe(false);
      expect(["modified", "created"]).toContain(result.value?.event);

      await gen.return(undefined);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits the exact file path when a watched single file is deleted", async () => {
    const tmpDir = await mkdtemp(path.join(tmpdir(), "nt-fw-single-del-"));
    const filePath = path.join(tmpDir, "target.txt");
    await writeFile(filePath, "hello");

    try {
      const node = new FileWatchTriggerNode();
      node.assign({
        path: filePath,
        recursive: false,
        patterns: ["*.txt"],
        ignore_patterns: [],
        events: ["deleted"],
        debounce_seconds: 0,
        max_events: 1
      });

      const gen = node.genProcess();
      const nextEvent = gen.next();
      await new Promise((r) => setTimeout(r, 150));

      await unlink(filePath);
      const result = await nextEvent;

      expect(result.done).toBe(false);
      expect(result.value?.event).toBe("deleted");
      expect(result.value?.path).toBe(filePath);
      expect(result.value?.is_directory).toBe(false);

      await gen.return(undefined);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("stops watching immediately when context.signal aborts", async () => {
    const tmpDir = await mkdtemp(path.join(tmpdir(), "nt-fw-abort-"));
    try {
      const controller = new AbortController();
      const context = { signal: controller.signal } as unknown as ProcessingContext;

      const node = new FileWatchTriggerNode();
      node.assign({
        path: tmpDir,
        max_events: 0
      });

      const gen = node.genProcess(context);
      const nextPromise = gen.next();
      await new Promise((r) => setTimeout(r, 50));

      controller.abort();
      const result = await nextPromise;
      expect(result.done).toBe(true);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
