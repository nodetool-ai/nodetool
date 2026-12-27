import { afterEach, beforeEach, expect, it } from "vitest";
import {
  Application,
  Asset,
  DocumentCollaborator,
  ImageDocument,
  JsScript,
  Message,
  ModelObserver,
  Script,
  Storyboard,
  Thread,
  TimelineSequence,
  Workflow,
  WorkflowCollaborator,
  initTestDb
} from "@nodetool-ai/models";
import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { shortResourceId } from "@nodetool-ai/protocol";
import { effectiveAccess, grantedAccess } from "../src/access.js";
import { documentModelInterfaces } from "../src/index.js";
import { removeDocument } from "../src/lifecycle.js";
import { getApplication } from "../src/reads/applications.js";
import { getImageDocument } from "../src/reads/image-documents.js";
import { getJsScript } from "../src/reads/js-scripts.js";
import { listMessages } from "../src/reads/messages.js";
import { getScript } from "../src/reads/scripts.js";
import { getStoryboard } from "../src/reads/storyboards.js";
import { getTimeline } from "../src/reads/timelines.js";
import { getWorkflow } from "../src/reads/workflows.js";
import { saveDocument } from "../src/save.js";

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

it("scopes 12-hex short-id lookups in access, reads, saves, and removes without cross-tenant collisions or oracle", async () => {
  const prefix = "abcdef012345";
  const idA = `${prefix}00000000000000000001`;
  const idB = `${prefix}00000000000000000002`;
  const idC = `${prefix}00000000000000000003`;

  // Workflows: tenantA owns idA, tenantB owns two private workflows idB & idC.
  await Workflow.create<Workflow>({
    id: idA,
    user_id: "tenantA",
    name: "WF A",
    access: "private",
    graph: { nodes: [], edges: [] }
  });
  await Workflow.create<Workflow>({
    id: idB,
    user_id: "tenantB",
    name: "WF B1",
    access: "private",
    graph: { nodes: [], edges: [] }
  });
  await Workflow.create<Workflow>({
    id: idC,
    user_id: "tenantB",
    name: "WF B2",
    access: "private",
    graph: { nodes: [], edges: [] }
  });

  // Shared documents across tenants sharing the exact same 12-hex prefix.
  await Storyboard.create<Storyboard>({ id: idA, user_id: "tenantA", project_id: "default", name: "SB A" });
  await Storyboard.create<Storyboard>({ id: idB, user_id: "tenantB", project_id: "default", name: "SB B1" });
  await Storyboard.create<Storyboard>({ id: idC, user_id: "tenantB", project_id: "default", name: "SB B2" });

  await TimelineSequence.create<TimelineSequence>({ id: idA, user_id: "tenantA", project_id: "default", name: "TL A" });
  await TimelineSequence.create<TimelineSequence>({ id: idB, user_id: "tenantB", project_id: "default", name: "TL B1" });

  await Script.create<Script>({ id: idA, user_id: "tenantA", project_id: "default", name: "SC A" });
  await Script.create<Script>({ id: idB, user_id: "tenantB", project_id: "default", name: "SC B1" });

  await ImageDocument.create<ImageDocument>({ id: idA, user_id: "tenantA", project_id: "default", name: "SK A" });
  await ImageDocument.create<ImageDocument>({ id: idB, user_id: "tenantB", project_id: "default", name: "SK B1" });

  await JsScript.create<JsScript>({ id: idA, user_id: "tenantA", project_id: "default", name: "JS A" });
  await JsScript.create<JsScript>({ id: idB, user_id: "tenantB", project_id: "default", name: "JS B1" });

  await Application.create<Application>({
    id: idA,
    user_id: "tenantA",
    project_id: "default",
    name: "App A",
    document: JSON.stringify(createEmptyDocument("App A"))
  });
  await Application.create<Application>({
    id: idB,
    user_id: "tenantB",
    project_id: "default",
    name: "App B1",
    document: JSON.stringify(createEmptyDocument("App B1"))
  });

  // tenantA resolves its own documents by 12-hex short id in access, reads, and saves.
  expect((await effectiveAccess("tenantA", "workflow", prefix))?.role).toBe("owner");
  expect((await grantedAccess("tenantA", "workflow", prefix))?.role).toBe("owner");
  expect((await effectiveAccess("tenantA", "storyboard", prefix))?.role).toBe("owner");
  expect((await grantedAccess("tenantA", "storyboard", prefix))?.role).toBe("owner");

  expect((await getWorkflow("tenantA", prefix))?.workflow.id).toBe(idA);
  expect((await getStoryboard("tenantA", prefix))?.id).toBe(idA);
  expect((await getTimeline("tenantA", prefix))?.id).toBe(idA);
  expect((await getScript("tenantA", prefix))?.id).toBe(idA);
  expect((await getImageDocument("tenantA", prefix))?.id).toBe(idA);
  expect((await getJsScript("tenantA", prefix))?.id).toBe(idA);
  expect((await getApplication("tenantA", prefix))?.id).toBe(idA);

  const savedWf = await saveDocument({
    kind: "workflow",
    id: prefix,
    userId: "tenantA",
    body: { name: "WF A saved", graph: { nodes: [], edges: [] } }
  });
  expect(savedWf.row.id).toBe(idA);

  const savedBoard = await saveDocument({
    kind: "storyboard",
    id: prefix,
    userId: "tenantA",
    body: { name: "SB A saved" }
  });
  expect(savedBoard.row.id).toBe(idA);

  // Stranger gets null / 404 (not AmbiguousResourceIdError) even though tenantB has two colliding rows.
  expect(await effectiveAccess("stranger", "workflow", prefix)).toBeNull();
  expect(await grantedAccess("stranger", "workflow", prefix)).toBeNull();
  expect(await effectiveAccess("stranger", "storyboard", prefix)).toBeNull();
  expect(await getWorkflow("stranger", prefix)).toBeNull();
  expect(await getStoryboard("stranger", prefix)).toBeNull();
  await expect(
    saveDocument({
      kind: "storyboard",
      id: prefix,
      userId: "stranger",
      body: { name: "Hijacked" }
    })
  ).rejects.toMatchObject({ status: 404 });

  // Collaborator shared on tenantB's idB resolves idB by short id without colliding with idA or idC.
  await WorkflowCollaborator.upsert({
    workflowId: idB,
    userId: "collab",
    role: "editor",
    invitedBy: "tenantB"
  });
  await DocumentCollaborator.upsert({
    documentType: "storyboard",
    documentId: idB,
    userId: "collab",
    role: "editor",
    invitedBy: "tenantB"
  });
  expect((await effectiveAccess("collab", "workflow", prefix))?.role).toBe("editor");
  expect((await effectiveAccess("collab", "storyboard", prefix))?.role).toBe("editor");
  expect((await getWorkflow("collab", prefix))?.workflow.id).toBe(idB);
  expect((await getStoryboard("collab", prefix))?.id).toBe(idB);

  // removeDocument on Application removes only tenantA's row.
  await removeDocument({ kind: "application", id: prefix, userId: "tenantA" });
  expect(await Application.getExact<Application>(idA)).toBeNull();
  expect(await Application.getExact<Application>(idB)).not.toBeNull();
});
