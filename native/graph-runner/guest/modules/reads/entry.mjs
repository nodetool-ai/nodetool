// The read instance of the Host (H:7.1, service-modules.md Q2): the rows
// procedures and the load half of documents, in one runtime, on the shared
// read functions of @nodetool-ai/document-services. A read never writes, and
// the connection runs under query_only.
import "../env.mjs";
import { ImageDocumentVersion, TimelineSequenceVersion, WorkflowVersion, getDatabase, initReadOnlyDb } from "@nodetool-ai/models/reads";
import * as reads from "@nodetool-ai/document-services/reads";
import manifest from "./manifest.json";
import { defineModule } from "@nodetool-ai/service-module";
import { serveModule } from "@nodetool-ai/service-module/guest";

let opened = false;
function openDatabase() {
  if (opened) return;
  const file = globalThis.__host.grants?.db;
  if (!file) throw Object.assign(new Error("the db need has no grant"), { code: "NotGranted" });
  initReadOnlyDb(file);
  opened = true;
}

/** A row as the server's JSON shows it: own enumerable fields of model rows. */
const plain = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));

const requireId = (input) => {
  if (typeof input?.id !== "string" || !input.id) throw Object.assign(new Error("id is required"), { code: "Invalid" });
  return input.id;
};
const requireIds = (input) => {
  if (!Array.isArray(input?.ids) || input.ids.some((id) => typeof id !== "string")) {
    throw Object.assign(new Error("ids must be an array of strings"), { code: "Invalid" });
  }
  return input.ids;
};

// Per kind: the shared get, getMany and list.
const KINDS = {
  assets: [reads.getAsset, reads.getAssets, reads.listAssets],
  workflows: [reads.getWorkflow, reads.getWorkflows, reads.listWorkflows],
  jobs: [reads.getJob, reads.getJobs, reads.listJobs],
  threads: [reads.getThread, reads.getThreads, reads.listThreads],
  messages: [reads.getMessage, reads.getMessages, reads.listMessages],
  projects: [reads.getProject, reads.getProjects, reads.listProjects],
  scripts: [reads.getScript, reads.getScripts, reads.listScripts],
  storyboards: [reads.getStoryboard, reads.getStoryboards, reads.listStoryboards],
  imageDocuments: [reads.getImageDocument, reads.getImageDocuments, reads.listImageDocuments],
  timelines: [reads.getTimeline, reads.getTimelines, reads.listTimelines]
};

// The document kinds of documents.load, by the row kind that holds them.
const DOCUMENT_KINDS = { workflow: "workflows", script: "scripts", storyboard: "storyboards", image_document: "imageDocuments", timeline: "timelines" };

const handlers = {};
// The Host builds each input with the generated codec of client.generated.ts.
const read = (run) => ({ shape: "call", effect: "read", input: { trusted: true }, output: { trusted: true }, run: async (input, ctx) => { openDatabase(); return plain(await run(input ?? {}, ctx.caller.userId)); } });
for (const [kind, [get, getMany, list]] of Object.entries(KINDS)) {
  handlers[`${kind}.get`] = read((input, user) => get(user, requireId(input)));
  handlers[`${kind}.getMany`] = read((input, user) => getMany(user, requireIds(input)));
  handlers[`${kind}.list`] = read((input, user) => list(user, input.query ?? {}));
}
handlers["documents.load"] = read(async (input, user) => {
  const kind = DOCUMENT_KINDS[input.kind];
  if (!kind) throw Object.assign(new Error(`unknown document kind ${input.kind}`), { code: "Invalid" });
  const row = await KINDS[kind][0](user, requireId(input));
  if (!row) throw Object.assign(new Error(`${input.kind} ${input.id} not found`), { code: "NotFound" });
  return row;
});

// The versions of a document, newest first, without their bodies: a list
// item names a version, and the body of one is a separate read. A kind with
// no version table has no versions.
const VERSION_LISTS = {
  workflow: (id, options) => WorkflowVersion.listForWorkflow(id, options),
  timeline: (id, options) => TimelineSequenceVersion.listForTimeline(id, options),
  image_document: (id, options) => ImageDocumentVersion.listForDocument(id, options)
};
handlers["versions.list"] = read(async (input, user) => {
  const documentType = input.documentType ?? input.kind;
  const kind = DOCUMENT_KINDS[documentType];
  if (!kind) throw Object.assign(new Error(`unknown document kind ${documentType}`), { code: "Invalid" });
  const id = requireId({ id: input.documentId ?? input.id });
  // The caller reads versions only of a document it can read.
  if (!(await KINDS[kind][0](user, id))) throw Object.assign(new Error(`${documentType} ${id} not found`), { code: "NotFound" });
  const list = VERSION_LISTS[documentType];
  const rows = list ? await list(id, typeof input.limit === "number" ? { limit: input.limit } : {}) : [];
  return {
    versions: rows.map((row) => {
      const { document: _document, graph: _graph, ...item } = plain(row);
      return item;
    })
  };
});

// The folders of the caller's workspace rows that are on a disk: an absolute
// path, as Workspace.isVirtual of @nodetool-ai/models decides. The Host
// authorizes project folders from this list (daemon.md D13).
const onDisk = (path) => typeof path === "string" && (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\"));
handlers["workspaces.folders"] = read(async (_input, user) => {
  const { db, schema } = getDatabase();
  const rows = await db.select({ path: schema.workspaces.path, user: schema.workspaces.user_id }).from(schema.workspaces);
  return { folders: [...new Set(rows.filter((row) => row.user === user && onDisk(row.path)).map((row) => row.path))] };
});

// In the order of the manifest file, which the Host compares.
const procedures = {};
for (const name of Object.keys(manifest.procedures)) {
  if (!handlers[name]) throw new Error(`manifest procedure ${name} has no implementation`);
  procedures[name] = handlers[name];
}

const CODES = new Set(["NotGranted", "Invalid", "NotFound"]);

serveModule(
  defineModule({
    name: manifest.name,
    version: manifest.version,
    hostApi: manifest.hostApi,
    concurrency: manifest.concurrency,
    needs: manifest.needs,
    procedures,
    errorOf: (error) => (CODES.has(error?.code) ? { code: error.code, message: error.message } : undefined)
  }),
  null
);
