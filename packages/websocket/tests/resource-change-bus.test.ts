import { afterEach, expect, it, vi } from "vitest";
import { DBModel, ModelChangeEvent, ModelObserver } from "@nodetool-ai/models";
import { resourceEvents } from "../src/resource-events.js";
import {
  ResourceChangeBus,
  resourceChangeBus,
  startResourceChangeFeeds,
  stopResourceChangeFeeds,
  type ResourceChange
} from "../src/lib/resource-change-bus.js";
import { WebSocketClientSession } from "../src/websocket-client-session.js";

const payload: ResourceChange = {
  resource_type: "timelinesequence",
  event: "updated",
  resource: { id: "a".repeat(32), etag: "etag", updated_at: "2026-10-23" },
  ops: [{ tool: "ui_update_clip", input: { clip_id: "clip", name: "Edited" } }],
  owner_user_id: "A"
};

afterEach(() => {
  stopResourceChangeFeeds();
  vi.restoreAllMocks();
});

it("delivers synchronously once locally and suppresses its own notification", () => {
  const bus = new ResourceChangeBus("one");
  const seen = vi.fn();
  const unsubscribe = bus.subscribe(seen);
  bus.publish(payload);
  expect(seen).toHaveBeenCalledExactlyOnceWith(payload);
  bus.receive(JSON.stringify({ origin: "one", payload }));
  expect(seen).toHaveBeenCalledTimes(1);
  bus.receive(JSON.stringify({ origin: "two", payload }));
  expect(seen).toHaveBeenCalledTimes(2);
  unsubscribe();
  bus.publish(payload);
  expect(seen).toHaveBeenCalledTimes(2);
});

it("local transport cannot deliver to another bus", () => {
  const one = new ResourceChangeBus("one");
  const two = new ResourceChangeBus("two");
  const seen = vi.fn();
  two.subscribe(seen);
  one.publish(payload);
  expect(seen).not.toHaveBeenCalled();
});

it("serializes once per write and attaches one listener to each feed", () => {
  class Example extends DBModel {}
  const instance = new Example({
    id: "a".repeat(32),
    user_id: "A",
    workflow_id: "b".repeat(32)
  });
  const etag = vi.spyOn(instance, "getEtag").mockReturnValue("etag");
  vi.spyOn(instance, "partitionValue").mockReturnValue("a".repeat(32));
  const first = vi.fn();
  const second = vi.fn();
  const before = resourceEvents.listenerCount("change");
  startResourceChangeFeeds();
  startResourceChangeFeeds();
  const off1 = resourceChangeBus.subscribe(first);
  const off2 = resourceChangeBus.subscribe(second);
  try {
    ModelObserver.notify(instance, ModelChangeEvent.UPDATED, {
      ops: payload.ops
    });
    expect(etag).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith(first.mock.calls[0]?.[0]);
    expect(first.mock.calls[0]?.[0]).toMatchObject({
      owner_user_id: "A",
      resource: { workflow_id: "b".repeat(32) },
      ops: payload.ops
    });
    expect(resourceEvents.listenerCount("change")).toBe(before + 1);
    resourceEvents.emitChange({
      event: "updated",
      resource_type: "workspacefile",
      resource: { id: "workspace" },
      userId: "B"
    });
    expect(first.mock.calls[1]?.[0]).toMatchObject({ owner_user_id: "B" });
  } finally {
    off1();
    off2();
  }
});

it("filters sockets by owner and preserves the wire frame", () => {
  const a = new WebSocketClientSession({ resolveExecutor: vi.fn() });
  const b = new WebSocketClientSession({ resolveExecutor: vi.fn() });
  const sentA = vi.spyOn(a, "sendDetached").mockImplementation(() => {});
  const sentB = vi.spyOn(b, "sendDetached").mockImplementation(() => {});
  // Register real subscriptions without starting unrelated chat/runtime services.
  Object.assign(a, { userId: "A", websocket: {} });
  Object.assign(b, { userId: "B", websocket: {} });
  a["registerObserver"]();
  b["registerObserver"]();
  try {
    resourceChangeBus.receive(JSON.stringify({ origin: "writer", payload }));
    const { owner_user_id: _owner, ...wire } = payload;
    expect(sentA).toHaveBeenCalledExactlyOnceWith({
      type: "resource_change",
      ...wire
    });
    expect(sentB).not.toHaveBeenCalled();
    resourceChangeBus.resync();
    expect(sentB).toHaveBeenCalledExactlyOnceWith({ type: "resource_resync" });
  } finally {
    a["unregisterObserver"]();
    b["unregisterObserver"]();
  }
  sentA.mockClear();
  resourceChangeBus.publish(payload);
  expect(sentA).not.toHaveBeenCalled();
});

it("accepts a batch of envelopes, skips malformed entries and resyncs once on a marker", () => {
  const bus = new ResourceChangeBus("one");
  const seen = vi.fn();
  bus.subscribe(seen);
  const other = { origin: "two", payload };
  bus.receive(
    JSON.stringify([
      other,
      { origin: "two", payload: { bogus: true } },
      "junk",
      { origin: "one", payload },
      other
    ])
  );
  expect(seen).toHaveBeenCalledTimes(2);
  expect(seen).toHaveBeenNthCalledWith(1, payload);
  seen.mockClear();
  bus.receive(
    JSON.stringify([
      other,
      { type: "resource_resync" },
      { type: "resource_resync" }
    ])
  );
  expect(seen.mock.calls).toEqual([[payload], [{ type: "resource_resync" }]]);
  seen.mockClear();
  bus.receive(JSON.stringify({ type: "resource_resync" }));
  expect(seen).toHaveBeenCalledExactlyOnceWith({ type: "resource_resync" });
});

it("still throws for a malformed single envelope so the channel resyncs", () => {
  const bus = new ResourceChangeBus("one");
  expect(() => bus.receive(JSON.stringify({ origin: "two" }))).toThrow();
});

it("does not publish models no client reads", () => {
  class RunEvent extends DBModel {}
  class Example extends DBModel {}
  const seen = vi.fn();
  startResourceChangeFeeds();
  const off = resourceChangeBus.subscribe(seen);
  try {
    ModelObserver.notify(
      new RunEvent({ id: "a".repeat(32) }),
      ModelChangeEvent.CREATED
    );
    expect(seen).not.toHaveBeenCalled();
    const example = new Example({ id: "b".repeat(32), user_id: "A" });
    vi.spyOn(example, "getEtag").mockReturnValue("etag");
    vi.spyOn(example, "partitionValue").mockReturnValue("b".repeat(32));
    ModelObserver.notify(example, ModelChangeEvent.CREATED);
    expect(seen).toHaveBeenCalledTimes(1);
  } finally {
    off();
  }
});

it("accepts and forwards live document revision, delta, history, and ui_hint fields across replicas", () => {
  const bus = new ResourceChangeBus("replica-a");
  const seen = vi.fn();
  bus.subscribe(seen);

  const livePayload: ResourceChange = {
    resource_type: "workflow",
    event: "updated",
    resource: { id: "a".repeat(32), project_id: "personal:1" },
    owner_user_id: "1",
    writer_instance: "tab-1",
    revision: 8,
    base_revision: 7,
    mutation_id: "b".repeat(32),
    delta: { kind: "workflow", nodes: { removed: [], upserted: [{ id: "n1" }] } },
    delta_omitted: false,
    history: {
      canUndo: true,
      canRedo: false,
      undoLabel: "Add node",
      redoLabel: "",
      undoDepth: 2,
      redoDepth: 0
    }
  };
  bus.receive(JSON.stringify({ origin: "replica-b", payload: livePayload }));
  expect(seen).toHaveBeenNthCalledWith(1, livePayload);

  const hintPayload: ResourceChange = {
    resource_type: "workflow",
    event: "ui_hint",
    resource: { id: "a".repeat(32) },
    owner_user_id: "1",
    writer_instance: "mcp-agent",
    ui_hint: {
      hintType: "focus_nodes",
      payload: { nodeIds: ["n1"] }
    }
  };
  bus.receive(JSON.stringify({ origin: "replica-b", payload: hintPayload }));
  expect(seen).toHaveBeenNthCalledWith(2, hintPayload);
});
