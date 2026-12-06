// The interop check of the native store (daemon-native-store.md,
// "Verification"): document-services opens a folder that the daemon wrote,
// loads each document and saves over it. No server runs.
//   node native-store-interop.mjs <database> '<[{kind, id}]>'
// Prints {<kind>: {ok, updatedAt} | {ok: false, error}}.
import { DatabaseSync } from "node:sqlite";
import * as models from "@nodetool-ai/models";
import { createNodeClient } from "@nodetool-ai/service-module";
import { documents } from "@nodetool-ai/document-services/module";
import { createNodeSaveHost } from "@nodetool-ai/document-services/node-host";

//   node native-store-interop.mjs --lifecycle <database> '<{userId, present: [{kind, id, projectId}], removed: [{kind, id}]}>'
// The reads of document-services on a folder where the daemon created and
// removed documents: each present document is listed and loads, and no removed one does.
// Prints {<kind>: {listed, loaded, name}, removed: {<kind>: {listed, loaded}}}.
if (process.argv[2] === "--lifecycle") {
  const { scopedReads } = await import("@nodetool-ai/document-services/reads");
  const request = JSON.parse(process.argv[4]);
  const readsOf = { workflow: "workflows", timeline: "timelines", image_document: "imageDocuments", storyboard: "storyboards", script: "scripts" };
  // The two kinds with no shared read: the model lists and loads them.
  const modelsOf = { jsscript: models.JsScript, application: models.Application };
  const idsOf = (page) => (Array.isArray(page) ? page : page.workflows).map((row) => row.id);
  models.initDb(process.argv[3]);
  const seen = async ({ kind, id, projectId }) => {
    if (modelsOf[kind]) {
      const row = await modelsOf[kind].findById(id);
      const listed = (await modelsOf[kind].listByProject(projectId, request.userId)).some((item) => item.id === id);
      return { listed, loaded: Boolean(row) && row.user_id === request.userId, name: row?.name ?? null };
    }
    const reads = scopedReads[readsOf[kind]];
    const query = kind === "workflow" ? { limit: 500 } : projectId ? { projectId } : {};
    const row = await reads.get(request.userId, id);
    const document = kind === "workflow" ? row?.workflow : row;
    return { listed: idsOf(await reads.list(request.userId, query)).includes(id), loaded: Boolean(document), name: document?.name ?? null };
  };
  const out = { removed: {} };
  for (const item of request.present) out[item.kind] = await seen(item);
  for (const item of request.removed) out.removed[item.kind] = await seen(item);
  await models.closeDb();
  console.log(JSON.stringify(out));
  process.exit(0);
}

//   node native-store-interop.mjs --sketch decode <file.ora> <out.json>
//   node native-store-interop.mjs --sketch encode <text.json> <out.ora>
// sketch-file.ts of project-services on a sketch file: `decode` writes the
// document text of a file the daemon wrote and prints {ok, thumbnail} or
// {ok: false, error}. `encode` writes the file of a document text.
if (process.argv[2] === "--sketch") {
  const { readFileSync, writeFileSync } = await import("node:fs");
  const { decodeSketchFile, encodeSketchFile, sketchFileThumbnail } = await import("@nodetool-ai/project-services/sketch-file");
  const [mode, from, to] = process.argv.slice(3);
  let out;
  try {
    if (mode === "decode") {
      const bytes = readFileSync(from);
      writeFileSync(to, await decodeSketchFile(bytes));
      out = { ok: true, thumbnail: sketchFileThumbnail(bytes)?.length ?? 0 };
    } else {
      writeFileSync(to, await encodeSketchFile(readFileSync(from, "utf8")));
      out = { ok: true };
    }
  } catch (error) {
    out = { ok: false, error: error.message };
  }
  console.log(JSON.stringify(out));
  process.exit(0);
}

const [database, list] = process.argv.slice(2);
const loaders = {
  workflow: models.Workflow, timeline: models.TimelineSequence, sketch: models.ImageDocument, storyboard: models.Storyboard,
  script: models.Script, jsscript: models.JsScript, application: models.Application
};
const tables = {
  workflow: "nodetool_workflows", timeline: "timeline_sequences", sketch: "image_documents", storyboard: "storyboards",
  script: "scripts", jsscript: "js_scripts", application: "applications"
};
models.initDb(database);
const client = createNodeClient(documents, createNodeSaveHost());
const out = {};
for (const { kind, id } of JSON.parse(list)) {
  try {
    // The model reads the row the daemon wrote.
    const row = await loaders[kind].get(id);
    if (!row) throw new Error("the model does not find the row");
    const raw = new DatabaseSync(database, { readOnly: true });
    const stored = raw.prepare(`SELECT * FROM ${tables[kind]} WHERE id = ?`).get(id);
    raw.close();
    // The save sends the stored content back, so the schema of the server checks what the daemon stored.
    const name = `Node ${kind}`;
    const body = kind === "workflow"
      ? { body: { name, graph: JSON.parse(stored.graph) } }
      : { name, document: JSON.parse(stored.document) };
    const reply = await client.save(
      { ...body, kind, id, baseUpdatedAt: stored.updated_at, mutationId: "b".repeat(32), editingInstance: "d".repeat(32) },
      { userId: stored.user_id }
    );
    out[kind] = { ok: true, updatedAt: reply.updatedAt ?? reply.updated_at };
  } catch (error) {
    out[kind] = { ok: false, error: `${error.code ?? ""} ${error.message} ${JSON.stringify(error.data ?? error.issues ?? null)}` };
  }
}
await models.closeDb();
console.log(JSON.stringify(out));
