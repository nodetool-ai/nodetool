// The read instance of the Host (H:7.1, service-modules.md Q2): the rows
// procedures and the load half of documents, in one runtime, on the shared
// read functions of @nodetool-ai/document-services. A read never writes, and
// the connection runs under query_only.
import "../env.mjs";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { setTestDatabaseConnection } from "@nodetool-ai/models";
import * as schema from "../../../../../packages/models/dist/schema/index.js";
import * as reads from "@nodetool-ai/document-services/reads/index";
import manifest from "./manifest.json";
import { serveModule } from "../serve-module.mjs";

let opened = false;
function openDatabase() {
  if (opened) return;
  const file = globalThis.__host.grants?.db;
  if (!file) throw Object.assign(new Error("the db need has no grant"), { code: "NotGranted" });
  const sqlite = new Database(file, { fileMustExist: true, timeout: 5000 });
  const db = drizzle(sqlite, { schema });
  setTestDatabaseConnection({ dialect: "sqlite", db, schema }, async () => sqlite.close(), async (sql) => ({ rows: sqlite.prepare(sql).all() }));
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

const procedures = {};
const read = (run) => ({ shape: "call", effect: "read", run: async (input, ctx) => { openDatabase(); return plain(await run(input ?? {}, ctx.caller.userId)); } });
for (const [kind, [get, getMany, list]] of Object.entries(KINDS)) {
  procedures[`${kind}.get`] = read((input, user) => get(user, requireId(input)));
  procedures[`${kind}.getMany`] = read((input, user) => getMany(user, requireIds(input)));
  procedures[`${kind}.list`] = read((input, user) => list(user, input.query ?? {}));
}
procedures["documents.load"] = read(async (input, user) => {
  const kind = DOCUMENT_KINDS[input.kind];
  if (!kind) throw Object.assign(new Error(`unknown document kind ${input.kind}`), { code: "Invalid" });
  const row = await KINDS[kind][0](user, requireId(input));
  if (!row) throw Object.assign(new Error(`${input.kind} ${input.id} not found`), { code: "NotFound" });
  return row;
});

for (const name of Object.keys(manifest.procedures)) {
  if (!procedures[name]) throw new Error(`manifest procedure ${name} has no implementation`);
}

serveModule({ manifest, procedures }, null);
