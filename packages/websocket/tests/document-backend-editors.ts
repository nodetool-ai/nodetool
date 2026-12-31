import { expect } from "vitest";
import type { ServerHost } from "@nodetool-ai/editor-host-server";
import type { MemoryHost } from "@nodetool-ai/editor-host-memory";
import { createScriptInstance } from "@nodetool-ai/script-editor/store";
import { connectScript } from "@nodetool-ai/script-editor/sync";
import { createStoryboardInstance } from "@nodetool-ai/storyboard-editor/store";
import { connectStoryboard } from "@nodetool-ai/storyboard-editor/sync";

type Host = ServerHost | MemoryHost;

async function scriptJourney(host: Host, projectId: string) {
  const { id } = await host.scripts.create({
    name: "Dialogue",
    projectId,
    document: {
      sections: [{ id: "opening", lines: [{ id: "line", text: "Hello", takes: [] }] }],
      cast: []
    }
  });
  const primary = createScriptInstance();
  const other = createScriptInstance();
  const first = connectScript(primary, host, id);
  const second = connectScript(other, host, id);
  try {
    expect(await Promise.all([first.ready, second.ready])).toEqual(["ready", "ready"]);
    const state = primary.store.getState();
    const session = state.liveSessions[id];
    const remote = other.store.getState().liveSessions[id];
    const revisions = [session.getConfirmedRevision()];
    state.patchLine(id, "line", { text: "First" });
    expect(await primary.flush()).toMatchObject({ ok: true });
    revisions.push(session.getConfirmedRevision());
    await remote.reconcile();
    expect(other.store.getState().scripts[id].sections[0].lines[0].text).toBe("First");
    other.store.getState().patchLine(id, "line", { text: "Second" });
    expect(await other.flush()).toMatchObject({ ok: true });
    await session.reconcile();
    revisions.push(session.getConfirmedRevision());
    expect(primary.store.getState().scripts[id].sections[0].lines[0].text).toBe("Second");
    state.undo(id);
    expect(await primary.flush()).toMatchObject({ ok: true });
    revisions.push(session.getConfirmedRevision());
    await session.checkpoint({ saveType: "manual" });
    await first.dispose();
    const reopened = createScriptInstance();
    const next = connectScript(reopened, host, id);
    try {
      expect(await next.ready).toBe("ready");
      const loaded = reopened.store.getState();
      revisions.push(loaded.liveSessions[id].getConfirmedRevision());
      const text = loaded.scripts[id].sections[0].lines[0].text;
      expect(text).toBe("First");
      expect(revisions).toEqual([0, 1, 2, 3, 3]);
      return { text, revisions };
    } finally {
      await next.dispose();
    }
  } finally {
    await first.dispose();
    await second.dispose();
  }
}

async function storyboardJourney(host: Host, projectId: string) {
  const { id } = await host.storyboards.create({ name: "Shots", projectId });
  const primary = createStoryboardInstance();
  const other = createStoryboardInstance();
  const first = connectStoryboard(primary, host, id);
  const second = connectStoryboard(other, host, id);
  try {
    expect(await Promise.all([first.ready, second.ready])).toEqual(["ready", "ready"]);
    const state = primary.store.getState();
    const session = state.liveSessions[id];
    const remote = other.store.getState().liveSessions[id];
    const revisions = [session.getConfirmedRevision()];
    const shot = state.addShot(id);
    if (!shot) {
      throw new Error("Missing shot ID");
    }
    expect(await primary.flush()).toMatchObject({ ok: true });
    revisions.push(session.getConfirmedRevision());
    await remote.reconcile();
    expect(other.store.getState().boards[id].shots[0].id).toBe(shot);
    other.store.getState().updateShot(id, shot, { action: "Track the subject" });
    expect(await other.flush()).toMatchObject({ ok: true });
    await session.reconcile();
    revisions.push(session.getConfirmedRevision());
    expect(primary.store.getState().boards[id].shots[0].action).toBe("Track the subject");
    state.undo(id);
    expect(await primary.flush()).toMatchObject({ ok: true });
    revisions.push(session.getConfirmedRevision());
    await session.checkpoint({ saveType: "manual" });
    await first.dispose();
    const reopened = createStoryboardInstance();
    const next = connectStoryboard(reopened, host, id);
    try {
      expect(await next.ready).toBe("ready");
      const loaded = reopened.store.getState();
      revisions.push(loaded.liveSessions[id].getConfirmedRevision());
      const { action, id: shotId } = loaded.boards[id].shots[0];
      expect(shotId).toBe(shot);
      expect(action).toBe("");
      expect(revisions).toEqual([1, 2, 3, 4, 4]);
      return { action, revisions };
    } finally {
      await next.dispose();
    }
  } finally {
    await first.dispose();
    await second.dispose();
  }
}

export async function exerciseScriptEditors(host: Host, projectId: string) {
  return {
    script: await scriptJourney(host, projectId),
    storyboard: await storyboardJourney(host, projectId)
  };
}
