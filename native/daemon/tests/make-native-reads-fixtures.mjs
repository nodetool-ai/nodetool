// The golden cases of the native reads and lifecycle (Q25, daemon-native-store.md):
// the stored rows, the requests, and the answers of @nodetool-ai/document-services.
// make-native-store-fixtures.mjs runs it:
//   node make-native-store-fixtures.mjs --write-reads
//     Writes fixtures/native-store/reads-lifecycle.json. Run it after a change of the TypeScript reads or lifecycle.
//   node make-native-store-fixtures.mjs --load-reads <dir> <root>
//     Makes <dir>/nodetool.sqlite3, migrated, with the stored rows of the file, and the project folders under <root>.
// fixtures/native-store/native-differences.json names, by case, each design
// amendment (D1, D2) that makes the C++ store answer `native` and not `expect`.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as models from "@nodetool-ai/models";
import * as reads from "@nodetool-ai/document-services/reads";
import * as lifecycle from "@nodetool-ai/document-services/lifecycle";
import { createNodeSaveHost } from "@nodetool-ai/document-services/node-host";
import { countRows, loadTables, looseRows, makeOracle, maskTimes, withRoot } from "./native-store-oracle.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, "fixtures", "native-store", "reads-lifecycle.json");
// The tables the native reads and lifecycle touch, in insert order.
const TABLES = [
  "nodetool_workspaces", "projects", "nodetool_assets", "nodetool_workflows", "nodetool_workflow_versions", "nodetool_jobs",
  "nodetool_threads", "nodetool_messages", "scripts", "storyboards", "image_documents", "image_document_versions",
  "timeline_sequences", "timeline_sequence_versions", "js_scripts", "applications", "nodetool_document_refs", "nodetool_document_ref_sets",
  "nodetool_document_admitted_files", "document_mutations", "trigger_registrations"
];

export const READS_FILE = FIXTURE;

/** Makes `<dir>/nodetool.sqlite3` with the stored rows of the file, and the project folders under `root`. */
export async function loadReads(dir, root) {
  mkdirSync(dir, { recursive: true });
  mkdirSync(root, { recursive: true });
  const real = realpathSync(root);
  const data = JSON.parse(withRoot(readFileSync(FIXTURE, "utf8"), real));
  const database = join(realpathSync(dir), "nodetool.sqlite3");
  await models.migrateSqliteDb(database);
  const sqlite = new DatabaseSync(database);
  loadTables(sqlite, data.tables);
  sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  sqlite.close();
  for (const workspace of data.tables.nodetool_workspaces) mkdirSync(workspace.path, { recursive: true });
  return { database, root: real };
}

/** Derives the file from document-services. The ids and times of the stored rows are new at each run. */
export async function writeReads() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "native-store-")));
  const database = join(root, "nodetool.sqlite3");
  await models.migrateSqliteDb(database);
  models.initDb(database);
  const { Application, JsScript, Asset, ImageDocument, ImageDocumentVersion, Job, Message, Project, Script, Storyboard, Thread, TimelineSequence,
    TimelineSequenceVersion, Workflow, WorkflowVersion, Workspace } = models;
  const graph = { nodes: [], edges: [] };
  const hex = () => randomUUID().replaceAll("-", "");

  async function side(userId, key, assetCount) {
    const folder = join(root, `project-${userId}-${key}`);
    mkdirSync(folder, { recursive: true });
    const workspace = await Workspace.create({ user_id: userId, name: `Reads ${key}`, path: folder });
    const project = await Project.insertNew({ user_id: userId, name: `Reads ${key}`, workspace_id: workspace.id });
    const projectId = project.id;
    const timeline = await TimelineSequence.create({ user_id: userId, project_id: projectId, name: `Timeline ${key}` });
    const workflow = await Workflow.create({ user_id: userId, project_id: projectId, name: `Workflow ${key}`, graph, tags: ["t", key] });
    const script = await Script.create({ user_id: userId, project_id: projectId, name: `Script ${key}`, timeline_id: timeline.id });
    const storyboard = await Storyboard.create({ user_id: userId, project_id: projectId, name: `Storyboard ${key}` });
    const sketch = await ImageDocument.create({ user_id: userId, project_id: projectId, name: `Sketch ${key}` });
    const jsscript = await JsScript.create({ user_id: userId, project_id: projectId, name: `JS script ${key}` });
    const application = await Application.create({ user_id: userId, project_id: projectId, name: `App ${key}`, description: `An app of ${key}` });
    for (let version = 1; version <= 3; version += 1) {
      await WorkflowVersion.create({ workflow_id: workflow.id, user_id: userId, name: `v${version}`, graph, version, save_type: "manual" });
      await TimelineSequenceVersion.create({
        timeline_id: timeline.id, user_id: userId, name: `v${version}`, version, save_type: "manual",
        fps: 30, width: 1920, height: 1080, duration_ms: 0, document: timeline.document
      });
      await ImageDocumentVersion.create({
        image_document_id: sketch.id, user_id: userId, name: `v${version}`, version, save_type: "manual",
        width: 1024, height: 1024, background_color: "#ffffff", document: sketch.document
      });
    }
    const thread = await Thread.create({ user_id: userId, project_id: projectId, title: `Thread ${key}` });
    const messageIds = [];
    for (let i = 0; i < 5; i += 1) {
      const message = await Message.create({ user_id: userId, thread_id: thread.id, role: i % 2 ? "assistant" : "user", content: `hello ${key} ${i}` });
      messageIds.push(message.id);
    }
    const job = await Job.create({ user_id: userId, project_id: projectId, workflow_id: workflow.id, status: "completed", metadata_json: { outputs: { out: key } } });
    const assetIds = [];
    for (let i = 0; i < assetCount; i += 1) {
      const id = hex();
      await Asset.insertNew({
        id, user_id: userId, project_id: projectId, parent_id: userId, name: `${key}-${i}.png`,
        content_type: i % 3 === 2 ? "audio/wav" : "image/png", workspace_path: `${key}-${i}.png`, size: 1 + i,
        metadata: i === 0 ? { note: key, n: 1.5 } : null, content_hash: null
      });
      assetIds.push(id);
    }
    // An entity is an asset with the entity marker (entityFromAsset). Unknown marker keys are dropped.
    const entity = await entityAsset(userId, projectId, `${key}-hero.png`, "image/png", {
      kind: "character", name: `Hero ${key}`, descriptor: "a tall hero", description: "notes", tags: ["lead", key, 3], voice_id: "v1",
      lora: { url: "https://example.com/hero.safetensors", scale: 0.8, extra: 1 }, source: { workflow_id: "w1", key: `hero-${key}`, other: true },
      unknown: "dropped"
    });
    const entities = key === "a" ? await markerVariety(userId, projectId, assetIds[1]) : {};
    let appWithOperation;
    if (key === "a") {
      // An app whose operation runs the workflow, for the list of one workflow.
      const document = JSON.parse(application.document);
      document.operations = [{ id: "op1", name: "Run", workflowId: workflow.id, inputs: {}, outputs: {}, policy: "replace" }];
      appWithOperation = (await Application.create({
        user_id: userId, project_id: projectId, name: "App with an operation", description: "", document: JSON.stringify(document)
      })).id;
    }
    return {
      projectId, folder, timeline: timeline.id, workflow: workflow.id, script: script.id, storyboard: storyboard.id,
      sketch: sketch.id, jsscript: jsscript.id, application: application.id, threadId: thread.id, messageIds, jobId: job.id, assetIds,
      entity, entities, appWithOperation
    };
  }

  async function entityAsset(userId, projectId, name, contentType, marker, id = hex()) {
    await Asset.insertNew({
      id, user_id: userId, ...(projectId === undefined ? {} : { project_id: projectId }), parent_id: userId, name,
      content_type: contentType, workspace_path: name, size: 10, metadata: { nodetool_entity: marker }, content_hash: null
    });
    return id;
  }

  // The fallbacks of readEntityMarker, one marker each.
  async function markerVariety(userId, projectId, otherAsset) {
    const at = (name, type, marker, id) => entityAsset(userId, projectId, name, type, marker, id);
    const selfId = hex();
    return {
      // A shipped style: its thumbnail is the picture. Item keys a palette entry does not know are dropped.
      style: await at("noir.webp", "image/webp", {
        kind: "style", name: "Noir", descriptor: "  ", system: true, thumbnail: " package://nodetool-base/styles/noir.jpg ",
        palette: [{ name: "ink", hex: "#000" }, { hex: "#fff", alpha: 1 }], tags: "not-an-array", voice_id: 5, lora: { url: 7 }
      }),
      // A swapped picture, a name that is no string and a missing descriptor.
      swapped: await at("prop.jpg", "image/jpeg", {
        kind: "prop", name: 12, reference_asset_id: ` ${otherAsset} `, description: null, source: null, tags: ["tag", "lead"],
        palette: [{ name: "x" }], lora: { asset_id: null, scale: 1 }
      }),
      // A thumbnail without `system`, and one that names no path, count for nothing.
      thumbnail: await at("place.gif", "image/gif", { kind: "location", name: "Dock", descriptor: "wet", thumbnail: "package://p/x.png" }),
      badThumbnail: await at("bad.png", "image/png", { kind: "style", name: "Bad", descriptor: "", system: true, thumbnail: "package://nopath" }),
      // A marker that names its own asset reads as no swap.
      self: await at("self.bmp", "image/bmp", { kind: "prop", name: "Self", descriptor: "", reference_asset_id: selfId }, selfId),
      unknownType: await at("odd.png", "image/x-odd", { kind: "prop", name: "Odd", descriptor: "", source: { workflow_id: 9 } }),
      // A kind outside the four is no entity.
      notEntity: await at("monster.png", "image/png", { kind: "monster", name: "M", descriptor: "" }),
      // A get reads any asset kind. A list reads image assets.
      audio: await at("voice.wav", "audio/wav", { kind: "character", name: "Voice", descriptor: "a voice", tags: ["lead"] }),
      // An entity in no project is in the owner's Personal project.
      loose: await entityAsset(userId, undefined, "loose.png", "image/png", { kind: "character", name: "Loose", descriptor: "", tags: ["lead"] })
    };
  }

  const OWNER = "1";
  const OTHER = "2";
  const a = await side(OWNER, "a", 4);
  const b = await side(OWNER, "b", 7);
  const other = await side(OTHER, "o", 2);
  const looseWorkflow = await Workflow.create({ user_id: OWNER, name: "Loose workflow", graph });
  const looseThread = await Thread.create({ user_id: OWNER, title: "Loose thread" });
  await models.closeDb();

  // Rows no model of the seed writes: the reference sets and a kept save result of A's timeline, and a trigger of A's workflow.
  {
    const sqlite = new DatabaseSync(database);
    const now = new Date().toISOString();
    sqlite.prepare("INSERT INTO nodetool_document_refs (id, document_type, document_id, scope, version_id, file) VALUES (?, 'timeline', ?, 'current', '', ?)").run(hex(), a.timeline, "a-0.png");
    sqlite.prepare("INSERT INTO nodetool_document_ref_sets (id, document_type, document_id, version_id, content_hash, written_at) VALUES (?, 'timeline', ?, '', 'h', ?)").run(hex(), a.timeline, now);
    sqlite.prepare("INSERT INTO nodetool_document_admitted_files (id, document_type, document_id, file, admitted_at) VALUES (?, 'timeline', ?, 'a-0.png', ?)").run(hex(), a.timeline, now);
    sqlite.prepare("INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, created_at) VALUES (?, 'timeline', ?, 'm1', ?, 1, '[]', ?)").run(hex(), a.timeline, now, now);
    sqlite.prepare("INSERT INTO trigger_registrations (id, user_id, workflow_id, node_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'n1', 'schedule', ?, ?)").run(hex(), OWNER, a.workflow, now, now);
    sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    sqlite.close();
  }

  const tables = {};
  {
    const sqlite = new DatabaseSync(database, { readOnly: true });
    for (const table of TABLES) tables[table] = sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
    sqlite.close();
  }

  const oracle = makeOracle({ models, reads, lifecycle, host: createNodeSaveHost() });
  const onlyA = { projects: [a.projectId] };
  const onlyB = { projects: [b.projectId] };
  const cases = [];

  // ---- reads ---------------------------------------------------------------
  models.initDb(database);
  async function read(name, procedure, input, extra = {}) {
    const request = { userId: extra.userId ?? OWNER, procedure, input };
    const expect = await oracle.runRead(request);
    const { userId: _userId, ...marks } = extra;
    cases.push({ name, type: "read", ...request, expect, ...marks });
    return expect.body;
  }
  const ROWS = {
    assets: [a.assetIds[0], b.assetIds[0], other.assetIds[0]],
    workflows: [a.workflow, b.workflow, other.workflow],
    jobs: [a.jobId, b.jobId, other.jobId],
    threads: [a.threadId, b.threadId, other.threadId],
    messages: [a.messageIds[0], b.messageIds[0], other.messageIds[0]],
    projects: [a.projectId, b.projectId, other.projectId],
    scripts: [a.script, b.script, other.script],
    storyboards: [a.storyboard, b.storyboard, other.storyboard],
    imageDocuments: [a.sketch, b.sketch, other.sketch],
    timelines: [a.timeline, b.timeline, other.timeline],
    jsScripts: [a.jsscript, b.jsscript, other.jsscript],
    applications: [a.application, b.application, other.application],
    entities: [a.entity, b.entity, other.entity]
  };
  for (const [kind, [inA, inB, ofOther]] of Object.entries(ROWS)) {
    await read(`${kind}.get: own row`, `${kind}.get`, { id: inA });
    await read(`${kind}.get: every project`, `${kind}.get`, { id: inB, scope: { projects: "*" } });
    await read(`${kind}.get: inside the scope`, `${kind}.get`, { id: inA, scope: onlyA });
    await read(`${kind}.get: outside the scope`, `${kind}.get`, { id: inB, scope: onlyA });
    await read(`${kind}.get: row of another user`, `${kind}.get`, { id: ofOther });
    await read(`${kind}.get: missing row`, `${kind}.get`, { id: "0".repeat(32) });
    await read(`${kind}.get: no id`, `${kind}.get`, {});
    await read(`${kind}.getMany: full scope`, `${kind}.getMany`, { ids: [inB, inA, ofOther, "0".repeat(32)] });
    await read(`${kind}.getMany: limited scope`, `${kind}.getMany`, { ids: [inB, inA, ofOther], scope: onlyA });
    await read(`${kind}.getMany: bad ids`, `${kind}.getMany`, { ids: "x" });
    if (kind === "messages") continue;
    await read(`${kind}.list: full scope`, `${kind}.list`, { query: {} });
    await read(`${kind}.list: limited scope`, `${kind}.list`, { query: {}, scope: onlyB });
    await read(`${kind}.list: empty scope`, `${kind}.list`, { query: {}, scope: { projects: [] } });
    await read(`${kind}.list: another user`, `${kind}.list`, { query: {} }, { userId: OTHER });
  }
  await read("get: bad scope", "assets.get", { id: a.assetIds[0], scope: { projects: "session" } });
  await read("assets.get: short id", "assets.get", { id: a.assetIds[1].slice(0, 12) });
  await read("timelines.get: short id", "timelines.get", { id: a.timeline.slice(0, 12) });
  // Pages. The second page starts at the cursor of the first.
  // Cross-folder filters (`content_type`) use row pagination; unfiltered project lists read directories (tested against the server in tst_daemon_gaps).
  {
    const first = await read("assets.list: page 1", "assets.list", { query: { page_size: 3, content_type: "image", project_id: b.projectId } });
    await read("assets.list: page 2", "assets.list", { query: { page_size: 3, content_type: "image", project_id: b.projectId, cursor: first?.next } });
    const scoped = await read("assets.list: page 1 in scope", "assets.list", { query: { page_size: 2, content_type: "image" }, scope: onlyB });
    await read("assets.list: page 2 in scope", "assets.list", { query: { page_size: 2, content_type: "image", cursor: scoped?.next }, scope: onlyB });
    await read("assets.list: content type", "assets.list", { query: { content_type: "audio", project_id: b.projectId } });
    const messages = await read("messages.list: page 1", "messages.list", { query: { thread_id: a.threadId, limit: 2 } });
    await read("messages.list: page 2", "messages.list", { query: { thread_id: a.threadId, limit: 2, cursor: messages?.next } });
    await read("messages.list: reverse", "messages.list", { query: { thread_id: a.threadId, reverse: true } });
    await read("messages.list: inside the scope", "messages.list", { query: { thread_id: a.threadId }, scope: onlyA });
    await read("messages.list: outside the scope", "messages.list", { query: { thread_id: b.threadId }, scope: onlyA });
    await read("messages.list: thread of another user", "messages.list", { query: { thread_id: other.threadId } });
    await read("messages.list: no thread", "messages.list", { query: {} });
    // A page size that is no positive count.
    for (const [kind, key, more] of [["assets", "page_size", {}], ["workflows", "limit", {}], ["threads", "limit", {}], ["jobs", "limit", {}],
      ["messages", "limit", { thread_id: a.threadId }]]) {
      for (const size of [0, -1]) await read(`${kind}.list: a page size of ${size}`, `${kind}.list`, { query: { ...more, [key]: size } });
    }
    const workflows = await read("workflows.list: page 1", "workflows.list", { query: { limit: 2 } });
    await read("workflows.list: page 2", "workflows.list", { query: { limit: 2, cursor: workflows?.next } });
    const threads = await read("threads.list: page 1", "threads.list", { query: { limit: 2 } });
    await read("threads.list: page 2", "threads.list", { query: { limit: 2, cursor: threads?.next } });
    const jobs = await read("jobs.list: page 1", "jobs.list", { query: { limit: 1 } });
    await read("jobs.list: page 2", "jobs.list", { query: { limit: 1, start_key: jobs?.next } });
    await read("jobs.list: one workflow", "jobs.list", { query: { workflow_id: a.workflow } });
    await read("projects.list: archived", "projects.list", { query: { archived: true } });
    await read("timelines.list: one project", "timelines.list", { query: { projectId: a.projectId } });
    await read("timelines.list: a project outside the scope", "timelines.list", { query: { projectId: a.projectId }, scope: onlyB });
    await read("threads.get: loose thread", "threads.get", { id: looseThread.id });
    await read("workflows.get: loose workflow, limited scope", "workflows.get", { id: looseWorkflow.id, scope: onlyA });
    await read("workflows.get: loose workflow, personal scope", "workflows.get", { id: looseWorkflow.id, scope: { projects: [`personal:${OWNER}`] } });
    // JS scripts and applications (C2 of daemon-native-store.md).
    await read("jsScripts.list: one project", "jsScripts.list", { query: { projectId: a.projectId } });
    await read("jsScripts.get: short id", "jsScripts.get", { id: a.jsscript.slice(0, 12) });
    await read("applications.list: one project", "applications.list", { query: { projectId: a.projectId } });
    await read("applications.list: one workflow", "applications.list", { query: { workflowId: a.workflow } });
    await read("applications.list: a workflow no app runs", "applications.list", { query: { workflowId: b.workflow } });
    // Entities: every fallback of the marker, and the filters of the list.
    for (const [name, id] of Object.entries(a.entities)) await read(`entities.get: ${name}`, "entities.get", { id });
    await read("entities.get: an asset with no marker", "entities.get", { id: a.assetIds[0] });
    await read("entities.get: an asset with no marker outside the scope", "entities.get", { id: b.assetIds[0], scope: onlyA });
    await read("entities.get: short id", "entities.get", { id: a.entity.slice(0, 12) });
    await read("entities.get: loose, personal scope", "entities.get", { id: a.entities.loose, scope: { projects: [`personal:${OWNER}`] } });
    await read("entities.get: loose, limited scope", "entities.get", { id: a.entities.loose, scope: onlyA });
    await read("entities.getMany: markers and plain assets", "entities.getMany",
      { ids: [a.entities.audio, a.assetIds[0], a.entity, a.entities.notEntity, a.entity, b.entity] });
    await read("entities.list: one project", "entities.list", { query: { projectId: a.projectId } });
    await read("entities.list: one kind", "entities.list", { query: { kind: "style" } });
    await read("entities.list: one tag", "entities.list", { query: { tags: ["lead"] } });
    await read("entities.list: two tags", "entities.list", { query: { tags: ["lead", "a"] } });
    await read("entities.list: no tags", "entities.list", { query: { tags: [] } });
    await read("entities.list: kind and tag", "entities.list", { query: { kind: "prop", tags: ["tag"] } });
    await read("entities.list: personal scope", "entities.list", { query: {}, scope: { projects: [`personal:${OWNER}`] } });
    for (const limit of [2, 0, -1, 2.5]) await read(`entities.list: a limit of ${limit}`, "entities.list", { query: { limit } });
  }
  const DOCUMENTS = {
    workflow: "workflow", script: "script", storyboard: "storyboard", image_document: "sketch", timeline: "timeline",
    jsscript: "jsscript", application: "application"
  };
  // The read module of TypeScript lists versions of three kinds. The C++ suite checks the versions of the two new kinds itself.
  const NEW_KINDS = new Set(["jsscript", "application"]);
  for (const [kind, field] of Object.entries(DOCUMENTS)) {
    await read(`documents.load ${kind}: own`, "documents.load", { kind, id: a[field] });
    await read(`documents.load ${kind}: inside the scope`, "documents.load", { kind, id: a[field], scope: onlyA });
    await read(`documents.load ${kind}: outside the scope`, "documents.load", { kind, id: b[field], scope: onlyA });
    await read(`documents.load ${kind}: of another user`, "documents.load", { kind, id: other[field] });
    await read(`documents.load ${kind}: missing`, "documents.load", { kind, id: "0".repeat(32) });
    if (NEW_KINDS.has(kind)) continue;
    await read(`versions.list ${kind}`, "versions.list", { kind, id: a[field] });
    await read(`versions.list ${kind}: limit`, "versions.list", { kind, id: a[field], limit: 2 });
    await read(`versions.list ${kind}: outside the scope`, "versions.list", { kind, id: b[field], scope: onlyA });
    await read(`versions.list ${kind}: of another user`, "versions.list", { kind, id: other[field] });
  }
  await read("documents.load: unknown kind", "documents.load", { kind: "nope", id: a.timeline });
  await read("documents.load: no id", "documents.load", { kind: "timeline" });
  await read("workspaces.folders: owner", "workspaces.folders", {});
  await read("workspaces.folders: another user", "workspaces.folders", {}, { userId: OTHER });
  await models.closeDb();

  // ---- lifecycle -----------------------------------------------------------
  // Each case runs its steps on a new copy of the stored rows. `rows` holds, per
  // watched document, the count of its rows in each table after the last step.
  // `nativeFile` is checked by the C++ suite only: the TypeScript functions
  // leave the project file to the file sync of the server.
  let caseNumber = 0;
  async function life(name, steps, watch, extra = {}) {
    caseNumber += 1;
    const copy = join(root, `case-${caseNumber}.sqlite3`);
    copyFileSync(database, copy);
    models.initDb(copy);
    const done = [];
    for (const step of steps) {
      const request = { create: step.create, userId: step.userId ?? OWNER, kind: step.kind, input: step.input };
      const result = await oracle.runLifecycle(request);
      done.push({ ...request, expect: "payload" in result ? { payload: maskTimes(result.payload) } : result, ...(step.native ? { native: step.native } : {}) });
    }
    await models.closeDb();
    const sqlite = new DatabaseSync(copy, { readOnly: true });
    const rows = watch.map(([kind, id]) => ({ kind, id, tables: countRows(sqlite, kind, id) }));
    // The rows of the owner in no project: a script create moves them to the Personal project.
    const loose = looseRows(sqlite, OWNER);
    sqlite.close();
    cases.push({ name, type: "lifecycle", steps: done, rows, loose, ...extra });
  }
  const newId = (n) => `${"c".repeat(31)}${n}`;
  const KINDS = ["timeline", "workflow", "script", "storyboard", "image_document", "jsscript", "application"];
  const appDocument = { schemaVersion: 1, ui: { root: { props: {} }, content: [], zones: {} }, operations: [], resources: [], variables: [] };
  const bodyOf = (kind, id, more = {}) => ({
    id, name: `New ${kind}`, ...(kind === "workflow" ? { graph } : {}), ...(kind === "application" ? { document: appDocument } : {}), ...more
  });
  // A document that no read answers is refused before it is stored.
  await life("create timeline: a working colour space version of 0",
    [{ create: true, kind: "timeline", input: bodyOf("timeline", newId(8), { projectId: a.projectId, document: { tracks: [], clips: [], markers: [], workingColorSpaceVersion: 0 } }) }],
    [["timeline", newId(8)]]);
  await life("create timeline: a document with no arrays",
    [{ create: true, kind: "timeline", input: bodyOf("timeline", newId(8), { projectId: a.projectId, document: { tracks: [] } }) }],
    [["timeline", newId(8)]]);
  await life("create script: a document the schema refuses",
    [{ create: true, kind: "script", input: bodyOf("script", newId(8), { projectId: a.projectId, document: { cast: "x", sections: [] } }) }],
    [["script", newId(8)]]);
  await life("create jsscript: a document the schema refuses",
    [{ create: true, kind: "jsscript", input: bodyOf("jsscript", newId(8), { projectId: a.projectId, document: { schemaVersion: 7 } }) }],
    [["jsscript", newId(8)]]);
  await life("create application: an id that is no identifier",
    [{ create: true, kind: "application", input: bodyOf("application", "no/slash", { projectId: a.projectId }) }],
    [["application", "no/slash"]]);
  for (const [index, kind] of KINDS.entries()) {
    const id = newId(index);
    await life(`create ${kind} in a project`, [{ create: true, kind, input: bodyOf(kind, id, { projectId: a.projectId }) }], [[kind, id]],
      { nativeFile: { step: 0, state: "written", folder: a.folder } });
    await life(`create ${kind}: limited scope, inside`, [{ create: true, kind, input: { ...bodyOf(kind, id, { projectId: a.projectId }), scope: onlyA } }], [[kind, id]]);
    await life(`create ${kind}: limited scope, outside`, [{ create: true, kind, input: { ...bodyOf(kind, id, { projectId: a.projectId }), scope: onlyB } }], [[kind, id]]);
    await life(`create ${kind}: loose project`, [{ create: true, kind, input: bodyOf(kind, id) }], [[kind, id]]);
    await life(`create ${kind}: loose project, limited scope`, [{ create: true, kind, input: { ...bodyOf(kind, id), scope: onlyA } }], [[kind, id]]);
    await life(`create ${kind}: missing project`, [{ create: true, kind, input: bodyOf(kind, id, { projectId: "0".repeat(32) }) }], [[kind, id]]);
    const field = DOCUMENTS[kind];
    await life(`create ${kind}: the id of an own document`, [{ create: true, kind, input: bodyOf(kind, a[field], { projectId: a.projectId }) }], [[kind, a[field]]]);
    await life(`create ${kind}: the id of an own document outside the scope`,
      [{ create: true, kind, input: { ...bodyOf(kind, b[field], { projectId: a.projectId }), scope: onlyA } }], [[kind, b[field]]]);
    await life(`create ${kind}: the id of a document of another user`, [{ create: true, kind, input: bodyOf(kind, other[field], { projectId: a.projectId }) }], [[kind, other[field]]]);
    await life(`remove ${kind}`, [{ create: false, kind, input: { id: a[field] } }], [[kind, a[field]]]);
    await life(`remove ${kind}: inside the scope`, [{ create: false, kind, input: { id: a[field], scope: onlyA } }], [[kind, a[field]]]);
    await life(`remove ${kind}: outside the scope`, [{ create: false, kind, input: { id: a[field], scope: onlyB } }], [[kind, a[field]]]);
    await life(`remove ${kind}: of another user`, [{ create: false, kind, input: { id: other[field] } }], [[kind, other[field]]]);
    await life(`remove ${kind}: missing`, [{ create: false, kind, input: { id: "0".repeat(32) } }], [[kind, "0".repeat(32)]]);
    await life(`remove ${kind}: no id`, [{ create: false, kind, input: {} }], [[kind, a[field]]]);
    await life(`create and remove ${kind}`,
      [{ create: true, kind, input: bodyOf(kind, id, { projectId: b.projectId }) }, { create: false, kind, input: { id } }], [[kind, id]],
      { nativeFile: { step: 1, state: "none", folder: b.folder } });
  }

  // The design differences, by case name: `nativeDiffers` names the amendment, `native` replaces the
  // answer of a read, and `nativeTables` replaces row counts.
  const NATIVE = JSON.parse(readFileSync(join(here, "fixtures", "native-store", "native-differences.json"), "utf8"));
  for (const item of cases) {
    const differs = NATIVE[item.name];
    if (!differs) continue;
    const { nativeTables, ...marks } = differs;
    Object.assign(item, marks);
    // The counts of the C++ store, where the amendment changes them.
    if (nativeTables) item.rows[0].nativeTables = { ...item.rows[0].tables, ...nativeTables };
  }

  const text = JSON.stringify({ generatedBy: "native/daemon/tests/make-native-store-fixtures.mjs", owner: OWNER, other: OTHER, ids: { a, b, other, looseWorkflow: looseWorkflow.id, looseThread: looseThread.id }, tables, cases }, null, 1);
  // The root as JSON text holds it, so a path with backslashes is found.
  writeFileSync(FIXTURE, `${text.replaceAll(JSON.stringify(root).slice(1, -1), "$ROOT")}\n`);
  rmSync(root, { recursive: true, force: true });
  return cases.length;
}
