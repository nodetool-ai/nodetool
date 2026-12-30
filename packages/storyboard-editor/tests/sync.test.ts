import type { DraftWatcher } from "@nodetool-ai/editor-kit/documentSync";
import { describe, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createStoryboardInstance, connectStoryboard } from "../src/index.js";

describe("Storyboard synchronization", () => {
  it("falls back to the loaded draft if the live snapshot fails", async () => {
    const host = createMemoryHost();
    const { id } = await host.storyboards.create({ name: "Loaded", projectId: host.projectId });
    let reject!: (error: Error) => void;
    vi.spyOn(host.documents, "getSnapshot").mockImplementationOnce(() =>
      new Promise((_resolve, fail) => { reject = fail; })
    );
    const stop = vi.fn();
    const watchDraft = vi.fn(() => stop);
    const instance = createStoryboardInstance();
    const mount = connectStoryboard(instance, host, id, { watchDraft });
    try {
      await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
      instance.store.getState().setBrief(id, "Buffered while connecting");
      reject(new Error("No live snapshot"));
      expect(await mount.ready).toBe("ready");
      expect(host.errors).toHaveLength(1);
      expect(host.errors[0].error.message).toBe("No live snapshot");
      expect(watchDraft).toHaveBeenCalledTimes(1);
      expect(instance.store.getState().liveSessions[id]).toBeUndefined();
      await vi.waitFor(async () => {
        expect((await host.storyboards.get(id)).document.brief).toBe("Buffered while connecting");
      }, { timeout: 2000 });
      instance.store.getState().setBrief(id, "Saved as draft");
      expect((await instance.flush()).ok).toBe(true);
      expect((await host.storyboards.get(id)).document.brief).toBe("Saved as draft");
    } finally {
      await mount.dispose();
      host.dispose();
    }
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("creates and reopens detached drafts and flushes before switching to live edits", async () => {
    const host = createMemoryHost({ projectId: "production" });
    const id = "draft";
    const current = createStoryboardInstance();
    const update = vi.spyOn(host.storyboards, "update");
    current.store.getState().ensureBoard(id);
    current.store.getState().setBrief(id, "Initial");
    const writer = connectStoryboard(current, host, id, { live: false });
    try {
      expect(await writer.ready).toBe("ready");
      expect((await host.storyboards.get(id)).document.brief).toBe("Initial");
      current.store.getState().setBrief(id, "Detached");
      expect((await current.flush()).ok).toBe(true);
      expect(update).toHaveBeenCalledWith(expect.objectContaining({
        editingInstance: current.editingInstance,
        mutationId: expect.any(String)
      }));
      await writer.dispose();
      const mounted = createStoryboardInstance();
      const reader = connectStoryboard(mounted, host, id);
      try {
        expect(await reader.ready).toBe("ready");
        expect(mounted.store.getState().boards[id].brief).toBe("Detached");
        mounted.store.getState().setBrief(id, "Live");
        expect((await mounted.flush()).ok).toBe(true);
        expect((await host.storyboards.get(id)).document.brief).toBe("Live");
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
    const create = vi.spyOn(host.storyboards, "create");
    const instance = createStoryboardInstance();
    const mount = connectStoryboard(instance, { ...host, readOnly: true }, "missing");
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
  const { id } = await host.storyboards.create({ projectId: host.projectId, name: "Original" });
  const instance = createStoryboardInstance();
  let watcher!: DraftWatcher;
  const mount = connectStoryboard(instance, host, id, {
    live: false,
    watchDraft: (_id, handler) => {
      watcher = handler;
      return () => {};
    }
  });
  try {
    expect(await mount.ready).toBe("ready");
    const save = host.storyboards.update;
    let lastRevision = "";
    const update = vi.spyOn(host.storyboards, "update").mockImplementationOnce(async (input) => {
      const acknowledged = await save(input);
      const remote = await save({ id, document: { ...acknowledged.document, brief: "Remote" }, baseUpdatedAt: acknowledged.updatedAt });
      lastRevision = remote.updatedAt;
      watcher.merge({ updatedAt: lastRevision });
      return acknowledged;
    });
    instance.store.getState().setBrief(id, "Mine");
    const receipt = await instance.flush();
    expect(instance.store.getState().boards[id].brief).toBe("Remote");
    expect(receipt).toEqual({ ok: true, updatedAt: lastRevision });
    expect(watcher.isDirty()).toBe(false);
    expect(instance.conflicts.getState().byKey[`storyboard:${id}`]?.conflicts ?? []).toHaveLength(0);
    await instance.flush();
    expect(update).toHaveBeenCalledTimes(1);
  } finally {
    await mount.dispose();
    host.dispose();
  }
});
