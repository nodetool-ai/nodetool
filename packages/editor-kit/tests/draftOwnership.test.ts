import { describe, expect, it, vi } from "vitest";
import {
  connectDraftWriter,
  connectOwnedDraft,
  createDocumentSyncController,
  type DocumentSyncController,
  type DraftConnection,
  isForeignDraft
} from "../src/documentSync.js";
import type { CoreHost } from "../src/ports.js";

function host(): CoreHost {
  const unused = (): never => {
    throw new Error("Unexpected host call");
  };
  return {
    scripts: { get: unused, update: unused, create: unused },
    documents: {
      subscribe: unused,
      getSnapshot: unused,
      getDeltasSince: unused,
      applyOp: unused,
      applyBatch: unused,
      commitPatch: unused,
      checkpoint: unused,
      undo: unused,
      redo: unused,
      emitUiHint: unused
    },
    notify: { notify: unused, reportError: unused },
    media: {
      get: unused,
      readBytes: unused,
      search: unused,
      upload: unused,
      replace: unused,
      resolve: unused
    }
  };
}

function writer(dispose = async () => {}): DraftConnection {
  return { ready: Promise.resolve("ready"), handover: vi.fn(), dispose };
}

describe("draft ownership", () => {
  it.each([
    { live: true, readOnly: false, closeInsideAttach: true },
    { live: true, readOnly: false, closeInsideAttach: false },
    { live: true, readOnly: true, closeInsideAttach: false },
    { live: false, readOnly: true, closeInsideAttach: false }
  ])("closes only the active writer ($live, $readOnly, $closeInsideAttach)", async ({ live, readOnly, closeInsideAttach }) => {
    let dirty = false;
    const save = vi.fn(async () => ({ updatedAt: "saved" }));
    const controller = createDocumentSyncController({
      getDraft: () => "pending",
      getRevision: () => "original",
      isDirty: () => dirty,
      recoverCasConflict: async () => {},
      save
    });
    const attached = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const flush = vi.fn(async () => {});
    const detach = vi.fn();
    let flushConnection!: DocumentSyncController["flush"];
    let closing: Promise<void> | undefined;
    const edit = (): void => {
      dirty = true;
      controller.markDirty();
    };
    const connection: DraftConnection = connectDraftWriter({
      host: { ...host(), readOnly },
      kind: "script",
      id: "a",
      options: { live, watchDraft: () => () => {} },
      controller,
      watcher: {
        localRevision: () => "original",
        isDirty: () => dirty,
        reload: vi.fn(),
        merge: vi.fn()
      },
      connect: (callback) => {
        flushConnection = callback;
        return () => {};
      },
      load: async () => true,
      attach: () => {
        // Publishing the new handle in a store can synchronously trigger
        // an edit and unmount before attach has returned to the caller.
        if (closeInsideAttach) {
          edit();
          closing = connection.dispose();
        }
        attached.resolve();
        return {
          ready: ready.promise,
          isDisposed: () => false,
          hasPendingMutations: () => dirty,
          flush
        };
      },
      detach,
      unsubscribe: vi.fn()
    });
    if (live) {
      await attached.promise;
    } else {
      expect(await connection.ready).toBe("ready");
    }
    // A view change can mark the store dirty before the live snapshot arrives.
    if (!closeInsideAttach) {
      edit();
    }
    if (readOnly) {
      ready.resolve();
      await flushConnection();
      expect(flush).not.toHaveBeenCalled();
    }
    await (closing ?? connection.dispose());
    ready.resolve();
    expect(await connection.ready).toBe(live && !readOnly ? "error" : "ready");
    expect(save).not.toHaveBeenCalled();
    expect(flush).toHaveBeenCalledTimes(readOnly ? 0 : 1);
    expect(detach).toHaveBeenCalledTimes(live ? 1 : 0);
  });

  it("preserves drafts on read-only changes and resets on each storage or identity change", async () => {
    const reset = vi.fn();
    const original = host();
    const options = {
      store: { getState: vi.fn() },
      id: "same",
      host: original,
      drafts: original.scripts,
      reset,
      open: writer
    };
    const mount = async (target: CoreHost, drafts: CoreHost["scripts"]) => {
      const current = connectOwnedDraft({ ...options, host: target, drafts });
      expect(await current.ready).toBe("ready");
      await current.dispose();
    };
    await mount(original, options.drafts);
    await mount({ ...original, readOnly: true }, options.drafts);
    expect(reset).not.toHaveBeenCalled();
    const replacement = host().scripts;
    await mount(original, replacement);
    await mount(original, undefined);
    await mount({ ...original, userId: "other" }, undefined);
    await mount(
      { ...original, userId: "other", projectId: "project" },
      undefined
    );
    await mount(
      { ...host(), userId: "other", projectId: "project" },
      undefined
    );
    expect(reset).toHaveBeenCalledTimes(5);
  });

  it("skips a superseded mount and keeps unrelated stores and IDs independent", async () => {
    const gate = Promise.withResolvers<void>();
    const fixture = {
      store: { getState: vi.fn() },
      host: host(),
      id: "a",
      reset: vi.fn(),
      open: writer
    };
    const first = connectOwnedDraft({
      ...fixture,
      open: () => writer(() => gate.promise)
    });
    const interrupted = vi.fn(() => writer());
    const second = connectOwnedDraft({
      ...fixture,
      host: host(),
      open: interrupted
    });
    const third = connectOwnedDraft({ ...fixture, host: host() });
    const other = connectOwnedDraft({ ...fixture, id: "b" });
    const sibling = connectOwnedDraft({
      ...fixture,
      store: { getState: vi.fn() }
    });
    expect(await other.ready).toBe("ready");
    expect(await sibling.ready).toBe("ready");
    expect(fixture.reset).not.toHaveBeenCalled();
    gate.resolve();
    expect(await second.ready).toBe("error");
    expect(await third.ready).toBe("ready");
    expect(interrupted).not.toHaveBeenCalled();
    expect(fixture.reset).toHaveBeenCalledOnce();
    await Promise.all(
      [first, second, third, other, sibling].map((item) => item.dispose())
    );
  });

  it("installs the teardown barrier before a saving-status subscriber can remount", async () => {
    const gate = Promise.withResolvers<void>();
    const fixture = {
      store: { getState: vi.fn() },
      host: host(),
      id: "a",
      reset: vi.fn()
    };
    let next!: DraftConnection;
    const original = connectOwnedDraft({
      ...fixture,
      open: () =>
        writer(() => {
          next = connectOwnedDraft({ ...fixture, host: host(), open: writer });
          return gate.promise;
        })
    });
    const closing = original.dispose();
    expect(fixture.reset).not.toHaveBeenCalled();
    gate.resolve();
    await closing;
    expect(await next.ready).toBe("ready");
    expect(fixture.reset).toHaveBeenCalledOnce();
    await next.dispose();
  });

  it("keeps the most recent request when disposing the previous owner opens another host", async () => {
    const gate = Promise.withResolvers<void>();
    const fixture = {
      store: { getState: vi.fn() },
      id: "draft",
      reset: vi.fn()
    };
    const openSecond = vi.fn(() => writer());
    const openThird = vi.fn(() => writer());
    let third!: DraftConnection;
    const first = connectOwnedDraft({
      ...fixture,
      host: host(),
      open: () =>
        writer(() => {
          third = connectOwnedDraft({
            ...fixture,
            host: host(),
            open: openThird
          });
          return gate.promise;
        })
    });
    const second = connectOwnedDraft({
      ...fixture,
      host: host(),
      open: openSecond
    });
    expect(openThird).not.toHaveBeenCalled();
    gate.resolve();
    expect(await Promise.all([second.ready, third.ready])).toEqual([
      "error",
      "ready"
    ]);
    expect(openSecond).not.toHaveBeenCalled();
    expect(openThird).toHaveBeenCalledOnce();
    await Promise.all([first.dispose(), second.dispose(), third.dispose()]);
  });

  it("drains the writer returned by an open that synchronously starts another mount", async () => {
    const gate = Promise.withResolvers<void>();
    const fixture = {
      store: { getState: vi.fn() },
      id: "draft",
      reset: vi.fn()
    };
    const closeFirst = vi.fn(() => gate.promise);
    const openSecond = vi.fn(() => writer());
    let second!: DraftConnection;
    const first = connectOwnedDraft({
      ...fixture,
      host: host(),
      open: () => {
        second = connectOwnedDraft({
          ...fixture,
          host: host(),
          open: openSecond
        });
        return writer(closeFirst);
      }
    });
    expect(openSecond).not.toHaveBeenCalled();
    gate.resolve();
    expect(await Promise.all([first.ready, second.ready])).toEqual([
      "error",
      "ready"
    ]);
    expect(closeFirst).toHaveBeenCalledOnce();
    expect(openSecond).toHaveBeenCalledOnce();
    await Promise.all([first.dispose(), second.dispose()]);
  });

  it("drains the last draft and keeps the failed handoff foreign when a watcher throws on cleanup", async () => {
    const first = host();
    const second = host();
    const store = { getState: vi.fn() };
    const reset = vi.fn();
    const unsubscribe = vi.fn();
    const save = vi.fn(async () => ({ updatedAt: "saved" }));
    const controller = createDocumentSyncController({
      getDraft: () => "pending",
      getRevision: () => "original",
      isDirty: () => true,
      recoverCasConflict: async () => {},
      save
    });
    const original = connectOwnedDraft({
      store,
      host: first,
      id: "a",
      reset,
      open: () =>
        connectDraftWriter({
          host: first,
          kind: "script",
          id: "a",
          options: {
            live: false,
            watchDraft: () => () => {
              throw new Error("Cannot stop feed");
            }
          },
          controller,
          watcher: {
            localRevision: () => "original",
            isDirty: () => true,
            reload: vi.fn(),
            merge: vi.fn()
          },
          connect: () => () => {},
          load: async () => true,
          attach: () => {
            throw new Error("Unexpected live attach");
          },
          detach: vi.fn(),
          unsubscribe
        })
    });
    expect(await original.ready).toBe("ready");
    const open = vi.fn(() => writer());
    const replacement = connectOwnedDraft({
      store,
      host: second,
      id: "a",
      reset,
      open
    });
    expect(await replacement.ready).toBe("error");
    await expect(original.dispose()).rejects.toThrow("Cannot stop feed");
    expect(isForeignDraft(store, second, "a")).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledExactlyOnceWith("pending", "original");
    await replacement.dispose();
    const retry = connectOwnedDraft({
      store,
      host: second,
      id: "a",
      reset,
      open
    });
    expect(await retry.ready).toBe("ready");
    expect(reset).toHaveBeenCalledOnce();
    expect(isForeignDraft(store, second, "a")).toBe(false);
    await retry.dispose();
  });
});
