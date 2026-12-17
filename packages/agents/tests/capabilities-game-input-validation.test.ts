import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelObserver, Project, Workspace, initTestDb } from "@nodetool-ai/models";
import { anyGameDocument } from "@nodetool-ai/protocol";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { workspaceFromRow } from "@nodetool-ai/execution/service";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";

const USER = "game-input-owner";
const PROJECT = "game-input-project";
const MAX_TICKS = 18_000;
const TICKS_MESSAGE = `ticks must contain at most 8 values between 0 and ${MAX_TICKS}`;
const INPUTS_MESSAGE = `inputs must total at most ${MAX_TICKS} ticks`;
let directory: string;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected capability result");
  }
  return Object.fromEntries(Object.entries(value));
}

async function fixture() {
  const [row] = await Workspace.listByProject(USER, PROJECT);
  if (!row) {
    throw new Error("Expected test workspace");
  }
  const context = { userId: USER, workspace: workspaceFromRow(row), assetStorage: new InMemoryStorageAdapter() } as unknown as ProcessingContext;
  const run = createCapabilityRun({ context, gate: UNGATED });
  const created = record(await run.invoke("create_native_game", { project_id: PROJECT, name: "Inputs", dimension: "2d" }));
  const gameId = anyGameDocument.parse(created.document).id;
  return {
    playtest: async (args: Record<string, unknown>) => record(await run.invoke("playtest_native_game", { game_id: gameId, ...args })),
    capture: async (args: Record<string, unknown>) => record(await run.invoke("capture_native_game_frame", { game_id: gameId, ...args }))
  };
}

describe("2D playtest and capture input validation", () => {
  beforeEach(async () => {
    initTestDb();
    directory = await mkdtemp(join(tmpdir(), "nodetool-game-input-"));
    await Project.insertNew({ id: PROJECT, user_id: USER, name: "Inputs", kind: "game" });
    await Workspace.create({ user_id: USER, project_id: PROJECT, name: "Game files", path: directory, is_default: false });
  });
  afterEach(async () => {
    ModelObserver.clear();
    await rm(directory, { recursive: true, force: true });
  });

  it.each([
    ["not an array", "x"],
    ["an object", {}]
  ])("rejects inputs that are %s", async (_label, inputs) => {
    const { playtest, capture } = await fixture();
    expect(await playtest({ inputs })).toEqual({ error: "inputs must be an array" });
    expect(await capture({ inputs })).toEqual({ error: "inputs must be an array" });
  });

  it.each([
    ["a non-object frame", [1]],
    ["a frame with a wrong pressed type", [{ pressed: "left" }]],
    ["a null frame", [null]]
  ])("rejects %s as an invalid input frame", async (_label, inputs) => {
    const { playtest } = await fixture();
    expect(await playtest({ inputs })).toEqual({ error: "Invalid input frame" });
  });

  it.each([
    ["zero repeats", [{ pressed: [], ticks: 0 }]],
    ["negative repeats", [{ pressed: [], ticks: -1 }]]
  ])("rejects %s", async (_label, inputs) => {
    const { playtest } = await fixture();
    const result = await playtest({ inputs });
    expect(result.error).toBeTypeOf("string");
    expect(result.error).not.toBe("inputs must be an array");
  });

  it("rejects input runs that total more than the tick limit", async () => {
    const { playtest } = await fixture();
    expect(await playtest({ inputs: [{ pressed: [], ticks: MAX_TICKS }, { pressed: [], ticks: 1 }] })).toEqual({ error: INPUTS_MESSAGE });
    expect(await playtest({ inputs: [{ pressed: [], ticks: MAX_TICKS + 1 }] })).toEqual({ error: INPUTS_MESSAGE });
  });

  it("accepts input runs that total exactly the tick limit", async () => {
    const { playtest } = await fixture();
    const result = await playtest({ inputs: [{ pressed: [], ticks: MAX_TICKS }], capture_ticks: [] });
    expect(result).not.toHaveProperty("error");
  });

  it("accepts missing inputs and repeated frames", async () => {
    const { playtest } = await fixture();
    expect(await playtest({})).not.toHaveProperty("error");
    expect(await playtest({ inputs: [{ pressed: ["left"], justPressed: ["left"], ticks: 3 }, { pressed: [] }] })).not.toHaveProperty("error");
  });

  it.each([
    ["more than eight values", [0, 1, 2, 3, 4, 5, 6, 7, 8]],
    ["a negative tick", [-1]],
    ["a tick above the limit", [MAX_TICKS + 1]],
    ["a fractional tick", [1.5]],
    ["a string tick", ["1"]],
    ["a non-array value", 5]
  ])("rejects capture ticks with %s", async (_label, ticks) => {
    const { playtest, capture } = await fixture();
    expect(await playtest({ capture_ticks: ticks })).toEqual({ error: TICKS_MESSAGE });
    expect(await capture({ ticks })).toEqual({ error: TICKS_MESSAGE });
  });

  it("checks capture ticks before inputs", async () => {
    const { capture } = await fixture();
    expect(await capture({ ticks: [-1], inputs: "x" })).toEqual({ error: TICKS_MESSAGE });
  });
});
