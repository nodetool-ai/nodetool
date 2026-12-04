/**
 * The file-watch listener runs inside `fs.watch`, so anything it throws or
 * leaves rejected is an uncaught error that ends the server process.
 */
import * as os from "node:os";
import * as path from "node:path";
import { EventEmitter } from "node:events";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// A file that vanishes between "does it exist" and "stat it": the existence
// probe still reports it, the stat finds nothing.
vi.mock("node:fs", async (orig) => {
  const actual = await orig<typeof import("node:fs")>();
  return {
    ...actual,
    existsSync: (p: import("node:fs").PathLike) =>
      String(p).includes("vanished") ? true : actual.existsSync(p)
  };
});

import * as fs from "node:fs";
import { initTestDb, ModelObserver, TriggerRegistration } from "@nodetool-ai/models";
import { TriggerWakeupService } from "@nodetool-ai/kernel";
import {
  createFileWatchState,
  runFileWatchSweepOnce,
  stopFileWatch
} from "../src/triggers/file-watch.js";

class FakeWatcher extends EventEmitter {
  close = vi.fn();
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
}

type Listener = (
  eventType: "rename" | "change",
  filename: string | Buffer | null
) => void;

describe("file-watch listener races", () => {
  let tmpDir: string;
  let state: ReturnType<typeof createFileWatchState>;

  beforeEach(() => {
    initTestDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nodetool-fw-race-"));
    state = createFileWatchState();
  });

  afterEach(async () => {
    await stopFileWatch(state);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    ModelObserver.clear();
    vi.restoreAllMocks();
  });

  async function watchWithListener(
    wakeupService: TriggerWakeupService
  ): Promise<Listener> {
    await TriggerRegistration.create<TriggerRegistration>({
      user_id: "user-1",
      workflow_id: "wf-1",
      node_id: "n1",
      kind: "file_watch",
      config_json: { path: tmpDir, patterns: ["*"], debounce_seconds: 0 },
      enabled: 1
    });
    let listener: Listener | null = null;
    await runFileWatchSweepOnce(state, {
      wakeupService,
      watch: (_watchPath, _options, next) => {
        listener = next as Listener;
        return new FakeWatcher() as unknown as fs.FSWatcher;
      }
    });
    if (!listener) throw new Error("Watcher listener was not installed");
    return listener;
  }

  it("skips self-referential symlinks without escaping the watch callback", async () => {
    const service = new TriggerWakeupService();
    const deliver = vi.spyOn(service, "deliverTriggerInput").mockResolvedValue(undefined as never);
    const listener = await watchWithListener(service);
    fs.symlinkSync("loop", path.join(tmpDir, "loop"));
    expect(() => listener("rename", "loop")).not.toThrow();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("treats a file removed before the stat as deleted instead of throwing", async () => {
    const wakeupService = new TriggerWakeupService();
    const deliverSpy = vi
      .spyOn(wakeupService, "deliverTriggerInput")
      .mockResolvedValue(undefined as never);
    const listener = await watchWithListener(wakeupService);

    expect(() => listener("rename", "vanished.txt")).not.toThrow();
    await vi.waitFor(() => expect(deliverSpy).toHaveBeenCalledTimes(1));
    expect(deliverSpy.mock.calls[0][0].payload).toMatchObject({
      event: "deleted"
    });
  });

  it("does not leave a failed registration save unhandled", async () => {
    const wakeupService = new TriggerWakeupService();
    vi.spyOn(wakeupService, "deliverTriggerInput").mockResolvedValue(
      undefined as never
    );
    const saveSpy = vi
      .spyOn(TriggerRegistration, "updateColumns")
      .mockRejectedValue(new Error("database is locked"));
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const listener = await watchWithListener(wakeupService);
      fs.writeFileSync(path.join(tmpDir, "a.txt"), "x");
      listener("rename", "a.txt");
      await vi.waitFor(() => expect(saveSpy).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("does not undo a Stop or a failure count written after the watcher attached", async () => {
    const wakeupService = new TriggerWakeupService();
    vi.spyOn(wakeupService, "deliverTriggerInput").mockResolvedValue(
      undefined as never
    );
    const listener = await watchWithListener(wakeupService);
    const [registration] = await TriggerRegistration.findByWorkflow("wf-1");
    // The user presses Stop and the dispatcher has counted failures since.
    await TriggerRegistration.updateColumns(registration.id, {
      enabled: 0,
      consecutive_failures: 4
    });

    fs.writeFileSync(path.join(tmpDir, "b.txt"), "x");
    listener("rename", "b.txt");

    await vi.waitFor(async () => {
      const row = await TriggerRegistration.get<TriggerRegistration>(
        registration.id
      );
      expect(row?.last_fired_at).not.toBeNull();
    });
    const row = await TriggerRegistration.get<TriggerRegistration>(
      registration.id
    );
    expect(row?.enabled).toBe(0);
    expect(row?.consecutive_failures).toBe(4);
  });

  it("closes all watchers first and skips catch-up directory scans and DB writes once persistCursors becomes false (A1R7-5)", async () => {
    const dir1 = path.join(tmpDir, "watch-1");
    const dir2 = path.join(tmpDir, "watch-2");
    fs.mkdirSync(dir1, { recursive: true });
    fs.mkdirSync(dir2, { recursive: true });
    fs.writeFileSync(path.join(dir1, "a.txt"), "1");
    fs.writeFileSync(path.join(dir2, "b.txt"), "2");

    const reg1 = await TriggerRegistration.create<TriggerRegistration>({
      user_id: "user-1",
      workflow_id: "wf-1",
      node_id: "n1",
      kind: "file_watch",
      config_json: { path: dir1, patterns: ["*"], debounce_seconds: 0, catch_up: true },
      enabled: 1
    });
    const reg2 = await TriggerRegistration.create<TriggerRegistration>({
      user_id: "user-1",
      workflow_id: "wf-2",
      node_id: "n2",
      kind: "file_watch",
      config_json: { path: dir2, patterns: ["*"], debounce_seconds: 0, catch_up: true },
      enabled: 1
    });

    const watchers: FakeWatcher[] = [];
    const wakeupService = new TriggerWakeupService();
    await runFileWatchSweepOnce(state, {
      wakeupService,
      watch: () => {
        const w = new FakeWatcher();
        watchers.push(w);
        return w as unknown as fs.FSWatcher;
      }
    });
    expect(watchers).toHaveLength(2);

    // Case 1: Live persistCursors flips false mid-teardown while reg1 cursor write runs.
    // Both watchers MUST already be closed before reg1's DB write begins, and reg2 MUST
    // NOT scan or call TriggerRegistration.updateColumns().
    let allowPersist = true;
    let bothClosedBeforeFirstWrite = false;
    const origUpdate = TriggerRegistration.updateColumns.bind(TriggerRegistration);
    const updateSpy = vi
      .spyOn(TriggerRegistration, "updateColumns")
      .mockImplementation(async (id, fields) => {
        bothClosedBeforeFirstWrite =
          watchers[0]!.close.mock.calls.length === 1 &&
          watchers[1]!.close.mock.calls.length === 1;
        // Simulate writer.lock loss revoking cursor persistence before reg2!
        allowPersist = false;
        return origUpdate(id, fields);
      });

    await stopFileWatch(state, { persistCursors: () => allowPersist });
    expect(bothClosedBeforeFirstWrite).toBe(true);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0]?.[0]).toBe(reg1.id);
    const row2 = await TriggerRegistration.get<TriggerRegistration>(reg2.id);
    expect(row2?.cursor).toBeNull();
    updateSpy.mockRestore();

    // Case 2: persistCursors starts false -> watchers close, zero DB cursor writes occur.
    watchers.length = 0;
    await runFileWatchSweepOnce(state, {
      wakeupService,
      watch: () => {
        const w = new FakeWatcher();
        watchers.push(w);
        return w as unknown as fs.FSWatcher;
      }
    });
    expect(watchers).toHaveLength(2);
    const updateSpy2 = vi.spyOn(TriggerRegistration, "updateColumns");
    await stopFileWatch(state, { persistCursors: () => false });
    expect(watchers[0]!.close).toHaveBeenCalledTimes(1);
    expect(watchers[1]!.close).toHaveBeenCalledTimes(1);
    expect(updateSpy2).not.toHaveBeenCalled();
  });
});
