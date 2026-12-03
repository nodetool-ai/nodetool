/**
 * Application service — the business logic behind both transports.
 *
 * The tRPC `applications` router and the `/api/applications` REST routes are
 * two doors onto these functions, so an app looks the same whichever one a
 * client comes through. Errors are raised with `throwApiError`, which the REST
 * layer maps back to a status code.
 */

import { exposeComfyInterface } from "@nodetool-ai/protocol";
import { z } from "zod";
import {
  applyBundle,
  bundleFromApplication,
  createEmptyDocument,
  operationTarget,
  parseApplicationBundle,
  parseApplicationDocument,
  pinScriptVersions,
  type ApplicationDocument,
  type BundleJsScriptSource,
  type BundleWorkflowSource
} from "@nodetool-ai/app-runtime";
import {
  Application,
  JsScript,
  JsScriptVersion,
  Workflow,
  createJsScriptResolver,
  createStableUuid,
  createTimeOrderedUuid,
  releasedApplicationRelease
} from "@nodetool-ai/models";
import {
  applicationBundle,
  applicationReleaseResponse,
  applicationResponse,
  patchApplicationInput,
  type ApplicationBundleSchema,
  type ApplicationListItem,
  type ApplicationReleaseResponse,
  type ApplicationResponse,
  type CreateApplicationInput,
  type ImportApplicationBundleInput
} from "@nodetool-ai/protocol/api-schemas/applications.js";
import * as sync from "@nodetool-ai/protocol/api-schemas/sync.js";
import {
  createDocument,
  insertApplication,
  removeDocument
} from "@nodetool-ai/document-services/lifecycle";
import { saveDocument } from "@nodetool-ai/document-services/save";
import { documentSaveHost } from "./document-save-host.js";
import { ApiErrorCode } from "../error-codes.js";
import { throwApiError, withDocumentRefusal } from "../trpc/error-formatter.js";
import { isRecord, isString } from "./wire-values.js";
import { hasDocumentRole, type DocumentRole } from "./document-access.js";

export const listApplicationsInput = z.object({
  projectId: z.string().optional(),
  /** Only apps with an operation that runs this workflow. */
  workflowId: z.string().optional()
});

export const applicationIdInput = z.object({ id: z.string() });

// An intersection would hide the unknown keys of the strict document.
export const updateApplicationInput = z
  .object({
    ...patchApplicationInput.shape,
    id: z.string(),
    baseUpdatedAt: z.string().optional(),
    /** See `editingInstanceId` in the protocol's sync.ts. */
    editingInstance: sync.editingInstanceId.optional(),
    /** See `documentMutationId` in the protocol's sync.ts. */
    mutationId: sync.documentMutationId.optional()
  })
  .refine(
    (value) => value.name !== undefined || value.description !== undefined || value.document !== undefined,
    { message: "At least one field must be provided" }
  );

/** The stored row, and whether the save was committed before. */
export const updateApplicationOutput = applicationResponse.extend({
  replayed: z.literal(true).optional()
});
export type UpdateApplicationOutput = z.infer<typeof updateApplicationOutput>;

export type UpdateApplicationInput = z.infer<typeof updateApplicationInput>;

export function toListItem(app: Application): ApplicationListItem {
  const document = app.toDocument();
  return {
    id: app.id,
    projectId: app.project_id,
    name: app.name,
    description: app.description,
    operationCount: document.operations.length,
    isRecipe: document.recipe !== undefined,
    recipeSlug: document.recipe?.slug ?? null,
    recipeCategory: document.recipe?.category ?? null,
    updatedAt: app.updated_at
  };
}

/** The `app_doc` JSON column, which the `Workflow` model does not declare. */
interface AppDocColumn {
  app_doc?: unknown;
}

export async function loadOwnedApplication(
  userId: string | null,
  id: string,
  minimum: DocumentRole = "owner"
): Promise<Application> {
  if (!userId) throwApiError(ApiErrorCode.UNAUTHORIZED, "Unauthorized");
  const app = await Application.findById(id);
  if (
    !app ||
    !(await hasDocumentRole("application", app, userId, minimum))
  ) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Application not found");
  }
  return app;
}

/**
 * Import a legacy `workflow.app_doc` as an application document. The parser
 * lifts a `{ version, data }` payload into one operation bound to the host
 * workflow; widget bindings inside the UI keep their stored form and resolve
 * against the live graph at runtime.
 */
async function documentFromWorkflow(
  workflowId: string,
  userId: string
): Promise<ApplicationDocument> {
  const workflow = await Workflow.find(userId, workflowId);
  if (!workflow) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Workflow not found");
  }
  // SAFETY: `app_doc` is a JSON column the `Workflow` model does not declare.
  const raw: unknown = (workflow as AppDocColumn).app_doc;
  const parsed = raw
    ? parseApplicationDocument(
        isString(raw) ? JSON.parse(raw) : raw,
        { hostWorkflowId: workflowId }
      )
    : null;
  if (parsed) return parsed;
  if (raw) throwApiError(ApiErrorCode.INVALID_INPUT, "Workflow Application document is invalid or unsupported. Protection metadata cannot be discarded.");
  return scaffoldDocumentFromWorkflow(workflowId, workflow);
}

interface WorkflowNodeLike {
  id: string;
  type: string;
  data?: Record<string, unknown>;
}

const workflowNodes = (workflow: Workflow): WorkflowNodeLike[] =>
  exposeComfyInterface(workflow.graph).nodes.flatMap((raw) => {
    if (!isRecord(raw) || !isString(raw.id) || !isString(raw.type)) {
      return [];
    }
    return [
      {
        id: raw.id,
        type: raw.type,
        data: isRecord(raw.data) ? raw.data : undefined
      }
    ];
  });

const nodeLabel = (node: WorkflowNodeLike): string =>
  isString(node.data?.name) && node.data.name.length > 0
    ? node.data.name
    : node.id;

const isWorkflowInput = (node: WorkflowNodeLike): boolean =>
  node.type.startsWith("nodetool.input.");

const isWorkflowOutput = (node: WorkflowNodeLike): boolean =>
  node.type.startsWith("nodetool.output.") ||
  node.type === "nodetool.workflows.base_node.Preview";

/**
 * Build a small, deterministic first screen for workflows that predate the
 * standalone application document. The widgets intentionally bind by node ID
 * and let the shared runtime derive their type and defaults from the graph.
 * That keeps this service independent of the web editor's input-kind catalog
 * while making the result runnable as soon as it is opened.
 */
export function scaffoldDocumentFromWorkflow(
  workflowId: string,
  workflow: Workflow
): ApplicationDocument {
  const document = createEmptyDocument(workflow.name);
  const operationId = "main";
  const nodes = workflowNodes(workflow);
  const inputs = nodes.filter(isWorkflowInput);
  const outputs = nodes.filter(isWorkflowOutput);
  const binding = (kind: "input" | "output" | "execution", nodeId?: string) => {
    if (kind === "execution") {
      return `op:${operationId}/exec#${nodeId}`;
    }
    return `op:${operationId}/${kind === "input" ? "in" : "out"}:${nodeId}`;
  };

  const content: unknown[] = [
    {
      type: "Heading",
      props: { id: "workflow-title", text: workflow.name || "Workflow app", level: "1" }
    },
    {
      type: "Text",
      props: {
        id: "workflow-description",
        text: "This app was created from your workflow. Review the inputs, then run it."
      }
    },
    {
      type: "Container",
      props: {
        id: "workflow-inputs",
        title: "Inputs",
        content:
          inputs.length > 0
            ? inputs.map((node) => ({
                type: "WorkflowInput",
                props: {
                  id: `workflow-input-${node.id}`,
                  binding: binding("input", node.id),
                  label: nodeLabel(node),
                  events: []
                }
              }))
            : [
                {
                  type: "Text",
                  props: {
                    id: "workflow-no-inputs",
                    text: "This workflow has no Input nodes."
                  }
                }
              ]
      }
    },
    {
      type: "Button",
      props: {
        id: "workflow-run",
        label: "Run workflow",
        variant: "contained",
        color: "primary",
        events: [
          { trigger: "click", kind: "run", operationId, key: "", value: "" }
        ],
        disabledWhen: {
          binding: binding("execution", "running"),
          op: "notEmpty"
        }
      }
    },
    {
      type: "Button",
      props: {
        id: "workflow-cancel",
        label: "Cancel run",
        variant: "outlined",
        color: "warning",
        events: [
          { trigger: "click", kind: "cancel", operationId, key: "", value: "" }
        ],
        visibleWhen: {
          binding: binding("execution", "running"),
          op: "notEmpty"
        }
      }
    },
    {
      type: "Container",
      props: {
        id: "workflow-results",
        title: "Results",
        content: [
          {
            type: "Progress",
            props: {
              id: "workflow-progress",
              binding: binding("execution", "progress"),
              label: "Running…"
            }
          },
          {
            type: "Alert",
            props: {
              id: "workflow-error",
              binding: binding("execution", "error"),
              title: "The workflow failed",
              text: "",
              severity: "error",
              visibleWhen: {
                binding: binding("execution", "error"),
                op: "notEmpty"
              }
            }
          },
          ...(outputs.length > 0
            ? outputs.map((node) => ({
                type: "Output",
                props: {
                  id: `workflow-output-${node.id}`,
                  binding: binding("output", node.id),
                  placeholder: `${nodeLabel(node)} will appear here`,
                  download: true,
                  filename: ""
                }
              }))
            : [
                {
                  type: "Text",
                  props: {
                    id: "workflow-no-outputs",
                    text: "This workflow has no Output nodes. Add one to display a result."
                  }
                }
              ])
        ]
      }
    }
  ];

  document.ui = { root: { props: {} }, content, zones: {} };
  document.operations = [
    {
      id: operationId,
      name: "Run",
      workflowId,
      inputs: {},
      outputs: {},
      policy: "replace"
    }
  ];
  return document;
}

const ALL_APPS_LIMIT = 10_000;

export async function listApplications(
  userId: string,
  projectId?: string,
  workflowId?: string
): Promise<ApplicationListItem[]> {
  // The workflow filter runs in memory, so it must see every app, not only
  // the 50 most recently updated; otherwise "Make app" misses an older app
  // and creates a second one.
  const limit = workflowId ? ALL_APPS_LIMIT : undefined;
  const apps = projectId
    ? await Application.listByProject(projectId, userId, limit)
    : await Application.listByUser(userId, limit);
  const matching = workflowId
    ? apps.filter((app) =>
        app
          .toDocument()
          .operations.some((operation) => operation.workflowId === workflowId)
      )
    : apps;
  return matching.map(toListItem);
}

export async function getApplication(
  userId: string,
  id: string
): Promise<ApplicationResponse> {
  const app = await loadOwnedApplication(userId, id, "viewer");
  return applicationResponse.parse(app.toResponse());
}

export async function createApplication(
  userId: string,
  input: CreateApplicationInput
): Promise<ApplicationResponse> {
  const app = await withDocumentRefusal(() =>
    createDocument({
      kind: "application",
      userId,
      body: {
        ...input,
        document: async () => {
          if (input.document) return input.document;
          return input.fromWorkflowId
            ? documentFromWorkflow(input.fromWorkflowId, userId)
            : createEmptyDocument();
        }
      }
    })
  );
  return applicationResponse.parse(app.toResponse());
}

export async function updateApplication(
  userId: string,
  input: UpdateApplicationInput
): Promise<UpdateApplicationOutput> {
  const saved = await withDocumentRefusal(() =>
    saveDocument({
      kind: "application",
      id: input.id,
      userId,
      body: input,
      baseUpdatedAt: input.baseUpdatedAt,
      mutationId: input.mutationId,
      editingInstance: input.editingInstance,
      host: documentSaveHost
    })
  );
  return {
    ...applicationResponse.parse(saved.row.toResponse()),
    ...(saved.replayed && {
      updatedAt: saved.revision.updatedAt,
      replayed: true as const
    })
  };
}

/** Delete the app together with its versions, ledger and budget. */
export async function deleteApplication(
  userId: string,
  id: string
): Promise<{ ok: true }> {
  await withDocumentRefusal(() =>
    removeDocument({ kind: "application", id, userId })
  );
  return { ok: true as const };
}

/**
 * Export an app as an {@link ApplicationBundle}: the document plus the full
 * graph of every workflow its operations bind, with the operations rewritten
 * to bundle-local keys.
 *
 * With `released`, the bundle carries the released snapshot and the graphs the
 * release pinned, so a published app exports reproducibly; otherwise it carries
 * the draft and the workflows' live graphs. A workflow an operation binds but
 * that no longer exists is left out — the operation keeps its raw id, so the
 * broken link stays visible instead of silently disappearing.
 */
export async function exportApplicationBundle(
  userId: string,
  id: string,
  options: { released?: boolean } = {}
): Promise<ApplicationBundleSchema> {
  const app = await loadOwnedApplication(userId, id);
  const release = options.released
    ? await releasedApplicationRelease(id, userId)
    : null;
  if (options.released && !release) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Application has no released version");
  }
  const document = release ? release.document : app.toDocument();
  const pinned = new Map(
    (release?.workflows ?? []).map((entry) => [entry.workflowId, entry])
  );

  const sources: BundleWorkflowSource[] = [];
  const scriptSources: BundleJsScriptSource[] = [];
  const seen = new Set<string>();
  const seenScripts = new Set<string>();
  for (const operation of document.operations) {
    const target = operationTarget(operation);
    if (target.kind === "script") {
      if (seenScripts.has(target.scriptId)) continue;
      seenScripts.add(target.scriptId);
      // The pinned version is what the app runs, so that is what ships — not
      // whatever the script has drifted to since.
      const resolved = await createJsScriptResolver().resolve(
        { id: target.scriptId, version: target.scriptVersion },
        userId
      );
      // A script the operation pins but the install no longer has is left out,
      // the way a missing workflow is: the broken link stays visible.
      if (!resolved) continue;
      scriptSources.push({
        scriptId: target.scriptId,
        name: resolved.name,
        document: resolved.document,
        sourceId: target.scriptId,
        version: target.scriptVersion
      });
      continue;
    }
    if (seen.has(operation.workflowId)) continue;
    seen.add(operation.workflowId);
    const pin = pinned.get(operation.workflowId);
    const workflow = await Workflow.find(userId, operation.workflowId);
    const graph = pin?.graph ?? workflow?.getGraph();
    if (!graph) continue;
    sources.push({
      workflowId: operation.workflowId,
      name: workflow?.name ?? operation.name,
      description: workflow?.description ?? "",
      graph,
      version: pin?.version ?? null,
      graphHash: pin?.graphHash ?? null
    });
  }

  return applicationBundle.parse(
    bundleFromApplication(
      { name: app.name, description: app.description, document },
      sources,
      scriptSources
    )
  );
}

const unpinWorkflowVersions = (
  document: ApplicationDocument
): ApplicationDocument => ({
  ...document,
  operations: document.operations.map((operation) => {
    const { workflowVersion: _workflowVersion, ...unpinned } = operation;
    if (unpinned.target?.kind !== "workflow") {
      return unpinned;
    }
    const { workflowVersion: _targetVersion, ...target } = unpinned.target;
    return { ...unpinned, target };
  })
});

/**
 * Import an {@link ApplicationBundle}: create a workflow row per carried
 * workflow, then the application with its operations pointing at the new ids.
 *
 * Workflows are written first so the app never references a row that does not
 * exist yet.
 *
 * **Dedupe rule.** A carried workflow that declares a `sourceId` gets a row id
 * derived from that source and the importing user, so importing the same
 * source twice lands on the same row: the second import reuses what the first
 * created rather than duplicating it. That is what keeps two example apps
 * binding the same template — Photo Studio and Concept Studio both bind Image
 * Enhance — down to one workflow. A workflow with no `sourceId` (a
 * hand-exported bundle) always gets a fresh id, so importing a colleague's app
 * never silently attaches to a workflow you already have.
 */
export async function importApplicationBundle(
  userId: string,
  input: ImportApplicationBundleInput
): Promise<ApplicationResponse> {
  const bundle = parseApplicationBundle(input.bundle);
  if (!bundle) {
    throwApiError(ApiErrorCode.INVALID_INPUT, "Invalid application bundle");
  }
  const result = applyBundle(bundle, {
    newWorkflowId: (workflow) =>
      workflow.sourceId
        ? createStableUuid(userId, workflow.sourceId)
        : createTimeOrderedUuid(),
    newScriptId: (script) =>
      script.sourceId
        ? createStableUuid(userId, script.sourceId)
        : createTimeOrderedUuid()
  });

  for (const workflow of result.workflows) {
    if (workflow.sourceId && (await Workflow.find(userId, workflow.id))) {
      continue;
    }
    await Workflow.create<Workflow>({
      id: workflow.id,
      user_id: userId,
      name: workflow.name,
      description: workflow.description ?? "",
      access: "private",
      graph: workflow.graph
    });
  }

  // A script row has its own version numbering, so the number the export
  // pinned means nothing here: every carried script is snapshotted and the
  // operations are re-pinned to the version this install created.
  const scriptVersions = new Map<string, number>();
  for (const script of result.scripts) {
    const existing = await JsScript.findById(script.id);
    const row =
      existing && existing.user_id === userId
        ? existing
        : new JsScript({
            id: script.id,
            user_id: userId,
            project_id: input.projectId,
            name: script.name,
            document: JSON.stringify(script.document)
          });
    if (row !== existing) await row.save();
    const version = await JsScriptVersion.snapshot(row, {
      saveType: "manual",
      name: `Imported with ${result.app.name}`
    });
    scriptVersions.set(script.id, version.version);
  }

  // An import writes no workflow version rows, so a pin from the export names
  // nothing here. The operations run the imported workflow's current graph.
  const importedDocument = unpinWorkflowVersions(result.app.document);
  const document =
    scriptVersions.size > 0
      ? pinScriptVersions(importedDocument, scriptVersions)
      : importedDocument;

  const app = await withDocumentRefusal(() => insertApplication(userId, {
    user_id: userId,
    project_id: input.projectId,
    name: result.app.name,
    description: result.app.description,
    document: JSON.stringify(document)
  }));
  return applicationResponse.parse(app.toResponse());
}

/**
 * What a published app should run: the released snapshot's document, its
 * version number and capabilities, plus the graph each operation is pinned to.
 */
export async function releasedApplicationDocument(
  userId: string,
  id: string
): Promise<ApplicationReleaseResponse | null> {
  // Release rows are keyed by the owner, who may not be the caller.
  const app = await loadOwnedApplication(userId, id, "viewer");
  const release = await releasedApplicationRelease(id, app.user_id);
  return release ? applicationReleaseResponse.parse(release) : null;
}
