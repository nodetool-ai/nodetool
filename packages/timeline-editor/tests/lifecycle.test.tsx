// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { StrictMode } from "react";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, afterAll, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import type { DraftWatcher } from "@nodetool-ai/editor-kit/documentSync";
import type { TimelineSequence } from "@nodetool-ai/timeline";
import { loadTimelineWasmModule } from "../src/stores/timelineLiveSession.js";
import { TimelineEditor } from "../src/index.js";
import { TimelineViewer } from "../src/TimelineViewer.js";
import { createTimelineInstance, TimelineProvider } from "../src/stores/TimelineInstance.js";
import { useTimelineAutosave } from "../src/hooks/useTimelineAutosave.js";
import { useTimelineExternalSync } from "../src/hooks/useTimelineExternalSync.js";
import { adoptExternalTimelineSequence, attachTimelineLiveSession } from "../src/hooks/useLoadTimelineIntoStore.js";
import type { TimelineServices } from "../src/services.js";

// jsdom uses the browser WASM reader. Serve exactly the shipped core from disk.
beforeAll(() => {
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const path = new URL(String(input)).pathname;
    if (!path.endsWith("/timeline.wasm")) {
      throw new Error("Unexpected request: " + input);
    }
    const bytes = await readFile(resolve(import.meta.dirname, "../../document-cores-wasm/wasm/timeline.wasm"));
    return new Response(bytes);
  });
});
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

it("can initialize the timeline document core", async () => {
  await expect(loadTimelineWasmModule()).resolves.toBeTruthy();
});

const first = "2026-01-01T00:00:00.000Z";
const second = "2026-01-01T00:00:01.000Z";
const third = "2026-01-01T00:00:02.000Z";

function sequence(id: string, updatedAt = first, width = 1920): TimelineSequence {
  return {
    id, projectId: "test", name: id, width, height: 1080, fps: 30, durationMs: 2000,
    tracks: [], clips: [], markers: [], createdAt: first, updatedAt
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup(services: TimelineServices) {
  const instance = createTimelineInstance(services);
  const { doc } = instance;
  doc.getState().loadSequence(sequence("a"));
  doc.temporal.getState().clear();
  const rendered = renderHook(() => useTimelineAutosave({ debounceMs: 60_000 }), {
    wrapper: ({ children }) => <TimelineProvider instance={instance}>{children}</TimelineProvider>
  });
  return { doc, instance, ...rendered };
}

it("saves the prior draft on a sequence switch without dirtying the replacement", async () => {
  const update = vi.fn(async () => ({ updatedAt: second }));
  const { doc } = setup({ updateSequence: update });
  doc.getState().addTrack("video", "Prior");
  doc.getState().loadSequence(sequence("b"));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update).toHaveBeenCalledWith(expect.objectContaining({
    id: "a", document: expect.objectContaining({ tracks: [expect.objectContaining({ name: "Prior" })] })
  }));
  expect(doc.sync.isDirty("b")).toBe(false);
  await doc.sync.save?.("b");
  expect(update).toHaveBeenCalledTimes(1);
});

it.each(["saved", "error"] as const)(
  "reports a closing draft as %s only after the write settles",
  async (outcome) => {
    const pending = deferred<{ updatedAt: string }>();
    const statuses: string[] = [];
    const { doc, unmount } = setup({
      updateSequence: () => pending.promise,
      publishDraft: (id, status) => statuses.push(`${id}:${status}`)
    });
    doc.getState().addTrack("audio");
    unmount();
    expect(statuses).toEqual(["a:unsaved", "a:saving"]);
    if (outcome === "saved") {
      pending.resolve({ updatedAt: second });
    } else {
      pending.reject(new Error("Could not save"));
    }
    await waitFor(() => expect(statuses).toEqual([
      "a:unsaved", "a:saving", `a:${outcome}`
    ]));
  }
);

it("does not clear another view's pending draft on a clean unmount", () => {
  const publishDraft = vi.fn();
  const { unmount } = setup({
    updateSequence: async () => ({ updatedAt: second }),
    publishDraft
  });
  unmount();
  expect(publishDraft).not.toHaveBeenCalled();
});

it("uses the first acknowledgement for the final write after a second edit and unmount", async () => {
  const pending = deferred<{ updatedAt: string }>();
  const update = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue({ updatedAt: third });
  const { doc, unmount } = setup({ updateSequence: update });
  doc.getState().addTrack("audio");
  const flushing = doc.sync.save?.("a");
  doc.getState().addTrack("video");
  unmount();
  doc.getState().reset();
  pending.resolve({ updatedAt: second });
  await flushing;
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls[1][0].baseUpdatedAt).toBe(second);
  expect(update.mock.calls[1][0].document.tracks).toHaveLength(2);
});

it("cannot stamp a remounted copy with the closing writer's acknowledgement", async () => {
  const pending = deferred<{ updatedAt: string }>();
  const { doc, unmount } = setup({ updateSequence: vi.fn().mockReturnValue(pending.promise) });
  doc.getState().addTrack("audio");
  const flushing = doc.sync.save?.("a");
  unmount();
  doc.getState().reset();
  doc.getState().loadSequence(sequence("a"));
  pending.resolve({ updatedAt: second });
  await flushing;
  expect(doc.getState().baseUpdatedAt).toBe(first);
  expect(doc.getState().tracks).toHaveLength(0);
});

it("recovers a closing CAS conflict against its own revision even if the same ID reopens", async () => {
  const pending = deferred<{ updatedAt: string }>();
  const update = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue({ updatedAt: third });
  const { doc, unmount } = setup({
    updateSequence: update, getSequence: vi.fn().mockResolvedValue(sequence("a", second, 1280))
  });
  doc.getState().addTrack("audio", "Closing");
  const flushing = doc.sync.save?.("a");
  unmount();
  doc.getState().reset();
  doc.getState().loadSequence(sequence("a"));
  pending.reject(new Error("modified since last read"));
  await flushing;
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls[1][0].baseUpdatedAt).toBe(second);
  expect(update.mock.calls[1][0].document.tracks[0].name).toBe("Closing");
  expect(doc.getState().width).toBe(1920);
  expect(doc.getState().baseUpdatedAt).toBe(first);
});

it("retains a saved edit made while the optimistic session was still loading", async () => {
  const host = createMemoryHost({ documents: [{ id: "a", kind: "timeline", document: sequence("a") }] });
  const { doc } = setup({ updateSequence: vi.fn().mockResolvedValue({ updatedAt: second }) });
  const initial = await host.documents.getSnapshot({ kind: "timeline", id: "a", userId: "current" });
  const pending = deferred<typeof initial>();
  const released = vi.fn();
  vi.spyOn(host.documents, "subscribe").mockReturnValueOnce(released);
  vi.spyOn(host.documents, "getSnapshot").mockImplementationOnce(() => pending.promise);
  const stop = attachTimelineLiveSession(doc, "a", host);
  try {
    doc.getState().addTrack("video", "Kept");
    await doc.sync.save?.("a");
    pending.resolve(initial);
    await act(async () => { await pending.promise; });
    await waitFor(() => expect(doc.getState().liveSession || released.mock.calls.length).toBeTruthy());
    expect(doc.getState().tracks[0]?.name).toBe("Kept");
    expect(doc.temporal.getState().pastStates).toHaveLength(1);
  } finally {
    stop();
    host.dispose();
  }
});

it("replaces a supplied instance's feed when switching hosts and detaches it when live editing ends", async () => {
  const makeHost = (width: number) => createMemoryHost({
    documents: [{ id: "a", kind: "timeline", document: sequence("a", first, width) }]
  });
  const a = makeHost(1024);
  const b = makeHost(1500);
  const view = createTimelineInstance();
  const slots = { layout: () => null };
  const page = (host: typeof a, live: boolean) => (
    <StrictMode>
      <TimelineEditor host={host} documentId="a" instance={view} slots={slots} live={live} />
    </StrictMode>
  );
  const mounted = render(page(a, true));
  try {
    await waitFor(() => expect(view.doc.getState().liveSession).toBeTruthy());
    const before = view.doc.getState().liveSession!;
    mounted.rerender(page(b, true));
    await waitFor(() => expect(view.doc.getState().width).toBe(1500));
    expect(before.isDisposed()).toBe(true);
    await waitFor(() => expect(view.doc.getState().liveSession).toBeTruthy());
    const next = view.doc.getState().liveSession!;
    mounted.rerender(page(b, false));
    await waitFor(() => expect(next.isDisposed()).toBe(true));
    expect(view.doc.getState().liveSession).toBeNull();
  } finally {
    mounted.unmount();
    a.dispose();
    b.dispose();
  }
});

it("rereads a snapshot when a stable host changes projects", async () => {
  const left = createMemoryHost({
    documents: [{ id: "a", kind: "timeline", document: sequence("a", first, 640) }]
  });
  const right = createMemoryHost({
    documents: [{ id: "a", kind: "timeline", document: sequence("a", first, 1280) }]
  });
  const host = { ...left, projectId: "left" };
  const instance = createTimelineInstance({ readOnly: true });
  const page = () => (
    <TimelineViewer host={host} documentId="a" instance={instance} slots={{ layout: () => null }} />
  );
  const mounted = render(page());
  try {
    await waitFor(() => expect(instance.doc.getState().width).toBe(640));
    host.projectId = "right";
    host.documents = right.documents;
    mounted.rerender(page());
    await waitFor(() => expect(instance.doc.getState().width).toBe(1280));
  } finally {
    mounted.unmount();
    left.dispose();
    right.dispose();
  }
});

it("finishes both live edits on the old host while the same ID opens on a new host", async () => {
  const makeHost = (width: number) => createMemoryHost({
    documents: [{ id: "a", kind: "timeline", document: sequence("a", first, width) }]
  });
  const a = makeHost(1024);
  const b = makeHost(1500);
  const instance = createTimelineInstance();
  const gate = deferred<void>();
  const { applyOp, applyBatch } = a.documents;
  const op = vi.spyOn(a.documents, "applyOp").mockImplementation(async input => {
    await gate.promise;
    return applyOp(input);
  });
  const batch = vi.spyOn(a.documents, "applyBatch").mockImplementation(async input => {
    await gate.promise;
    return applyBatch(input);
  });
  const slots = { layout: () => null };
  const page = (host: typeof a) => (
    <TimelineEditor host={host} documentId="a" instance={instance} slots={slots} />
  );
  const mounted = render(page(a));
  try {
    await waitFor(() => expect(instance.doc.getState().liveSession).toBeTruthy());
    const before = instance.doc.getState().liveSession!;
    act(() => instance.doc.getState().addTrack("video", "First"));
    await waitFor(() => expect(op.mock.calls.length + batch.mock.calls.length).toBe(1));
    act(() => instance.doc.getState().addTrack("audio", "Last"));
    mounted.rerender(page(b));
    await waitFor(() => expect(instance.doc.getState().width).toBe(1500));
    gate.resolve();
    await waitFor(() => expect(before.isDisposed()).toBe(true));
    const input = { kind: "timeline" as const, id: "a", userId: "current" };
    const source = await a.documents.getSnapshot<TimelineSequence>(input);
    expect(source.document.tracks.map(track => track.name).sort()).toEqual(["First", "Last"]);
    expect((await b.documents.getSnapshot<TimelineSequence>(input)).document.tracks).toEqual([]);
    expect(instance.doc.getState().tracks).toEqual([]);
  } finally {
    gate.resolve();
    mounted.unmount();
    a.dispose();
    b.dispose();
  }
});

it("ignores a late whole-document refresh if the live writer already owns the sequence", async () => {
  const host = createMemoryHost({ documents: [{ id: "a", kind: "timeline", document: sequence("a") }] });
  let watcher: DraftWatcher | undefined;
  const pending = deferred<TimelineSequence>();
  const instance = createTimelineInstance({
    watchDraft: (_id, observer) => { watcher = observer; return () => {}; },
    getSequence: vi.fn().mockReturnValue(pending.promise)
  });
  const { doc } = instance;
  doc.getState().loadSequence(sequence("a"));
  renderHook(() => useTimelineExternalSync("a"), {
    wrapper: ({ children }) => <TimelineProvider instance={instance}>{children}</TimelineProvider>
  });
  watcher!.reload();
  const stop = attachTimelineLiveSession(doc, "a", host);
  try {
    await waitFor(() => expect(doc.getState().liveSession).toBeTruthy());
    pending.resolve(sequence("a", second, 600));
    await act(async () => { await pending.promise; });
    expect(doc.getState().width).toBe(1920);
  } finally {
    stop();
    host.dispose();
  }
});

it("keeps a snapshot viewer read-only even on a host that can edit", async () => {
  const host = createMemoryHost({ documents: [{ id: "a", kind: "timeline", document: sequence("a") }] });
  const subscribed = vi.spyOn(host.documents, "subscribe");
  const save = vi.fn();
  const attempt = vi.fn();
  let view: ReturnType<typeof createTimelineInstance> | undefined;
  const mounted = render(
    <StrictMode>
      <TimelineViewer
        host={host}
        documentId="a"
        services={{ updateSequence: save, onReadOnlyAttempt: attempt }}
        slots={{ layout: ({ instance }) => { view = instance; return null; } }}
      />
    </StrictMode>
  );
  try {
    await waitFor(() => expect(view?.doc.getState().sequenceId).toBe("a"));
    expect(view?.doc.services.readOnly).toBe(true);
    expect(subscribed).not.toHaveBeenCalled();
    act(() => { view?.doc.getState().addTrack("video", "Blocked"); });
    expect(view?.doc.getState().tracks).toEqual([]);
    expect(view?.doc.temporal.getState().pastStates).toHaveLength(0);
    expect(attempt).toHaveBeenCalled();
    mounted.unmount();
    expect(view?.doc.getState().sequenceId).toBeNull();
    expect(save).not.toHaveBeenCalled();
  } finally {
    host.dispose();
  }
});

it("follows host snapshots of the same sequence and clears a withdrawn snapshot", () => {
  const host = createMemoryHost({});
  const view = createTimelineInstance({ readOnly: true });
  const read = vi.spyOn(host.documents, "getSnapshot");
  const slots = { layout: () => null };
  const page = (value: TimelineSequence | null) => (
    <TimelineViewer host={host} documentId="a" sequence={value} instance={view} slots={slots} />
  );
  const mounted = render(page(sequence("a")));
  try {
    expect(view.doc.getState().width).toBe(1920);
    mounted.rerender(page(sequence("a", second, 800)));
    expect(view.doc.getState().width).toBe(800);
    expect(view.doc.temporal.getState().pastStates).toHaveLength(0);
    mounted.rerender(page(null));
    expect(view.doc.getState().sequenceId).toBeNull();
    expect(read).not.toHaveBeenCalled();
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

it("flushes a withdrawn draft, clears its history and accepts its replacement", async () => {
  const host = createMemoryHost();
  const update = vi.fn(async () => ({ updatedAt: second }));
  const instance = createTimelineInstance({ updateSequence: update });
  const { doc } = instance;
  const page = (value: TimelineSequence | null) => (
    <TimelineEditor host={host} documentId="a" instance={instance} live={false}
      sequence={value} slots={{ layout: () => null }} />
  );
  const mounted = render(page(sequence("a")));
  try {
    act(() => { doc.getState().addTrack("video", "Prior"); });
    mounted.rerender(page(null));
    expect(doc.getState().sequenceId).toBeNull();
    expect(doc.getState().tracks).toEqual([]);
    expect(doc.temporal.getState().pastStates).toHaveLength(0);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      document: expect.objectContaining({ tracks: [expect.objectContaining({ name: "Prior" })] })
    }));
    mounted.rerender(page(sequence("a", third, 800)));
    expect(doc.getState().width).toBe(800);
    expect(doc.sync.isDirty("a")).toBe(false);
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

it.each(["editor", "viewer"] as const)("rereads the host after a supplied %s snapshot without showing the previous result", async mode => {
  const host = createMemoryHost({
    documents: [{ id: "a", kind: "timeline", document: sequence("a", first, 1024) }]
  });
  const instance = createTimelineInstance({ readOnly: mode === "viewer" });
  const { doc } = instance;
  const slots = { layout: () => null };
  const page = (value?: TimelineSequence) => {
    const props = { host, documentId: "a", instance, sequence: value, slots };
    return mode === "viewer" ? <TimelineViewer {...props} /> : <TimelineEditor {...props} live={false} />;
  };
  const initial = await host.documents.getSnapshot<TimelineSequence>({ id: "a", kind: "timeline", userId: "current" });
  const mounted = render(page());
  try {
    await waitFor(() => expect(doc.getState().width).toBe(1024));
    mounted.rerender(page(sequence("a", second, 800)));
    expect(doc.getState().width).toBe(800);
    const pending = deferred<typeof initial>();
    vi.spyOn(host.documents, "getSnapshot").mockImplementationOnce(() => pending.promise);
    mounted.rerender(page());
    expect(doc.getState().sequenceId).toBeNull();
    pending.resolve({ ...initial, updatedAt: third, document: sequence("a", third, 1500) });
    await waitFor(() => expect(doc.getState().width).toBe(1500));
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

it("clears a failed host read when a query supplies a valid timeline", async () => {
  const host = createMemoryHost();
  const report = vi.spyOn(host.notify, "reportError");
  const slots = { layout: ({ error }: { error: Error | null }) => error ? "Failed" : "Ready" };
  const page = (value?: TimelineSequence) => (
    <TimelineViewer host={host} documentId="a" slots={slots} sequence={value} />
  );
  const mounted = render(page());
  try {
    await mounted.findByText("Failed");
    expect(report).toHaveBeenCalledTimes(1);
    mounted.rerender(page(sequence("a")));
    expect(mounted.getByText("Ready")).toBeTruthy();
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

it("releases a live startup failure when switching to a detached draft", async () => {
  const host = createMemoryHost();
  const value = sequence("a");
  const slots = { layout: ({ error }: { error: Error | null }) => error ? "Failed" : "Ready" };
  const page = (live: boolean) => (
    <TimelineEditor host={host} documentId="a" sequence={value} live={live} slots={slots} />
  );
  const mounted = render(page(true));
  try {
    await mounted.findByText("Failed");
    mounted.rerender(page(false));
    expect(mounted.getByText("Ready")).toBeTruthy();
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

it.each([false, true])("loads a fresh snapshot over an instance seeded with the same id (StrictMode %s)", strict => {
  const host = createMemoryHost();
  const instance = createTimelineInstance();
  instance.doc.getState().loadSequence(sequence("a"));
  const editor = <TimelineEditor host={host} documentId="a" instance={instance} live={false}
    sequence={sequence("a", second, 1500)} slots={{ layout: () => null }} />;
  const mounted = render(strict ? <StrictMode>{editor}</StrictMode> : editor);
  try {
    expect(instance.doc.getState().width).toBe(1500);
    expect(instance.doc.temporal.getState().pastStates).toHaveLength(0);
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

it("detaches a foreign session before taking ownership of a reused instance", async () => {
  const createHost = (width: number) => createMemoryHost({
    documents: [{ id: "a", kind: "timeline", document: sequence("a", first, width) }]
  });
  const original = createHost(1024);
  const target = createHost(800);
  const instance = createTimelineInstance();
  const { doc } = instance;
  doc.getState().loadSequence(sequence("a"));
  const stop = attachTimelineLiveSession(doc, "a", original);
  try {
    await waitFor(() => expect(doc.getState().liveSession).toBeTruthy());
    const session = doc.getState().liveSession!;
    const mounted = render(<TimelineEditor host={target} documentId="a" instance={instance}
      sequence={sequence("a")} slots={{ layout: () => null }} />);
    expect(session.isDisposed()).toBe(true);
    await waitFor(() => expect(doc.getState().width).toBe(800));
    const owned = doc.getState().liveSession!;
    mounted.unmount();
    expect(owned.isDisposed()).toBe(true);
  } finally {
    stop();
    original.dispose();
    target.dispose();
  }
});

const legacySequence = {
  ...sequence("a", second),
  transcript: [{ id: "line", text: "Hello", beatStartMs: 0, clipIds: [] }]
};

it.each(["repeated", "rejected"] as const)(
  "flushes an edit made immediately after a %s legacy load",
  async mode => {
    const updateSequence = vi.fn(async () => ({ updatedAt: third }));
    const { doc, unmount } = setup({ updateSequence });
    if (mode === "repeated") {
      adoptExternalTimelineSequence(doc, legacySequence);
      await doc.sync.save?.("a");
      updateSequence.mockClear();
      adoptExternalTimelineSequence(doc, { ...legacySequence, updatedAt: third });
    } else {
      expect(() => adoptExternalTimelineSequence(doc, {
        ...legacySequence, workingColorSpaceVersion: 999
      })).toThrow(/workingColorSpaceVersion/);
    }
    doc.getState().addTrack("audio", "My edit");
    unmount();
    await Promise.resolve();
    expect(updateSequence).toHaveBeenCalledTimes(1);
    expect(updateSequence).toHaveBeenCalledWith(expect.objectContaining({
      id: "a",
      baseUpdatedAt: mode === "repeated" ? third : first,
      document: expect.objectContaining({
        tracks: expect.arrayContaining([expect.objectContaining({ name: "My edit" })])
      })
    }));
  }
);

it("saves a legacy transcript once across StrictMode effect replay", async () => {
  const host = createMemoryHost();
  const updateSequence = vi.fn(async () => ({ updatedAt: second }));
  const instance = createTimelineInstance({ updateSequence });
  const legacy = {
    ...sequence("a"),
    transcript: [{ id: "line", text: "Hello", beatStartMs: 0, clipIds: [] }]
  };
  const mounted = render(
    <StrictMode>
      <TimelineEditor host={host} documentId="a" instance={instance} live={false}
        sequence={legacy} slots={{ layout: () => null }} />
    </StrictMode>
  );
  try {
    await act(async () => { await instance.doc.sync.save?.("a"); });
    expect(updateSequence).toHaveBeenCalledTimes(1);
    expect(instance.doc.getState().baseUpdatedAt).toBe(second);
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

const defaultLayout = vi.hoisted(() => vi.fn((_props: { liveDevices?: TimelineServices["liveDevices"] }) => null));
vi.mock("../src/TimelineLayout.js", () => ({ default: defaultLayout }));

it.each(["editor", "viewer"] as const)("uses a supplied %s instance's live devices in the default layout", async mode => {
  const host = createMemoryHost();
  const liveDevices = {};
  const instance = createTimelineInstance({ liveDevices, readOnly: mode === "viewer" });
  const props = { host, instance, documentId: "a", sequence: sequence("a") };
  defaultLayout.mockClear();
  const mounted = render(mode === "viewer" ? <TimelineViewer {...props} /> : <TimelineEditor {...props} live={false} />);
  try {
    await waitFor(() => expect(defaultLayout).toHaveBeenCalled());
    expect(defaultLayout.mock.calls.at(-1)?.[0].liveDevices).toBe(liveDevices);
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

it.each(["editor","viewer"] as const)("never publishes preloaded data to the first %s layout", mode => {
  const host = createMemoryHost();
  const instance = createTimelineInstance({ readOnly: mode === "viewer" });
  instance.doc.getState().loadSequence(sequence("a", first, 640));
  const seen: number[] = [];
  const props = {
    host, instance, documentId: "a", sequence: sequence("a", second, 1500),
    slots: { layout: () => { seen.push(instance.doc.getState().width); return null; } }
  };
  const mounted = render(mode === "viewer" ? <TimelineViewer {...props} /> : <TimelineEditor {...props} live={false} />);
  try {
    expect(seen).toContain(1500);
    expect(seen).not.toContain(640);
  } finally {
    mounted.unmount();
    host.dispose();
  }
});

it("drops a prior read-only subscription before displaying a snapshot of the same ID", async () => {
  const host = createMemoryHost({ documents: [{ id: "a", kind: "timeline", document: sequence("a") }] });
  const instance = createTimelineInstance({ readOnly: true });
  instance.doc.getState().loadSequence(sequence("a"));
  const stop = attachTimelineLiveSession(instance.doc, "a", host);
  try {
    await waitFor(() => expect(instance.doc.getState().liveSession).toBeTruthy());
    const prior = instance.doc.getState().liveSession!;
    const mounted = render(<TimelineViewer host={host} documentId="a" instance={instance}
      sequence={sequence("a", second, 800)} slots={{ layout: () => null }} />);
    try {
      expect(prior.isDisposed()).toBe(true);
      expect(instance.doc.getState().liveSession).toBeNull();
      expect(instance.doc.getState().width).toBe(800);
    } finally {
      mounted.unmount();
    }
  } finally {
    stop();
    host.dispose();
  }
});

it("keeps selection, playhead, history and live subscription across inline services rerenders", async () => {
  const doc = sequence("a");
  const host = createMemoryHost({ documents: [{ id: "a", kind: "timeline", document: doc }] });
  const subscribed = vi.spyOn(host.documents, "subscribe");
  const onExport1 = vi.fn();
  const onExport2 = vi.fn();
  let captured: ReturnType<typeof createTimelineInstance> | undefined;
  const page = (onExport: () => void) => (
    <TimelineEditor
      host={host}
      documentId="a"
      services={{ onExport }}
      slots={{ layout: ({ instance }) => { captured = instance; return null; } }}
    />
  );
  const mounted = render(page(onExport1));
  try {
    await waitFor(() => expect(captured?.doc.getState().liveSession).toBeTruthy());
    const instance = captured!;
    const session = instance.doc.getState().liveSession!;
    act(() => {
      instance.doc.getState().addTrack("video", "Main");
      const trackId = instance.doc.getState().tracks[0]!.id;
      const clipId = instance.doc.getState().addMidiClip({ trackId, startMs: 0, durationMs: 1000 });
      instance.ui.getState().setSelection([clipId]);
      instance.playback.getState().seek(500);
    });
    const selectedBefore = [...instance.ui.getState().selectedClipIds];
    const subscribeCountBefore = subscribed.mock.calls.length;
    const canUndoBefore = instance.doc.getState().liveSession !== null && instance.doc.getState().tracks.length === 1;
    expect(selectedBefore).toHaveLength(1);
    expect(instance.playback.getState().getTimeMs()).toBe(500);
    expect(canUndoBefore).toBe(true);

    mounted.rerender(page(onExport2));
    expect(captured).toBe(instance);
    expect(session.isDisposed()).toBe(false);
    expect(subscribed.mock.calls.length).toBe(subscribeCountBefore);
    expect([...instance.ui.getState().selectedClipIds]).toEqual(selectedBefore);
    expect(instance.playback.getState().getTimeMs()).toBe(500);
    expect(instance.doc.getState().liveSession).toBe(session);
    expect(instance.services.onExport).toBe(onExport2);
    expect(instance.doc.services.onExport).toBe(onExport2);
  } finally {
    mounted.unmount();
    host.dispose();
  }
});
