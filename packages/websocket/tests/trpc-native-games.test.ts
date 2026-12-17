import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Game, Project, Workspace, initTestDb } from "@nodetool-ai/models";
import { nativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { nativeGamesRouter } from "../src/trpc/routers/nativeGames.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

vi.mock("../src/lib/native-game-worker.js", () => ({ NativeGameWorker: class {
  constructor(options: { executable: string }) { workers(options); }
  async request(operation: string, input: Record<string, unknown> = {}) {
    if (operation === "validate") { nativeGameDocument.parse(input.document); }
    return {};
  }
  close() {}
} }));
const workers = vi.hoisted(() => vi.fn());
const executable = vi.hoisted(() => vi.fn(() => "/installed/native-game-worker"));
vi.mock("@nodetool-ai/game-runtime/native", async (original) => ({ ...await original<object>(), nativeCppExecutable: executable }));
const caller = (userId: string) => createCallerFactory(nativeGamesRouter)({ userId } as Context);
let directory: string;
let workspaceId: string;
const previousWorker = process.env.NODETOOL_NATIVE_GAME_WORKER;
beforeEach(async () => {
  initTestDb();
  directory = await mkdtemp(join(tmpdir(), "nodetool-native-game-"));
  await Project.insertNew({ id: "project", user_id: "owner", name: "Games", kind: "game" });
  const row = await Workspace.create({ user_id: "owner", project_id: "project", name: "Games", path: directory, is_default: false });
  workspaceId = row.id;
  process.env.NODETOOL_NATIVE_GAME_WORKER = "test-worker";
});
afterEach(async () => {
  if (previousWorker === undefined) { delete process.env.NODETOOL_NATIVE_GAME_WORKER; }
  else { process.env.NODETOOL_NATIVE_GAME_WORKER = previousWorker; }
  await rm(directory, { recursive: true, force: true });
});
describe("native game routes", () => {
  it("creates and saves with an installed worker when the environment override is absent", async () => {
    delete process.env.NODETOOL_NATIVE_GAME_WORKER;
    const document = nativeGameDocument.parse({ schemaVersion: 4, engine: "native-cpp-1", dimension: "3d", id: "candidate", title: "Installed", initialSceneId: "scene", scenes: [{ id: "scene" }] });
    const created = await caller("owner").create({ projectId: "project", workspaceId, document });
    await caller("owner").save({ id: created.id, expectedRevision: 0, document: { ...created, revision: 1 } });
    expect(executable).toHaveBeenCalledWith("worker");
    expect(workers).toHaveBeenLastCalledWith({ executable: "/installed/native-game-worker" });
  });
  it("replays a retried save whose reply was lost, also after a later save", async () => {
    const document = nativeGameDocument.parse({ schemaVersion: 4, engine: "native-cpp-1", dimension: "3d", id: "candidate", title: "Replay", initialSceneId: "scene", scenes: [{ id: "scene" }] });
    const created = await caller("owner").create({ projectId: "project", workspaceId, document });
    const first = { id: created.id, expectedRevision: 0, document: { ...created, revision: 1, title: "First" } };
    const firstSaved = await caller("owner").save(first);
    expect(firstSaved.title).toBe("First");
    await caller("owner").save({ id: created.id, expectedRevision: 1, document: { ...created, revision: 2, title: "Later" } });
    // The reply to `first` was lost. Its retry is not a conflict, and it answers
    // what `first` committed, so the editor that sent it keeps revision 1.
    const retried = await caller("owner").save(first);
    expect(retried).toEqual(firstSaved);
    expect(retried.revision).toBe(1);
    await expect(caller("owner").save({ ...first, document: { ...first.document, title: "Other" } })).rejects.toThrow("revision changed");
  });
  it("answers the game's workspace beside the unchanged document", async () => {
    const document = nativeGameDocument.parse({ schemaVersion: 4, engine: "native-cpp-1", dimension: "3d", id: "candidate", title: "Workspace", initialSceneId: "scene", scenes: [{ id: "scene" }] });
    const created = await caller("owner").create({ projectId: "project", workspaceId, document });
    const { workspaceId: answered, ...rest } = await caller("owner").get({ id: created.id });
    expect(answered).toBe(workspaceId);
    expect(rest).toEqual(created);
  });
  it("reports unavailable installed execution as a precondition failure", async () => {
    executable.mockImplementationOnce(() => { throw new Error("missing installed worker"); });
    const document = nativeGameDocument.parse({ schemaVersion: 4, engine: "native-cpp-1", dimension: "3d", id: "candidate", title: "Unavailable", initialSceneId: "scene", scenes: [{ id: "scene" }] });
    await expect(caller("owner").create({ projectId: "project", workspaceId, document })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
  it("authorizes full and compact IDs, preserves native fields, and rejects stale writes", async () => {
    const document = nativeGameDocument.parse({ schemaVersion: 4, engine: "native-cpp-1", dimension: "3d", id: "candidate",
      title: "Course", initialSceneId: "scene", scenes: [{ id: "scene" }], scripts: [{ id: "script", source: "({onStart(){}})" }] });
    const created = await caller("owner").create({ projectId: "project", workspaceId, document });
    expect(created.id).toMatch(/^[a-f0-9]{32}$/);
    expect(await caller("owner").get({ id: created.id.slice(0, 12) })).toEqual({ ...created, workspaceId });
    await expect(caller("other").get({ id: created.id })).rejects.toThrow("not found");
    const saved = await caller("owner").save({ id: created.id, expectedRevision: 0, document: { ...created, revision: 1, title: "Changed" } });
    expect(saved.scripts).toEqual(created.scripts);
    expect(await caller("owner").get({ id: created.id })).toEqual({ ...saved, workspaceId });
    await expect(caller("owner").save({ id: created.id, expectedRevision: 0, document: { ...created, revision: 1 } })).rejects.toThrow("revision changed");
    await expect(caller("other").create({ projectId: "project", workspaceId, document })).rejects.toThrow("not found");
    // A second game with the same 12-character prefix makes the prefix ambiguous.
    await Game.insertNew({ id: `${created.id.slice(0, 12)}${"0".repeat(20)}`, userId: "owner", projectId: "project",
      workspaceId, name: "Twin", revision: "0", draftVersionId: "initial" });
    await expect(caller("owner").get({ id: created.id.slice(0, 12) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await caller("owner").get({ id: created.id })).id).toBe(created.id);
  });
});
