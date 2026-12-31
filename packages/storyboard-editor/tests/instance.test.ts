import { describe, expect, it } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createStoryboardInstance, attachStoryboardSession } from "../src/index.js";

describe("Storyboard instances", () => {
  it("isolates board state, render preferences and shot selection", () => {
    const first = createStoryboardInstance();
    const second = createStoryboardInstance();
    for (const instance of [first, second]) {
      instance.store.getState().ensureBoard("one");
    }
    const left = first.store.getState();
    left.addShot("one");
    first.view.getState().setStillsOnly(true);
    first.renderPrefs.getState().setClipResolution("test");
    expect(second.store.getState().boards.one.shots).toEqual([]);
    expect(second.store.getState().boards.one.activeShotId).toBeNull();
    expect(second.view.getState().stillsOnly).toBe(false);
    expect(second.renderPrefs.getState().clipResolution).not.toBe("test");
  });

  it("synchronizes shot order and actions while keeping selection local", async () => {
    const host = createMemoryHost();
    const { id } = await host.storyboards.create({ name: "Board", projectId: host.projectId });
    const first = createStoryboardInstance();
    const second = createStoryboardInstance();
    const left = attachStoryboardSession(first, host, id);
    const right = attachStoryboardSession(second, host, id);
    try {
      await Promise.all([left.ready, right.ready]);
      expect(left.isReady()).toBe(true);
      const firstShot = first.store.getState().addShot(id);
      const next = first.store.getState().addShot(id);
      if (!firstShot || !next) {
        throw new Error("Missing shot ID");
      }
      await left.flush();
      second.store.getState().selectShot(id, firstShot);
      first.store.getState().selectShot(id, next);
      first.store.getState().reorderShots(id, [next, firstShot]);
      await left.flush();
      expect(second.store.getState().boards[id].shots.map((shot) => shot.id)).toEqual([next, firstShot]);
      expect(second.store.getState().boards[id].activeShotId).toBe(firstShot);
      second.store.getState().updateShot(id, firstShot, { action: "Track the subject" });
      await right.flush();
      expect(first.store.getState().boards[id].shots[1].action).toBe("Track the subject");
      first.store.getState().undo(id);
      await left.flush();
      const checkpoint = await left.checkpoint();
      expect(checkpoint.revision).toBe(6);
      const saved = await host.storyboards.get(id);
      expect(saved.document.shots[1]).toMatchObject({ action: "", id: firstShot });
    } finally {
      left.dispose();
      right.dispose();
      host.dispose();
    }
  });
});
