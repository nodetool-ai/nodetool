import { afterEach, describe, expect, it } from "vitest";
import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { closeDb, executeRaw, getPortableDb, initTestDb, pingDb } from "../src/db.js";
import { ERASURE_STEPS } from "../src/personal-data.js";
import { resourceChangeOutbox } from "../src/schema/resource-change-outbox.js";
import { ModelChangeEvent, ModelObserver } from "../src/base-model.js";
import { Asset } from "../src/asset.js";
import {
  Application,
  listApplicationVersions,
  publishApplication
} from "../src/application.js";
import { GenerationAttachment, GenerationAttempt, GenerationOutput } from "../src/durable-generation.js";
import { commitFinishedStoryboard } from "../src/finish-storyboard.js";
import { ImageDocument } from "../src/image-document.js";
import { ImageDocumentVersion } from "../src/image-document-version.js";
import { JsScript } from "../src/js-script.js";
import { JsScriptVersion } from "../src/js-script-version.js";
import { Message } from "../src/message.js";
import { Prediction } from "../src/prediction.js";
import { Project } from "../src/project.js";
import { summarizeProjectDocumentPage } from "../src/project-summary.js";
import { Script, emptyScriptDocument } from "../src/script.js";
import { Storyboard, emptyStoryboardDocument } from "../src/storyboard.js";
import { TimelineSequence, type TimelineDocument } from "../src/timeline-sequence.js";
import { TimelineSequenceVersion } from "../src/timeline-sequence-version.js";
import { Workflow } from "../src/workflow.js";
import { WorkflowVersion } from "../src/workflow-version.js";
import { Workspace } from "../src/workspace.js";
import { McpOauthGrant, McpOauthToken } from "../src/mcp-oauth.js";
import { OauthPending } from "../src/oauth-pending.js";
import { initPgliteTestDb } from "./helpers/pglite-test-db.js";
import { deleteUnnamedBlob, stageProjectBlob } from "../src/project-blob.js";
import {
  endDeletedDocumentRestorePeriod,
  listDeletedDocuments,
  setDocumentRetentionDays
} from "../src/deleted-document.js";
import { restoreDeletedDocument } from "../src/deleted-document-restore.js";
import { eq } from "drizzle-orm";
import { mcpOauthGrants, mcpOauthTokens } from "../src/schema/mcp-oauth.js";

const OWNER = "dialect-owner";
const TIMELINE_DOCUMENT: TimelineDocument = { tracks: [], clips: [], markers: [] };
// Each fixture starts a fresh PGlite engine and runs the production migrations.
const DIALECT_TEST_TIMEOUT_MS = 60_000;

/** Every behavior fixture executes unchanged on both database engines. */
async function onBothDialects<T>(fixture: () => Promise<T>): Promise<T> {
  const results: T[] = [];
  for (const dialect of ["sqlite", "postgres"] as const) {
    await closeDb();
    ModelObserver.clear();
    if (dialect === "sqlite") {
      initTestDb({ strictProjects: true });
    } else {
      await initPgliteTestDb();
    }
    results.push(await fixture());
  }
  expect(results[1]).toEqual(results[0]);
  return results[0]!;
}

afterEach(async () => {
  ModelObserver.clear();
  await closeDb();
});

describe("model execution on SQLite and PostgreSQL", () => {
  it("erases resource-change delivery copies by their envelope owner", async () => {
    await onBothDialects(async () => {
      await getPortableDb().insert(resourceChangeOutbox).values(
        [OWNER, "other"].map((userId) => ({
          id: userId,
          payload: JSON.stringify({ payload: { owner_user_id: userId } }),
          created_at: new Date().toISOString()
        }))
      );
      const step = ERASURE_STEPS.find((entry) => entry.table === "resource_change_outbox")!;
      const report = await step.run({
        userId: OWNER, runIds: [], gameIds: [], applicationIds: [],
        grantIds: [], workflowIds: [], generationIds: [], options: {}
      });
      expect(report.deleted).toBe(1);
      const rows = await getPortableDb().select().from(resourceChangeOutbox);
      expect(rows.map((row) => row.id)).toEqual(["other"]);
      return report;
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("executes raw queries and Personal migration on the active engine", async () => {
    await onBothDialects(async () => {
      const asset = await Asset.create<Asset>({ id: "raw-query-asset", user_id: OWNER });
      expect(await executeRaw("SELECT id FROM nodetool_assets WHERE id = 'raw-query-asset'"))
        .toEqual({ rows: [{ id: "raw-query-asset" }] });
      await pingDb();
      expect(await Project.hasLooseRows(OWNER)).toBe(true);
      const migration = await Project.migrateToPersonal(OWNER);
      expect(await Project.hasLooseRows(OWNER)).toBe(false);
      const repeated = await Project.migrateToPersonal(OWNER);
      const projectId = (await Asset.get<Asset>(asset.id))?.project_id;
      expect(projectId).toBe(`personal:${OWNER}`);
      expect(migration.migrated).toBe(1);
      expect(migration.dangling).toBe(0);
      expect(repeated.migrated).toBe(0);
      await closeDb();
      await expect(pingDb()).rejects.toThrow("Database not initialized");
      await expect(executeRaw("SELECT 1")).rejects.toThrow("database not initialized");
      initTestDb({ strictProjects: true });
      await pingDb();
      expect(await executeRaw("SELECT id FROM nodetool_assets")).toEqual({ rows: [] });
      return { projectId, migrated: migration.migrated, dangling: migration.dangling, repeated: repeated.migrated };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("round-trips preset provenance as JSON text in both dialects", async () => {
    await onBothDialects(async () => {
      const row = await Prediction.create<Prediction>({ user_id: OWNER,
        preset_ids: ["camera.dolly-in"], preset_warnings: ["default fragment used"] });
      const loaded = await Prediction.findForUser(OWNER, row.id);
      expect(loaded?.preset_ids).toEqual(["camera.dolly-in"]);
      expect(loaded?.preset_warnings).toEqual(["default fragment used"]);
      return { ids: loaded?.preset_ids, warnings: loaded?.preset_warnings };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("pages a project's document cards and sums their spend in SQL", async () => {
    await onBothDialects(async () => {
      const projectId = "dialect-project";
      await Project.create<Project>({ id: projectId, user_id: OWNER, name: "P" });
      const board = await Storyboard.create<Storyboard>({
        user_id: OWNER, project_id: projectId, name: "Board",
        document: JSON.stringify(emptyStoryboardDocument())
      });
      await Script.create<Script>({ user_id: OWNER, project_id: projectId, name: "Script" });
      for (const cost of [0.25, 0.5, null]) {
        await Prediction.create<Prediction>({
          user_id: OWNER, project_id: projectId, document_id: board.id, cost
        });
      }
      const page = await summarizeProjectDocumentPage(OWNER, projectId, { offset: 0, limit: 10 });
      const card = page.documents.find((document) => document.ref === board.id);
      return {
        total: page.total,
        partial: page.partial,
        types: page.documents.map((document) => document.type).sort(),
        spendUsd: card?.spendUsd,
        unpricedCount: card?.unpricedCount
      };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("round-trips every document table and application capabilities without double encoding", async () => {
    await onBothDialects(async () => {
      const documentBytes: Record<string, string | undefined> = {};
      const expected: Record<string, string> = {};
      const timelineText = JSON.stringify(TIMELINE_DOCUMENT);
      const timeline = await TimelineSequence.create<TimelineSequence>({
        user_id: OWNER, project_id: "default", name: "Timeline", document: timelineText
      });
      documentBytes["timeline_sequences.document"] = (await TimelineSequence.get<TimelineSequence>(timeline.id))?.document;
      expected["timeline_sequences.document"] = timelineText;
      const timelineVersion = await TimelineSequenceVersion.create<TimelineSequenceVersion>({
        timeline_id: timeline.id, user_id: OWNER, document: timelineText
      });
      documentBytes["timeline_sequence_versions.document"] = (await TimelineSequenceVersion.get<TimelineSequenceVersion>(timelineVersion.id))?.document;
      expected["timeline_sequence_versions.document"] = timelineText;

      const sketchText = JSON.stringify({ sketch: { version: 3, layers: [] }, layerBindings: [] });
      const sketch = await ImageDocument.create<ImageDocument>({
        user_id: OWNER, project_id: "default", name: "Sketch", document: sketchText
      });
      documentBytes["image_documents.document"] = (await ImageDocument.get<ImageDocument>(sketch.id))?.document;
      expected["image_documents.document"] = sketchText;
      const sketchVersion = await ImageDocumentVersion.create<ImageDocumentVersion>({
        image_document_id: sketch.id, user_id: OWNER, document: sketchText
      });
      documentBytes["image_document_versions.document"] = (await ImageDocumentVersion.get<ImageDocumentVersion>(sketchVersion.id))?.document;
      expected["image_document_versions.document"] = sketchText;

      const boardText = JSON.stringify(emptyStoryboardDocument());
      const board = await Storyboard.create<Storyboard>({ user_id: OWNER, document: boardText });
      documentBytes["storyboards.document"] = (await Storyboard.get<Storyboard>(board.id))?.document;
      expected["storyboards.document"] = boardText;

      const appDocument = createEmptyDocument("Dialect app");
      const appText = JSON.stringify(appDocument);
      const app = await Application.create<Application>({ user_id: OWNER, document: appText });
      documentBytes["applications.document"] = (await Application.get<Application>(app.id))?.document;
      expected["applications.document"] = appText;
      // Application versions have public functions rather than a DBModel class.
      await publishApplication(app);
      const [release] = await listApplicationVersions(app.id, 100, OWNER);
      documentBytes["application_versions.document"] = JSON.stringify(release?.document);
      documentBytes["application_versions.capabilities"] = JSON.stringify(release?.capabilities);
      expected["application_versions.document"] = appText;
      expected["application_versions.capabilities"] = JSON.stringify({ workflows: [], resources: [] });

      const scriptText = JSON.stringify(emptyScriptDocument());
      const script = await Script.create<Script>({ user_id: OWNER, document: scriptText });
      documentBytes["scripts.document"] = (await Script.get<Script>(script.id))?.document;
      expected["scripts.document"] = scriptText;
      const jsText = JSON.stringify(emptyJsScriptDocument());
      const js = await JsScript.create<JsScript>({ user_id: OWNER, document: jsText });
      documentBytes["js_scripts.document"] = (await JsScript.get<JsScript>(js.id))?.document;
      expected["js_scripts.document"] = jsText;
      const jsVersion = await JsScriptVersion.create<JsScriptVersion>({
        js_script_id: js.id, user_id: OWNER, document: jsText
      });
      documentBytes["js_script_versions.document"] = (await JsScriptVersion.get<JsScriptVersion>(jsVersion.id))?.document;
      expected["js_script_versions.document"] = jsText;
      expect(Object.keys(documentBytes)).toHaveLength(11);
      expect(documentBytes).toEqual(expected);
      return documentBytes;
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("round-trips true and false through each integer boolean column", async () => {
    await onBothDialects(async () => {
      const results: Array<Record<string, boolean | null | undefined>> = [];
      const prediction = await Prediction.create<Prediction>({ user_id: OWNER });
      const attempt = await GenerationAttempt.create<GenerationAttempt>({ generation_id: prediction.id, provider: "test" });
      const output = await GenerationOutput.create<GenerationOutput>({
        generation_id: prediction.id, attempt_id: attempt.id, output_key: "image"
      });
      for (const value of [true, false]) {
        const workflow = await Workflow.create<Workflow>({ user_id: OWNER, receive_clipboard: value });
        const message = await Message.create<Message>({
          user_id: OWNER, thread_id: "test-thread", content: "Message string", agent_mode: value, help_mode: value
        });
        const workspace = await Workspace.create<Workspace>({
          user_id: OWNER, name: "Workspace", path: "workspaces/test", is_default: value
        });
        const attachment = await GenerationAttachment.create<GenerationAttachment>({
          generation_id: prediction.id, output_id: output.id, target_type: "asset",
          target_id: value ? "selected-asset" : "unselected-asset", selected: value
        });
        const loadedMessage = await Message.get<Message>(message.id);
        expect(loadedMessage?.content).toBe("Message string");
        const row = {
          receive_clipboard: (await Workflow.get<Workflow>(workflow.id))?.receive_clipboard,
          agent_mode: loadedMessage?.agent_mode,
          help_mode: loadedMessage?.help_mode,
          is_default: (await Workspace.get<Workspace>(workspace.id))?.is_default,
          selected: (await GenerationAttachment.get<GenerationAttachment>(attachment.id))?.selected
        };
        expect(row).toEqual({ receive_clipboard: value, agent_mode: value, help_mode: value, is_default: value, selected: value });
        results.push(row);
      }
      return results;
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("upserts an existing row through save and notifies once per successful write", async () => {
    await onBothDialects(async () => {
      const events: ModelChangeEvent[] = [];
      ModelObserver.subscribe((_, event) => events.push(event), "Asset");
      const asset = await Asset.create<Asset>({ user_id: OWNER, name: "Before", metadata: { value: 1 } });
      asset.name = "After";
      asset.metadata = { value: 2 };
      await asset.save();
      const loaded = await Asset.get<Asset>(asset.id);
      expect(events).toEqual([ModelChangeEvent.CREATED, ModelChangeEvent.UPDATED]);
      expect((await Asset.findMany(OWNER, [asset.id]))).toHaveLength(1);
      return { name: loaded?.name, metadata: loaded?.metadata, events };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("finds assets by a string in their metadata, with LIKE wildcards escaped", async () => {
    await onBothDialects(async () => {
      const copyOf = (sourceId: string, name: string) =>
        Asset.create<Asset>({
          user_id: OWNER,
          name,
          metadata: { workspace_hash: "h", copied_from_asset_id: sourceId }
        });
      await copyOf("a_c%", "copy");
      // `_` and `%` are LIKE wildcards; an unescaped pattern would match these.
      await copyOf("abc%", "wildcard twin");
      await copyOf("a_cX", "longer id");
      await Asset.create<Asset>({ user_id: OWNER, name: "plain", metadata: null });
      await Asset.create<Asset>({
        user_id: "someone-else",
        name: "theirs",
        metadata: { copied_from_asset_id: "a_c%" }
      });
      const found = await Asset.findByMetadataString(OWNER, "default", "copied_from_asset_id", "a_c%");
      expect(found.map((asset) => asset.name)).toEqual(["copy"]);
      expect(await Asset.findByMetadataString(
        OWNER,
        "other-project",
        "copied_from_asset_id",
        "a_c%"
      )).toEqual([]);
      return found.map((asset) => asset.name);
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("rejects missing, foreign and deleted projects without inserting or notifying", async () => {
    await onBothDialects(async () => {
      await Project.create<Project>({ id: "foreign-project", user_id: "another-owner" });
      await Project.create<Project>({ id: "deleted-project", user_id: OWNER, deleted_at: "2026-01-01T00:00:00.000Z" });
      const events: ModelChangeEvent[] = [];
      ModelObserver.subscribe((_, event) => events.push(event));
      const errors: string[] = [];
      for (const [projectId, error] of [
        ["missing-project", "Project not found"],
        ["foreign-project", "Project not found"],
        ["deleted-project", "Project has been deleted"]
      ]) {
        await expect(Asset.create<Asset>({ id: projectId, user_id: OWNER, project_id: projectId })).rejects.toThrow(error);
        expect(await Asset.get<Asset>(projectId)).toBeNull();
        errors.push(error);
      }
      expect(events).toEqual([]);
      return { errors, events };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("resolves one short id match and rejects two matches", async () => {
    await onBothDialects(async () => {
      const prefix = "012345abcdef";
      const firstId = `${prefix}${"0".repeat(20)}`;
      const secondId = `${prefix}${"1".repeat(20)}`;
      await Asset.create<Asset>({ id: firstId, user_id: OWNER });
      const single = await Asset.get<Asset>(prefix);
      expect(single?.id).toBe(firstId);
      await Asset.create<Asset>({ id: secondId, user_id: OWNER });
      await expect(Asset.get<Asset>(prefix)).rejects.toThrow(`short id "${prefix}" matches more than one row; use the full id`);
      expect(await Asset.get<Asset>("012345abcde")).toBeNull();
      return { single: single?.id, full: (await Asset.get<Asset>(secondId))?.id };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("rewrites the paths under a project directory in one statement, case-sensitively and without wildcards", async () => {
    await onBothDialects(async () => {
      const project = "default";
      await Project.create<Project>({ id: "elsewhere", user_id: OWNER, name: "Elsewhere" });
      const make = (workspace_path: string, project_id = project) =>
        Asset.create<Asset>({ user_id: OWNER, project_id, workspace_path });
      const inside = await make("Shots/a.png");
      const nested = await make("Shots/day 1/b.png");
      // A sibling whose name starts like the directory, a differently cased
      // one, and another project's file stay.
      const sibling = await make("Shots2/c.png");
      const cased = await make("shots/d.png");
      const other = await make("Shots/f.png", "elsewhere");
      // `_` is a LIKE wildcard, so `A_b/%` would also match `Axb/`.
      const underscore = await make("A_b/g.png");
      const lookalike = await make("Axb/h.png");
      const moved = await Asset.moveWorkspaceDirectory(OWNER, project, "Shots", "Takes/Wide");
      const movedUnderscore = await Asset.moveWorkspaceDirectory(OWNER, project, "A_b", "C");
      const paths = await Promise.all(
        [inside, nested, sibling, cased, other, underscore, lookalike].map(
          async (asset) => (await Asset.get<Asset>(asset.id))?.workspace_path
        )
      );
      expect([moved, movedUnderscore]).toEqual([2, 1]);
      expect(paths).toEqual([
        "Takes/Wide/a.png",
        "Takes/Wide/day 1/b.png",
        "Shots2/c.png",
        "shots/d.png",
        "Shots/f.png",
        "C/g.png",
        "Axb/h.png"
      ]);
      return { moved, paths };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("lists a row filed under a directory id at Home outside a project listing", async () => {
    await onBothDialects(async () => {
      const filed = await Asset.create<Asset>({
        user_id: OWNER,
        name: "filed",
        parent_id: "dir:p1:Shots"
      });
      await Asset.create<Asset>({ user_id: OWNER, name: "in a folder row", parent_id: "folder-row" });
      const [home] = await Asset.paginate(OWNER, { parentId: OWNER });
      const names = home.map((asset) => asset.name);
      expect(names).toEqual([filed.name]);
      return names;
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("lists only the rows whose bytes still have to move into the project folder", async () => {
    await onBothDialects(async () => {
      const project = "default";
      await Project.create<Project>({ id: "elsewhere", user_id: OWNER, name: "Elsewhere" });
      const make = (name: string, fields: Record<string, unknown> = {}) =>
        Asset.create<Asset>({
          user_id: OWNER,
          project_id: project,
          name,
          created_at: `2024-01-01T00:00:0${name.length % 10}.000Z`,
          ...fields
        });
      const legacy = await make("a");
      const started = await make("bb", {
        metadata: { workspace_move_target: "Shots/bb.png" }
      });
      const switched = await make("ccc", {
        workspace_path: "ccc.png",
        metadata: { workspace_move_target: "ccc.png", workspace_size: 3 }
      });
      // Never listed: a file in the folder, a file referenced in place, a
      // folder row, a row that only holds the key's name as a value, and a
      // row of another project.
      await make("dddd", { workspace_path: "dddd.png" });
      await make("eeeee", { external_path: "/media/eeeee.png" });
      await make("ffffff", { content_type: "folder" });
      await make("ggggggg", {
        workspace_path: "ggggggg.png",
        metadata: { note: "\"workspace_move_target\"" }
      });
      const other = await make("hhhhhhhh", { project_id: "elsewhere" });

      const waiting = (await Asset.listAwaitingFolderMove(OWNER, project)).map(
        (asset) => asset.name
      );
      expect(waiting).toEqual([legacy.name, started.name, switched.name]);

      const projects = (await Asset.listProjectsAwaitingFolderMove())
        .map((row) => `${row.userId}/${row.projectId}`)
        .sort();
      expect(projects).toEqual([`${OWNER}/${project}`, `${OWNER}/${other.project_id}`]);

      // The count covers every project: the three above and the other one.
      const count = await Asset.countAwaitingFolderMove(OWNER);
      expect(count).toBe(waiting.length + 1);

      // Only a row with no file yet holds a path for its copy.
      const moving = (await Asset.findMovingTo(OWNER, project)).map((a) => a.name);
      expect(moving).toEqual([started.name]);
      const exact = await Asset.findMovingTo(OWNER, project, "Shots/bb.png");
      const none = await Asset.findMovingTo(OWNER, project, "Shots/BB.png");
      expect([exact.length, none.length]).toEqual([1, 0]);

      const children = [
        await Asset.countChildren(OWNER, "no-such-folder"),
        await (async () => {
          await make("i", { parent_id: legacy.id });
          return Asset.countChildren(OWNER, legacy.id);
        })(),
        await Asset.countChildren("someone-else", legacy.id)
      ];
      expect(children).toEqual([0, 1, 0]);
      return { waiting, projects, count, moving, children };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("writes where an asset's bytes are only while the row is what was read", async () => {
    await onBothDialects(async () => {
      const read = { note: "kept", size: 1 };
      const asset = await Asset.create<Asset>({
        user_id: OWNER,
        name: "fox",
        metadata: read
      });
      const updatedAt = (await Asset.get<Asset>(asset.id))?.updated_at;
      const events: ModelChangeEvent[] = [];
      ModelObserver.subscribe((_, event) => events.push(event), "Asset");

      // Recording a step of the move writes metadata alone and stays silent.
      asset.metadata = { ...read, workspace_move_target: "fox.png" };
      asset.name = "not written";
      expect(await asset.saveMoveStateIf({ workspace_path: null, metadata: { other: 1 } })).toBe(false);
      expect(await asset.saveMoveStateIf({ workspace_path: "fox.png", metadata: read })).toBe(false);
      expect(await asset.saveMoveStateIf({ workspace_path: null, metadata: read })).toBe(true);
      expect(events).toEqual([]);
      const recorded = asset.metadata;

      // Another writer renames the asset. Only the placement columns are
      // written afterwards, so the new name stays.
      const renamed = await Asset.get<Asset>(asset.id);
      renamed!.name = "renamed";
      await renamed!.save();
      events.length = 0;

      asset.workspace_path = "fox.png";
      asset.parent_id = OWNER;
      asset.size = 3;
      asset.metadata = { ...recorded, workspace_size: 3 };
      expect(await asset.saveFilePlacementIf({ workspace_path: null, metadata: read })).toBe(false);
      expect(await asset.saveFilePlacementIf({ workspace_path: null, metadata: recorded })).toBe(true);
      // The same write again finds the row changed and writes nothing.
      expect(await asset.saveFilePlacementIf({ workspace_path: null, metadata: recorded })).toBe(false);
      expect(events).toEqual([ModelChangeEvent.UPDATED]);

      const stored = await Asset.get<Asset>(asset.id);
      const row = {
        name: stored?.name,
        workspace_path: stored?.workspace_path,
        parent_id: stored?.parent_id,
        size: stored?.size,
        metadata: stored?.metadata
      };
      expect(row).toEqual({
        name: "renamed",
        workspace_path: "fox.png",
        parent_id: OWNER,
        size: 3,
        metadata: { ...recorded, workspace_size: 3 }
      });
      // `updated_at` versions the asset's URL, and the bytes did not change.
      expect(stored?.updated_at).toBe(renamed!.updated_at);
      expect(updatedAt).toBeDefined();

      // A row that references a file in place is never given a folder file.
      const linked = await Asset.create<Asset>({
        user_id: OWNER,
        external_path: "/media/plate.png"
      });
      linked.workspace_path = "plate.png";
      const refused = await linked.saveFilePlacementIf({ workspace_path: null, metadata: null });
      expect(refused).toBe(false);
      expect((await Asset.get<Asset>(linked.id))?.workspace_path).toBeNull();

      // A deleted row is not brought back.
      await stored!.delete();
      asset.metadata = {};
      expect(await asset.saveMoveStateIf({ workspace_path: "fox.png", metadata: row.metadata! })).toBe(false);
      expect(await Asset.get<Asset>(asset.id)).toBeNull();
      return { row, refused };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("uses returning for metadata CAS and notifies only after the matching update", async () => {
    await onBothDialects(async () => {
      const asset = await Asset.create<Asset>({ user_id: OWNER, metadata: { version: 1 } });
      const events: ModelChangeEvent[] = [];
      ModelObserver.subscribe((_, event) => events.push(event), "Asset");
      asset.metadata = { version: 2 };
      expect(await asset.saveIfMetadataMatches({ version: 0 })).toBe(false);
      expect((await Asset.get<Asset>(asset.id))?.metadata).toEqual({ version: 1 });
      expect(events).toEqual([]);
      expect(await asset.saveIfMetadataMatches({ version: 1 })).toBe(true);
      expect(await asset.saveIfMetadataMatches({ version: 1 })).toBe(false);
      const metadata = (await Asset.get<Asset>(asset.id))?.metadata;
      expect(metadata).toEqual({ version: 2 });
      expect(events).toEqual([ModelChangeEvent.UPDATED]);
      return { metadata, events };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("compares metadata without object key order and preserves CAS and null semantics", async () => {
    await onBothDialects(async () => {
      const metadata = { keep: 1, nodetool_entity: { kind: "character", name: "Mara", descriptor: { z: 1, a: [{ y: 2, x: 3 }] } } };
      const asset = await Asset.create<Asset>({ user_id: OWNER, metadata });
      const raw = await executeRaw(`SELECT metadata FROM nodetool_assets WHERE id = '${asset.id}'`);
      const stored = raw.rows[0]!.metadata;
      expect(typeof stored).toBe("string");
      expect(JSON.stringify(JSON.parse(String(stored)))).toBe(stored);
      const expected = { nodetool_entity: { descriptor: { a: [{ x: 3, y: 2 }], z: 1 }, name: "Mara", kind: "character" }, keep: 1 };
      asset.metadata = { saved: true };
      expect(await asset.saveIfMetadataMatches({ ...expected, keep: 2 })).toBe(false);
      expect(await asset.saveIfMetadataMatches(null)).toBe(false);
      expect(await asset.saveIfMetadataMatches(expected)).toBe(true);
      expect(await asset.saveIfMetadataMatches(expected)).toBe(false);
      const empty = await Asset.create<Asset>({ user_id: OWNER, metadata: null });
      empty.metadata = {};
      expect(await empty.saveIfMetadataMatches({})).toBe(false);
      expect(await empty.saveIfMetadataMatches(null)).toBe(true);
      expect(await empty.saveIfMetadataMatches(null)).toBe(false);
      empty.metadata = null;
      expect(await empty.saveIfMetadataMatches({})).toBe(true);
      expect(await empty.saveIfMetadataMatches(null)).toBe(true);
      const rival = await Asset.get<Asset>(asset.id);
      expect(rival).not.toBeNull();
      asset.metadata = { winner: "first" };
      rival!.metadata = { winner: "second" };
      const writes = await Promise.all([
        asset.saveIfMetadataMatches({ saved: true }),
        rival!.saveIfMetadataMatches({ saved: true })
      ]);
      expect(writes.filter(Boolean)).toHaveLength(1);
      return { empty: (await Asset.get<Asset>(empty.id))?.metadata };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("finishes a storyboard and updates its timeline using serialized document text", async () => {
    await onBothDialects(async () => {
      const board = await Storyboard.create<Storyboard>({ user_id: OWNER });
      const events: Array<[string, ModelChangeEvent]> = [];
      ModelObserver.subscribe((model, event) => events.push([model.constructor.name, event]));
      const firstDocument = { ...TIMELINE_DOCUMENT, scriptEnabled: false };
      const first = await commitFinishedStoryboard({ board, document: firstDocument, width: 1280, height: 720, durationMs: 0 });
      expect(first.timeline.document).toBe(JSON.stringify(firstDocument));
      const secondDocument = { ...TIMELINE_DOCUMENT, scriptEnabled: true };
      const second = await commitFinishedStoryboard({
        board: first.board, timeline: first.timeline, document: secondDocument, width: 1280, height: 720, durationMs: 0
      });
      expect(second.timeline.document).toBe(JSON.stringify(secondDocument));
      expect(second.timeline.toDocument()).toEqual(secondDocument);
      expect(second.board.timeline_id).toBe(second.timeline.id);
      expect(events).toEqual([
        ["Storyboard", ModelChangeEvent.UPDATED], ["TimelineSequence", ModelChangeEvent.CREATED],
        ["Storyboard", ModelChangeEvent.UPDATED], ["TimelineSequence", ModelChangeEvent.UPDATED]
      ]);
      return { document: second.timeline.document, width: second.timeline.width, height: second.timeline.height, events };
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("keeps the replaced revision in the save's transaction, and nothing on a lost compare-and-set", async () => {
    const result = await onBothDialects(async () => {
      const keep = { name: "Kept", saveType: "manual" };
      const timeline = await TimelineSequence.create<TimelineSequence>({
        user_id: OWNER, project_id: "default", name: "Timeline", document: JSON.stringify(TIMELINE_DOCUMENT)
      });
      const stale = await TimelineSequence.updateFieldsIfUnchanged(
        timeline.id, "2000-01-01T00:00:00.000Z", { name: "Stale" }, undefined, keep
      );
      const saved = await TimelineSequence.updateFieldsIfUnchanged(
        timeline.id, timeline.updated_at, { name: "Saved" }, undefined, keep
      );
      const timelineVersions = await TimelineSequenceVersion.listForTimeline(timeline.id);

      const workflow = await Workflow.create<Workflow>({
        user_id: OWNER, name: "Flow", graph: { nodes: [{ id: "a" }], edges: [] }
      });
      const workflowKeep = { name: null, saveType: "checkpoint", description: "Kept" };
      const lost = await Workflow.updateFieldsIfUnchanged(
        workflow.id, "2000-01-01T00:00:00.000Z", { name: "Lost" }, undefined, workflowKeep
      );
      const first = await Workflow.updateFieldsIfUnchanged(
        workflow.id, workflow.updated_at, { graph: { nodes: [{ id: "b" }], edges: [] } }, undefined, workflowKeep
      );
      await Workflow.updateFieldsIfUnchanged(
        workflow.id, first!.updated_at, { graph: { nodes: [{ id: "c" }], edges: [] } }, undefined, workflowKeep
      );
      const workflowVersions = await WorkflowVersion.listForWorkflow(workflow.id);
      return {
        stale, savedName: saved?.name,
        timelineVersions: timelineVersions.map((v) => [v.version, v.name, v.save_type]),
        lost,
        workflowVersions: workflowVersions
          .map((v) => [v.version, v.name, v.description, (v.graph.nodes[0] as { id: string }).id])
          .sort()
      };
    });
    expect(result).toEqual({
      stale: null,
      savedName: "Saved",
      timelineVersions: [[1, "Kept", "manual"]],
      lost: null,
      workflowVersions: [[1, "Flow", "Kept", "a"], [2, "Flow", "Kept", "b"]]
    });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("deletes, keeps, restores and purges a document in one transaction each", async () => {
    setDocumentRetentionDays(30);
    try {
      const result = await onBothDialects(async () => {
        const project = await Project.create<Project>({ user_id: OWNER, name: "Kept" });
        const timeline = await TimelineSequence.create<TimelineSequence>({
          user_id: OWNER, project_id: project.id, name: "Cut", document: JSON.stringify(TIMELINE_DOCUMENT)
        });
        await TimelineSequenceVersion.snapshot(timeline, { saveType: "manual" });
        const workflow = await Workflow.create<Workflow>({ user_id: OWNER, name: "Flow", graph: { nodes: [], edges: [] } });
        const deleted = [
          await TimelineSequence.deleteOwned(OWNER, timeline.id),
          await Workflow.deleteOwned(OWNER, workflow.id),
          await Workflow.deleteOwned(OWNER, workflow.id)
        ];
        const listed = (await listDeletedDocuments(OWNER)).map((entry) => entry.kind).sort();
        // A recreated workflow keeps the id: the restore refuses and changes nothing.
        await Workflow.create<Workflow>({ ...workflow.toRow(), name: "Again" });
        const refused = (await restoreDeletedDocument(OWNER, "workflow", workflow.id)).outcome;
        const restored = (await restoreDeletedDocument(OWNER, "timeline", timeline.id)).outcome;
        const versions = (await TimelineSequenceVersion.listForTimeline(timeline.id)).length;
        const ended = await endDeletedDocumentRestorePeriod(OWNER, "workflow", workflow.id);
        return {
          deleted, listed, refused, restored, versions, ended,
          workflowName: (await Workflow.get<Workflow>(workflow.id))?.name,
          timelineName: (await TimelineSequence.findById(timeline.id))?.name,
          left: await listDeletedDocuments(OWNER)
        };
      });
      expect(result).toEqual({
        deleted: [true, true, false],
        listed: ["timeline", "workflow"],
        refused: "failed",
        restored: "restored",
        versions: 1,
        ended: true,
        workflowName: "Again",
        timelineName: "Cut",
        left: []
      });
    } finally {
      setDocumentRetentionDays(null);
    }
  }, DIALECT_TEST_TIMEOUT_MS);

  it("deletes a blob object under its hash's lock only while no row names the hash (review F27)", async () => {
    const result = await onBothDialects(async () => {
      const hash = "a".repeat(64);
      const removed: string[] = [];
      const unnamed = await deleteUnnamedBlob(hash, async () => {
        removed.push("unnamed");
        return true;
      });
      await stageProjectBlob({ projectId: "p1", userId: OWNER, hash, size: 1, transferId: "t1" });
      const named = await deleteUnnamedBlob(hash, async () => {
        removed.push("named");
        return true;
      });
      return { unnamed, named, removed };
    });
    expect(result).toEqual({ unnamed: true, named: false, removed: ["unnamed"] });
  }, DIALECT_TEST_TIMEOUT_MS);

  // A refresh that read the token rows before a revocation committed must not
  // issue a pair afterwards: rotation and minting check the grant under its
  // lock. The fixture leaves the token rows of a revoked grant in place, the
  // state that refresh saw in the race.
  it("issues no tokens for a revoked grant on both engines", async () => {
    const result = await onBothDialects(async () => {
      const grant = await McpOauthGrant.create({
        user_id: OWNER,
        client_id: "nodetool-native",
        client_name: "NodeTool desktop apps",
        scope: "native",
        resource: "https://nodetool.example",
        kind: "native",
        app_name: "timeline",
        device_name: "Edit bay"
      });
      const pair = await McpOauthToken.mintPair(grant.id, "native");
      await getPortableDb()
        .update(mcpOauthGrants)
        .set({ revoked_at: new Date().toISOString() })
        .where(eq(mcpOauthGrants.id, grant.id));
      const rotation = await McpOauthToken.rotateRefresh(pair.refreshToken);
      let minted = "minted";
      try {
        await McpOauthToken.mintPair(grant.id, "native");
      } catch {
        minted = "refused";
      }
      const live = await getPortableDb()
        .select({ id: mcpOauthTokens.id })
        .from(mcpOauthTokens)
        .where(eq(mcpOauthTokens.grant_id, grant.id));
      await McpOauthGrant.revoke(OWNER, grant.id);
      const afterRevoke = await getPortableDb()
        .select({ id: mcpOauthTokens.id })
        .from(mcpOauthTokens)
        .where(eq(mcpOauthTokens.grant_id, grant.id));
      return { rotation, minted, tokens: live.length, afterRevoke: afterRevoke.length };
    });
    expect(result).toEqual({ rotation: null, minted: "refused", tokens: 2, afterRevoke: 0 });
  }, DIALECT_TEST_TIMEOUT_MS);

  it("runs a native device session's rotation, lost-rotation retry and handle on both engines", async () => {
    const result = await onBothDialects(async () => {
      const grant = await McpOauthGrant.create({
        user_id: OWNER,
        client_id: "nodetool-native",
        client_name: "NodeTool desktop apps",
        scope: "native",
        resource: "https://nodetool.example",
        kind: "native",
        app_name: "timeline",
        device_name: "Edit bay"
      });
      const handle = await McpOauthGrant.issueRevocationHandle(grant.id);
      const secondHandle = await McpOauthGrant.issueRevocationHandle(grant.id);
      const pair = await McpOauthToken.mintPair(grant.id, "native");
      const first = await McpOauthToken.rotateRefresh(pair.refreshToken);
      const lost = await McpOauthToken.rotateRefresh(pair.refreshToken);
      const discarded =
        first && "accessToken" in first
          ? await McpOauthToken.rotateRefresh(first.refreshToken)
          : null;
      const verified = await McpOauthToken.verifyNativeAccess(pair.accessToken);
      const ended = await McpOauthGrant.endByRevocationHandle(handle!);
      const again = await McpOauthGrant.endByRevocationHandle(handle!);
      const code = await OauthPending.putCode({ grantId: grant.id }, OWNER);
      const spent = await OauthPending.consumeCode(code);
      const replay = await OauthPending.consumeCode(code);
      return {
        prefixes: [pair.accessToken.slice(0, 4), pair.refreshToken.slice(0, 4)],
        handleOnce: [handle?.startsWith("nth_"), secondHandle],
        first: first !== null && "grantKind" in first ? first.grantKind : null,
        lost: lost !== null && "accessToken" in lost,
        discarded,
        verifiedUser: verified?.userId,
        ended: [ended.outcome, again.outcome],
        code: [spent?.consumedBefore, replay?.consumedBefore]
      };
    });
    expect(result).toEqual({
      prefixes: ["ntd_", "ntr_"],
      handleOnce: [true, null],
      first: "native",
      lost: true,
      // The lost rotation's unused replacement is gone after the retry.
      discarded: null,
      verifiedUser: OWNER,
      ended: ["ended", "already_ended"],
      code: [false, true]
    });
  }, DIALECT_TEST_TIMEOUT_MS);
});
