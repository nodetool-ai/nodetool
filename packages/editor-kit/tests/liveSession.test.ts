import { expect, it, vi } from "vitest";
import type { OptimisticDocumentHandle } from "@nodetool-ai/document-client";
import { createDocumentFeed } from "../src/feed.js";
import { LiveSession, subscribeSession } from "../src/liveSession.js";
import type { DocumentsPort } from "../src/ports.js";

const document = { body: "before" };
const event = { kind: "script", id: "s", revision: 3, baseRevision: 2 } as const;

function setup() {
  const feed = createDocumentFeed();
  const dispose = vi.fn();
  const createHandle = vi.fn((doc: typeof document) => ({
    dispose, beginReplayFromConfirmed: vi.fn(), finishReplay: vi.fn(), getConfirmedDoc: () => doc, getOptimisticDoc: () => doc
  } as OptimisticDocumentHandle<typeof document>));
  const getSnapshot = vi.fn(async () => {
    expect(feed.has("script", "s")).toBe(true);
    feed.publish("script", "s", event);
    return { document: { body: "after" }, revision: 4 };
  });
  const documents = {
    subscribe: feed.subscribe, getSnapshot, getDeltasSince: vi.fn(), applyOp: vi.fn()
  } as unknown as DocumentsPort;
  const options = {
    kind: "script", id: "s", documents, initialDocument: document, fetchInitialSnapshot: true,
    loadHandle: async () => createHandle, onInitError: vi.fn(), onSnapshotReset: vi.fn()
  } as const;
  return { options, feed, createHandle, dispose };
}

it("subscribes before loading and supersedes stale buffered events with the snapshot", async () => {
  const { options, feed, dispose } = setup();
  const session = new LiveSession(options);
  await session.ready;
  expect(session.getConfirmedDoc()).toEqual({ body: "after" });
  expect(session.getConfirmedRevision()).toBe(4);
  expect(options.documents.getDeltasSince).not.toHaveBeenCalled();
  session.dispose();
  session.dispose();
  expect(feed.has("script", "s")).toBe(false);
  expect(dispose).toHaveBeenCalledTimes(1);
});

it("does not construct a handle or reset the view after unmount during load", async () => {
  const { options, createHandle, feed } = setup();
  const session = new LiveSession(options);
  session.dispose();
  await session.ready;
  expect(options.onSnapshotReset).not.toHaveBeenCalled();
  expect(createHandle).not.toHaveBeenCalled();
  expect(feed.has("script", "s")).toBe(false);
});

it("returns buffered local actions on failed attachment", async () => {
  const { options, feed } = setup();
  const failure = new Error("offline");
  const session = new LiveSession({ ...options, loadHandle: async () => { throw failure; } });
  session.undo();
  expect(session.hasPendingMutations()).toBe(true);
  await expect(session.ready).rejects.toBe(failure);
  expect(options.onInitError).toHaveBeenCalledWith(failure, expect.arrayContaining([{ kind: "undo" }]));
  expect(feed.has("script", "s")).toBe(false);
});

it("prevents read-only views from buffering or committing writes and history", async () => {
  const { options } = setup();
  const emitUiHint = vi.fn();
  const session = new LiveSession({ ...options, documents: { ...options.documents, emitUiHint }, readOnly: true });
  expect(session.undo()).toBeNull();
  expect(session.hasPendingMutations()).toBe(false);
  await session.ready;
  expect(session.redo()).toBeNull();
  await session.emitUiHint("timeline_seek", { ms: 500 });
  expect(emitUiHint).not.toHaveBeenCalled();
  await expect(session.checkpoint()).rejects.toThrow(/read.only/i);
  expect(options.documents.applyOp).not.toHaveBeenCalled();
  session.dispose();
});

it("reconciles an invalidation delivered synchronously by subscribe", async () => {
  const { options } = setup();
  const deltas = vi.fn(async () => ({ deltas: [], currentRevision: 4, history: { canUndo: false, canRedo: false, undoDepth: 0, redoDepth: 0, undoLabel: "", redoLabel: "" }, fullReloadRequired: false }));
  const session = new LiveSession({
    ...options,
    documents: {
      ...options.documents,
      subscribe: (_kind, _id, receive) => {
        receive(null);
        return () => {};
      },
      getSnapshot: async () => ({ document, revision: 4 }),
      getDeltasSince: deltas
    }
  });
  await session.ready;
  await session.flush();
  expect(deltas).toHaveBeenCalledTimes(1);
  session.dispose();
});

it("ignores an aborted request after release", async () => {
  const { options } = setup();
  const session = new LiveSession({
    ...options,
    documents: { ...options.documents, getSnapshot: async () => { throw new Error("cancelled"); } }
  });
  session.dispose();
  await expect(session.ready).resolves.toBeUndefined();
  expect(options.onInitError).not.toHaveBeenCalled();
});

it("replays nested deliveries after the queued changes", async () => {
  const { options, feed } = setup();
  const seen: unknown[] = [];
  const hint = (at: number) => ({
    ...event,
    uiHint: { hintType: "timeline_seek", payload: { at } }
  } as const);
  const session = new LiveSession({
    ...options,
    onUiHint(value) {
      seen.push(value.payload.at);
      if (value.payload.at === 1) {
        feed.publish("script", "s", hint(3));
      }
    }
  });
  feed.publish("script", "s", hint(1));
  feed.publish("script", "s", hint(2));
  await session.ready;
  expect(seen).toEqual([1, 2, 3]);
  session.dispose();
});

it("starts reconnect catch-up before the next flush can observe a clean session", () => {
  const feed = createDocumentFeed();
  const reconcile = vi.fn(async () => {});
  const release = subscribeSession(feed.subscribe, "script", "s", {
    isDisposed: () => false, onRemoteEvent: vi.fn(), reconcile
  });
  feed.reconnect();
  expect(reconcile).toHaveBeenCalledOnce();
  release();
});
