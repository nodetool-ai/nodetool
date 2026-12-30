import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createDocumentSyncController, createDraftMutationId } from "../src/documentSync.js";

describe("createDocumentSyncController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("releases the active write if the host throws before returning a promise", async () => {
    let attempts = 0;
    const controller = createDocumentSyncController({
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => attempts < 2,
      save: () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("offline");
        }
        return Promise.resolve({ updatedAt: "rev-2" });
      },
      recoverCasConflict: async () => {},
      maxRetries: 0
    });

    await expect(controller.flush()).resolves.toEqual({ ok: false, error: "offline" });
    expect(controller.isSaving()).toBe(false);
    await expect(controller.flush()).resolves.toEqual({ ok: true, updatedAt: "rev-2" });
    expect(attempts).toBe(2);
  });

  it("joins a flush triggered synchronously by the saving status", async () => {
    let joined: Promise<unknown> | undefined;
    let first = true;
    let saved = false;
    const save = vi.fn(async () => {
      saved = true;
      return { updatedAt: "rev-2" };
    });
    const controller = createDocumentSyncController({
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => !saved,
      save,
      recoverCasConflict: async () => {},
      onStatus: (status) => {
        if (status === "saving" && first) {
          first = false;
          joined = controller.flush();
        }
      }
    });
    await expect(controller.flush()).resolves.toEqual({ ok: true, updatedAt: "rev-2" });
    await expect(joined).resolves.toEqual({ ok: true, updatedAt: "rev-2" });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("debounces edits and never overlaps saves", async () => {
    let draft = "first";
    let savedDraft = "base";
    let revision = "rev-1";
    let resolveSave!: (value: { updatedAt: string }) => void;
    const save = vi.fn(
      (snapshot: string) =>
        new Promise<{ updatedAt: string }>((resolve) => {
          resolveSave = (value) => {
            savedDraft = snapshot;
            resolve(value);
          };
        })
    );
    const controller = createDocumentSyncController({
      debounceMs: 10,
      getDraft: () => draft,
      getRevision: () => revision,
      isDirty: () => draft !== savedDraft,
      save,
      recoverCasConflict: async () => {},
      onStatus: vi.fn()
    });

    controller.markDirty();
    vi.advanceTimersByTime(9);
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await Promise.resolve();
    expect(save).toHaveBeenCalledTimes(1);
    expect(controller.isSaving()).toBe(true);

    draft = "second";
    controller.markDirty();
    const flush = controller.flush();
    expect(save).toHaveBeenCalledTimes(1);
    resolveSave({ updatedAt: "rev-2" });
    revision = "rev-2";
    for (let attempt = 0; attempt < 5 && save.mock.calls.length < 2; attempt += 1) {
      await Promise.resolve();
      vi.advanceTimersByTime(0);
    }
    expect(save).toHaveBeenCalledTimes(2);
    resolveSave({ updatedAt: "rev-3" });
    await flush;
    expect(controller.isSaving()).toBe(false);
  });

  it("recovers a CAS conflict before retrying the draft", async () => {
    let attempts = 0;
    let draft = "draft";
    let revision = "rev-1";
    const recover = vi.fn(async () => {
      revision = "rev-2";
    });
    const controller = createDocumentSyncController({
      debounceMs: 1,
      getDraft: () => draft,
      getRevision: () => revision,
      isDirty: () => draft !== "saved",
      save: vi.fn(async (_draft: string, base: string) => {
        attempts += 1;
        if (base === "rev-1") throw new Error("modified since last read");
        draft = "saved";
        return { updatedAt: "rev-3" };
      }),
      recoverCasConflict: recover,
      isCasConflict: (error) => error instanceof Error && /modified/.test(error.message)
    });

    controller.markDirty();
    const flush = controller.flush();
    await flush;
    expect(recover).toHaveBeenCalledTimes(1);
    expect(attempts).toBe(2);
  });

  it("promotes a running autosave to a flush during conflict recovery", async () => {
    let revision = "rev-1";
    let saved = false;
    let resume!: () => void;
    const save = vi.fn(async (_draft: string, base: string) => {
      if (base === "rev-1") {
        throw new Error("modified");
      }
      saved = true;
      return { updatedAt: "rev-3" };
    });
    const controller = createDocumentSyncController({
      debounceMs: 1,
      getDraft: () => "draft",
      getRevision: () => revision,
      isDirty: () => !saved,
      save,
      recoverCasConflict: async () => {
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
        revision = "rev-2";
      },
      isCasConflict: () => true
    });
    controller.markDirty();
    await vi.advanceTimersByTimeAsync(1);
    const flushes = [controller.flush(), controller.flush()];
    resume();
    await expect(Promise.all(flushes)).resolves.toEqual([
      { ok: true, updatedAt: "rev-3" },
      { ok: true, updatedAt: "rev-3" }
    ]);
    expect(save).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([true, false])("bounds recovery retries when retryable is %s", async (retryable) => {
    const recover = vi.fn(async () => {
      throw new Error("Reload failed");
    });
    const controller = createDocumentSyncController({
      maxRetries: 2,
      retryDelayMs: 100,
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => true,
      save: async () => {
        throw new Error("modified");
      },
      recoverCasConflict: recover,
      isCasConflict: () => true,
      isRetryableError: (error) => retryable && error instanceof Error && error.message === "Reload failed"
    });
    await expect(controller.flush()).resolves.toEqual({ ok: false, error: "Reload failed" });
    await vi.advanceTimersByTimeAsync(99);
    expect(recover).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(recover).toHaveBeenCalledTimes(retryable ? 3 : 1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops a flush when a CAS recovery does not advance the revision", async () => {
    const save = vi.fn(async () => {
      throw new Error("modified since last read");
    });
    const onStatus = vi.fn();
    const controller = createDocumentSyncController({
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => true,
      save,
      recoverCasConflict: async () => {},
      isCasConflict: (error) => error instanceof Error && /modified/.test(error.message),
      onStatus
    });

    await expect(controller.flush()).resolves.toEqual({
      ok: false,
      error: "modified since last read"
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenLastCalledWith("error");
  });

  it("stops a flush when another writer keeps winning the CAS race", async () => {
    let revision = 1;
    const save = vi.fn(async () => {
      throw new Error("modified since last read");
    });
    const controller = createDocumentSyncController({
      getDraft: () => "draft",
      getRevision: () => `rev-${revision}`,
      isDirty: () => true,
      save,
      recoverCasConflict: async () => {
        revision += 1;
      },
      isCasConflict: (error) => error instanceof Error && /modified/.test(error.message)
    });

    const result = await controller.flush();
    expect(result.ok).toBe(false);
    expect(save).toHaveBeenCalledTimes(5);
  });

  it("cancels the debounce but flushes a pending draft on teardown", async () => {
    let saved = false;
    const controller = createDocumentSyncController({
      debounceMs: 10,
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => !saved,
      save: vi.fn(async () => {
        saved = true;
        return { updatedAt: "rev-2" };
      }),
      recoverCasConflict: async () => {}
    });

    controller.markDirty();
    controller.dispose();
    vi.advanceTimersByTime(10);
    await Promise.resolve();
    expect(saved).toBe(true);
  });

  it("flushes edits made while the active save is in flight", async () => {
    let draft = "first";
    let saved = "base";
    let finish!: () => void;
    const controller = createDocumentSyncController({
      debounceMs: 10,
      getDraft: () => draft,
      getRevision: () => "rev",
      isDirty: () => draft !== saved,
      save: async (snapshot: string) => {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        saved = snapshot;
        return { updatedAt: "rev" };
      },
      recoverCasConflict: async () => {}
    });

    controller.markDirty();
    vi.advanceTimersByTime(10);
    await Promise.resolve();
    draft = "second";
    controller.markDirty();
    const flushed = controller.flush();
    finish();

    for (let attempt = 0; attempt < 5 && saved !== "second"; attempt += 1) {
      await Promise.resolve();
      vi.advanceTimersByTime(0);
    }
    finish();
    await flushed;
    expect(saved).toBe("second");
  });

  it("returns an active save failure from flush", async () => {
    let fail!: (error: Error) => void;
    const controller = createDocumentSyncController({
      debounceMs: 10,
      getDraft: () => "draft",
      getRevision: () => "rev",
      isDirty: () => true,
      save: async () => {
        await new Promise<void>((_resolve, reject) => {
          fail = reject;
        });
        return { updatedAt: "rev" };
      },
      recoverCasConflict: async () => {},
      isRetryableError: () => false
    });

    controller.markDirty();
    vi.advanceTimersByTime(10);
    await Promise.resolve();
    const flushed = controller.flush();
    fail(new Error("server unavailable"));

    await expect(flushed).resolves.toEqual({
      ok: false,
      error: "server unavailable"
    });
  });

  it("keeps the bounded retry after flush reports a transient failure", async () => {
    let fail!: (error: Error) => void;
    let saved = false;
    let attempts = 0;
    const controller = createDocumentSyncController({
      debounceMs: 10,
      getDraft: () => "draft",
      getRevision: () => "rev",
      isDirty: () => !saved,
      save: async () => {
        attempts += 1;
        if (attempts === 1) {
          await new Promise<void>((_resolve, reject) => {
            fail = reject;
          });
        }
        saved = true;
        return { updatedAt: "rev-2" };
      },
      recoverCasConflict: async () => {},
      isRetryableError: () => true
    });

    controller.markDirty();
    vi.advanceTimersByTime(10);
    await Promise.resolve();
    const flushed = controller.flush();
    fail(new Error("temporarily unavailable"));

    await expect(flushed).resolves.toEqual({
      ok: false,
      error: "temporarily unavailable"
    });
    expect(attempts).toBe(1);

    vi.advanceTimersByTime(5_000);
    await Promise.resolve();
    expect(attempts).toBe(2);
  });

  it("waits for the final retry when closing during a failed write", async () => {
    let reject!: (error: Error) => void;
    let finish!: () => void;
    let dirty = true;
    const save = vi.fn()
      .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }))
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => { finish = resolve; });
        dirty = false;
        return { updatedAt: "rev-2" };
      });
    const controller = createDocumentSyncController({
      debounceMs: 10,
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => dirty,
      save,
      recoverCasConflict: async () => {},
      isRetryableError: () => true
    });
    controller.markDirty();
    await vi.advanceTimersByTimeAsync(10);
    controller.dispose();
    const done = vi.fn();
    const closing = controller.flush().then(done);
    reject(new Error("Transient error"));
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(done).not.toHaveBeenCalled();
    finish();
    await closing;
    expect(done).toHaveBeenCalledWith({ ok: true, updatedAt: "rev-2" });
    expect(controller.isSaving()).toBe(false);
  });

  it("drains a running write without retrying when the draft no longer owns saves", async () => {
    const active = Promise.withResolvers<{ updatedAt: string }>();
    const save = vi.fn(() => active.promise);
    const recoverCasConflict = vi.fn(async () => {});
    const controller = createDocumentSyncController({
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => true,
      isCasConflict: () => true,
      save,
      recoverCasConflict
    });
    const writing = controller.flush();
    controller.markDirty();
    controller.dispose({ flush: false });
    const done = vi.fn();
    const drained = controller.flush().then(done);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    active.reject(new Error("Conflict"));
    await Promise.all([writing, drained]);
    expect(done).toHaveBeenCalledWith({ ok: false, error: "Conflict" });
    expect(save).toHaveBeenCalledOnce();
    expect(recoverCasConflict).not.toHaveBeenCalled();
  });

  it("saves the newer edit when a joined flush closes during a permanently rejected write", async () => {
    let draft = "invalid";
    let saved = "";
    const first = Promise.withResolvers<{ updatedAt: string }>();
    const save = vi.fn(async (value: string) => {
      if (value === "invalid") return first.promise;
      saved = value;
      return { updatedAt: "rev-2" };
    });
    const controller = createDocumentSyncController({
      debounceMs: 10,
      getDraft: () => draft,
      getRevision: () => "rev-1",
      isDirty: () => saved !== draft,
      save,
      recoverCasConflict: async () => {},
      isRetryableError: () => false
    });
    controller.markDirty();
    await vi.advanceTimersByTimeAsync(10);
    draft = "corrected";
    controller.markDirty();
    const joined = controller.flush();
    controller.dispose();
    const closing = controller.flush();
    first.reject(new Error("Invalid draft"));
    const results = await Promise.all([joined, closing]);
    expect(save.mock.calls.map(([value]) => value)).toEqual(["invalid", "corrected"]);
    expect(results).toEqual([
      { ok: true, updatedAt: "rev-2" },
      { ok: true, updatedAt: "rev-2" }
    ]);
  });

  it("keeps the retry limit when handing off an unsaved draft", async () => {
    const save = vi.fn().mockRejectedValue(new Error("Offline"));
    const controller = createDocumentSyncController({
      debounceMs: 10,
      retryDelayMs: 1000,
      maxRetries: 1,
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => true,
      save,
      recoverCasConflict: async () => {}
    });
    controller.markDirty();
    await vi.advanceTimersByTimeAsync(10);
    controller.handover();
    await vi.advanceTimersByTimeAsync(10);
    expect(save).toHaveBeenCalledTimes(2);
    controller.handover();
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("finishes a flush when a draft has no server revision", async () => {
    const save = vi.fn(async () => ({ updatedAt: "rev-2" }));
    const controller = createDocumentSyncController({
      getDraft: () => "draft",
      getRevision: () => null,
      isDirty: () => true,
      save,
      recoverCasConflict: async () => {}
    });

    await expect(controller.flush()).resolves.toEqual({
      ok: true,
      updatedAt: null
    });
    expect(save).not.toHaveBeenCalled();
  });

  it("finishes a flush when the adapter vetoes saving", async () => {
    const save = vi.fn(async () => ({ updatedAt: "rev-2" }));
    const controller = createDocumentSyncController({
      getDraft: () => "draft",
      getRevision: () => "rev-1",
      isDirty: () => true,
      save,
      recoverCasConflict: async () => {},
      canSave: () => false
    });

    await expect(controller.flush()).resolves.toEqual({
      ok: true,
      updatedAt: "rev-1"
    });
    expect(save).not.toHaveBeenCalled();
  });
});

describe("createDraftMutationId", () => {
  it("retains the identity of a retried save until its body or base changes", () => {
    const next = createDraftMutationId();
    const draft = { text: "Draft" };
    const initial = next(draft, "a");
    expect(initial).toMatch(/^[a-f0-9]{32}$/);
    expect(next(draft, "a")).toBe(initial);
    const rebased = next(draft, "b");
    expect(rebased).not.toBe(initial);
    expect(next({ text: "Edited" }, "b")).not.toBe(rebased);
  });
});
