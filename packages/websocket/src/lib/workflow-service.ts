/**
 * The one implementation of workflow create/update/delete.
 *
 * REST (`routes/workflows.ts` -> `http-api.ts`) and tRPC (`trpc/routers/
 * workflows.ts`) both call these; each maps `WorkflowServiceError` onto its own
 * wire shape. The three copies that preceded this had already drifted — REST
 * deleted the row without the collaborator/share cascade, seeded an example's
 * graph but not its `app_doc`, and re-implemented the collaborator role check.
 *
 * Authoring-quality validation (`normalizeWorkflowGraph`, model-selection and
 * leftover-handle checks) deliberately stays in the agent capability: the
 * editor saves in-progress graphs with unset models, so gating persistence on
 * it would reject saves the UI makes today.
 */

import {
  createDocument,
  removeDocument
} from "@nodetool-ai/document-services/lifecycle";
import {
  type SaveHost,
  type WorkflowSaveBody
} from "@nodetool-ai/document-services/save";
import { DocumentMutations, Workflow } from "@nodetool-ai/models";
import type { Workflow as WorkflowModel } from "@nodetool-ai/models";
import { createLogger } from "@nodetool-ai/config";
import { loadConfiguredProviders } from "../configured-providers.js";
import { ApiErrorCode } from "../error-codes.js";
import { localizeLanguageModels } from "./example-apps.js";
import { syncRegistrations } from "../triggers/registration-sync.js";
import {
  loadExampleGraph,
  defaultExamplePackageName
} from "@nodetool-ai/project-services/example-workflows";

type ExampleLoadOptions = NonNullable<Parameters<typeof loadExampleGraph>[2]>;

import { permissionRefusal, permissionsFor } from "./permissions.js";
import { DocumentSaveRefusal } from "./document-save-rules.js";
import { documentSaver, documentSaveHost } from "./document-save-host.js";

const log = createLogger("nodetool.websocket.workflow-service");

export const WORKFLOW_CONFLICT_MESSAGE =
  "Workflow was modified since last read (optimistic concurrency conflict)";

/** A failure both wire formats can map: tRPC reads `code`, REST reads `status`. */
export class WorkflowServiceError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly status: number,
    /** On a conflict, the revision stored now. */
    readonly currentUpdatedAt?: string
  ) {
    super(message);
    this.name = "WorkflowServiceError";
  }
}

/** Making a workflow public needs the `share_public` permission. */
async function requirePublicSharing(userId: string): Promise<void> {
  if (!(await permissionsFor(userId)).share_public) {
    throw new WorkflowServiceError(
      ApiErrorCode.FORBIDDEN,
      permissionRefusal("share_public"),
      403
    );
  }
}

function notFound(): never {
  throw new WorkflowServiceError(
    ApiErrorCode.WORKFLOW_NOT_FOUND,
    "Workflow not found",
    404
  );
}

export interface WorkflowGraphInput {
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
}

/** The fields both writers accept. Absent means "leave alone" on update. */
export interface WorkflowWriteInput {
  name?: string;
  tool_name?: string | null;
  package_name?: string | null;
  path?: string | null;
  tags?: string[] | null;
  description?: string | null;
  thumbnail?: string | null;
  thumbnail_url?: string | null;
  access?: string | null;
  graph?: WorkflowGraphInput | null;
  settings?: Record<string, unknown> | null;
  run_mode?: string | null;
  workspace_id?: string | null;
  project_id?: string;
  html_app?: string | null;
  app_doc?: Record<string, unknown> | null;
  expected_updated_at?: string;
  /** The editing instance of the save, see document-save-rules.ts. */
  editing_instance?: string;
  /** The document schema version of `graph`, see document-save-rules.ts. */
  schema_version?: number;
  /** See `documentMutationId` in the protocol's sync.ts. */
  mutation_id?: string;
  /** True when the request carried no protocol header, see sync.ts. */
  legacy_client?: boolean;
}

/** Seed a new workflow from a shipped example when the caller sent no graph. */
export interface ExampleSeed {
  packageName?: string;
  exampleName: string;
  apiOptions: ExampleLoadOptions;
}

/**
 * Reconcile `trigger_registrations` against the workflow's current graph.
 * Non-fatal by design — a broken trigger sync must not stop a graph from
 * saving, so failures are logged and swallowed.
 */
export async function syncTriggerRegistrations(
  workflow: WorkflowModel
): Promise<void> {
  try {
    await syncRegistrations(workflow, {});
  } catch (error) {
    log.error("Trigger registration sync failed", {
      workflowId: workflow.id,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

function requireGraph(input: WorkflowWriteInput): WorkflowGraphInput {
  if (input.name === undefined) {
    throw new WorkflowServiceError(
      ApiErrorCode.INVALID_INPUT,
      "Invalid workflow",
      400
    );
  }
  const graph = input.graph;
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new WorkflowServiceError(
      ApiErrorCode.INVALID_INPUT,
      "graph is required and must have nodes and edges arrays",
      400
    );
  }
  return graph;
}

/** Run a document service call, and answer its refusal as this service's error. */
async function withServiceError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DocumentSaveRefusal) {
      throw new WorkflowServiceError(
        error.code,
        error.message,
        error.status,
        error.currentUpdatedAt
      );
    }
    throw error;
  }
}

const workflowSaveHost: SaveHost = {
  ...documentSaveHost,
  allowPublic: requirePublicSharing,
  workflowSaved: syncTriggerRegistrations
};

const saveWorkflowDocument = documentSaver(workflowSaveHost);

async function createRow(
  userId: string,
  input: WorkflowWriteInput,
  graph: WorkflowGraphInput,
  options: CreateWorkflowOptions & { id?: string } = {}
): Promise<WorkflowModel> {
  return withServiceError(() =>
    createDocument({
      kind: "workflow",
      userId,
      body: {
        id: options.id,
        checkAttach: options.checkAttach,
        name: input.name,
        tool_name: input.tool_name,
        package_name: input.package_name,
        path: input.path,
        tags: input.tags ?? undefined,
        description: input.description ?? undefined,
        thumbnail: input.thumbnail,
        thumbnail_url: input.thumbnail_url,
        access: input.access === "public" ? "public" : "private",
        graph,
        settings: input.settings,
        run_mode: input.run_mode,
        workspace_id: input.workspace_id,
        project_id: input.project_id,
        html_app: input.html_app,
        app_doc: input.app_doc
      },
      host: workflowSaveHost
    })
  );
}

/**
 * Create a workflow, optionally seeding graph and app UI from a shipped
 * example. Both the graph and the example's `app_doc` are carried over; only
 * one of the two former copies did the latter.
 */
export async function createWorkflow(
  userId: string,
  input: WorkflowWriteInput,
  seed?: ExampleSeed,
  options: CreateWorkflowOptions = {}
): Promise<WorkflowModel> {
  let graph = input.graph ?? null;
  let appDoc = input.app_doc ?? null;
  let runMode = input.run_mode;

  if (seed && (!graph || graph.nodes?.length === 0)) {
    const packageName =
      seed.packageName ?? defaultExamplePackageName(seed.apiOptions) ?? "nodetool-base";
    const example = loadExampleGraph(packageName, seed.exampleName, seed.apiOptions);
    if (example?.graph) {
      if (runMode == null && typeof example.run_mode === "string") {
        runMode = example.run_mode;
      }
      const configured = new Set(
        Object.keys(await loadConfiguredProviders(userId))
      );
      graph = localizeLanguageModels(
        example.graph as WorkflowGraphInput,
        configured
      );
    }
    if (appDoc == null && example?.app_doc) {
      appDoc = example.app_doc as Record<string, unknown>;
    }
  }

  const resolved = requireGraph({ ...input, graph });
  return createRow(
    userId,
    { ...input, run_mode: runMode, app_doc: appDoc },
    resolved,
    options
  );
}

export interface CreateWorkflowOptions {
  /**
   * False skips the attach rule, for a copy of a public link: the copy may
   * name the source owner's files, and with nothing admitted its reference
   * set holds none of them, so they stay unreadable to the copier.
   */
  checkAttach?: boolean;
}

export interface SavedWorkflow {
  workflow: WorkflowModel;
  /** The revision the save wrote. */
  updatedAt: string;
  schemaVersion: number;
  /** The save was committed before, and this call wrote nothing. */
  replayed: boolean;
}

/**
 * Update a workflow, or create it under `id` when it does not exist (the
 * upsert-on-PUT both wire formats rely on). Optional columns are written only
 * when the caller sent them, so a partial save does not wipe stored values.
 */
export async function saveWorkflow(
  userId: string,
  id: string,
  input: WorkflowWriteInput
): Promise<SavedWorkflow> {
  const graph = requireGraph(input);
  if (await Workflow.get(id)) {
    const body: WorkflowSaveBody = {
      name: input.name,
      graph
    };
    if (input.tool_name !== undefined) body.tool_name = input.tool_name ?? null;
    if (input.description !== undefined) body.description = input.description ?? "";
    if (input.tags !== undefined) body.tags = input.tags ?? [];
    if (input.package_name !== undefined) body.package_name = input.package_name ?? null;
    if (input.access !== undefined && input.access !== null) {
      body.access = input.access === "public" ? "public" : "private";
    }
    if (input.thumbnail !== undefined) body.thumbnail = input.thumbnail;
    if (input.settings !== undefined) body.settings = input.settings ?? null;
    if (input.run_mode !== undefined && input.run_mode !== null) {
      body.run_mode = input.run_mode;
    }
    if (input.workspace_id !== undefined) {
      body.workspace_id = input.workspace_id ?? null;
    }
    if (input.project_id !== undefined) body.project_id = input.project_id;
    if (input.html_app !== undefined) body.html_app = input.html_app ?? null;
    if (input.app_doc !== undefined) body.app_doc = input.app_doc;
    const saved = await withServiceError(() =>
      saveWorkflowDocument({
        kind: "workflow",
        id,
        body,
        baseUpdatedAt: input.expected_updated_at,
        mutationId: input.mutation_id,
        editingInstance: input.editing_instance,
        schemaVersion: input.schema_version,
        legacyClient: input.legacy_client === true
      }, { userId })
    );
    return {
      workflow: new Workflow(saved.row),
      updatedAt: saved.updatedAt,
      schemaVersion: saved.schemaVersion,
      replayed: saved.replayed
    };
  }

  // An `expected_updated_at` names a row the caller believes it read, so a
  // missing row is a conflict, not an upsert. The same goes for a save that
  // was committed before.
  if (
    input.expected_updated_at ||
    (input.mutation_id !== undefined &&
      (await DocumentMutations.find("workflow", id, input.mutation_id)))
  ) {
    notFound();
  }
  const workflow = await createRow(userId, input, graph, { id });
  // A retry of this create then replays instead of saving again.
  if (input.mutation_id !== undefined) {
    await DocumentMutations.record("workflow", workflow.id, input.mutation_id, {
      updatedAt: workflow.updated_at,
      schemaVersion: workflow.schema_version
    });
  }
  return {
    workflow,
    updatedAt: workflow.updated_at,
    schemaVersion: workflow.schema_version,
    replayed: false
  };
}

/** {@link saveWorkflow} for a caller that names no mutation. */
export async function updateWorkflow(
  userId: string,
  id: string,
  input: WorkflowWriteInput
): Promise<WorkflowModel> {
  return (await saveWorkflow(userId, id, input)).workflow;
}

/**
 * Delete a workflow the caller owns. `deleteOwned` carries the collaborator
 * and share rows with it: a workflow row can be recreated under the same id,
 * and a grant left behind would then apply to a workflow its holder was never
 * given.
 */
export async function deleteWorkflow(
  userId: string,
  id: string
): Promise<void> {
  await withServiceError(() =>
    removeDocument({ kind: "workflow", id, userId })
  );
}
