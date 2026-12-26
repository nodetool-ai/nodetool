import { afterEach, beforeEach, expect, it } from "vitest";
import {
  Asset,
  ImageDocument,
  Message,
  ModelObserver,
  Script,
  Storyboard,
  Thread,
  TimelineSequence,
  initTestDb
} from "@nodetool-ai/models";
import { shortResourceId } from "@nodetool-ai/protocol";
import { documentModelInterfaces } from "../src/index.js";
import { listMessages } from "../src/reads/messages.js";

beforeEach(() => { initTestDb(); });
afterEach(() => { ModelObserver.clear(); });

it("keeps document ownership and compare-and-swap updates in the shared implementation", async () => {
  const services = documentModelInterfaces();
  const row = await TimelineSequence.create({ user_id: "owner", project_id: "default", name: "Original", revision: 3 });
  const snapshot = row.toTimelineSequence();
  expect(await services.getTimelineSequence!({ userId: "other", id: row.id })).toBeNull();
  expect(await services.updateTimelineSequence!({ userId: "other", id: row.id, sequence: snapshot })).toBeNull();
  expect(await services.updateTimelineSequence!({ userId: "owner", id: row.id, sequence: { ...snapshot, name: "Edited" } })).not.toBeNull();
  expect(await services.updateTimelineSequence!({ userId: "owner", id: row.id, sequence: { ...snapshot, name: "Stale" } })).toBeNull();
  expect((await TimelineSequence.findById(row.id))?.name).toBe("Edited");
});

it("updates a timeline sequence using existing.updated_at when neither baseUpdatedAt nor sequence.updatedAt is provided", async () => {
  const services = documentModelInterfaces();
  const row = await TimelineSequence.create({
    user_id: "owner",
    project_id: "default",
    name: "Original",
    updated_at: "2020-01-01T00:00:00.000Z"
  });
  const { updatedAt: _omitted, ...withoutUpdatedAt } = row.toTimelineSequence();
  const updated = await services.updateTimelineSequence!({
    userId: "owner",
    id: row.id,
    sequence: { ...withoutUpdatedAt, name: "Updated Without Timestamp" }
  });
  expect(updated).not.toBeNull();
  expect((await TimelineSequence.findById(row.id))?.name).toBe("Updated Without Timestamp");
});

it("resolves 12-character short IDs to full IDs across document updates and thread message operations", async () => {
  const services = documentModelInterfaces();

  const board = await Storyboard.create<Storyboard>({
    user_id: "owner",
    project_id: "default",
    name: "Board",
    document: JSON.stringify({ shots: [] })
  });
  const updatedBoard = await services.updateStoryboard!({
    userId: "owner",
    id: shortResourceId(board.id),
    name: "Board v2"
  });
  expect(updatedBoard?.id).toBe(board.id);
  expect((await Storyboard.findById(board.id))?.name).toBe("Board v2");

  const timeline = await TimelineSequence.create<TimelineSequence>({
    user_id: "owner",
    project_id: "default",
    name: "Cut"
  });
  const updatedTimeline = await services.updateTimelineSequence!({
    userId: "owner",
    id: shortResourceId(timeline.id),
    sequence: { ...timeline.toTimelineSequence(), name: "Cut v2" }
  });
  expect(updatedTimeline?.id).toBe(timeline.id);
  expect((await TimelineSequence.findById(timeline.id))?.name).toBe("Cut v2");

  const script = await Script.create<Script>({
    user_id: "owner",
    project_id: "default",
    name: "Draft",
    document: JSON.stringify({ cast: [], sections: [] })
  });
  const updatedScript = await services.updateScript!({
    userId: "owner",
    id: shortResourceId(script.id),
    name: "Draft v2"
  });
  expect(updatedScript?.id).toBe(script.id);
  expect((await Script.findById(script.id))?.name).toBe("Draft v2");

  const sketch = await ImageDocument.create<ImageDocument>({
    user_id: "owner",
    project_id: "default",
    name: "Sketch",
    width: 64,
    height: 64,
    document: JSON.stringify({ sketch: { version: 3, canvas: { width: 64, height: 64, backgroundColor: "#ffffff" }, layers: [], activeLayerId: null, maskLayerId: null, activeTool: "brush", viewport: { zoom: 1, pan: { x: 0, y: 0 } }, history: [], historyIndex: -1, metadata: { createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" } }, layerBindings: [] })
  });
  const updatedSketch = await services.updateImageDocument!({
    userId: "owner",
    id: shortResourceId(sketch.id),
    name: "Sketch v2"
  });
  expect(updatedSketch?.id).toBe(sketch.id);
  expect((await ImageDocument.findById(sketch.id))?.name).toBe("Sketch v2");

  const thread = await Thread.create<Thread>({
    user_id: "owner",
    project_id: "default",
    title: "Chat"
  });
  const shortThreadId = shortResourceId(thread.id);
  const createdMsg = await services.createHostMessage!({
    userId: "owner",
    input: { thread_id: shortThreadId, role: "user", content: "Hello" }
  });
  expect(createdMsg.thread_id).toBe(thread.id);
  expect((await Message.find(createdMsg.id))?.thread_id).toBe(thread.id);

  const hostListed = await services.listMessages!({
    userId: "owner",
    query: { thread_id: shortThreadId, limit: 10 }
  });
  expect(hostListed.rows.map((row) => row.id)).toEqual([createdMsg.id]);

  const sharedListed = await listMessages("owner", { thread_id: shortThreadId, limit: 10 });
  expect(sharedListed?.messages.map((row) => row.id)).toEqual([createdMsg.id]);
  expect(await listMessages("other", { thread_id: shortThreadId, limit: 10 })).toBeNull();
});

it("refuses foreign image assets when upserting an entity", async () => {
  const services = documentModelInterfaces();
  const image = await Asset.create({ user_id: "other", name: "Foreign", content_type: "image/png" });
  await expect(services.upsertEntity!({ userId: "owner", kind: "prop", name: "Product", descriptor: "Fixture", imageAssetId: image.id })).rejects.toThrow();
  expect((await Asset.find("other", image.id))?.metadata).toBeNull();
});
