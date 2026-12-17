// The golden cases of the native save (daemon-native-store.md, "Verification").
// The expected values come from document-services, never from the daemon.
//   node make-native-store-fixtures.mjs --seed <database> <root>
//     A migrated database with one stored row for each case. Prints
//     {projects, cases: {<name>: {id, updatedAt}}}.
//   node make-native-store-fixtures.mjs --write
//     Runs each case through document-services and writes fixtures/native-store/saves.json.
//   node make-native-store-fixtures.mjs --check
//     Fails when that file differs from what document-services answers now.
// A case that the design lets differ carries `nativeDiffers` and the `native` expectation.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const SAVES_FILE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "native-store", "saves.json");
export const USER = "1";
export const EDITING_INSTANCE = "e".repeat(32);
const VOLATILE = ["updated_at", "created_at", "file_path", "file_hash", "file_error"];
const TABLES = {
  workflow: "nodetool_workflows", timeline: "timeline_sequences", sketch: "image_documents", storyboard: "storyboards",
  script: "scripts", jsscript: "js_scripts", application: "applications"
};
const VERSIONS = {
  workflow: ["nodetool_workflow_versions", "workflow_id"], timeline: ["timeline_sequence_versions", "timeline_id"],
  sketch: ["image_document_versions", "image_document_id"]
};
const graph = (value) => ({ nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value } }], edges: [] });
const sketchDocument = (active) => ({
  sketch: { version: 3, canvas: { width: 8, height: 8, backgroundColor: "#ffffff" }, layers: [], activeLayerId: active, maskLayerId: null },
  layerBindings: []
});
const clip = (id, startMs, durationMs) => ({
  id, trackId: "t1", name: id, startMs, durationMs, mediaType: "video", sourceType: "imported", status: "draft", locked: false, versions: []
});
const track = { id: "t1", name: "Video", type: "video", index: 0, visible: true, locked: false };

// Each case: the stored row (`seed`), the request and what differs natively.
//   project: "a" (default), "b" or "loose".  base: "stored" (default) or "stale".
//   tweak: SQL columns set on the stored row after it is created.
export function cases(docs) {
  const list = [
    { name: "timeline-save", kind: "timeline", body: { name: "Renamed", fps: 24, document: { tracks: [track], clips: [clip("c1", 1000, 2500)], markers: [] } } },
    { name: "timeline-merge", kind: "timeline", seedDocument: { tracks: [track], clips: [clip("c0", 0, 400)], markers: [{ id: "m1", timeMs: 5, label: "kept" }], templateId: "tpl-1", scriptEnabled: true },
      body: { document: { tracks: [track], clips: [clip("c1", 100, 900)], markers: [] } } },
    { name: "timeline-fields-only", kind: "timeline", body: { name: "Only a name", width: 1280, height: 720 } },
    { name: "workflow-save", kind: "workflow", body: { name: "Contract", description: "d", tags: ["x"], graph: graph("a") } },
    { name: "workflow-version", kind: "workflow", body: { name: "Versioned", graph: graph("v"), version: { saveType: "checkpoint", description: "cp", maxAutosaves: 5 } } },
    { name: "workflow-move", kind: "workflow", body: { name: "Moved", graph: graph("m"), project_id: "@b" } },
    { name: "sketch-save", kind: "sketch", body: { name: "Sketch", width: 8, height: 8, backgroundColor: "#000000", document: sketchDocument("l1") } },
    { name: "storyboard-save", kind: "storyboard", body: { name: "Board", document: { ...docs.storyboard, brief: "a brief" } } },
    { name: "script-save", kind: "script", body: { name: "A script" } },
    { name: "jsscript-save", kind: "jsscript", body: { name: "Code", document: { ...docs.jsscript, description: "described" } } },
    { name: "application-save", kind: "application", body: { name: "App", description: "an app" } },
    { name: "loose-script-save", kind: "script", project: "loose", body: { name: "Loose" } },
    // Refusals of phase 1.
    { name: "timeline-unknown-field", kind: "timeline", body: { document: { tracks: [], clips: [], markers: [], unexpectedExtraKey: 1 } } },
    // The script schema drops a key it does not know.
    { name: "script-dropped-field", kind: "script", body: { name: "x", notAField: true } },
    { name: "timeline-invalid", kind: "timeline", body: { fps: "fast" } },
    { name: "workflow-invalid-graph", kind: "workflow", body: { name: "x", graph: { nodes: [{ id: 5 }], edges: [] } } },
    // Refusals of phase 2.
    { name: "timeline-not-found", kind: "timeline", missing: true, body: { name: "x" } },
    { name: "workflow-not-found", kind: "workflow", missing: true, body: { name: "x", graph: graph("x") } },
    { name: "timeline-conflict", kind: "timeline", base: "stale", body: { name: "x" } },
    { name: "workflow-conflict", kind: "workflow", base: "stale", body: { name: "x", graph: graph("x") } },
    { name: "script-conflict", kind: "script", base: "stale", body: { name: "x" } },
    { name: "timeline-schema-too-new", kind: "timeline", body: { schemaVersion: 2, document: { tracks: [], clips: [], markers: [] } } },
    { name: "workflow-schema-too-new", kind: "workflow", body: { schemaVersion: 99, name: "x", graph: graph("x") },
      note: "the native payload carries schemaVersion beside the columns, and the server takes it beside body" },
    { name: "timeline-schema-downgrade", kind: "timeline", tweak: { schema_version: 3 }, body: { document: { tracks: [], clips: [], markers: [] } } },
    { name: "workflow-schema-downgrade", kind: "workflow", tweak: { schema_version: 3 }, body: { name: "x", graph: graph("x") } },
    { name: "timeline-outside-scope", kind: "timeline", scope: ["@b"], body: { name: "x" } },
    { name: "workflow-move-outside-scope", kind: "workflow", scope: ["@a"], body: { name: "x", graph: graph("x"), project_id: "@b" } },
    { name: "timeline-inside-scope", kind: "timeline", scope: ["@a"], body: { name: "Scoped" } },
    { name: "loose-inside-personal-scope", kind: "script", project: "loose", scope: ["personal:" + USER], body: { name: "Personal" } },
    // The differences the design decides.
    { name: "timeline-other-owner", kind: "timeline", owner: "2", body: { name: "x" },
      note: "D2: the row of another owner is not found" },
    { name: "timeline-attach", kind: "timeline", body: { document: { tracks: [{ ...track, name: "asset://@otherAsset" }], clips: [], markers: [] } },
      nativeDiffers: "attach check", native: "saved" }
  ];
  return list;
}

async function modules() {
  const models = await import("@nodetool-ai/models");
  const { emptyStoryboardDocument } = await import("@nodetool-ai/models/documents");
  const { emptyJsScriptDocument } = await import("@nodetool-ai/protocol/api-schemas/js-scripts.js");
  return { models, docs: { storyboard: emptyStoryboardDocument(), jsscript: emptyJsScriptDocument() } };
}

/** Replace the "@a", "@b" and "@otherAsset" marks of a value. */
function resolve(value, marks) {
  if (typeof value === "string") {
    let out = value;
    for (const [mark, id] of Object.entries(marks)) out = out.replaceAll(mark, id);
    return out;
  }
  if (Array.isArray(value)) return value.map((item) => resolve(item, marks));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, marks)]));
  return value;
}

export async function seed(database, root) {
  const { models, docs } = await modules();
  const { Application, Asset, ImageDocument, JsScript, Project, Script, Storyboard, TimelineSequence, Workflow, Workspace } = models;
  mkdirSync(root, { recursive: true });
  await models.migrateSqliteDb(database);
  models.initDb(database);
  const projects = {};
  for (const key of ["a", "b"]) {
    const folder = join(root, `project-${key}`);
    mkdirSync(folder, { recursive: true });
    const workspace = await Workspace.create({ user_id: USER, name: `Store ${key}`, path: folder });
    const project = await Project.insertNew({ user_id: USER, name: `Store ${key}`, workspace_id: workspace.id });
    projects[key] = { id: project.id, folder };
  }
  const other = await Project.insertNew({ user_id: "2", name: "Other" });
  const otherAsset = "f".repeat(32);
  await Asset.insertNew({
    id: otherAsset, user_id: "2", project_id: other.id, parent_id: null, name: "pixel.png", content_type: "image/png",
    workspace_path: "pixel.png", size: 1, metadata: null, content_hash: null
  });
  const marks = { "@a": projects.a.id, "@b": projects.b.id, "@otherAsset": otherAsset, "@otherProject": other.id };
  const out = {};
  for (const item of cases(docs)) {
    if (item.missing) {
      out[item.name] = { id: "0".repeat(32), updatedAt: "2020-01-01T00:00:00.000Z" };
      continue;
    }
    const user_id = item.owner ?? USER;
    const project_id = item.owner ? other.id : item.project === "loose" ? "default" : projects[item.project ?? "a"].id;
    const base = { user_id, project_id, name: `Stored ${item.name}` };
    let row;
    if (item.kind === "timeline") row = await TimelineSequence.create({ ...base, ...(item.seedDocument ? { document: JSON.stringify(item.seedDocument) } : {}) });
    else if (item.kind === "workflow") row = await Workflow.create({ ...base, graph: { nodes: [], edges: [] } });
    else if (item.kind === "sketch") row = await ImageDocument.create(base);
    else if (item.kind === "storyboard") row = await Storyboard.create(base);
    else if (item.kind === "script") row = await Script.create(base);
    else if (item.kind === "jsscript") row = await JsScript.create(base);
    else row = await Application.create(base);
    out[item.name] = { id: row.id, updatedAt: row.updated_at };
  }
  await models.closeDb();
  const db = new DatabaseSync(database);
  for (const item of cases(docs)) {
    for (const [column, value] of Object.entries(item.tweak ?? {})) {
      db.prepare(`UPDATE ${TABLES[item.kind]} SET ${column} = ? WHERE id = ?`).run(value, out[item.name].id);
    }
  }
  db.close();
  return { projects, marks, cases: out, docs };
}

/** The request of a case, with the marks resolved. */
export function requestOf(item, seeded) {
  const stored = seeded.cases[item.name];
  return {
    kind: item.kind,
    id: stored.id,
    baseUpdatedAt: item.base === "stale" ? "2020-01-01T00:00:00.000Z" : stored.updatedAt,
    body: resolve(item.body, seeded.marks),
    ...(item.scope ? { scope: resolve(item.scope, seeded.marks) } : {})
  };
}

function parsed(value) {
  if (typeof value !== "string" || !/^[[{]/.test(value)) return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** The stored row and its versions, without the values that differ from run to run. */
export function storedState(db, kind, id) {
  const row = db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE id = ?`).get(id);
  if (!row) return null;
  const written = {};
  for (const [column, value] of Object.entries(row)) if (!VOLATILE.includes(column)) written[column] = parsed(value);
  const versions = VERSIONS[kind]
    ? db.prepare(`SELECT name, save_type FROM ${VERSIONS[kind][0]} WHERE ${VERSIONS[kind][1]} = ? ORDER BY version`).all(id)
    : [];
  return { written, versions };
}

/** Mask the ids of this run, so the file is the same for every run. */
function masked(value, seeded, id) {
  let text = JSON.stringify(value);
  for (const [mark, real] of Object.entries(seeded.marks)) text = text.replaceAll(real, mark);
  return JSON.parse(text.replaceAll(id, "@id"));
}

export async function derive() {
  const work = mkdtempSync(join(tmpdir(), "native-store-"));
  try {
    const database = join(work, "nodetool.sqlite3");
    const seeded = await seed(database, join(work, "folders"));
    const { models } = await modules();
    const { createNodeClient } = await import("@nodetool-ai/service-module");
    const { documents } = await import("@nodetool-ai/document-services/module");
    const { createNodeSaveHost } = await import("@nodetool-ai/document-services/node-host");
    models.initDb(database);
    const client = createNodeClient(documents, createNodeSaveHost());
    const results = [];
    for (const item of cases(seeded.docs)) {
      const request = requestOf(item, seeded);
      // A workflow input of the server has the schema version beside `body`.
      const { schemaVersion: workflowSchemaVersion, ...workflowBody } = request.body;
      const input = {
        ...(item.kind === "workflow"
          ? { body: workflowBody, ...(workflowSchemaVersion !== undefined ? { schemaVersion: workflowSchemaVersion } : {}) }
          : request.body),
        kind: item.kind, id: request.id, baseUpdatedAt: request.baseUpdatedAt, mutationId: "a".repeat(32),
        editingInstance: EDITING_INSTANCE, ...(request.scope ? { scope: { projects: request.scope } } : {})
      };
      let expect;
      try {
        const reply = await client.save(input, { userId: USER });
        expect = { reply: { schemaVersion: reply.schemaVersion ?? reply.schema_version ?? 0, projectId: reply.projectId ?? reply.project_id, replayed: reply.replayed === true } };
      } catch (error) {
        // The refusal as the module answers it to a host (documents.errorOf).
        const mapped = documents.errorOf?.(error) ?? { code: error.code ?? "Internal", data: error.data };
        const data = mapped.data && !("issues" in mapped.data) ? { ...mapped.data } : undefined;
        if (data && "currentUpdatedAt" in data) data.currentUpdatedAt = "@stored";
        const apiCode = typeof error.code === "string" && error.code !== mapped.code ? error.code : undefined;
        expect = { error: { code: mapped.code, ...(apiCode ? { apiCode } : {}), ...(data ? { data } : {}) } };
      }
      results.push({ item, id: request.id, expect });
    }
    await models.closeDb();
    const db = new DatabaseSync(database, { readOnly: true });
    const saves = results.map(({ item, id, expect }) => {
      const { tweak, missing, owner, seedDocument, project, ...shown } = item;
      const state = item.missing ? null : storedState(db, item.kind, id);
      const refSets = db.prepare("SELECT COUNT(*) AS n FROM nodetool_document_ref_sets WHERE document_type = ? AND document_id = ?").get(item.kind, id).n;
      return masked({ ...shown, expect: { ...expect, ...(state ?? {}), refSets } }, seeded, id);
    });
    db.close();
    return { nativeDiffers: { D1: "refSets is 0 after every native save, because the daemon deletes the reference sets" }, note: "Generated by native/daemon/tests/make-native-store-fixtures.mjs --write. Do not edit by hand.", editingInstance: EDITING_INSTANCE, saves };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const [mode, database, root] = process.argv.slice(2);
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (mode === "--seed") {
    const seeded = await seed(database, root);
    console.log(JSON.stringify({ projects: seeded.projects, marks: seeded.marks, cases: seeded.cases }));
  } else if (mode === "--write") {
    mkdirSync(dirname(SAVES_FILE), { recursive: true });
    writeFileSync(SAVES_FILE, JSON.stringify(await derive(), null, 2) + "\n");
  } else if (mode === "--check") {
    const now = JSON.stringify(await derive(), null, 2) + "\n";
    if (now !== readFileSync(SAVES_FILE, "utf8")) {
      console.error("fixtures/native-store/saves.json differs from document-services: run --write and review the diff");
      process.exit(1);
    }
  } else if (mode === "--write-reads" || mode === "--load-reads") {
    // The cases of the reads and of create and remove (make-native-reads-fixtures.mjs).
    const readsFixtures = await import("./make-native-reads-fixtures.mjs");
    console.log(JSON.stringify(mode === "--write-reads" ? { cases: await readsFixtures.writeReads() } : await readsFixtures.loadReads(database, root)));
  } else {
    console.error("usage: make-native-store-fixtures.mjs --seed <database> <root> | --write | --check | --write-reads | --load-reads <dir> <root>");
    process.exit(2);
  }
}
