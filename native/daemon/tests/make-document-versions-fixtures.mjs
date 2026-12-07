// The golden cases of document versions in the daemon (daemon-native-store.md,
// gap C4; daemon.md 7.1): get, create, delete and restore of one version of a
// workflow, a timeline, a sketch and a JS script, and the read of a release of
// an application. The expected values come from the `versions` procedures of
// the tRPC routers of the server and from the models, never from the daemon.
//   node make-document-versions-fixtures.mjs --seed <database> <root>
//     A migrated database with one document for each scenario. Prints {projects, docs, instance}.
//   node make-document-versions-fixtures.mjs --write
//     Runs each scenario through the routers and writes fixtures/native-store/document-versions.json.
//   node make-document-versions-fixtures.mjs --check
//     Fails when that file differs from what the routers answer now.
// A step that the design lets differ carries `nativeDiffers` and the `native` expectation.
// No procedure of the server renames a version of these kinds, so the rename
// cases are in the C++ suite only.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const FILE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "native-store", "document-versions.json");
export const USER = "1";
const OTHER = "2";
// The editing instance of every save and restore, so both sides name one writer (D3).
export const INSTANCE = "c4".repeat(16);
const MISSING = "0".repeat(32);
const LONG_NAME = "n".repeat(201);

const SKETCH_TIME = "2026-01-01T00:00:00.000Z";
const sketchOf = (n) => ({
  sketch: {
    version: 3, canvas: { width: 512 + n, height: 256 + n, backgroundColor: `#00000${n}` },
    layers: [{
      id: `layer-${n}`, name: `edit ${n}`, type: "raster", visible: true, opacity: 1, locked: false, alphaLock: false, blendMode: "normal",
      data: null, transform: { x: 0, y: 0 }, contentBounds: { x: 0, y: 0, width: 512 + n, height: 256 + n }, effects: [] }],
    activeLayerId: `layer-${n}`, maskLayerId: null, activeTool: "brush", viewport: { zoom: 1, pan: { x: 0, y: 0 } }, history: [], historyIndex: -1,
    metadata: { createdAt: SKETCH_TIME, updatedAt: SKETCH_TIME } },
  layerBindings: []
});

// The content a document holds after the edit `n`, as the save input of its kind.
const EDITS = {
  workflow: (n) => ({ name: "Edited", graph: { nodes: [{ id: `n${n}`, type: "nodetool.constant.String", data: { value: `edit ${n}` } }], edges: [] } }),
  timeline: (n) => ({
    document: { tracks: [], clips: [], markers: [{ id: `m${n}`, timeMs: n * 1000, label: `edit ${n}` }] }, fps: 24 + n, width: 1280 + n, height: 720 + n }),
  image_document: (n) => ({ document: sketchOf(n), width: 512 + n, height: 256 + n, backgroundColor: `#00000${n}` }),
  jsscript: (n) => ({
    document: { schemaVersion: 1, description: `edit ${n}`, code: `output("out", ${n});`, inputs: [], outputs: [], secrets: [], timeoutSeconds: 30, tests: [] } })
};

const create = (name, description) => ({ op: "create", ...(name !== undefined ? { name } : {}), ...(description !== undefined ? { description } : {}) });
const edit = (n) => ({ op: "edit", n });
const get = (version) => ({ op: "get", version });
const remove = (version) => ({ op: "delete", version });
const restore = (version) => ({ op: "restore", version });

// The steps every kind with versions runs, on one document.
const life = [
  create("First"), edit(1), create(), create(""), get(1), get(99), edit(2), restore(1), get(1), restore(99),
  remove(2), remove(2), create("After the restore"), restore(3), create(LONG_NAME), create("x".repeat(200))
];

// Each scenario runs its steps in order on one document of `kind`.
//   create: {name?, description?}   edit: {n}   get, delete, restore: {version}
// `document`: "other" is a document of another owner, "missing" an id with no row.
export const SCENARIOS = [
  ...["workflow", "timeline", "image_document", "jsscript"].flatMap((kind) => [
    { name: `${kind}-life`, kind, steps: life },
    // A restore of a document that no save has written since its create.
    { name: `${kind}-restore-first`, kind, steps: [create("Start"), restore(1), restore(1), get(2), remove(1), restore(1)] },
    { name: `${kind}-other-owner`, kind, document: "other", steps: [get(1), create("Mine now"), remove(1), restore(1)] },
    { name: `${kind}-missing`, kind, document: "missing", steps: [get(1), create(), remove(1), restore(1)] }
  ]),
  { name: "workflow-description", kind: "workflow", steps: [create("Named", "Why it was kept"), create(undefined, "No name"), get(1), get(2)] },
  // An application version is a release. The seed publishes two of them.
  { name: "application-releases", kind: "application", steps: [get(1), get(2), get(3)] },
  { name: "application-other-owner", kind: "application", document: "other", steps: [get(1)] }
];

const TABLES = {
  workflow: { table: "nodetool_workflows", versions: "nodetool_workflow_versions", column: "workflow_id", content: "graph", columns: [] },
  timeline: {
    table: "timeline_sequences", versions: "timeline_sequence_versions", column: "timeline_id", content: "document",
    columns: ["fps", "width", "height", "duration_ms"] },
  image_document: {
    table: "image_documents", versions: "image_document_versions", column: "image_document_id", content: "document",
    columns: ["width", "height", "background_color"] },
  jsscript: { table: "js_scripts", versions: "js_script_versions", column: "js_script_id", content: "document", columns: [] },
  application: { table: "applications", versions: "application_versions", column: "application_id", content: "document", columns: [] }
};

const ctxOf = (userId) => ({
  userId, registry: {}, apiOptions: { metadataRoots: [], registry: {} }, pythonBridge: {}, getPythonBridgeReady: () => false
});

async function services() {
  const models = await import("@nodetool-ai/models");
  const { appRouter } = await import("@nodetool-ai/websocket/trpc");
  return { models, caller: (userId = USER) => appRouter.createCaller(ctxOf(userId)) };
}

/** A new document of `kind` for `userId` through the create procedure of its router. Returns its id. */
async function createDocument({ caller }, kind, userId, projectId, name) {
  const api = caller(userId);
  if (kind === "workflow") {
    return (await api.workflows.create({ name, access: "private", graph: { nodes: [], edges: [] }, project_id: projectId })).id;
  }
  if (kind === "timeline") return (await api.timeline.create({ name, projectId })).id;
  if (kind === "image_document") return (await api.sketch.create({ name, projectId })).id;
  if (kind === "jsscript") return (await api.jsScripts.create({ name, projectId })).id;
  return (await api.applications.create({ name, projectId })).id;
}

export async function seed(database, root) {
  const all = await services();
  const { models } = all;
  mkdirSync(root, { recursive: true });
  await models.migrateSqliteDb(database);
  models.initDb(database);
  const projects = {};
  for (const key of ["a", "b"]) {
    const folder = join(root, `project-${key}`);
    mkdirSync(folder, { recursive: true });
    const workspace = await models.Workspace.create({ user_id: USER, name: `Versions ${key}`, path: folder });
    const project = await models.Project.insertNew({ user_id: USER, name: `Versions ${key}`, workspace_id: workspace.id });
    projects[key] = { id: project.id, folder };
  }
  const otherProject = await models.Project.insertNew({ user_id: OTHER, name: "Other" });
  const publish = async (id) => models.publishApplication(await models.Application.findById(id));
  const docs = {};
  const others = {};
  for (const scenario of SCENARIOS) {
    if (scenario.document === "missing") continue;
    if (scenario.document === "other") {
      // One document of another owner for each kind, with one version (D2).
      if (!others[scenario.kind]) {
        const id = await createDocument(all, scenario.kind, OTHER, otherProject.id, "Theirs");
        if (scenario.kind === "application") await publish(id);
        else await step(all, scenario.kind, id, create("Theirs"), OTHER);
        others[scenario.kind] = id;
      }
      docs[scenario.name] = { id: others[scenario.kind], kind: scenario.kind };
      continue;
    }
    const id = await createDocument(all, scenario.kind, USER, projects.a.id, scenario.name);
    if (scenario.kind === "application") {
      await publish(id);
      await publish(id);
    }
    docs[scenario.name] = { id, kind: scenario.kind };
  }
  // Documents in the second project and a release with no user, for the cases of the C++ suite.
  for (const kind of Object.keys(EDITS)) {
    const id = await createDocument(all, kind, USER, projects.b.id, `${kind} in b`);
    await step(all, kind, id, create("In b"), USER);
    docs[`${kind}-in-b`] = { id, kind };
  }
  const legacy = await createDocument(all, "application", USER, projects.a.id, "Release with no user");
  await publish(legacy);
  docs["application-no-user"] = { id: legacy, kind: "application" };
  await models.closeDb();
  const db = new DatabaseSync(database);
  db.prepare("UPDATE application_versions SET user_id = NULL WHERE application_id = ?").run(legacy);
  db.close();
  return { projects, docs, instance: INSTANCE, other: OTHER };
}

/** The version rows of a document, newest first, without ids and times. `content` is the copy of the document. */
function versionRows(db, kind, id) {
  const info = TABLES[kind];
  return db.prepare(`SELECT * FROM ${info.versions} WHERE ${info.column} = ? ORDER BY version DESC`).all(id).map((row) => shownVersion(kind, row));
}

function shownVersion(kind, row) {
  const info = TABLES[kind];
  const out = { version: row.version };
  if (kind === "application") {
    out.released = row.released === 1;
    out.capabilities = JSON.parse(row.capabilities);
    out.workflow_graphs = JSON.parse(row.workflow_graphs ?? "{}");
  } else {
    out.name = row.name ?? null;
    out.save_type = row.save_type;
    if (kind === "workflow") out.description = row.description ?? null;
  }
  for (const column of info.columns) out[column] = row[column];
  out.content = masked(JSON.parse(row[info.content]));
  return out;
}

/** `value` without what differs from run to run: generated ids and times. */
function masked(value) {
  if (typeof value === "string") {
    if (/^[0-9a-f]{32}$/.test(value)) return "@id";
    return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && value !== SKETCH_TIME ? "@time" : value;
  }
  if (Array.isArray(value)) return value.map(masked);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, masked(item)]));
  return value;
}

/** The content columns of the stored document. */
function documentRow(db, kind, id) {
  const info = TABLES[kind];
  const row = db.prepare(`SELECT * FROM ${info.table} WHERE id = ?`).get(id);
  if (!row) return null;
  const out = { content: masked(JSON.parse(row[info.content])) };
  for (const column of info.columns) out[column] = row[column];
  return out;
}

const listed = ({ content: _content, ...item }) => item;

/** One step through the routers of the server. */
async function step({ models, caller }, kind, id, input, userId = USER) {
  const api = caller(userId);
  const { op, version, name, description, n } = input;
  if (op === "edit") {
    const body = EDITS[kind](n);
    if (kind === "workflow") {
      await api.workflows.update({ id, ...body, access: "private", editing_instance: INSTANCE });
    } else if (kind === "timeline") await api.timeline.update({ id, ...body, editingInstance: INSTANCE });
    else if (kind === "image_document") await api.sketch.update({ id, ...body, editingInstance: INSTANCE });
    else await api.jsScripts.update({ id, ...body, editingInstance: INSTANCE });
    return {};
  }
  if (op === "create") {
    const named = name !== undefined ? { name } : {};
    if (kind === "workflow") return { version: (await api.workflows.versions.create({ id, ...named, ...(description !== undefined ? { description } : {}) })).version };
    if (kind === "timeline") return { version: (await api.timeline.versions.create({ id, ...named })).version };
    if (kind === "image_document") return { version: (await api.sketch.documentVersions.create({ id, ...named })).version };
    return { version: (await api.jsScripts.documentVersions.create({ id, ...named })).version };
  }
  if (op === "get") {
    // The workflow router has no `get`, and an application has `applicationReleaseVersion`: both answer null for no row.
    if (kind === "workflow") return { version: (await models.WorkflowVersion.findByVersion(id, version))?.version ?? null };
    if (kind === "application") return { version: (await models.applicationReleaseVersion(id, version, userId))?.version ?? null };
    if (kind === "timeline") return { version: (await api.timeline.versions.get({ id, version })).version };
    if (kind === "image_document") return { version: (await api.sketch.documentVersions.get({ id, version })).version };
    return { version: (await api.jsScripts.documentVersions.get({ id, version })).version };
  }
  if (op === "delete") {
    if (kind === "workflow") {
      // The route names the row by its id.
      const row = await models.WorkflowVersion.findByVersion(id, version);
      await api.workflows.versions.delete({ id, version_id: row?.id ?? MISSING });
    } else if (kind === "timeline") await api.timeline.versions.delete({ id, version });
    else if (kind === "image_document") await api.sketch.documentVersions.delete({ id, version });
    else await api.jsScripts.documentVersions.delete({ id, version });
    return { deleted_version: version };
  }
  if (kind === "workflow") await api.workflows.versions.restore({ id, version, editing_instance: INSTANCE });
  else if (kind === "timeline") await api.timeline.versions.restore({ id, version, editingInstance: INSTANCE });
  else if (kind === "image_document") await api.sketch.documentVersions.restore({ id, version });
  else await api.jsScripts.documentVersions.restore({ id, version });
  return { restored_version: version };
}

const WIRE_CODES = { NOT_FOUND: "not_found", BAD_REQUEST: "validation", CONFLICT: "conflict", FORBIDDEN: "grant_denied" };

/** The refusal of a router as the code of the wire, with the message of the server. */
function refusalOf(error) {
  if (error?.name !== "TRPCError") throw error;
  const code = WIRE_CODES[error.code] ?? "internal";
  // A schema refusal carries the issues of Zod as its message, which the daemon does not repeat.
  return code === "validation" ? { code } : { code, message: error.message };
}

export async function derive() {
  const work = mkdtempSync(join(tmpdir(), "document-versions-"));
  try {
    const database = join(work, "nodetool.sqlite3");
    const seeded = await seed(database, join(work, "folders"));
    const all = await services();
    all.models.initDb(database);
    const db = new DatabaseSync(database, { readOnly: true });
    const scenarios = [];
    for (const scenario of SCENARIOS) {
      const { kind } = scenario;
      const id = scenario.document === "missing" ? MISSING : seeded.docs[scenario.name].id;
      const steps = [];
      for (const input of scenario.steps) {
        let expect;
        try {
          const reply = await step(all, kind, id, input);
          // The reply as the stored rows show it, so the case names no response shape of a router.
          const rows = versionRows(db, kind, id);
          const row = rows.find((candidate) => candidate.version === reply.version);
          if (input.op === "create") expect = { reply: { version: listed(row) } };
          else if (input.op === "get") expect = { reply: reply.version === null ? null : row };
          else if (input.op === "restore") expect = { reply: reply, document: documentRow(db, kind, id) };
          else expect = { reply };
        } catch (error) {
          expect = { error: refusalOf(error) };
        }
        // What the design lets the daemon answer in another way.
        let native;
        if (input.op === "get" && expect.reply === null) native = { nativeDiffers: "get", native: { error: { code: "not_found" } } };
        else if (input.op === "get" && expect.reply && scenario.document === "other") native = { nativeDiffers: "D2", native: { error: { code: "not_found" } } };
        const save = input.op === "edit" ? { save: EDITS[kind](input.n) } : {};
        steps.push({ ...input, ...save, expect: { ...expect, versions: versionRows(db, kind, id).length }, ...(native ?? {}) });
      }
      scenarios.push({
        name: scenario.name, kind, ...(scenario.document ? { document: scenario.document } : {}), steps,
        end: { document: documentRow(db, kind, id), versions: versionRows(db, kind, id) }
      });
    }
    db.close();
    await all.models.closeDb();
    return {
      note: "Generated by native/daemon/tests/make-document-versions-fixtures.mjs --write. Do not edit by hand.",
      nativeDiffers: {
        get: "the daemon answers a version that does not exist with `not_found`, where the model of a workflow or of a release answers null",
        D2: "the daemon reads the versions of its owner's documents only, where the model of a workflow version reads by the workflow id alone"
      },
      instance: INSTANCE,
      scenarios
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const [mode, database, argument] = process.argv.slice(2);
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (mode === "--seed") {
    console.log(JSON.stringify(await seed(database, argument)));
  } else if (mode === "--write") {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify(await derive(), null, 2) + "\n");
  } else if (mode === "--check") {
    const now = JSON.stringify(await derive(), null, 2) + "\n";
    if (now !== readFileSync(FILE, "utf8")) {
      console.error("fixtures/native-store/document-versions.json differs from the routers: run --write and review the diff");
      process.exit(1);
    }
  } else {
    console.error("usage: make-document-versions-fixtures.mjs --seed <database> <root> | --write | --check");
    process.exit(2);
  }
}
