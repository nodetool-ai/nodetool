/**
 * Deterministic tests for FileWatchTriggerNode FSWatcher error events,
 * statSync TOCTOU/error safety, single-file watch paths, and AbortSignal cleanup.
 */
import { EventEmitter } from "node:events";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";

type WatchListener = (
  eventType: "rename" | "change",
  filename: string | null
) => void;

class FakeWatcher extends EventEmitter {
  close = vi.fn();
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
}

const mockState = {
  lastWatcher: null as FakeWatcher | null,
  lastListener: null as WatchListener | null,
  lastWatchOptions: null as Record<string, unknown> | null,
  statHandler: (_p: string): { isDirectory: () => boolean } | undefined => ({
    isDirectory: () => true
  })
};

vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return {
    ...actual,
    statSync: (p: string, opts?: { throwIfNoEntry?: boolean }) => {
      const result = mockState.statHandler(String(p));
      if (result === undefined) {
        if (opts?.throwIfNoEntry === false) return undefined;
        const err = new Error(`ENOENT: ${String(p)}`) as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
      return result;
    },
    watch: (
      _target: string,
      options: Record<string, unknown>,
      listener: WatchListener
    ) => {
      const watcher = new FakeWatcher();
      mockState.lastWatcher = watcher;
      mockState.lastListener = listener;
      mockState.lastWatchOptions = options;
      return watcher;
    }
  };
});

import { FileWatchTriggerNode } from "../src/nodes/triggers.js";

afterEach(() => {
  mockState.lastWatcher = null;
  mockState.lastListener = null;
  mockState.lastWatchOptions = null;
  mockState.statHandler = () => ({ isDirectory: () => true });
});

describe("FileWatchTriggerNode watcher error and TOCTOU safety", () => {
  it("handles FSWatcher 'error' events without crashing and closes the watcher", async () => {
    const watchDir = path.resolve("/tmp/fake-watch-dir");
    mockState.statHandler = () => ({ isDirectory: () => true });

    const node = new FileWatchTriggerNode();
    node.assign({ path: watchDir, max_events: 0 });

    const gen = node.genProcess();
    const pending = gen.next();

    const watcher = mockState.lastWatcher;
    expect(watcher).not.toBeNull();
    expect(watcher!.listenerCount("error")).toBeGreaterThan(0);

    watcher!.emit("error", new Error("ENOSPC: watcher limit reached"));

    await expect(pending).rejects.toThrow("ENOSPC: watcher limit reached");
    expect(watcher!.close).toHaveBeenCalledTimes(1);
  });

  it("survives statSync throwing (TOCTOU/EACCES/ELOOP) inside the watch callback", async () => {
    const watchDir = path.resolve("/tmp/fake-toctou-dir");
    const brokenFile = path.join(watchDir, "broken.txt");
    const goodFile = path.join(watchDir, "good.txt");

    mockState.statHandler = (p) => {
      if (p === watchDir) return { isDirectory: () => true };
      if (p === brokenFile) throw new Error("ELOOP: too many symbolic links");
      if (p === goodFile) return { isDirectory: () => false };
      return undefined;
    };

    const node = new FileWatchTriggerNode();
    node.assign({
      path: watchDir,
      debounce_seconds: 0,
      max_events: 1
    });

    const gen = node.genProcess();
    const pending = gen.next();

    const listener = mockState.lastListener;
    expect(listener).not.toBeNull();

    // Must not throw out of the fs.watch callback.
    expect(() => listener!("rename", "broken.txt")).not.toThrow();
    // Subsequent valid event still comes through.
    listener!("rename", "good.txt");

    const res = await pending;
    expect(res.done).toBe(false);
    expect(res.value).toMatchObject({
      event: "created",
      path: goodFile,
      is_directory: false
    });
    expect((await gen.next()).done).toBe(true);
    expect(mockState.lastWatcher!.close).toHaveBeenCalledTimes(1);
  });

  it("closes the watcher immediately on AbortSignal even when paused at yield", async () => {
    const watchDir = path.resolve("/tmp/fake-abort-dir");
    const fileA = path.join(watchDir, "a.txt");
    mockState.statHandler = (p) =>
      p === watchDir ? { isDirectory: () => true } : { isDirectory: () => false };

    const controller = new AbortController();
    const context = { signal: controller.signal } as unknown as ProcessingContext;

    const node = new FileWatchTriggerNode();
    node.assign({ path: watchDir, debounce_seconds: 0, max_events: 0 });

    const gen = node.genProcess(context);
    const first = gen.next();
    mockState.lastListener!("rename", "a.txt");

    const res1 = await first;
    expect(res1.done).toBe(false);
    expect(res1.value?.path).toBe(fileA);

    // Abort while generator is suspended at yield — watcher must close immediately.
    controller.abort();
    expect(mockState.lastWatcher!.close).toHaveBeenCalledTimes(1);

    const res2 = await gen.next();
    expect(res2.done).toBe(true);
    expect(mockState.lastWatcher!.close).toHaveBeenCalledTimes(1);
  });

  it("keeps exact file path and disables recursive when watching a single file", async () => {
    const singleFile = path.resolve("/tmp/fake-single/notes.txt");
    mockState.statHandler = (p) =>
      p === singleFile ? { isDirectory: () => false } : undefined;

    const node = new FileWatchTriggerNode();
    node.assign({
      path: singleFile,
      recursive: true,
      debounce_seconds: 0,
      max_events: 1
    });

    const gen = node.genProcess();
    const pending = gen.next();

    expect(mockState.lastWatchOptions?.recursive).toBe(false);
    mockState.lastListener!("change", "notes.txt");

    const res = await pending;
    expect(res.done).toBe(false);
    expect(res.value).toMatchObject({
      event: "modified",
      path: singleFile,
      is_directory: false
    });
    expect((await gen.next()).done).toBe(true);
    expect(mockState.lastWatcher!.close).toHaveBeenCalledTimes(1);
  });
});
