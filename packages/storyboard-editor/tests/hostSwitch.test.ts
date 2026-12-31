import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { DraftConnection, DraftSyncOptions, DraftWatcher } from "@nodetool-ai/editor-kit/documentSync";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createStoryboardInstance, connectStoryboard, StoryboardEditor } from "../src/index.js";

const id = "shared-id";

async function setup(secondTitle?: string) {
  const first = createMemoryHost();
  const second = createMemoryHost();
  const instance = createStoryboardInstance();
  const connections: DraftConnection[] = [];
  onTestFinished(async () => {
    await Promise.all(connections.map((connection) => connection.dispose()));
    first.dispose();
    second.dispose();
  });
  await first.storyboards.create({ id, name: "First private draft", projectId: first.projectId });
  if (secondTitle) {
    await second.storyboards.create({ id, name: secondTitle, projectId: second.projectId });
  }
  function mount(host: CoreHost, options?: DraftSyncOptions) {
    const connection = connectStoryboard(instance, host, id, options);
    connections.push(connection);
    return connection;
  }
  return { first, second, instance, mount };
}

describe("Storyboard host ownership", () => {
  it("does not render a foreign draft in a layout before the new host opens", async () => {
    const { first, second, instance, mount } = await setup();
    const initial = mount(first, { live: false });
    expect(await initial.ready).toBe("ready");
    await initial.dispose();
    const render = (host: CoreHost) => renderToStaticMarkup(createElement(StoryboardEditor, {
      host, documentId: id, instance,
      slots: { layout: ({ instance: current }) => current.store.getState().boards[id]?.title }
    }));
    expect(render(first)).toContain("First private draft");
    expect(render(second)).not.toContain("First private draft");
  });

  it("uses the live snapshot on a writable host with no draft port", async () => {
    const { first, instance, mount } = await setup();
    const mounted = mount({ ...first, storyboards: undefined });
    expect(await mounted.ready).toBe("ready");
    expect(instance.store.getState().boards[id]?.title).toBe("First private draft");
    instance.store.getState().setTitle(id, "Live edit");
    expect((await instance.flush()).ok).toBe(true);
    expect((await first.storyboards.get(id)).name).toBe("Live edit");
  });

  it.each([true, false])("creates a fresh document on a different host (previous live-only=%s)", async (liveOnly) => {
    const { first, second, instance, mount } = await setup();
    const initial = liveOnly
      ? mount({ ...first, readOnly: true, storyboards: undefined })
      : mount(first, { live: false });
    expect(await initial.ready).toBe("ready");
    expect(instance.store.getState().boards[id].title).toBe("First private draft");
    await initial.dispose();
    const mounted = mount(second, { live: liveOnly });
    expect(await mounted.ready).toBe("ready");
    expect((await second.storyboards.get(id)).name).toBe("Untitled storyboard");
    expect(instance.store.getState().boards[id].title).toBe("");
  });

  it("never undoes the first host's edits in a second detached document", async () => {
    const { first, second, instance, mount } = await setup("Shared title");
    const initial = mount(first, { live: false });
    expect(await initial.ready).toBe("ready");
    instance.store.getState().setTitle(id, "Shared title");
    await initial.dispose();
    expect(await mount(second, { live: false }).ready).toBe("ready");
    instance.store.getState().undo(id);
    expect((await instance.flush()).ok).toBe(true);
    expect((await second.storyboards.get(id)).name).toBe("Shared title");
  });

  it("ignores an old host's late merge after its final save failed", async () => {
    const { first, second, instance, mount } = await setup("First private draft");
    let watcher!: DraftWatcher;
    const original = mount(first, {
      live: false,
      watchDraft: (_id, subscriber) => {
        watcher = subscriber;
        return () => {};
      }
    });
    expect(await original.ready).toBe("ready");
    instance.store.getState().setTitle(id, "Local draft");
    const remote = { ...await first.storyboards.get(id), name: "Remote private title", updatedAt: "remote" };
    const incoming = Promise.withResolvers<typeof remote>();
    vi.spyOn(first.storyboards, "get").mockReturnValueOnce(incoming.promise);
    vi.spyOn(first.storyboards, "update").mockRejectedValueOnce(new Error("offline"));
    watcher.merge({ updatedAt: remote.updatedAt, ops: [{ op: "setStoryboardMeta", name: remote.name }] });
    await original.dispose();
    expect(await mount(second, { live: false }).ready).toBe("ready");
    incoming.resolve(remote);
    await incoming.promise;
    expect((await instance.flush()).ok).toBe(true);
    expect((await second.storyboards.get(id)).name).toBe("First private draft");
  });

  it.each([true, false])("drains both edits before switching hosts (live=%s)", async (live) => {
    const { first, second, instance, mount } = await setup("Second");
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    if (live) {
      const apply = first.documents.applyOp;
      vi.spyOn(first.documents, "applyOp").mockImplementationOnce(async (input) => {
        started.resolve();
        await gate.promise;
        return apply(input);
      });
    } else {
      const update = first.storyboards.update;
      vi.spyOn(first.storyboards, "update").mockImplementationOnce(async (input) => {
        started.resolve();
        await gate.promise;
        return update(input);
      });
    }
    const original = mount(first, { live });
    expect(await original.ready).toBe("ready");
    instance.store.getState().setTitle(id, "Saving");
    const saving = instance.flush();
    await started.promise;
    instance.store.getState().setTitle(id, "Last edit");
    const closing = original.dispose();
    const replacement = mount(second, { live });
    await Promise.resolve();
    gate.resolve();
    await Promise.all([saving, closing]);
    expect(await replacement.ready).toBe("ready");
    expect((await first.storyboards.get(id)).name).toBe("Last edit");
    const next = await second.storyboards.get(id);
    expect(next.name).toBe("Second");
    const state = instance.store.getState();
    expect(state.boards[id].title).toBe("Second");
    expect(state.serverRevisions[id]).toBe(next.updatedAt);
  });
});
