// The read instance of the Host (H:7.1, service-modules.md Q2): the rows
// procedures and the load half of documents, in one runtime, on the shared
// read functions of @nodetool-ai/document-services. A read never writes, and
// the connection runs under query_only.
import "../env.mjs";
import { initReadOnlyDb } from "@nodetool-ai/models/reads";
import * as reads from "@nodetool-ai/document-services/reads/index";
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
