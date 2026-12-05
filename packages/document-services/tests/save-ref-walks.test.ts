/**
 * A save walks its new content once, for the attach rule and the reference
 * set, and reads the stored content's files from its set.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Asset, DocumentRefs, ModelObserver, TimelineSequence, Workflow, WorkflowCollaborator, initTestDb } from "@nodetool-ai/models";
import * as protocol from "@nodetool-ai/protocol";
import { createDocument } from "../src/lifecycle.js";
import { saveDocument } from "../src/save.js";
import { DocumentSaveRefusal } from "../src/save-rules.js";

vi.mock("@nodetool-ai/protocol", async (original) => {
  const actual = await original<typeof import("@nodetool-ai/protocol")>();
  return { ...actual, refsOf: vi.fn(actual.refsOf) };
});

const ALICE = "alice";
const CAROL = "carol";
const refsOf = vi.mocked(protocol.refsOf);

beforeEach(() => {
  initTestDb();
});

afterEach(() => {
  ModelObserver.clear();
});

const graphOf = (...ids: string[]) => ({
  nodes: ids.map((id, n) => ({ id: `n${n}`, data: { image: { type: "image", asset_id: id } } })),
  edges: []
});

async function asset(userId: string): Promise<string> {
  const row = await Asset.create({ user_id: userId, name: "File", content_type: "image/png" });
  return row.id;
}

it("walks the new content once per save", async () => {
  const a = await asset(ALICE);
  const b = await asset(ALICE);
  const row = await createDocument({
    kind: "workflow",
    userId: ALICE,
    body: { name: "W", graph: graphOf(a) }
  });
  refsOf.mockClear();
  await saveDocument({ kind: "workflow", id: row.id, userId: ALICE, body: { graph: graphOf(a, b) } });
  expect(refsOf).toHaveBeenCalledTimes(1);
  const key = DocumentRefs.currentKey(
    (await import("../src/refs.js")).contentHash((await Workflow.get<Workflow>(row.id))!.graph)
  );
  expect(await DocumentRefs.filesOf("workflow", row.id, "viewer", key)).toEqual([a, b].sort());
});

it("walks the stored content when its set is missing", async () => {
  // A foreign file stored without the attach rule is in no set. Without a set
  // the walk of the stored content finds it, so keeping it passes.
  const foreign = await asset(CAROL);
  const row = await createDocument({
    kind: "workflow",
    userId: ALICE,
    body: { name: "W", graph: graphOf(foreign), checkAttach: false }
  });
  await DocumentRefs.removeForDocument("workflow", row.id);
  refsOf.mockClear();
  await saveDocument({ kind: "workflow", id: row.id, userId: ALICE, body: { graph: graphOf(foreign) } });
  expect(refsOf).toHaveBeenCalledTimes(2);
});

it("keeps an unadmitted foreign file the stored content names when the set exists", async () => {
  const foreign = await asset(CAROL);
  const row = await createDocument({
    kind: "workflow",
    userId: ALICE,
    body: { name: "W", graph: graphOf(foreign), checkAttach: false }
  });
  await saveDocument({ kind: "workflow", id: row.id, userId: ALICE, body: { graph: graphOf(foreign) } });
  expect((await Workflow.get<Workflow>(row.id))?.graph).toEqual(graphOf(foreign));
});

it("does not admit an unadmitted stored file on an unrelated save of an editor who can read it", async () => {
  const foreign = await asset(CAROL);
  const row = await createDocument({
    kind: "workflow",
    userId: ALICE,
    body: { name: "W", graph: graphOf(foreign), checkAttach: false }
  });
  await WorkflowCollaborator.upsert({ workflowId: row.id, userId: CAROL, role: "editor", invitedBy: ALICE });
  await saveDocument({ kind: "workflow", id: row.id, userId: CAROL, body: { name: "Renamed", graph: graphOf(foreign) } });
  expect((await DocumentRefs.admitted("workflow", row.id)).has(foreign)).toBe(false);
});

it("parses the stored timeline document once per save", async () => {
  // Without a set the attach rule walks the stored content, which the
  // merge of the sent fields has parsed already.
  const foreign = await asset(CAROL);
  const document = { tracks: [{ id: "t1", name: `asset://${foreign}` }], clips: [], markers: [] };
  const row = await createDocument({
    kind: "timeline",
    userId: ALICE,
    body: { name: "T", projectId: "default", fps: 30, width: 64, height: 64, document, checkAttach: false }
  } as Parameters<typeof createDocument>[0]);
  await DocumentRefs.removeForDocument("timeline", row.id);
  const stored = (await TimelineSequence.findById(row.id))!.document;
  const parse = vi.spyOn(JSON, "parse");
  try {
    await saveDocument({ kind: "timeline", id: row.id, userId: ALICE, body: { document: { ...document, markers: [{ id: "m1", timeMs: 0, label: "M" }] } } });
    expect(parse.mock.calls.filter(([text]) => text === stored)).toHaveLength(1);
  } finally {
    parse.mockRestore();
  }
  expect((await TimelineSequence.findById(row.id))!.toDocument().tracks).toEqual(document.tracks);
});

it("parses the new timeline document text at most once per save", async () => {
  // The write takes the merged document from prepare instead of parsing
  // the text it stores.
  const row = await createDocument({
    kind: "timeline",
    userId: ALICE,
    body: { name: "T", projectId: "default", fps: 30, width: 64, height: 64, document: { tracks: [], clips: [], markers: [] } }
  } as Parameters<typeof createDocument>[0]);
  const clip = { id: "c1", trackId: "t1", startMs: 100, durationMs: 50 };
  const parse = vi.spyOn(JSON, "parse");
  let saved: TimelineSequence;
  try {
    await saveDocument({
      kind: "timeline",
      id: row.id,
      userId: ALICE,
      body: { document: { tracks: [{ id: "t1", name: "V1" }], clips: [clip], markers: [] } }
    } as Parameters<typeof saveDocument>[0]);
    saved = (await TimelineSequence.findById(row.id))!;
    expect(parse.mock.calls.filter(([text]) => text === saved.document).length).toBeLessThanOrEqual(1);
  } finally {
    parse.mockRestore();
  }
  expect(saved.duration_ms).toBe(150);
});

it("names the unreadable file in the data of an attach refusal", async () => {
  const foreign = await asset(CAROL);
  const error = await createDocument({
    kind: "workflow",
    userId: ALICE,
    body: { name: "W", graph: graphOf(foreign) }
  }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(DocumentSaveRefusal);
  expect((error as DocumentSaveRefusal).data).toEqual({ refs: [foreign] });
});
