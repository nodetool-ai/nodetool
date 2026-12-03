/**
 * saveWorkflow's upsert: a create records its mutation id so a retry replays,
 * and an update keeps each optional field it does not name.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelObserver, Workflow, initTestDb } from "@nodetool-ai/models";
import { saveWorkflow } from "../src/lib/workflow-service.js";

const USER = "owner";
const ID = "f".repeat(32);
const MUTATION = "1".repeat(32);
const graph = { nodes: [], edges: [] };

beforeEach(() => {
  initTestDb();
});

afterEach(() => {
  ModelObserver.clear();
});

describe("saveWorkflow", () => {
  it("replays a create that is delivered again with its mutation id", async () => {
    const first = await saveWorkflow(USER, ID, { name: "New", graph, mutation_id: MUTATION });
    const again = await saveWorkflow(USER, ID, { name: "Retried", graph, mutation_id: MUTATION });
    expect(again.replayed).toBe(true);
    expect(again.updatedAt).toBe(first.updatedAt);
    expect((await Workflow.get<Workflow>(ID))?.name).toBe("New");
  });

  it("keeps a public workflow public when a save names no access", async () => {
    await saveWorkflow(USER, ID, { name: "Shared", graph, access: "public" });
    await saveWorkflow(USER, ID, { name: "Renamed", graph });
    expect((await Workflow.get<Workflow>(ID))?.access).toBe("public");
  });

  it.each([
    ["tool_name", "my_tool"],
    ["description", "What it does"],
    ["tags", ["video", "draft"]],
    ["package_name", "my-pack"]
  ] as const)("keeps %s when a save does not name it", async (field, value) => {
    await saveWorkflow(USER, ID, { name: "First", graph, [field]: value });
    await saveWorkflow(USER, ID, { name: "Renamed", graph });
    const stored = await Workflow.get<Workflow>(ID);
    expect(stored?.[field]).toEqual(value);
  });

  it("clears tool_name when a save sets it to null", async () => {
    await saveWorkflow(USER, ID, { name: "First", graph, tool_name: "my_tool" });
    await saveWorkflow(USER, ID, { name: "Renamed", graph, tool_name: null });
    expect((await Workflow.get<Workflow>(ID))?.tool_name).toBeNull();
  });
});
