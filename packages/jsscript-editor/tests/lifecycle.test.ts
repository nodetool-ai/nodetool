import { describe, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { loadExtraWasmModule } from "@nodetool-ai/editor-kit/extras";
import {
  createJsScriptInstance,
  emptyJsScriptDocument
} from "../src/JsScriptStore.js";
import { connectJsScript } from "../src/sync.js";

const id = "39d9fa41c7c24b88a85cafa559a8ec9e";
const seed = {
  id,
  kind: "jsscript" as const,
  document: emptyJsScriptDocument()
};

describe("JS Script shutdown", () => {
  it("saves the last buffered draft on its original host if live startup fails during a switch", async () => {
    const source = createMemoryHost({ documents: [seed] });
    const target = createMemoryHost({ documents: [seed] });
    const update = vi.spyOn(source.jsScripts, "update");
    const targetUpdate = vi.spyOn(target.jsScripts, "update");
    const instance = createJsScriptInstance();
    const gate = Promise.withResolvers<never>();
    const old = connectJsScript(instance, source, id, {
      live: true,
      loadExtraCore: () => gate.promise
    });
    expect(await old.ready).toBe("ready");
    const baseUpdatedAt = (await source.jsScripts.get(id)).updatedAt;
    instance.store.getState().setCode(id, "first()");
    instance.store.getState().setCode(id, "latest()");
    instance.store.getState().setName(id, "Latest");
    const next = connectJsScript(instance, target, id, { live: false });
    gate.reject(new Error("Startup failed"));
    try {
      expect(await next.ready).toBe("ready");
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUpdatedAt,
          editingInstance: instance.editingInstance
        })
      );
      expect(await source.jsScripts.get(id)).toMatchObject({
        name: "Latest",
        document: { code: "latest()" }
      });
      expect(source.errors).toHaveLength(0);
      expect((await target.jsScripts.get(id)).document.code).toBe(
        seed.document.code
      );
      expect(instance.store.getState().scripts[id].document.code).toBe(
        seed.document.code
      );
      expect(targetUpdate).not.toHaveBeenCalled();
    } finally {
      await next.dispose();
      source.dispose();
      target.dispose();
    }
  });

  it("reports a rejected closing write to a waiting flush without replacing a newer remote script", async () => {
    const host = createMemoryHost({ documents: [seed] });
    const instance = createJsScriptInstance();
    const gate = Promise.withResolvers<never>();
    const connection = connectJsScript(instance, host, id, {
      live: true,
      loadExtraCore: () => gate.promise
    });
    try {
      expect(await connection.ready).toBe("ready");
      instance.store.getState().setCode(id, "local()");
      await host.jsScripts.update({
        id,
        document: { ...seed.document, code: "remote()" }
      });
      const update = vi.spyOn(host.jsScripts, "update");
      const pending = instance.flush();
      await Promise.resolve();
      const closing = connection.dispose();
      gate.reject(new Error("Startup failed"));
      await closing;
      expect(await pending).toMatchObject({
        ok: false,
        error: expect.stringMatching(/changed/i)
      });
      expect(update).toHaveBeenCalledTimes(1);
      expect(host.errors).toHaveLength(1);
      expect(host.errors[0].error.message).toMatch(/changed/i);
      expect((await host.jsScripts.get(id)).document.code).toBe("remote()");
      expect(instance.store.getState().saveStatus[id]).toBe("error");
    } finally {
      await connection.dispose();
      host.dispose();
    }
  });

  it("joins the closing save of the detached draft even when the caller edits the store again", async () => {
    const host = createMemoryHost({ documents: [seed] });
    const instance = createJsScriptInstance();
    const gate = Promise.withResolvers<never>();
    const update = vi.spyOn(host.jsScripts, "update");
    const connection = connectJsScript(instance, host, id, {
      live: true,
      loadExtraCore: () => gate.promise
    });
    try {
      expect(await connection.ready).toBe("ready");
      instance.store.getState().setCode(id, "lastOwnedEdit()");
      const pending = instance.flush();
      const closing = connection.dispose();
      instance.store.getState().setCode(id, "otherOwner()");
      gate.reject(new Error("Startup failed"));
      await closing;
      const current = await host.jsScripts.get(id);
      expect(current.document.code).toBe("lastOwnedEdit()");
      expect(await pending).toEqual({ ok: true, updatedAt: current.updatedAt });
      expect(update).toHaveBeenCalledTimes(1);
    } finally {
      await connection.dispose();
      host.dispose();
    }
  });

  it("reports overlapping edits found by the live core while closing without forcing a draft fallback", async () => {
    const host = createMemoryHost({
      documents: [{ ...seed, document: { ...seed.document, code: "base()" } }]
    });
    const instance = createJsScriptInstance();
    const gate = Promise.withResolvers<void>();
    const { get } = host.jsScripts;
    vi.spyOn(host.jsScripts, "get").mockImplementationOnce(async (input) => {
      const draft = await get(input);
      await host.jsScripts.update({
        id,
        document: { ...seed.document, code: "remote()" }
      });
      return draft;
    });
    const connection = connectJsScript(instance, host, id, {
      live: true,
      loadExtraCore: async () => {
        await gate.promise;
        return loadExtraWasmModule();
      }
    });
    try {
      expect(await connection.ready).toBe("ready");
      const update = vi.spyOn(host.jsScripts, "update");
      instance.store.getState().setCode(id, "local()");
      const pending = instance.flush();
      const closing = connection.dispose();
      gate.resolve();
      await closing;
      expect(await pending).toMatchObject({
        ok: false,
        error: expect.stringMatching(/conflict/i)
      });
      expect(update).not.toHaveBeenCalled();
      expect(host.errors).toHaveLength(1);
      expect((await get(id)).document.code).toBe("remote()");
      expect(
        instance.conflicts.getState().byKey["jsscript:" + id]
      ).toBeUndefined();
    } finally {
      gate.resolve();
      await connection.dispose();
      host.dispose();
    }
  });

  it("propagates a live flush rejection even when the session was disposed first", async () => {
    const host = createMemoryHost({ documents: [seed] });
    const instance = createJsScriptInstance();
    const connection = connectJsScript(instance, host, id, { live: true });
    try {
      expect(await connection.ready).toBe("ready");
      const live = instance.store.getState().liveSessions[id];
      await live.ready;
      const gate = Promise.withResolvers<void>();
      const flush = vi.spyOn(live, "flush").mockReturnValueOnce(gate.promise);
      const pending = instance.flush();
      await Promise.resolve();
      expect(flush).toHaveBeenCalled();
      await connection.dispose();
      expect(live.isDisposed()).toBe(true);
      gate.reject(new Error("Live save failed"));
      expect(await pending).toEqual({ ok: false, error: "Live save failed" });
    } finally {
      await connection.dispose();
      host.dispose();
    }
  });

  it.each([
    "before saving",
    "during update",
    "during memory update",
    "during recovery",
    "after another edit"
  ])(
    "prevents a draft conflict retry and clears offers when closing %s",
    async (phase) => {
      const host = createMemoryHost({ documents: [seed] });
      const instance = createJsScriptInstance();
      const connection = connectJsScript(instance, host, id, {
        live: false,
        watchDraft: () => () => {}
      });
      const started = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      try {
        expect(await connection.ready).toBe("ready");
        instance.store.getState().setCode(id, "local()");
        await host.jsScripts.update({
          id,
          document: { ...seed.document, code: "remote()" }
        });
        const { get, update: save } = host.jsScripts;
        const wait = () => {
          started.resolve();
          return gate.promise;
        };
        const update = vi
          .spyOn(host.jsScripts, "update")
          .mockImplementationOnce(async (input) => {
            if (phase === "during update" || phase === "during memory update") {
              await wait();
            }
            if (phase === "during memory update") {
              return save(input);
            }
            throw new Error("Modified since last read");
          });
        vi.spyOn(host.jsScripts, "get").mockImplementationOnce(
          async (input) => {
            await wait();
            return get(input);
          }
        );
        const pending =
          phase === "before saving" ? undefined : instance.flush();
        if (pending) {
          await started.promise;
        }
        if (phase === "after another edit") {
          instance.store.getState().setCode(id, "newLocal()");
        }
        const closing = connection.dispose();
        gate.resolve();
        await closing;
        expect((await get(id)).document.code).toBe("remote()");
        expect(update).toHaveBeenCalledTimes(1);
        if (pending) {
          expect((await pending).ok).toBe(false);
        }
        expect(host.errors).toHaveLength(1);
        expect(
          instance.conflicts.getState().byKey["jsscript:" + id]
        ).toBeUndefined();
      } finally {
        gate.resolve();
        await connection.dispose();
        host.dispose();
      }
    }
  );

  it("drains the pending draft and reports a throwing watcher cleanup", async () => {
    const host = createMemoryHost({ documents: [seed] });
    const instance = createJsScriptInstance();
    const connection = connectJsScript(instance, host, id, {
      live: false,
      watchDraft: () => () => {
        throw new Error("Unwatch failed");
      }
    });
    try {
      expect(await connection.ready).toBe("ready");
      instance.store.getState().setCode(id, "last()");
      await expect(connection.dispose()).rejects.toThrow("Unwatch failed");
      expect((await host.jsScripts.get(id)).document.code).toBe("last()");
      expect((await instance.flush()).ok).toBe(false);
    } finally {
      host.dispose();
    }
  });
});
