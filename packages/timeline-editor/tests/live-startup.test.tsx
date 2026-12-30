// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, afterAll, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import type { DraftWatcher } from "@nodetool-ai/editor-kit/documentSync";
import { makeSequence } from "@nodetool-ai/timeline";
import { createTimelineInstance, TimelineEditor } from "../src/index.js";
import type { TimelineServices } from "../src/services.js";

beforeAll(() => {
  vi.stubGlobal("fetch", async (input: string | URL) => {
    if (!new URL(String(input)).pathname.endsWith("/timeline.wasm")) {
      throw new Error("Unexpected request: " + input);
    }
    return new Response(await readFile(resolve(import.meta.dirname, "../../document-cores-wasm/wasm/timeline.wasm")));
  });
});
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

const initial = makeSequence({ id: "cut", width: 1920, updatedAt: "2026-01-01T00:00:00.000Z" });
const newer = { ...initial, width: 1280, updatedAt: "2026-01-01T00:00:01.000Z" };

async function openWhileLoading(services: TimelineServices = {}) {
  const host = createMemoryHost({
    documents: [{ id: "cut", kind: "timeline", document: newer, revision: 1, updatedAt: newer.updatedAt }]
  });
  const ref = { kind: "timeline" as const, id: "cut", userId: host.userId };
  const current = await host.documents.getSnapshot(ref);
  const snapshot = Promise.withResolvers<typeof current>();
  const read = vi.spyOn(host.documents, "getSnapshot").mockImplementationOnce(() => snapshot.promise);
  const release = vi.fn();
  const subscribe = host.documents.subscribe;
  vi.spyOn(host.documents, "subscribe").mockImplementation((...args) => {
    const stop = subscribe(...args);
    return () => { release(); stop(); };
  });
  let watcher: DraftWatcher | undefined;
  const stopWatching = vi.fn();
  const instance = createTimelineInstance({
    getSequence: vi.fn().mockResolvedValue(newer),
    watchDraft: (_, observer) => { watcher = observer; return stopWatching; },
    ...services
  });
  const view = render(
    <TimelineEditor host={host} documentId="cut" instance={instance} sequence={initial} live
      slots={{ layout: ({ error }) => <output>{error?.message ?? "Editing"}</output> }} />
  );
  expect(read).toHaveBeenCalledOnce();
  if (!watcher) {
    throw new Error("Missing timeline watcher");
  }
  const listener = watcher;
  await act(async () => listener.reload());
  expect(instance.doc.getState().baseUpdatedAt).toBe(newer.updatedAt);
  expect(instance.doc.getState().width).toBe(newer.width);
  const finish = async () => {
    await act(async () => {
      snapshot.resolve({ ...current, document: initial, revision: 0, updatedAt: initial.updatedAt });
      await snapshot.promise;
    });
  };
  return { host, view, read, ref, doc: instance.doc, finish, release, stopWatching, current, listener };
}

it("starts from the latest revision when a reload beats the initial live snapshot", async () => {
  const { host, view, doc, finish, ref } = await openWhileLoading();
  try {
    expect(view.queryByText("Editing")).toBeNull();
    await finish();
    await waitFor(() => expect(doc.getState().liveSession).toBeTruthy());
    expect(view.getByText("Editing")).toBeTruthy();
    expect(doc.getState()).toMatchObject({ width: newer.width, liveRevision: 1 });
    await act(async () => {
      doc.getState().addTrack("video", "After reload");
      await doc.getState().liveSession?.flush();
    });
    await expect(host.documents.getSnapshot(ref)).resolves.toMatchObject({
      revision: 2, document: { width: newer.width, tracks: [expect.objectContaining({ name: "After reload" })] }
    });
    expect(host.errors).toHaveLength(0);
  } finally {
    view.unmount();
    host.dispose();
  }
});

it("keeps local edits and the detached writer while an obsolete snapshot finishes", async () => {
  const updateSequence = vi.fn(async () => ({ updatedAt: "2026-01-01T00:00:02.000Z" }));
  const { host, view, doc, finish, read, release } = await openWhileLoading({ updateSequence });
  try {
    act(() => { doc.getState().addTrack("video", "Local"); });
    await finish();
    await waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(read).toHaveBeenCalledOnce();
    expect(doc.getState().liveSession).toBeNull();
    expect(doc.getState().tracks[0].name).toBe("Local");
    expect(doc.temporal.getState().pastStates).toHaveLength(1);
    await doc.sync.save?.("cut");
    expect(updateSequence).toHaveBeenCalledWith(expect.objectContaining({
      baseUpdatedAt: newer.updatedAt,
      document: expect.objectContaining({ tracks: [expect.objectContaining({ name: "Local" })] })
    }));
  } finally {
    view.unmount();
    host.dispose();
  }
});

it("keeps a programmatic edit made before the live writer is ready", async () => {
  const { host, view, read, doc, finish } = await openWhileLoading();
  try {
    act(() => { doc.getState().addTrack("video", "Incoming take"); });
    await finish();
    expect(await view.findByText(/unsaved changes/i)).toBeTruthy();
    expect(read).toHaveBeenCalledOnce();
    expect(doc.getState().liveSession).toBeNull();
    expect(doc.getState().tracks[0].name).toBe("Incoming take");
    expect(doc.temporal.getState().pastStates).toHaveLength(1);
  } finally {
    view.unmount();
    host.dispose();
  }
});

it("releases a second pending read on unmount without reattaching it", async () => {
  const { host, view, read, doc, finish, release, stopWatching, current } = await openWhileLoading();
  const pending = Promise.withResolvers<typeof current>();
  read.mockImplementationOnce(() => pending.promise);
  try {
    await finish();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(release).toHaveBeenCalledOnce();
    view.unmount();
    expect(stopWatching).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledTimes(2);
    pending.resolve(current);
    await act(async () => { await pending.promise; });
    expect(doc.getState().sequenceId).toBeNull();
    expect(doc.getState().liveSession).toBeNull();
    expect(host.errors).toHaveLength(0);
  } finally {
    host.dispose();
  }
});

it("shows a failed refresh instead of waiting forever or restoring the stale snapshot", async () => {
  const { host, view, read, doc, finish, release } = await openWhileLoading();
  const error = new Error("Timeline is unavailable");
  read.mockRejectedValueOnce(error);
  try {
    await finish();
    expect(await view.findByText(error.message)).toBeTruthy();
    expect(doc.getState().width).toBe(newer.width);
    expect(doc.getState().liveSession).toBeNull();
    expect(release).toHaveBeenCalledTimes(2);
    expect(host.errors).toEqual([{ error, context: "timeline-session" }]);
  } finally {
    view.unmount();
    host.dispose();
  }
});

it("keeps the newest reload and bounds retries if the baseline moves again", async () => {
  const latest = { ...newer, width: 900, updatedAt: "2026-01-01T00:00:02.000Z" };
  const getSequence = vi.fn().mockResolvedValueOnce(newer).mockResolvedValueOnce(latest);
  const { host, view, read, doc, finish, current, listener } = await openWhileLoading({ getSequence });
  const refresh = Promise.withResolvers<typeof current>();
  read.mockImplementationOnce(() => refresh.promise);
  try {
    await finish();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await act(async () => listener.reload());
    await act(async () => {
      refresh.resolve(current);
      await refresh.promise;
    });
    expect(await view.findByText(/changed again while opening/i)).toBeTruthy();
    expect(doc.getState()).toMatchObject({
      liveSession: null, width: latest.width, baseUpdatedAt: latest.updatedAt
    });
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    host.dispose();
  }
});
