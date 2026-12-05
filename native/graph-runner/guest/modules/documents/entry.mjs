// The write instance of documents (H:7.1, service-modules.md S4, S7): documents.save
// of @nodetool-ai/document-services on a writable connection, with the project
// file sync on the granted folders, and documents.load on the same shared
// read functions as the read instance. One call runs at a time (serial), which
// the single-slot AsyncLocalStorage of host/async-hooks.mjs relies on.
import "./env.mjs";
import { defineModule } from "@nodetool-ai/service-module";
import { serveModule } from "@nodetool-ai/service-module/guest";
import { documents } from "@nodetool-ai/document-services/module";
import { settings } from "@nodetool-ai/document-services/settings-module";
import { createDocument } from "@nodetool-ai/document-services/lifecycle";
import * as reads from "@nodetool-ai/document-services/reads";
import { LOOSE_PROJECT_ID, ModelObserver, Project, Workspace as WorkspaceRow, initWritableDb } from "@nodetool-ai/models/documents";
import { MigrationRunner, SQLiteMigrationAdapter } from "@nodetool-ai/models/migrations";
import Database from "better-sqlite3";
import { setProjectFolderResolver } from "@nodetool-ai/runtime/workspace";
import "./file-sync.mjs";
import { makeWorkspace } from "./workspace.mjs";
import { createQuickJsFolderLockOps } from "./folder-lock-ops.mjs";
import manifest from "./manifest.json";

const grants = globalThis.__host.grants ?? {};
let opened = false;
function openDatabase() {
  if (opened) return;
  if (!grants.db) throw Object.assign(new Error("the db need has no grant"), { code: "NotGranted" });
  initWritableDb(grants.db);
  opened = true;
}

const folders = (grants.folders ?? []).map((dir) => dir.replace(/\/+$/, ""));
const granted = (path) => folders.some((dir) => path === dir || path.startsWith(`${dir}/`));

// The folder of a project, as resolveProjectWorkspace of @nodetool-ai/execution
// finds it, limited to the granted folders. It never makes a folder.
setProjectFolderResolver(async (projectId, userId) => {
  const project =
    !projectId || projectId === LOOSE_PROJECT_ID || projectId === `personal:${userId}`
      ? await Project.ensurePersonal(userId)
      : await Project.findOwned(userId, projectId);
  if (!project) return { ok: false, projectId: projectId ?? null, reason: `Project not found: ${projectId}` };
  const row = project.workspace_id ? await WorkspaceRow.find(userId, project.workspace_id) : null;
  if (!row || row.isVirtual()) return { ok: false, projectId: project.id, reason: `Project folder not found: project "${project.name}" has no folder` };
  if (!granted(row.path)) return { ok: false, projectId: project.id, reason: `Project folder not granted: ${row.path}` };
  return { ok: true, projectId: project.id, workspace: makeWorkspace(row.path) };
});

const DOCUMENT_READS = {
  workflow: reads.getWorkflow,
  script: reads.getScript,
  storyboard: reads.getStoryboard,
  image_document: reads.getImageDocument,
  timeline: reads.getTimeline
};

const passthrough = { parse: (value) => value };
const invalid = (message) => Object.assign(new Error(message), { status: 400 });

const writeInstance = defineModule({
  name: manifest.name,
  version: manifest.version,
  hostApi: manifest.hostApi,
  concurrency: manifest.concurrency,
  needs: manifest.needs,
  procedures: {
    // Creates the database when it is missing and applies the pending
    // migrations, as migrateSqliteDb of @nodetool-ai/models does at the
    // start of a local server.
    migrate: {
      shape: "call",
      effect: "write",
      input: passthrough,
      output: { trusted: true },
      async run() {
        if (!grants.db) throw Object.assign(new Error("the db need has no grant"), { code: "NotGranted" });
        const sqlite = new Database(grants.db);
        try {
          sqlite.pragma("journal_mode = WAL");
          sqlite.pragma("busy_timeout = 30000");
          sqlite.pragma("synchronous = NORMAL");
          return { applied: await new MigrationRunner(new SQLiteMigrationAdapter(sqlite)).migrate() };
        } finally {
          sqlite.close();
        }
      }
    },
    save: {
      ...documents.procedures.save,
      run(input, ctx, env) {
        openDatabase();
        return documents.procedures.save.run(input, ctx, env);
      }
    },
    load: {
      shape: "call",
      effect: "read",
      input: passthrough,
      output: { trusted: true },
      async run(input, ctx) {
        openDatabase();
        const get = DOCUMENT_READS[input?.kind];
        if (!get) throw invalid(`unknown document kind ${input?.kind}`);
        if (typeof input.id !== "string" || !input.id) throw invalid("id is required");
        const row = await get(ctx.caller.userId, input.id);
        if (!row) throw Object.assign(new Error(`${input.kind} ${input.id} not found`), { status: 404 });
        return JSON.parse(JSON.stringify(row));
      }
    },
    // Creates a workflow, as workflows.create of the server does. A retried
    // create with the same id answers the caller's existing row.
    create: {
      shape: "call",
      effect: "write",
      input: passthrough,
      output: { trusted: true },
      async run(input, ctx, env) {
        openDatabase();
        if (input?.kind !== "workflow") throw invalid(`create does not take the kind ${input?.kind}`);
        const { kind, projectId, ...body } = input;
        if (typeof body.name !== "string" || !body.name) throw invalid("name is required");
        if (!body.graph || typeof body.graph !== "object") throw invalid("graph is required");
        if (body.project_id === undefined && typeof projectId === "string" && projectId) body.project_id = projectId;
        const row = await createDocument({ kind, userId: ctx.caller.userId, body, host: env });
        return JSON.parse(JSON.stringify(row));
      }
    },
    // The settings module (S7) on the same writable connection (H:D29).
    ...Object.fromEntries(
      Object.entries(settings.procedures).map(([name, procedure]) => [
        `settings.${name}`,
        {
          ...procedure,
          run(input, ctx, env) {
            openDatabase();
            return procedure.run(input, ctx, env);
          }
        }
      ])
    )
  },
  // apiCode: the router's API error code, so a caller of either runtime can
  // tell the same refusals apart (WORKFLOW_NOT_FOUND from NOT_FOUND).
  errorOf: (error) =>
    settings.errorOf?.(error) ??
    (documents.errorOf?.(error) && { ...documents.errorOf(error), apiCode: error.code }) ??
    (typeof error?.status === "number"
      ? { code: error.status === 404 ? "NotFound" : error.status === 400 ? "Invalid" : "Internal", message: error.message }
      : undefined)
});

// The Host reads only the revision of a save, so a save answers at its
// commit and runs phase 3 before the next call (H:7.4).
const host = {
  answerAtCommit: true,
  folderLockOps: createQuickJsFolderLockOps(),
  // The settings module: no cloud profile, no env fallback, no DB secrets or secret cache in the guest.
  cloud: false,
  env: () => undefined,
  secretKeys: async () => [],
  clearSecretCache: () => {},
  afterCommitFailed(step, documentId, error) {
    globalThis.__host.log("warn", `documents.save ${documentId}: ${step} failed after the commit: ${error?.message ?? error}`);
  }
};

// The log line is what an in-process observer sees, for the save contract suite.
ModelObserver.subscribe((instance, event) => {
  globalThis.__host.log("debug", `model ${event} ${instance.partitionValue()}`);
});

serveModule(writeInstance, host);
