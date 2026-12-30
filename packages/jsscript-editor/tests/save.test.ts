import { loadExtraWasmModule } from "@nodetool-ai/editor-kit/extras";
import type { DraftWatcher } from "@nodetool-ai/editor-kit/documentSync";
import { describe, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import {
  createJsScriptInstance,
  emptyJsScriptDocument
} from "../src/JsScriptStore.js";
import { connectJsScript } from "../src/sync.js";
import { mergeJsScriptDocuments } from "../src/merge.js";

const id = "39d9fa41c7c24b88a85cafa559a8ec9e";
const seed = {
  id,
  kind: "jsscript" as const,
  document: emptyJsScriptDocument()
};

describe("JS Script save boundaries", () => {
  it("keeps a partially typed port when a collaborator adds a port and changes the category", () => {
    const base = { ...seed.document, name: "test" };
    const draft = { ...base, inputs: [{ name: "", type: "str" }] };
    const server = {
      ...base,
      inputs: [{ name: "remote", type: "int" }],
      palette: { category: "New" }
    };
    const result = mergeJsScriptDocuments(base, draft, server, [
      { tool: "set_meta", input: {} },
      { tool: "set_ports", input: {} }
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.doc.palette).toEqual(server.palette);
    expect(result.doc.inputs).toEqual(
      expect.arrayContaining([...draft.inputs, ...server.inputs])
    );
  });

  it("starts a missing script empty when another host used the same ID", async () => {
    const source = createMemoryHost({
      documents: [
        { ...seed, document: { ...seed.document, code: "sourceOnly()" } }
      ]
    });
    const target = createMemoryHost();
    const instance = createJsScriptInstance();
    const old = connectJsScript(instance, source, id, { live: false });
    expect(await old.ready).toBe("ready");
    await old.dispose();
    const next = connectJsScript(instance, target, id, { live: false });
    try {
      expect(await next.ready).toBe("ready");
      expect((await target.jsScripts.get(id)).document.code).toBe(
        seed.document.code
      );
      expect(instance.store.getState().scripts[id].document.code).toBe(
        seed.document.code
      );
    } finally {
      await next.dispose();
      source.dispose();
      target.dispose();
    }
  });

  it("clears local undo and test results when switching the script owner", async () => {
    const source = createMemoryHost({
      documents: [
        { ...seed, document: { ...seed.document, code: "sourceOnly()" } }
      ]
    });
    const target = createMemoryHost({
      documents: [
        { ...seed, document: { ...seed.document, code: "targetOnly()" } }
      ]
    });
    const instance = createJsScriptInstance();
    const old = connectJsScript(instance, source, id, { live: false });
    await old.ready;
    instance.store.getState().setCode(id, "sourceEdited()");
    instance.store
      .getState()
      .setLastTest(id, { passed: 1, failed: 0, cases: [] });
    instance.store.getState().setRunning(id, true);
    expect((await instance.flush()).ok).toBe(true);
    await old.dispose();
    const next = connectJsScript(instance, target, id, { live: false });
    try {
      await next.ready;
      instance.store.getState().undo(id);
      expect((await instance.flush()).ok).toBe(true);
      expect((await target.jsScripts.get(id)).document.code).toBe(
        "targetOnly()"
      );
      expect(instance.store.getState().history[id]).toBeUndefined();
      expect(instance.store.getState().lastTest[id]).toBeUndefined();
      expect(instance.store.getState().running[id]).toBeUndefined();
    } finally {
      await next.dispose();
      source.dispose();
      target.dispose();
    }
  });

  it("drains the last draft into the original host before reusing a view", async () => {
    const source = createMemoryHost({ documents: [seed] });
    const target = createMemoryHost({
      documents: [
        { ...seed, document: { ...seed.document, code: "targetOnly()" } }
      ]
    });
    const instance = createJsScriptInstance();
    const old = connectJsScript(instance, source, id, { live: false });
    await old.ready;
    const writing = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const { update } = source.jsScripts;
    vi.spyOn(source.jsScripts, "update").mockImplementationOnce(
      async (input) => {
        writing.resolve();
        await gate.promise;
        return update(input);
      }
    );
    instance.store.getState().setCode(id, "early()");
    const flush = instance.flush();
    await writing.promise;
    instance.store.getState().setCode(id, "last()");
    const closing = old.dispose();
    const next = connectJsScript(instance, target, id, { live: false });
    try {
      // Allow both initial reads and any queued saves to run before releasing the write.
      await new Promise<void>((resolve) => setImmediate(resolve));
      gate.resolve();
      await Promise.all([closing, flush]);
      expect(await next.ready).toBe("ready");
      expect((await source.jsScripts.get(id)).document.code).toBe("last()");
      expect((await target.jsScripts.get(id)).document.code).toBe(
        "targetOnly()"
      );
      expect(instance.store.getState().serverRevisions[id]).toBe(
        (await target.jsScripts.get(id)).updatedAt
      );
    } finally {
      gate.resolve();
      await next.dispose();
      source.dispose();
      target.dispose();
    }
  });

  it("saves the original draft before a project switch to a read-only host", async () => {
    const source = createMemoryHost({ documents: [seed] });
    const target = createMemoryHost({ readOnly: true, documents: [seed] });
    const host = { ...source, projectId: "source" };
    const instance = createJsScriptInstance();
    const first = connectJsScript(instance, host, id, { live: false });
    expect(await first.ready).toBe("ready");
    instance.store.getState().setCode(id, "source()");
    Object.assign(host, target, { projectId: "target" });
    const closing = first.dispose();
    const next = connectJsScript(instance, host, id, { live: false });
    try {
      await closing;
      expect(await next.ready).toBe("ready");
      expect((await source.jsScripts.get(id)).document.code).toBe("source()");
      expect((await target.jsScripts.get(id)).document.code).toBe(
        seed.document.code
      );
      expect(instance.store.getState().readOnly).toBe(true);
    } finally {
      await next.dispose();
      source.dispose();
      target.dispose();
    }
  });

  it.each(["create", "get"] as const)(
    "keeps edits made during the initial %s",
    async (action) => {
      const host = createMemoryHost({
        documents: action === "get" ? [seed] : []
      });
      const instance = createJsScriptInstance();
      const started = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const { get, create } = host.jsScripts;
      const wait = async () => {
        started.resolve();
        await gate.promise;
      };
      if (action === "get") {
        vi.spyOn(host.jsScripts, "get").mockImplementationOnce(
          async (input) => {
            await wait();
            return get(input);
          }
        );
      } else {
        vi.spyOn(host.jsScripts, "create").mockImplementationOnce(
          async (input) => {
            await wait();
            return create(input);
          }
        );
      }
      const connection = connectJsScript(instance, host, id);
      await started.promise;
      instance.store.getState().setCode(id, "edited()");
      gate.resolve();
      expect(await connection.ready).toBe("ready");
      expect((await instance.flush()).ok).toBe(true);
      expect((await get(id)).document.code).toBe("edited()");
      expect(instance.store.getState().scripts[id].document.code).toBe(
        "edited()"
      );
      await connection.dispose();
      host.dispose();
    }
  );

  it.each([true, false])(
    "blocks writable actions in a read-only host, live=%s",
    async (live) => {
      const host = createMemoryHost({ readOnly: true, documents: [seed] });
      const instance = createJsScriptInstance();
      const connection = connectJsScript(instance, host, id, { live });
      await connection.ready;
      instance.store.getState().setCode(id, "forbidden()");
      await instance.flush();
      const state = instance.store.getState();
      state.setPorts(id, { inputs: [{ name: "test", type: "string" }] });
      state.setName(id, "Forbidden");
      expect(state.getScript(id)).toMatchObject({
        name: "Untitled",
        document: { code: "", inputs: [] }
      });
      expect(instance.store.getState().history[id]).toBeUndefined();
      await connection.dispose();
      host.dispose();
    }
  );

  it("does not use a previous connection's revision when reloading fails", async () => {
    const host = createMemoryHost({ documents: [seed] });
    const instance = createJsScriptInstance();
    const first = connectJsScript(instance, host, id, { live: false });
    await first.ready;
    await first.dispose();
    vi.spyOn(host.jsScripts, "get").mockRejectedValueOnce(new Error("offline"));
    const subscribe = vi.spyOn(host.documents, "subscribe");
    const update = vi.spyOn(host.jsScripts, "update");
    const next = connectJsScript(instance, host, id);
    expect(await next.ready).toBe("error");
    instance.store.getState().setCode(id, "not loaded");
    expect((await instance.flush()).ok).toBe(false);
    await next.dispose();
    expect(subscribe).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    host.dispose();
  });

  it.each(["description", "secrets", "timeoutSeconds", "palette"] as const)(
    "applies and undoes an accepted %s conflict",
    async (field) => {
      const host = createMemoryHost({ documents: [seed] });
      const instance = createJsScriptInstance();
      let watcher!: DraftWatcher;
      const connection = connectJsScript(instance, host, id, {
        live: false,
        watchDraft: (_, handler) => {
          watcher = handler;
          return () => {};
        }
      });
      try {
        expect(await connection.ready).toBe("ready");
        const state = instance.store.getState();
        state.setDescription(id, "local");
        state.setSecrets(id, ["LOCAL_NAME"]);
        state.setTimeoutSeconds(id, 12);
        state.setPalette(id, { category: "Local" });
        const before = instance.store.getState().scripts[id].document;
        const remote = {
          ...emptyJsScriptDocument(),
          description: "external",
          secrets: ["REMOTE_NAME"],
          timeoutSeconds: 100,
          palette: { category: "External" }
        };
        const notice = await host.jsScripts.update({
          id,
          baseUpdatedAt: watcher.localRevision() ?? undefined,
          document: remote
        });
        watcher.merge({
          updatedAt: notice.updatedAt,
          ops: [{ tool: "set_meta", input: {} }]
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        const key = "jsscript:" + id;
        const offers = instance.conflicts.getState().byKey[key]?.conflicts;
        expect(offers?.map((offer) => offer.unit.id)).toContain(field);
        instance.conflicts.getState().accept(key, field);
        expect(instance.store.getState().scripts[id].document).toEqual({
          ...before,
          [field]: remote[field]
        });
        instance.store.getState().undo(id);
        expect(instance.store.getState().scripts[id].document).toEqual(before);
      } finally {
        await connection.dispose();
        host.dispose();
      }
    }
  );

  it("resolves same-named input and output ports independently", async () => {
    const ports = [{ name: "value", type: "int" }];
    const host = createMemoryHost({
      documents: [
        {
          ...seed,
          document: { ...seed.document, inputs: ports, outputs: ports }
        }
      ]
    });
    const instance = createJsScriptInstance();
    let watcher!: DraftWatcher;
    const connection = connectJsScript(instance, host, id, {
      live: false,
      watchDraft: (_, handler) => {
        watcher = handler;
        return () => {};
      }
    });
    try {
      expect(await connection.ready).toBe("ready");
      const local = [{ name: "value", type: "str" }];
      const remote = [{ name: "value", type: "float" }];
      instance.store.getState().setPorts(id, { inputs: local, outputs: local });
      const notice = await host.jsScripts.update({
        id,
        baseUpdatedAt: watcher.localRevision() ?? undefined,
        document: { ...seed.document, inputs: remote, outputs: remote }
      });
      watcher.merge({
        updatedAt: notice.updatedAt,
        ops: [{ tool: "set_ports", input: {} }]
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const key = "jsscript:" + id;
      expect(instance.conflicts.getState().byKey[key]?.conflicts).toHaveLength(
        2
      );
      instance.conflicts.getState().accept(key, "value");
      expect(instance.conflicts.getState().byKey[key]?.conflicts).toHaveLength(
        2
      );
      instance.conflicts.getState().accept(key, { actionId: "output:value" });
      expect(instance.store.getState().scripts[id].document).toMatchObject({
        inputs: local,
        outputs: remote
      });
      expect(
        instance.conflicts
          .getState()
          .byKey[key]?.conflicts.map((c) => c.unit.kind)
      ).toEqual(["input"]);
      instance.conflicts.getState().discard(key, { actionId: "input:value" });
      expect(instance.conflicts.getState().byKey[key]).toBeUndefined();
      expect(instance.store.getState().scripts[id].document.inputs).toEqual(
        local
      );
    } finally {
      await connection.dispose();
      host.dispose();
    }
  });

  it("reconciles an external write against the acknowledged local draft", async () => {
    const host = createMemoryHost({ documents: [seed] });
    const instance = createJsScriptInstance();
    let watcher: DraftWatcher;
    const connection = connectJsScript(instance, host, id, {
      live: false,
      watchDraft: (_, handler) => {
        watcher = handler;
        return () => {};
      }
    });
    await connection.ready;
    const { update } = host.jsScripts;
    const spy = vi
      .spyOn(host.jsScripts, "update")
      .mockImplementationOnce(async (input) => {
        const first = await update(input);
        const next = await update({
          ...input,
          baseUpdatedAt: first.updatedAt,
          editingInstance: "b".repeat(32),
          mutationId: "7".repeat(32),
          document: { ...emptyJsScriptDocument(), code: "external()" }
        });
        watcher.merge({ updatedAt: next.updatedAt });
        return first;
      });
    instance.store.getState().setCode(id, "local()");
    const result = await instance.flush();
    const current = await host.jsScripts.get(id);
    expect(result).toEqual({ ok: true, updatedAt: current.updatedAt });
    expect(instance.store.getState().scripts[id].document.code).toBe(
      "external()"
    );
    expect(
      instance.conflicts.getState().byKey["jsscript:" + id]?.conflicts ?? []
    ).toHaveLength(0);
    await connection.dispose();
    expect(spy).toHaveBeenCalledTimes(1);
    host.dispose();
  });

  it.each(["initializing", "sending"])(
    "drains commands on the original host when switching while %s",
    async (timing) => {
      const host = createMemoryHost({ documents: [seed] });
      const target = createMemoryHost({ documents: [seed] });
      const instance = createJsScriptInstance();
      const gate = Promise.withResolvers<void>();
      const { applyOp } = host.documents;
      vi.spyOn(host.documents, "applyOp").mockImplementation(async (op) => {
        await gate.promise;
        return applyOp(op);
      });
      const connection = connectJsScript(instance, host, id, {
        loadExtraCore: async () => {
          if (timing === "initializing") {
            await gate.promise;
          }
          return loadExtraWasmModule();
        }
      });
      await connection.ready;
      const session = instance.store.getState().liveSessions[id];
      if (timing === "sending") {
        await session.ready;
      }
      instance.store.getState().setCode(id, "edited()");
      instance.store.getState().setName(id, "Latest");
      const closing = connection.dispose();
      expect(instance.store.getState().liveSessions[id]).toBeUndefined();
      const next = connectJsScript(instance, target, id);
      try {
        gate.resolve();
        await closing;
        expect(await next.ready).toBe("ready");
        expect(session.isDisposed()).toBe(true);
        expect(await host.jsScripts.get(id)).toMatchObject({
          name: "Latest",
          document: { code: "edited()" }
        });
        expect((await target.jsScripts.get(id)).document.code).toBe(
          seed.document.code
        );
        expect(instance.store.getState().scripts[id].document.code).toBe(
          seed.document.code
        );
      } finally {
        gate.resolve();
        await next.dispose();
        host.dispose();
        target.dispose();
      }
    }
  );
});
