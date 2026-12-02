/**
 * What a document save does beyond the shared contract: the error data of a
 * refusal, the change it announces, the snapshot cadence and the failures
 * that must not fail the save. Through the routers, on SQLite and PostgreSQL.
 */
import { TRPCError } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DocumentMutations,
  ModelObserver,
  Project,
  TimelineSequence,
  TimelineSequenceVersion,
  Workflow,
  WorkflowVersion,
  closeDb,
  initTestDb,
  moveDocumentToProject
} from "@nodetool-ai/models";
import { AUTOSAVE_VERSION_INTERVAL_MS } from "@nodetool-ai/document-services/document-kinds";
import { initPgliteDb } from "../../project-services/tests/_helpers/pglite-db.js";
import { serializeModelChange, type ResourceChange } from "../src/lib/resource-change-bus.js";
import type { Context } from "../src/trpc/context.js";
import { errorFormatter } from "../src/trpc/error-formatter.js";
import { createCallerFactory } from "../src/trpc/index.js";
import { appRouter } from "../src/trpc/router.js";
import { useProjectFolders, type ProjectFolderFixture } from "./project-folder-fixture.js";

/** Runs once, after the commit of the next save and before its file. */
const afterCommit = vi.hoisted(() => ({ run: null as (() => Promise<unknown>) | null }));

vi.mock("@nodetool-ai/models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/models")>();
  return {
    ...actual,
    syncCommittedDocumentFile: async (
      ...args: Parameters<typeof actual.syncCommittedDocumentFile>
    ) => {
      const { run } = afterCommit;
      afterCommit.run = null;
      await run?.();
      return actual.syncCommittedDocumentFile(...args);
    }
  };
});

const USER = "user-of-the-save";
const INSTANCE = "f".repeat(32);
const MUTATION = "a".repeat(32);
const DOCUMENT = { tracks: [], clips: [], markers: [] };

const caller = createCallerFactory(appRouter)({
  userId: USER,
  registry: {} as never,
  apiOptions: { metadataRoots: [], registry: {} as never } as never,
  pythonBridge: {} as never,
  getPythonBridgeReady: () => false
} as Context);

function formattedData(error: unknown): Record<string, unknown> {
  if (!(error instanceof TRPCError)) throw error;
  const shape = { message: error.message, code: -32000, data: { code: error.code } };
  return errorFormatter({ shape: shape as never, error }).data;
}

async function refusedBy(run: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await run();
  } catch (error) {
    return formattedData(error);
  }
  throw new Error("The save was accepted");
}

describe.each([
  ["sqlite", () => initTestDb()],
  ["postgres", () => initPgliteDb()]
] as const)("a document save on %s", (_dialect, init) => {
  let folders: ProjectFolderFixture;
  let projectId: string;

  beforeEach(async () => {
    await init();
    folders = await useProjectFolders([USER]);
    const project = await Project.insertNew({ user_id: USER, name: "A" });
    projectId = project!.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    afterCommit.run = null;
    ModelObserver.clear();
    await closeDb();
    await folders.cleanup();
  });

  const makeTimeline = () => caller.timeline.create({ projectId, name: "Fox" });
  const autosaves = async (id: string) =>
    (await TimelineSequenceVersion.listForTimeline(id, { saveType: "autosave" })).length;

  it("puts the stored revision in the error data of a conflict", async () => {
    const made = await makeTimeline();
    const other = await caller.timeline.update({ id: made.id, name: "Hare" });
    const data = await refusedBy(() =>
      caller.timeline.update({ id: made.id, baseUpdatedAt: made.updatedAt, document: DOCUMENT })
    );
    expect(data).toMatchObject({
      code: "CONFLICT",
      apiCode: "ALREADY_EXISTS",
      currentUpdatedAt: other.updatedAt
    });
  });

  it("puts the stored revision in the error data of a workflow conflict", async () => {
    const made = await caller.workflows.create({
      name: "Flow",
      access: "private",
      graph: { nodes: [], edges: [] }
    });
    const other = await caller.workflows.update({
      id: made.id,
      name: "Other",
      access: "private",
      graph: { nodes: [], edges: [] }
    });
    const stale = {
      id: made.id,
      access: "private" as const,
      graph: { nodes: [], edges: [] },
      expected_updated_at: made.updated_at
    };
    const expected = { apiCode: "ALREADY_EXISTS", currentUpdatedAt: other.updated_at };
    expect(
      await refusedBy(() => caller.workflows.update({ ...stale, name: "Mine" }))
    ).toMatchObject(expected);
    expect(
      await refusedBy(() => caller.workflows.autosave({ ...stale, force: true }))
    ).toMatchObject(expected);
  });

  it("answers NOT_FOUND when the row vanishes under the save", async () => {
    const made = await makeTimeline();
    vi.spyOn(TimelineSequence, "updateFieldsIfUnchanged").mockImplementation(async (id) => {
      await TimelineSequence.deleteOwned(USER, id);
      return null;
    });
    const data = await refusedBy(() =>
      caller.timeline.update({ id: made.id, baseUpdatedAt: made.updatedAt, document: DOCUMENT })
    );
    expect(data).toMatchObject({ code: "NOT_FOUND", apiCode: "NOT_FOUND" });
    expect(data).not.toHaveProperty("currentUpdatedAt");
  });

  it("answers a replay with the project the document is in now", async () => {
    const made = await makeTimeline();
    const save = {
      id: made.id,
      baseUpdatedAt: made.updatedAt,
      mutationId: MUTATION,
      document: DOCUMENT
    };
    const first = await caller.timeline.update(save);
    expect(first.projectId).toBe(projectId);
    const target = await Project.insertNew({ user_id: USER, name: "B" });
    await moveDocumentToProject(USER, "timeline", made.id, target!.id);
    const again = await caller.timeline.update(save);
    expect(again).toMatchObject({
      updatedAt: first.updatedAt,
      projectId: target!.id,
      replayed: true
    });
  });

  it("names the writer and the schema version, and no user, in the change", async () => {
    const made = await makeTimeline();
    const changes: ResourceChange[] = [];
    ModelObserver.subscribe((instance, event, meta) => {
      if (!(instance instanceof TimelineSequence)) return;
      changes.push(serializeModelChange(instance, event, meta));
    });
    await caller.timeline.update({
      id: made.id,
      document: DOCUMENT,
      editingInstance: INSTANCE,
      schemaVersion: made.schemaVersion
    });
    await caller.timeline.update({ id: made.id, name: "Hare", editingInstance: "e".repeat(32) });
    await TimelineSequence.updateFieldsIfUnchanged(
      made.id,
      (await TimelineSequence.findById(made.id))!.updated_at,
      { name: "Agent" }
    );

    expect(changes.map(({ event, writer_instance, schema_version }) => ({
      event,
      writer_instance,
      schema_version
    }))).toEqual([
      { event: "updated", writer_instance: INSTANCE, schema_version: made.schemaVersion },
      { event: "updated", writer_instance: "e".repeat(32), schema_version: made.schemaVersion },
      { event: "updated", writer_instance: undefined, schema_version: made.schemaVersion }
    ]);
    for (const { owner_user_id: _recipient, ...sent } of changes) {
      expect(JSON.stringify(sent)).not.toContain(USER);
    }
  });

  /** The writers of the changes `run` announces of timelines. */
  async function announced(run: () => Promise<unknown>): Promise<unknown[]> {
    const changes: ResourceChange[] = [];
    ModelObserver.subscribe((instance, event, meta) => {
      if (!(instance instanceof TimelineSequence)) return;
      changes.push(serializeModelChange(instance, event, meta));
    });
    await run();
    return changes.map(({ writer_instance }) => writer_instance);
  }

  it("announces no save that a later save has passed", async () => {
    const made = await makeTimeline();
    const later = "e".repeat(32);
    let revision = "";
    const writers = await announced(async () => {
      afterCommit.run = async () => {
        revision = (
          await caller.timeline.update({ id: made.id, name: "Later", editingInstance: later })
        ).updatedAt;
      };
      await caller.timeline.update({ id: made.id, name: "Hare", editingInstance: INSTANCE });
    });
    expect(writers).toEqual([later]);
    expect((await TimelineSequence.findById(made.id))?.updated_at).toBe(revision);
  });

  it("announces the committed row when the stored row cannot be read", async () => {
    const made = await makeTimeline();
    const writers = await announced(async () => {
      afterCommit.run = async () => {
        vi.spyOn(TimelineSequence, "findById").mockRejectedValueOnce(new Error("no database"));
      };
      await caller.timeline.update({ id: made.id, name: "Hare", editingInstance: INSTANCE });
    });
    expect(writers).toEqual([INSTANCE]);
  });

  it("takes the snapshot cadence from the newest autosave row", async () => {
    const made = await makeTimeline();
    const row = (await TimelineSequence.findById(made.id))!;
    const save = () =>
      caller.timeline.update({ id: made.id, document: DOCUMENT, editingInstance: INSTANCE });
    const recent = await TimelineSequenceVersion.snapshot(row, { saveType: "autosave" });
    await save();
    expect(await autosaves(made.id)).toBe(1);

    recent.created_at = new Date(Date.now() - AUTOSAVE_VERSION_INTERVAL_MS).toISOString();
    await recent.save();
    await save();
    expect(await autosaves(made.id)).toBe(2);
    await save();
    expect(await autosaves(made.id)).toBe(2);
  });

  it("keeps the save and its record when the snapshot fails", async () => {
    const made = await makeTimeline();
    vi.spyOn(TimelineSequenceVersion, "snapshot").mockImplementation(async (timeline) => {
      await new TimelineSequenceVersion({
        timeline_id: timeline.id,
        user_id: USER,
        version: 7,
        save_type: "autosave",
        document: timeline.document
      }).save();
      const result = { updatedAt: timeline.updated_at, schemaVersion: 1, stripped: [] };
      await DocumentMutations.record("timeline", timeline.id, "c".repeat(32), result);
      // A constraint failure aborts the rest of a PostgreSQL transaction.
      await DocumentMutations.record("timeline", timeline.id, "c".repeat(32), result);
      throw new Error("unreachable");
    });
    const save = {
      id: made.id,
      baseUpdatedAt: made.updatedAt,
      mutationId: MUTATION,
      name: "Hare",
      document: DOCUMENT
    };
    const saved = await caller.timeline.update(save);
    expect(saved.name).toBe("Hare");
    expect((await TimelineSequence.findById(made.id))?.updated_at).toBe(saved.updatedAt);
    expect(await autosaves(made.id)).toBe(0);
    expect((await caller.timeline.update(save)).replayed).toBe(true);
  });

  it("keeps the save when pruning the snapshots fails", async () => {
    const made = await makeTimeline();
    vi.spyOn(TimelineSequenceVersion, "pruneAutosaves").mockRejectedValue(new Error("disk"));
    const saved = await caller.timeline.update({ id: made.id, document: DOCUMENT });
    expect((await TimelineSequence.findById(made.id))?.updated_at).toBe(saved.updatedAt);
    expect(await autosaves(made.id)).toBe(1);
  });

  it("protects the stored authoring source and reports dropped fields", async () => {
    const made = await makeTimeline();
    const row = (await TimelineSequence.findById(made.id))!;
    const source = { lang: "js", code: "a();", bakedAt: made.updatedAt, scenes: {} };
    await TimelineSequence.updateFieldsIfUnchanged(row.id, row.updated_at, {
      document: JSON.stringify({ ...row.toDocument(), source })
    });
    const saved = await caller.timeline.update({
      id: made.id,
      document: { ...DOCUMENT, notAField: true, source: { ...source, code: "b();" } } as never
    });
    expect(saved.stripped).toContain("notAField");
    const stored = (await TimelineSequence.findById(made.id))!.toDocument();
    expect((stored as { source?: unknown }).source).toEqual(source);
  });

  it("skips no overlapping delivery of one workflow autosave", async () => {
    const made = await caller.workflows.create({
      name: "Flow",
      access: "private",
      graph: { nodes: [], edges: [] }
    });
    const save = {
      id: made.id.slice(0, 12),
      graph: { nodes: [], edges: [] },
      expected_updated_at: made.updated_at,
      mutation_id: MUTATION
    };
    const find = DocumentMutations.find;
    let other: { skipped: boolean } | null = null;
    // The other delivery commits after the first lookup of this one.
    vi.spyOn(DocumentMutations, "find").mockImplementationOnce(async (...args) => {
      const found = await find.apply(DocumentMutations, args);
      other = await caller.workflows.autosave({ ...save, id: made.id });
      return found;
    });
    const answer = await caller.workflows.autosave(save);
    expect(other).toMatchObject({ skipped: false });
    expect(answer).toMatchObject({ skipped: false, replayed: true });
    // The limit holds under both forms of the id.
    for (const id of [made.id, save.id]) {
      expect(
        await caller.workflows.autosave({ id, graph: save.graph })
      ).toMatchObject({ skipped: true });
    }
  });

  it("answers a replayed workflow autosave within the rate limit, with one version", async () => {
    const made = await caller.workflows.create({
      name: "Flow",
      access: "private",
      graph: { nodes: [], edges: [] }
    });
    const save = {
      id: made.id,
      graph: { nodes: [], edges: [] },
      expected_updated_at: made.updated_at,
      mutation_id: MUTATION
    };
    const first = await caller.workflows.autosave(save);
    const versions = await WorkflowVersion.nextVersion(made.id);
    const again = await caller.workflows.autosave(save);
    expect(first).toMatchObject({ skipped: false, project_id: made.project_id });
    expect(again).toMatchObject({
      skipped: false,
      replayed: true,
      version: null,
      updated_at: first.updated_at,
      project_id: made.project_id
    });
    expect(await WorkflowVersion.nextVersion(made.id)).toBe(versions);
    expect((await Workflow.get<Workflow>(made.id))?.updated_at).toBe(first.updated_at);
  });
});
