import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";

import {
  closeDb,
  executeRawQuery,
  getPortableDb,
  getRawDb,
  initTestDb
} from "../src/db.js";
import { ModelObserver } from "../src/base-model.js";
import { Asset } from "../src/asset.js";
import { Application } from "../src/application.js";
import { Game } from "../src/game.js";
import { ImageDocument } from "../src/image-document.js";
import { JsScript } from "../src/js-script.js";
import { Project } from "../src/project.js";
import { Script, emptyScriptDocument } from "../src/script.js";
import { Storyboard, emptyStoryboardDocument } from "../src/storyboard.js";
import { TimelineSequence } from "../src/timeline-sequence.js";
import { Workflow } from "../src/workflow.js";
import { Workspace } from "../src/workspace.js";
import {
  documentMutations,
  documentRevisionDeltas,
  documentUndoEntries
} from "../src/schema/index.js";
import {
  MigrationRunner,
  SQLiteMigrationAdapter,
  migrations
} from "../src/migrations/index.js";
import { initPgliteTestDb } from "./helpers/pglite-test-db.js";

const OWNER = "live-state-owner";
const ACTOR = "live-state-actor";
const NOW = "2026-12-26T15:00:00.000Z";

const TABLES_GAINING_REVISION = [
  "nodetool_workflows",
  "scripts",
  "applications",
  "js_scripts",
  "games",
  "nodetool_assets"
] as const;

const ALL_DOCUMENT_TABLES = [
  ...TABLES_GAINING_REVISION,
  "timeline_sequences",
  "image_documents",
  "storyboards"
] as const;

afterEach(async () => {
  ModelObserver.clear();
  await closeDb();
});

async function seedLiveHistory(
  kind: string,
  documentId: string,
  userId = OWNER
): Promise<void> {
  const db = getPortableDb();
  await db.insert(documentUndoEntries).values({
    id: `undo-${kind}-${documentId}`,
    kind,
    document_id: documentId,
    user_id: userId,
    actor_user_id: ACTOR,
    seq: 1,
    state: "applied",
    group_id: null,
    mutation_id: "0123456789abcdef0123456789abcdef",
    base_revision: 0,
    result_revision: 1,
    label: "Test edit",
    actor_instance: "inst-1",
    payload_format: "delta",
    forward_payload: "{}",
    inverse_payload: "{}",
    payload_bytes: 4,
    created_at: NOW
  });
  await db.insert(documentRevisionDeltas).values({
    kind,
    document_id: documentId,
    user_id: userId,
    revision: 1,
    base_revision: 0,
    transition_type: "apply",
    mutation_id: "0123456789abcdef0123456789abcdef",
    actor_instance: "inst-1",
    delta_json: "{}",
    delta_omitted: 0,
    delta_bytes: 2,
    created_at: NOW
  });
}

describe("Phase 0 live document state schema and migrations", () => {
  it("provisions revision columns, live history tables, and document_mutations extensions via initTestDb()", () => {
    initTestDb();
    const raw = getRawDb();

    for (const table of ALL_DOCUMENT_TABLES) {
      const col = raw
        .prepare(`SELECT name, type, "notnull", dflt_value FROM pragma_table_info(?) WHERE name = 'revision'`)
        .get(table) as
        | { name: string; type: string; notnull: number; dflt_value: string | null }
        | undefined;
      expect(col, `${table}.revision`).toEqual({
        name: "revision",
        type: "INTEGER",
        notnull: 1,
        dflt_value: "0"
      });
    }

    const mutCols = new Map(
      (
        raw
          .prepare(`SELECT name, type, "notnull", dflt_value FROM pragma_table_info('document_mutations')`)
          .all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>
      ).map((row) => [row.name, row])
    );
    expect(mutCols.get("result_revision")).toEqual({
      name: "result_revision",
      type: "INTEGER",
      notnull: 1,
      dflt_value: "0"
    });
    expect(mutCols.get("request_hash")?.type).toBe("TEXT");
    expect(mutCols.get("request_hash")?.notnull).toBe(0);
    expect(mutCols.get("outcome_json")?.type).toBe("TEXT");
    expect(mutCols.get("outcome_json")?.notnull).toBe(0);

    const undoIndexes = raw
      .prepare(`SELECT name, "unique" AS uniq FROM pragma_index_list('document_undo_entries')`)
      .all() as Array<{ name: string; uniq: number }>;
    expect(undoIndexes).toEqual(
      expect.arrayContaining([
        { name: "idx_due_doc_seq", uniq: 1 },
        { name: "idx_due_doc_state_seq", uniq: 0 },
        { name: "idx_due_owner", uniq: 0 }
      ])
    );

    const deltaIndexes = raw
      .prepare(`SELECT name, "unique" AS uniq FROM pragma_index_list('document_revision_deltas')`)
      .all() as Array<{ name: string; uniq: number }>;
    expect(deltaIndexes).toEqual(
      expect.arrayContaining([{ name: "idx_drd_owner", uniq: 0 }])
    );

    const deltaPkCols = (
      raw
        .prepare(`SELECT name, pk FROM pragma_table_info('document_revision_deltas') WHERE pk > 0 ORDER BY pk ASC`)
        .all() as Array<{ name: string; pk: number }>
    ).map((row) => row.name);
    expect(deltaPkCols).toEqual(["kind", "document_id", "revision"]);
  });

  it("enforces CHECK, UNIQUE, and composite PK constraints on SQLite", async () => {
    initTestDb();
    const db = getPortableDb();

    await seedLiveHistory("workflow", "doc-1");

    // Unique index (kind, document_id, seq) rejects duplicate seq.
    await expect(
      db.insert(documentUndoEntries).values({
        id: "undo-dup",
        kind: "workflow",
        document_id: "doc-1",
        user_id: OWNER,
        actor_user_id: ACTOR,
        seq: 1,
        state: "applied",
        group_id: null,
        mutation_id: null,
        base_revision: 0,
        result_revision: 1,
        label: "Dup",
        actor_instance: "",
        payload_format: "delta",
        forward_payload: "{}",
        inverse_payload: "{}",
        payload_bytes: 4,
        created_at: NOW
      })
    ).rejects.toThrow();

    // CHECK (state IN ('applied', 'undone')) rejects invalid state values.
    await expect(
      db.insert(documentUndoEntries).values({
        id: "undo-bad-state",
        kind: "workflow",
        document_id: "doc-1",
        user_id: OWNER,
        actor_user_id: ACTOR,
        seq: 2,
        state: "invalid_state",
        group_id: null,
        mutation_id: null,
        base_revision: 1,
        result_revision: 2,
        label: "Bad",
        actor_instance: "",
        payload_format: "delta",
        forward_payload: "{}",
        inverse_payload: "{}",
        payload_bytes: 4,
        created_at: NOW
      })
    ).rejects.toThrow();

    // Valid 'undone' state succeeds.
    await db.insert(documentUndoEntries).values({
      id: "undo-undone",
      kind: "workflow",
      document_id: "doc-1",
      user_id: OWNER,
      actor_user_id: ACTOR,
      seq: 2,
      state: "undone",
      group_id: null,
      mutation_id: null,
      base_revision: 1,
      result_revision: 2,
      label: "Undone",
      actor_instance: "",
      payload_format: "delta",
      forward_payload: "{}",
      inverse_payload: "{}",
      payload_bytes: 4,
      created_at: NOW
    });

    // Composite PK (kind, document_id, revision) rejects duplicate revision.
    await expect(
      db.insert(documentRevisionDeltas).values({
        kind: "workflow",
        document_id: "doc-1",
        user_id: OWNER,
        revision: 1,
        base_revision: 0,
        transition_type: "apply",
        mutation_id: null,
        actor_instance: "",
        delta_json: "{}",
        delta_omitted: 0,
        delta_bytes: 2,
        created_at: NOW
      })
    ).rejects.toThrow();

    // New document_mutations replay columns round-trip with default result_revision = 0.
    await db.insert(documentMutations).values({
      id: "mut-1",
      kind: "workflow",
      document_id: "doc-1",
      mutation_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      result_updated_at: NOW,
      schema_version: 1,
      stripped_json: "[]",
      left_file_json: null,
      result_revision: 2,
      request_hash: "deadbeef",
      outcome_json: JSON.stringify({ baseRevision: 1, revision: 2 }),
      created_at: NOW
    });
    const [mutRow] = await db
      .select()
      .from(documentMutations)
      .where(eq(documentMutations.id, "mut-1"));
    expect(mutRow?.result_revision).toBe(2);
    expect(mutRow?.request_hash).toBe("deadbeef");
    expect(mutRow?.outcome_json).toContain('"revision":2');
  });

  it("applies 20261214_000001 idempotently on pre-existing SQLite tables", async () => {
    const sqlite = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(sqlite);
      const runner = new MigrationRunner(adapter);
      await runner.migrate({ target: "20261213_000001" });

      // Apply 20261214_000001 cleanly.
      const applied = await runner.migrate({ target: "20261214_000001" });
      expect(applied).toEqual(["20261214_000001"]);

      // Running the migration up() function a second time must be idempotent.
      const mig = migrations.find((m) => m.version === "20261214_000001");
      expect(mig).toBeDefined();
      await expect(mig!.up(adapter)).resolves.toBeUndefined();
    } finally {
      sqlite.close();
    }
  });

  it("applies migration DDL, indexes, and constraints cleanly on PostgreSQL (PGlite)", async () => {
    await initPgliteTestDb();
    const pgRows = (result: unknown): Record<string, unknown>[] =>
      Array.isArray(result)
        ? (result as Record<string, unknown>[])
        : ((result as { rows?: Record<string, unknown>[] }).rows ?? []);

    for (const table of ALL_DOCUMENT_TABLES) {
      const rows = pgRows(
        await executeRawQuery(
          `SELECT column_name, data_type, is_nullable, column_default
             FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'revision'`,
          [table]
        )
      );
      expect(rows, `${table}.revision`).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        column_name: "revision",
        data_type: "integer",
        is_nullable: "NO",
        column_default: "0"
      });
    }

    const mutRows = pgRows(
      await executeRawQuery(
        `SELECT column_name, data_type, is_nullable, column_default
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'document_mutations'
            AND column_name IN ('result_revision', 'request_hash', 'outcome_json')
          ORDER BY column_name`
      )
    );
    expect(mutRows).toEqual([
      { column_name: "outcome_json", data_type: "text", is_nullable: "YES", column_default: null },
      { column_name: "request_hash", data_type: "text", is_nullable: "YES", column_default: null },
      { column_name: "result_revision", data_type: "integer", is_nullable: "NO", column_default: "0" }
    ]);

    const indexes = pgRows(
      await executeRawQuery(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'public'
            AND tablename IN ('document_undo_entries', 'document_revision_deltas')`
      )
    ).map((r) => String(r["indexname"]));
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_due_doc_seq",
        "idx_due_doc_state_seq",
        "idx_due_owner",
        "idx_drd_owner"
      ])
    );

    const db = getPortableDb();
    await seedLiveHistory("workflow", "pg-doc-1");

    // CHECK constraint enforced in PostgreSQL.
    await expect(
      db.insert(documentUndoEntries).values({
        id: "pg-undo-bad",
        kind: "workflow",
        document_id: "pg-doc-1",
        user_id: OWNER,
        actor_user_id: ACTOR,
        seq: 2,
        state: "bogus",
        group_id: null,
        mutation_id: null,
        base_revision: 1,
        result_revision: 2,
        label: "Bad",
        actor_instance: "",
        payload_format: "delta",
        forward_payload: "{}",
        inverse_payload: "{}",
        payload_bytes: 4,
        created_at: NOW
      })
    ).rejects.toThrow();

    // Composite PK enforced in PostgreSQL.
    await expect(
      db.insert(documentRevisionDeltas).values({
        kind: "workflow",
        document_id: "pg-doc-1",
        user_id: OWNER,
        revision: 1,
        base_revision: 0,
        transition_type: "apply",
        mutation_id: null,
        actor_instance: "",
        delta_json: "{}",
        delta_omitted: 0,
        delta_bytes: 2,
        created_at: NOW
      })
    ).rejects.toThrow();
  }, 60_000);

  it("cascades delete of live undo entries and revision deltas when documents or assets are deleted", async () => {
    initTestDb({ strictProjects: true });
    const project = await Project.create({ user_id: OWNER, name: "Cascade Test" });
    const workspace = await Workspace.create({
      user_id: OWNER,
      project_id: project.id,
      name: "Cascade Workspace",
      root: "/tmp/cascade-ws"
    });

    const wf = await Workflow.create({
      user_id: OWNER,
      project_id: project.id,
      name: "WF",
      graph: { nodes: [], edges: [] }
    });
    const wfKeep = await Workflow.create({
      user_id: OWNER,
      project_id: project.id,
      name: "WF Keep",
      graph: { nodes: [], edges: [] }
    });
    const tl = await TimelineSequence.create({
      user_id: OWNER,
      project_id: project.id,
      name: "TL"
    });
    const sb = await Storyboard.create({
      user_id: OWNER,
      project_id: project.id,
      name: "SB",
      document: JSON.stringify(emptyStoryboardDocument())
    });
    const sc = await Script.create({
      user_id: OWNER,
      project_id: project.id,
      name: "SC",
      document: JSON.stringify(emptyScriptDocument())
    });
    const sk = await ImageDocument.create({
      user_id: OWNER,
      project_id: project.id,
      name: "SK"
    });
    const app = await Application.create({
      user_id: OWNER,
      project_id: project.id,
      name: "App",
      description: "",
      document: JSON.stringify(createEmptyDocument())
    });
    const js = await JsScript.create({
      user_id: OWNER,
      project_id: project.id,
      name: "JS",
      document: JSON.stringify(emptyJsScriptDocument())
    });
    const game = await Game.insertNew({
      id: "game0000000000000000000000000001",
      userId: OWNER,
      projectId: project.id,
      workspaceId: workspace.id,
      name: "Game",
      revision: "rev-0"
    });
    expect(game).not.toBeNull();
    const modelAsset = await Asset.create({
      user_id: OWNER,
      project_id: project.id,
      name: "scene.glb",
      content_type: "model/gltf-binary"
    });
    const textAsset = await Asset.create({
      user_id: OWNER,
      project_id: project.id,
      name: "notes.md",
      content_type: "text/markdown"
    });

    // Newly created models default revision to 0.
    expect(wf.revision).toBe(0);
    expect(sc.revision).toBe(0);
    expect(app.revision).toBe(0);
    expect(js.revision).toBe(0);
    expect(game!.revision).toBe(0);
    expect(modelAsset.revision).toBe(0);

    await seedLiveHistory("workflow", wf.id);
    await seedLiveHistory("workflow", wfKeep.id);
    await seedLiveHistory("timeline", tl.id);
    await seedLiveHistory("storyboard", sb.id);
    await seedLiveHistory("script", sc.id);
    await seedLiveHistory("image_document", sk.id);
    await seedLiveHistory("application", app.id);
    await seedLiveHistory("jsscript", js.id);
    await seedLiveHistory("game", game!.id);
    await seedLiveHistory("model3d", modelAsset.id);
    await seedLiveHistory("text-document", textAsset.id);

    await wf.delete();
    await tl.delete();
    await sb.delete();
    await sc.delete();
    await sk.delete();
    await app.delete();
    await js.delete();
    await game!.delete();
    await modelAsset.delete();
    await Asset.applyBatch(OWNER, { deleteIds: [textAsset.id] });

    const db = getPortableDb();
    const remainingUndo = await db.select().from(documentUndoEntries);
    const remainingDeltas = await db.select().from(documentRevisionDeltas);

    expect(remainingUndo.map((row) => [row.kind, row.document_id])).toEqual([
      ["workflow", wfKeep.id]
    ]);
    expect(remainingDeltas.map((row) => [row.kind, row.document_id])).toEqual([
      ["workflow", wfKeep.id]
    ]);
  });

  it("keeps native/daemon/server/descriptors.json consistent with D1 live revision and cascade rules", () => {
    const descriptorsPath = resolve(
      import.meta.dirname,
      "../../../native/daemon/server/descriptors.json"
    );
    const parsed = JSON.parse(readFileSync(descriptorsPath, "utf8")) as {
      version: number;
      migrations: string[];
      tables: Array<{
        kind: string;
        table: string;
        revision?: string;
        liveRevisionColumn?: string;
        columns: Array<{ name: string; type: string; notNull: boolean }>;
        children?: Array<{
          table: string;
          column: string;
          filterColumn?: string;
          filterValue?: string;
        }>;
      }>;
    };

    expect(parsed.version).toBe(1);
    expect(parsed.migrations).toContain("20261214_000001");

    const byKind = new Map(parsed.tables.map((t) => [t.kind, t]));

    // Reserved table stays absent from descriptors.json.
    expect(parsed.tables.find((t) => t.table === "document_mutations")).toBeUndefined();

    // New live tables are registered.
    expect(byKind.get("document_undo_entry")?.table).toBe("document_undo_entries");
    expect(byKind.get("document_revision_delta")?.table).toBe("document_revision_deltas");

    // Legacy CAS revision = "updated_at" stays untouched while liveRevisionColumn = "revision" is set.
    const dedicatedKinds: Array<[string, string]> = [
      ["script", "script"],
      ["timeline", "timeline"],
      ["storyboard", "storyboard"],
      ["image_document", "image_document"],
      ["jsscript", "jsscript"],
      ["application", "application"],
      ["workflow", "workflow"],
      ["game", "game"]
    ];
    for (const [kind, liveKind] of dedicatedKinds) {
      const desc = byKind.get(kind);
      expect(desc, kind).toBeDefined();
      expect(desc!.revision).toBe("updated_at");
      expect(desc!.liveRevisionColumn).toBe("revision");
      expect(desc!.columns.find((c) => c.name === "revision")).toMatchObject({
        name: "revision",
        type: "Integer",
        notNull: true
      });
      expect(desc!.children).toEqual(
        expect.arrayContaining([
          {
            table: "document_undo_entries",
            column: "document_id",
            filterColumn: "kind",
            filterValue: liveKind
          },
          {
            table: "document_revision_deltas",
            column: "document_id",
            filterColumn: "kind",
            filterValue: liveKind
          }
        ])
      );
    }

    // Asset table carries liveRevisionColumn = "revision" and cascades both asset-backed document kinds.
    const assetDesc = byKind.get("asset");
    expect(assetDesc).toBeDefined();
    expect(assetDesc!.revision).toBeUndefined();
    expect(assetDesc!.liveRevisionColumn).toBe("revision");
    expect(assetDesc!.columns.find((c) => c.name === "revision")).toMatchObject({
      name: "revision",
      type: "Integer",
      notNull: true
    });
    expect(assetDesc!.children).toEqual(
      expect.arrayContaining([
        {
          table: "document_undo_entries",
          column: "document_id",
          filterColumn: "kind",
          filterValue: "model3d"
        },
        {
          table: "document_revision_deltas",
          column: "document_id",
          filterColumn: "kind",
          filterValue: "model3d"
        },
        {
          table: "document_undo_entries",
          column: "document_id",
          filterColumn: "kind",
          filterValue: "text-document"
        },
        {
          table: "document_revision_deltas",
          column: "document_id",
          filterColumn: "kind",
          filterValue: "text-document"
        }
      ])
    );
  });
});
