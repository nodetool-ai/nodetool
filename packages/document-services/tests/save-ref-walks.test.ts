/**
 * A save walks its new content once, for the attach rule and the reference
 * set, and reads the stored content's files from its set.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Asset, DocumentRefs, ModelObserver, Workflow, initTestDb } from "@nodetool-ai/models";
import * as protocol from "@nodetool-ai/protocol";
import { createDocument } from "../src/lifecycle.js";
import { saveDocument } from "../src/save.js";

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
