// The write instance of documents (H:7.1, service-modules.md S4, S7): documents.save
// of @nodetool-ai/document-services on a writable connection, with the project
// file sync on the granted folders, and documents.load on the same shared
// read functions as the read instance. One call runs at a time (serial), which
// the single-slot AsyncLocalStorage of host/async-hooks.mjs relies on.
import "./env.mjs";
import { defineModule } from "@nodetool-ai/service-module";
import { serveModule } from "@nodetool-ai/service-module/guest";
import { documents } from "@nodetool-ai/document-services/module";
import { createDocumentInScope, removeDocumentInScope } from "@nodetool-ai/document-services/lifecycle";
import { settings } from "@nodetool-ai/document-services/settings-module";
import {
  acceptedSchemaVersion,
  keepBeforeRestore,
  writerOf
} from "@nodetool-ai/document-services/save-rules";
import { effectiveAccess, mayReadHistory } from "@nodetool-ai/document-services/access";
import { chat } from "@nodetool-ai/document-services/chat-module";
import { rowsWrite } from "@nodetool-ai/document-services/rows-write-module";
import * as reads from "@nodetool-ai/document-services/reads";
import {
  AmbiguousGameIdError,
  LOOSE_PROJECT_ID,
  ModelObserver,
  Project,
  Workflow,
  WorkflowVersion,
  Workspace as WorkspaceRow,
  findNativeGameRow,
  initWritableDb,
  isNativeGameRow,
  readNativeGameSource,
  withFolderLockOps
} from "@nodetool-ai/models/documents";
import { MigrationRunner, SQLiteMigrationAdapter } from "@nodetool-ai/models/migrations";
import { DatabaseSync } from "node:sqlite";
import { setProjectFolderResolver } from "@nodetool-ai/runtime/workspace";
import "./file-sync.mjs";
import { makeWorkspace } from "./workspace.mjs";
import { createQuickJsFolderLockOps } from "./folder-lock-ops.mjs";
import manifest from "./manifest.json";

const grants = globalThis.__host.grants ?? {};

// The logger of @nodetool-ai/config writes through console, which a module
// instance does not have. Without it a warning on a failure path throws
// "console is not defined" and replaces the failure it describes.
if (typeof globalThis.console === "undefined") {
  const line = (level) => (...args) => globalThis.__host.log(level, args.map((arg) => String(arg)).join(" "));
  globalThis.console = { log: line("info"), info: line("info"), debug: line("debug"), warn: line("warn"), error: line("error") };
}

let opened = false;
function openDatabase() {
  if (opened) return;
  if (!grants.db) throw Object.assign(new Error("the db need has no grant"), { code: "NotGranted" });
  initWritableDb(grants.db);
  opened = true;
}

const folders = (grants.folders ?? []).map((dir) => dir.replace(/\/+$/, ""));
// folderSource "rows": the Host authorizes project folders by their workspace
// rows and confines every file operation to them itself, so this list is not
// the check (daemon.md D13).
const byRows = grants.folderSource === "rows";
const granted = byRows ? () => true : (path) => folders.some((dir) => path === dir || path.startsWith(`${dir}/`));
// With "rows", a project whose folder cannot be used is a failure of the
// save's file step, which the Host gets with the settled result (D12). The
// file sync itself only logs a folder it cannot write.
const refused = (projectId, reason) => {
  if (byRows) globalThis.__host.report?.("", "file", "", reason);
  return { ok: false, projectId, reason };
};
// Whether the Host's confinement lets the module reach the folder now.
const reachable = (path) => !byRows || globalThis.__host.folders.isDirectory(path);

// The folder of a project, as resolveProjectWorkspace of @nodetool-ai/execution
// finds it, limited to the granted folders. It never makes a folder.
setProjectFolderResolver(async (projectId, userId) => {
  const project =
    !projectId || projectId === LOOSE_PROJECT_ID || projectId === `personal:${userId}`
      ? await Project.ensurePersonal(userId)
      : await Project.findOwned(userId, projectId);
  if (!project) return refused(projectId ?? null, `Project not found: ${projectId}`);
  const row = project.workspace_id ? await WorkspaceRow.find(userId, project.workspace_id) : null;
  if (!row || row.isVirtual()) return refused(project.id, `Project folder not found: project "${project.name}" has no folder`);
  if (!granted(row.path)) return refused(project.id, `Project folder not granted: ${row.path}`);
  if (!reachable(row.path)) {
    return refused(project.id, `EACCES: project folder ${row.path} is outside the folders the Host authorizes, or is missing`);
  }
  return { ok: true, projectId: project.id, workspace: makeWorkspace(row.path) };
});

// The folder of a native game's workspace, limited to the granted folders.
async function nativeGameWorkspace(game) {
  const row = await WorkspaceRow.find(game.user_id, game.workspace_id);
  if (!row || row.isVirtual() || !granted(row.path)) return null;
  return makeWorkspace(row.path);
}

// A native game loads as its document, the body nativeGames.get answers. An
// ambiguous 12-character prefix is refused, as documents.save and the
// nativeGames router refuse it.
async function findGameRow(userId, id) {
  try {
    return await findNativeGameRow(userId, id);
  } catch (error) {
    if (error instanceof AmbiguousGameIdError) throw invalid("Native game ID prefix is ambiguous");
    throw error;
  }
}

async function getNativeGame(userId, id) {
  const row = await findGameRow(userId, id);
  if (!row || !isNativeGameRow(row)) return null;
  const workspace = await nativeGameWorkspace(row);
  if (!workspace) throw Object.assign(new Error("Native game workspace not granted"), { status: 403 });
  return readNativeGameSource(row, workspace);
}

const DOCUMENT_READS = {
  workflow: reads.getWorkflow,
  script: reads.getScript,
  storyboard: reads.getStoryboard,
  image_document: reads.getImageDocument,
  timeline: reads.getTimeline,
  native_game: getNativeGame
};

const passthrough = { parse: (value) => value };
const invalid = (message) => Object.assign(new Error(message), { status: 400 });
const notFound = (message) => Object.assign(new Error(message), { status: 404 });
const conflict = (message) => Object.assign(new Error(message), { status: 409 });
const plain = (value) => JSON.parse(JSON.stringify(value));

// A version as toVersionResponse of the workflows router answers it.
const versionResponse = (v) => ({
  id: v.id,
  workflow_id: v.workflow_id,
  user_id: v.user_id,
  name: v.name ?? null,
  description: v.description ?? null,
  graph: v.graph ?? null,
  version: v.version,
  save_type: v.save_type ?? "manual",
  autosave_metadata: v.autosave_metadata ?? null,
  created_at: v.created_at ?? null
});

// The workflow of a version call, which the caller holds with at least
// `minimum`, as requireWorkflowRole of the router checks it. `input.id` may be
// a 12-character prefix: the calls below use the full `workflow.id`.
async function versionedWorkflow(input, userId, minimum) {
  if (typeof input?.id !== "string" || !input.id) throw invalid("id is required");
  const found = await reads.getWorkflow(userId, input.id, minimum);
  if (!found) throw notFound("Workflow not found");
  return found;
}

// The workflow of a history read: an editor, the owner, or a viewer with the
// history option, as requireHistory of the router checks it.
async function historyWorkflow(input, userId) {
  const found = await versionedWorkflow(input, userId, "viewer");
  if (found.role === "viewer" && !mayReadHistory(await effectiveAccess(userId, "workflow", found.workflow.id))) {
    throw notFound("Workflow not found");
  }
  return found;
}

// A procedure on the writable connection that gets the caller's user id.
const call = (effect, run) => ({
  shape: "call",
  effect,
  input: passthrough,
  output: { trusted: true },
  async run(input, ctx, env) {
    openDatabase();
    // A restore writes the project file under the folder lock, as a save does.
    const go = () => run(input ?? {}, ctx.caller.userId);
    return env?.folderLockOps ? withFolderLockOps(env.folderLockOps, go) : go();
  }
});

// workflows.versions.* of the server, on the local database.
const versionProcedures = {
  "versions.list": call("read", async (input, userId) => {
    const { workflow } = await historyWorkflow(input, userId);
    const limit = Number.isInteger(input.limit) ? input.limit : undefined;
    const versions = await WorkflowVersion.listForWorkflow(workflow.id, { limit });
    return { versions: versions.map((v) => plain(versionResponse(v))) };
  }),
  "versions.get": call("read", async (input, userId) => {
    const { workflow } = await historyWorkflow(input, userId);
    const version =
      typeof input.version_id === "string"
        ? await WorkflowVersion.get(input.version_id)
        : Number.isInteger(input.version)
          ? await WorkflowVersion.findByVersion(workflow.id, input.version)
          : null;
    if (!version || version.workflow_id !== workflow.id) throw notFound("Version not found");
    return plain(versionResponse(version));
  }),
  "versions.create": call("write", async (input, userId) => {
    const { workflow } = await versionedWorkflow(input, userId, "editor");
    const version = await WorkflowVersion.create({
      workflow_id: workflow.id,
      user_id: userId,
      name: input.name ?? null,
      description: input.description ?? null,
      graph: workflow.graph,
      version: await WorkflowVersion.nextVersion(workflow.id)
    });
    return plain(versionResponse(version));
  }),
  // The current graph becomes a checkpoint version in the same transaction,
  // as the server's restore keeps it.
  "versions.restore": call("write", async (input, userId) => {
    const { workflow } = await versionedWorkflow(input, userId, "editor");
    if (!Number.isInteger(input.version)) throw invalid("version is required");
    const version = await WorkflowVersion.findByVersion(workflow.id, input.version);
    if (!version) throw notFound("Version not found");
    const restored = await Workflow.updateFieldsIfUnchanged(
      workflow.id,
      workflow.updated_at,
      {
        graph: version.graph,
        // The restored revision is in the schema this app writes, and a
        // workflow a newer app wrote refuses it, as the server's restore does.
        schema_version: acceptedSchemaVersion("workflow", workflow.schema_version, undefined, false),
        last_writer_instance: writerOf(userId, input.editing_instance)
      },
      undefined,
      keepBeforeRestore("workflow", input.version)
    );
    if (!restored) throw conflict("Workflow was modified since last read (optimistic concurrency conflict)");
    return plain(restored);
  }),
  // The owner may delete any version, an editor only the versions they saved.
  "versions.delete": call("write", async (input, userId) => {
    if (typeof input.version_id !== "string" || !input.version_id) throw invalid("version_id is required");
    const version = await WorkflowVersion.get(input.version_id);
    if (!version) throw notFound("Version not found");
    const found = await reads.getWorkflow(userId, version.workflow_id, "editor");
    if (!found || (found.role !== "owner" && version.user_id !== userId)) throw notFound("Version not found");
    await version.delete();
    return { ok: true };
  })
};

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
        const sqlite = new DatabaseSync(grants.db);
        try {
          sqlite.exec("PRAGMA journal_mode = WAL");
          sqlite.exec("PRAGMA busy_timeout = 30000");
          sqlite.exec("PRAGMA synchronous = NORMAL");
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
    // documents.create and documents.remove of the daemon (daemon.md 7.1):
    // createDocument and removeDocument, the functions the server's routers call.
    create: {
      shape: "call",
      effect: "write",
      input: passthrough,
      output: { trusted: true },
      async run(input, ctx, env) {
        openDatabase();
        // checkAttach is a service option that skips the attach check, never a caller field.
        const { kind, editingInstance: _editingInstance, scope, projectId, checkAttach: _skip, ...body } = input ?? {};
        if (kind === "workflow") {
          if (typeof body.name !== "string" || !body.name) throw invalid("name is required");
          if (!body.graph || typeof body.graph !== "object") throw invalid("graph is required");
        }
        if (body.project_id === undefined && typeof projectId === "string" && projectId) body.project_id = projectId;
        const get = DOCUMENT_READS[kind === "sketch" ? "image_document" : kind];
        if (!get) throw invalid(`unknown document kind ${kind}`);
        // The project of the new document, and of a stored one with its id, is inside the scope of the session (daemon.md 5.4).
        const row = await createDocumentInScope({ kind, userId: ctx.caller.userId, body, host: env }, scope);
        // The answer is the document as documents.load returns it. A workflow read answers the row with the caller's role.
        const loaded = await get(ctx.caller.userId, row.id);
        return JSON.parse(JSON.stringify(kind === "workflow" ? loaded?.workflow ?? null : loaded));
      }
    },
    remove: {
      shape: "call",
      effect: "write",
      input: passthrough,
      output: { trusted: true },
      async run(input, ctx, env) {
        openDatabase();
        if (!DOCUMENT_READS[input?.kind === "sketch" ? "image_document" : input?.kind]) throw invalid(`unknown document kind ${input?.kind}`);
        if (typeof input.id !== "string" || !input.id) throw invalid("id is required");
        // The stored document is inside the scope of the session (daemon.md 5.4).
        await removeDocumentInScope({ kind: input.kind, id: input.id, userId: ctx.caller.userId, host: env }, input.scope);
        return { ok: true, id: input.id };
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
    ...versionProcedures,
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
    ),
    // The chat module on the same writable connection: threads.* and
    // messages.create, under the names the server's routers use.
    ...Object.fromEntries(
      Object.entries(chat.procedures).map(([name, procedure]) => [
        name,
        {
          ...procedure,
          run(input, ctx, env) {
            openDatabase();
            return procedure.run(input, ctx, env);
          }
        }
      ])
    ),
    // The rows write module on the same writable connection: the workflow and
    // entity writes of the daemon's rows.write.v1 (daemon.md 7.6).
    ...Object.fromEntries(
      Object.entries(rowsWrite.procedures).map(([name, procedure]) => [
        name,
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
    chat.errorOf?.(error) ??
    rowsWrite.errorOf?.(error) ??
    (documents.errorOf?.(error) && { ...documents.errorOf(error), apiCode: error.code }) ??
    (typeof error?.status === "number"
      ? { code: error.status === 404 ? "NotFound" : error.status === 400 ? "Invalid" : error.status === 409 ? "Conflict" : "Internal", message: error.message }
      : undefined)
});

// The Host reads only the revision of a save, so a save answers at its
// commit and runs phase 3 before the next call (H:7.4).
const host = {
  answerAtCommit: true,
  // The Host validated the document before the save (game-editor-migration.md D4).
  nativeGameWorkspace,
  folderLockOps: createQuickJsFolderLockOps(),
  // The settings module: no cloud profile, no env fallback, no DB secrets or secret cache in the guest.
  cloud: false,
  env: () => undefined,
  secretKeys: async () => [],
  clearSecretCache: () => {},
  // The Host gets each failure with the settled result of the save (D12).
  afterCommitFailed(step, documentId, error) {
    const message = String(error?.message ?? error);
    globalThis.__host.log("warn", `documents.save ${documentId}: ${step} failed after the commit: ${message}`);
    globalThis.__host.report?.("", String(step), String(documentId ?? ""), message);
  }
};

// The log line is what an in-process observer sees, for the save contract suite.
ModelObserver.subscribe((instance, event) => {
  globalThis.__host.log("debug", `model ${event} ${instance.partitionValue()}`);
});

serveModule(writeInstance, host);
