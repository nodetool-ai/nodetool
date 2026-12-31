import { describe, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createJsScriptInstance, emptyJsScriptDocument } from "../src/JsScriptStore.js";
import { connectJsScript } from "../src/sync.js";

const id = "39d9fa41c7c24b88a85cafa559a8ec9e";

describe("JS script with a memory host", () => {
  it("creates a missing script, fans out to a second view, flushes and reopens", async () => {
    const host = createMemoryHost({ projectId: "my-project" });
    const first = createJsScriptInstance();
    const sibling = createJsScriptInstance();
    const left = connectJsScript(first, host, id);
    expect(await left.ready).toBe("ready");
    expect((await host.jsScripts.get(id)).projectId).toBe("my-project");
    const right = connectJsScript(sibling, host, id);
    await right.ready;
    await Promise.all([first.flush(), sibling.flush()]);
    first.store.getState().setCode(id, "return 3;");
    expect((await first.flush()).ok).toBe(true);
    await sibling.flush();
    expect(sibling.store.getState().scripts[id].document.code).toBe("return 3;");
    left.dispose();
    sibling.store.getState().setPorts(id, { inputs: [{ name: "input", type: "string" }] });
    await sibling.flush();
    const session = sibling.store.getState().liveSessions[id]!;
    expect(session.getHistorySummary().canUndo).toBe(true);
    sibling.store.getState().undo(id);
    await sibling.flush();
    expect(sibling.store.getState().scripts[id].document.inputs).toEqual([]);
    sibling.store.getState().redo(id);
    await sibling.flush();
    await session.checkpoint({ saveType: "manual" });
    right.dispose();
    const reopened = createJsScriptInstance();
    const next = connectJsScript(reopened, host, id);
    await next.ready;
    await reopened.flush();
    expect(reopened.store.getState().scripts[id].document).toMatchObject({
      inputs: [{ name: "input", type: "string" }], code: "return 3;"
    });
    next.dispose();
    host.dispose();
  });

  it("keeps the mutation id and writer identity after a lost draft reply", async () => {
    const host = createMemoryHost({ documents: [{ id, kind: "jsscript", document: emptyJsScriptDocument() }] });
    const instance = createJsScriptInstance();
    const update = host.jsScripts.update;
    const calls = vi.spyOn(host.jsScripts, "update").mockImplementationOnce(async (input) => {
      await update(input);
      throw new Error("reply lost");
    });
    const connection = connectJsScript(instance, host, id, { live: false });
    await connection.ready;
    instance.store.getState().setCode(id, "draft()");
    expect((await instance.flush()).ok).toBe(false);
    expect((await instance.flush()).ok).toBe(true);
    expect(calls.mock.calls[0][0].mutationId).toMatch(/^[a-f0-9]{32}$/);
    expect(calls.mock.calls[1][0]).toMatchObject({
      editingInstance: instance.editingInstance, mutationId: calls.mock.calls[0][0].mutationId
    });
    connection.dispose();
    host.dispose();
  });
});
