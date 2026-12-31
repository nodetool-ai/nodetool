import { describe, expect, it } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createScriptInstance, attachScriptSession } from "../src/index.js";

describe("Script instances", () => {
  it("isolates detached drafts, history, and transient recording state", () => {
    const first = createScriptInstance();
    const second = createScriptInstance();
    for (const instance of [first, second]) {
      instance.store.getState().ensureScript("one");
    }
    const left = first.store.getState();
    left.setTitle("one", "Edited");
    left.setVoicing("line", true);
    expect(second.store.getState().scripts.one.title).toBe("");
    expect(second.store.getState().voicingLineIds).toEqual({});
    expect(second.store.getState().history).toEqual({});
    expect(first.editingInstance).not.toBe(second.editingInstance);
  });

  it("shares confirmed line edits and undo, retaining the other view when one closes", async () => {
    const host = createMemoryHost();
    const { id } = await host.scripts.create({
      name: "Script", projectId: host.projectId,
      document: { sections: [{ id: "s", lines: [{ id: "line", text: "Hello", takes: [] }] }], cast: [] }
    });
    const first = createScriptInstance();
    const second = createScriptInstance();
    const left = attachScriptSession(first, host, id);
    const right = attachScriptSession(second, host, id);
    try {
      await Promise.all([left.ready, right.ready]);
      expect(left.isReady()).toBe(true);
      const current = (instance: typeof first) => instance.store.getState().scripts[id].sections[0].lines[0];
      first.store.getState().patchLine(id, "line", { text: "Typed" });
      await left.flush();
      expect(current(second).text).toBe("Typed");
      second.store.getState().undo(id);
      await right.flush();
      expect(current(first).text).toBe("Hello");
      first.store.getState().detachLiveSession(id);
      second.store.getState().appendTake(id, "line", {
        id: "take", assetId: "asset", durationMs: 1200, words: [],
        textSnapshot: "Hello", voiceSnapshot: null, createdAt: new Date().toISOString()
      });
      await right.flush();
      const checkpoint = await right.checkpoint();
      expect(checkpoint.revision).toBe(3);
      const saved = await host.scripts.get(id);
      expect(saved.document.sections[0].lines[0].takes[0]).toMatchObject({ id: "take", durationMs: 1200 });
      expect(current(first).takes).toHaveLength(0);
    } finally {
      left.dispose();
      right.dispose();
      host.dispose();
    }
  });
});
