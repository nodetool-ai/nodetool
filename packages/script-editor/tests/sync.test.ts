import type { DraftWatcher } from "@nodetool-ai/editor-kit/documentSync";
import { describe, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createScriptInstance, connectScript } from "../src/index.js";

describe("Script synchronization", () => {
  it("falls back to the loaded draft if the live snapshot fails", async () => {
    const host = createMemoryHost();
    const { id } = await host.scripts.create({ name: "Loaded", projectId: host.projectId });
    let reject!: (error: Error) => void;
    vi.spyOn(host.documents, "getSnapshot").mockImplementationOnce(() =>
      new Promise((_resolve, fail) => { reject = fail; })
    );
    const stop = vi.fn();
    const watchDraft = vi.fn(() => stop);
    const instance = createScriptInstance();
    const mount = connectScript(instance, host, id, { watchDraft });
    try {
      await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
      instance.store.getState().setTitle(id, "Buffered while connecting");
      reject(new Error("No live snapshot"));
      expect(await mount.ready).toBe("ready");
      expect(host.errors).toHaveLength(1);
      expect(host.errors[0].error.message).toBe("No live snapshot");
      expect(watchDraft).toHaveBeenCalledTimes(1);
      expect(instance.store.getState().liveSessions[id]).toBeUndefined();
      await vi.waitFor(async () => {
        expect((await host.scripts.get(id)).name).toBe("Buffered while connecting");
      }, { timeout: 2000 });
      instance.store.getState().setTitle(id, "Saved as draft");
      expect((await instance.flush()).ok).toBe(true);
      expect((await host.scripts.get(id)).name).toBe("Saved as draft");
    } finally {
      await mount.dispose();
      host.dispose();
    }
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("creates and reopens detached drafts and flushes before switching to live edits", async () => {
    const host = createMemoryHost({ projectId: "production" });
    const id = "draft";
    const current = createScriptInstance();
    const update = vi.spyOn(host.scripts, "update");
    current.store.getState().ensureScript(id);
    current.store.getState().setTitle(id, "Initial");
    const writer = connectScript(current, host, id, { live: false });
    try {
      expect(await writer.ready).toBe("ready");
      expect((await host.scripts.get(id)).name).toBe("Initial");
      current.store.getState().setTitle(id, "Detached");
      expect((await current.flush()).ok).toBe(true);
      expect(update).toHaveBeenCalledWith(expect.objectContaining({
        editingInstance: current.editingInstance,
        mutationId: expect.any(String)
      }));
      await writer.dispose();
      const mounted = createScriptInstance();
      const reader = connectScript(mounted, host, id);
      try {
        expect(await reader.ready).toBe("ready");
        expect(mounted.store.getState().scripts[id].title).toBe("Detached");
        mounted.store.getState().setTitle(id, "Live");
        expect((await mounted.flush()).ok).toBe(true);
        expect((await host.scripts.get(id)).name).toBe("Live");
        expect(update).toHaveBeenCalledTimes(1);
      } finally {
        await reader.dispose();
      }
    } finally {
      await writer.dispose();
      host.dispose();
    }
  });

  it("does not create documents or save from a read-only mount", async () => {
    const host = createMemoryHost();
    const create = vi.spyOn(host.scripts, "create");
    const instance = createScriptInstance();
    const mount = connectScript(instance, { ...host, readOnly: true }, "missing");
    try {
      expect(await mount.ready).toBe("error");
      expect(create).not.toHaveBeenCalled();
    } finally {
      await mount.dispose();
      host.dispose();
    }
  });
});

it("reloads a remote change arriving after a clean save commits and before it responds", async () => {
  const host = createMemoryHost();
  const { id } = await host.scripts.create({ projectId: host.projectId, name: "Original" });
  const instance = createScriptInstance();
  let watcher!: DraftWatcher;
  const mount = connectScript(instance, host, id, {
    live: false,
    watchDraft: (_id, handler) => {
      watcher = handler;
      return () => {};
    }
  });
  try {
    expect(await mount.ready).toBe("ready");
    const save = host.scripts.update;
    let lastRevision = "";
    const update = vi.spyOn(host.scripts, "update").mockImplementationOnce(async (input) => {
      const acknowledged = await save(input);
      const remote = await save({ id, name: "Remote", baseUpdatedAt: acknowledged.updatedAt });
      lastRevision = remote.updatedAt;
      watcher.merge({ updatedAt: lastRevision });
      return acknowledged;
    });
    instance.store.getState().setTitle(id, "Mine");
    const receipt = await instance.flush();
    expect(instance.store.getState().scripts[id].title).toBe("Remote");
    expect(receipt).toEqual({ ok: true, updatedAt: lastRevision });
    expect(watcher.isDirty()).toBe(false);
    expect(instance.conflicts.getState().byKey[`script:${id}`]?.conflicts ?? []).toHaveLength(0);
    await instance.flush();
    expect(update).toHaveBeenCalledTimes(1);
  } finally {
    await mount.dispose();
    host.dispose();
  }
});
