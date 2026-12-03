/**
 * Workflows router — migrated from REST `/api/workflows*`.
 *
 * Retained on REST (file downloads):
 *   - GET  /api/workflows/:id/dsl-export   (text/plain file download)
 *
 * Everything else is served via tRPC:
 *   - list, get, create, update, delete
 *   - autosave
 *   - examples (list + search)
 *   - recipes (shipped chains of examples)
 *   - public (list + get) — publicProcedure (no auth required)
 *   - versions (list, create, restore, delete)
 *   - exportScript (workflow → sandbox or Node.js script)
 *
 * Auth note:
 *   - `public.*` endpoints use publicProcedure — no auth required, matches
 *     the legacy behaviour (public workflows are browsable without login).
 *   - All other endpoints use protectedProcedure.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import nodePath from "node:path";
import { z } from "zod";
import { withCacheBuster } from "@nodetool-ai/project-services/example-thumbnail";
import {
  Workflow,
  WorkflowVersion,
  WorkflowCollaborator,
  WorkflowShare
} from "@nodetool-ai/models";
import type {
  Workflow as WorkflowModel,
  WorkflowVersion as WorkflowVersionModel
} from "@nodetool-ai/models";
import { loadPythonPackageMetadata, type NodeRegistry } from "@nodetool-ai/node-sdk";
import { isComfyNodeType, scanExampleNeeds } from "@nodetool-ai/protocol";
import { workflowToScript } from "@nodetool-ai/dsl";
import { createLogger } from "@nodetool-ai/config";
import {
  deriveExampleAssetsDir
} from "@nodetool-ai/project-services/example-workflows";
import { exampleRecipeSummary } from "@nodetool-ai/protocol/api-schemas/recipes.js";
import { listExampleRecipes } from "../../lib/example-recipes.js";
import { ApiErrorCode } from "../../error-codes.js";
import { router, publicProcedure } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError, withApiRefusal } from "../error-formatter.js";
import {
  acceptedSchemaVersion,
  isDocumentSaveRefusal,
  keepBeforeRestore,
  revisionToKeep,
  writerOf
} from "../../lib/document-save-rules.js";
import {
  createWorkflow,
  deleteWorkflow,
  syncTriggerRegistrations,
  updateWorkflow,
  WorkflowServiceError
} from "../../lib/workflow-service.js";
import {
  listInput,
  getInput,
  createInput,
  deleteInput,
  deleteOutput,
  examplesInput,
  examplesOutput,
  publicListInput,
  publicListOutput,
  publicGetInput,
  versionsListInput,
  versionsListOutput,
  versionCreateInput,
  versionResponse,
  versionRestoreInput,
  versionDeleteInput,
  versionDeleteOutput,
  terminalOutputsInput,
  terminalOutputsOutput,
  exportScriptInput,
  exportScriptOutput,
  sharingGetInput,
  sharingGetOutput,
  sharingCreateLinkInput,
  sharingRevokeLinkInput,
  sharingSetRoleInput,
  sharingInviteInput,
  sharingRemoveCollaboratorInput,
  sharingOkOutput,
  sharingAcceptInput,
  sharingAcceptOutput,
  sharingPublicTokenInput,
  sharingAccessOutput,
  sharingDismissNoticeInput,
  sharingSetInvitationOptionsInput,
  sharingSetLinkOptionsInput,
  shareItem,
  collaboratorItem,
  sharedWithMeInput,
  sharedWithMeOutput,
  type WorkflowResponse,
  type VersionResponse
} from "@nodetool-ai/protocol/api-schemas/workflows.js";
import {
  listOutput,
  updateInput,
  autosaveInput,
  autosaveOutput,
  workflowResponse,
  graph as graphSchema
} from "@nodetool-ai/protocol/schema-checks/workflows.js";
import { isString } from "../../lib/wire-values.js";
import { getStorageRetentionSettings } from "../../storage-retention.js";
import {
  loadPublicShareWorkflow,
  parseSharedGraph
} from "../../lib/public-workflow-share.js";
import { requirePermission } from "../../lib/permissions.js";
import { requireInvitee, withPersonNames } from "../../lib/people.js";
import {
  effectiveAccess,
  mayReadHistory,
  peopleOn
} from "../../lib/document-access.js";
import { invalidateSharedAssets } from "../../lib/shared-assets.js";
import {
  checkAttach,
  publishSave,
  ensureVersionSets
} from "../../lib/document-refs.js";

const log = createLogger("nodetool.websocket.trpc.workflows");

/** Map a `workflow-service` failure onto this router's tRPC error shape. */
async function runWorkflowService<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof WorkflowServiceError) {
      throwApiError(error.code, error.message);
    }
    throw error;
  }
}

/**
 * The caller's effective role on a workflow:
 *   owner  — workflows.user_id
 *   editor — collaborator grant with role "editor"
 *   viewer — collaborator grant with role "viewer", or public access
 *   null   — no access (surfaced as WORKFLOW_NOT_FOUND, never FORBIDDEN,
 *            so private workflow ids are not probeable)
 */
type WorkflowRole = "owner" | "editor" | "viewer";

async function resolveWorkflowRole(
  workflow: WorkflowModel,
  userId: string
): Promise<WorkflowRole | null> {
  if (workflow.user_id === userId) return "owner";
  const grant = await WorkflowCollaborator.findFor(workflow.id, userId);
  if (grant) return grant.role;
  if (workflow.access === "public") return "viewer";
  return null;
}

/**
 * Require that the caller may read a workflow's versions: an editor, the
 * owner, or a viewer with the history option. Anyone else gets the 404 a
 * missing workflow gets.
 */
async function requireHistory(workflowId: string, userId: string): Promise<void> {
  const { role } = await requireWorkflowRole(workflowId, userId, "viewer");
  if (role !== "viewer") return;
  if (!mayReadHistory(await effectiveAccess(userId, "workflow", workflowId))) {
    throwApiError(ApiErrorCode.WORKFLOW_NOT_FOUND, "Workflow not found");
  }
}

/** Load a workflow and require at least `minimum` access, else 404. */
async function requireWorkflowRole(
  workflowId: string,
  userId: string,
  minimum: "viewer" | "editor" | "owner"
): Promise<{ workflow: WorkflowModel; role: WorkflowRole }> {
  const workflow = (await Workflow.get(workflowId)) as WorkflowModel | null;
  if (!workflow) {
    throwApiError(ApiErrorCode.WORKFLOW_NOT_FOUND, "Workflow not found");
  }
  const role = await resolveWorkflowRole(workflow, userId);
  const rank = { viewer: 1, editor: 2, owner: 3 } satisfies Record<
    WorkflowRole,
    number
  >;
  if (!role || rank[role] < rank[minimum]) {
    throwApiError(ApiErrorCode.WORKFLOW_NOT_FOUND, "Workflow not found");
  }
  return { workflow, role };
}

/**
 * Validate a workflow graph against the wire schema. Returns the graph if it
 * passes, or null if invalid — so list endpoints can still return the rest of
 * the workflow row instead of failing the entire response.
 */
function summarizeGraphIssues(
  issues: ReadonlyArray<{
    readonly code: string;
    readonly path: ReadonlyArray<PropertyKey>;
    readonly message: string;
  }>
): string {
  const [first] = issues;
  if (!first) {
    return "unknown validation error";
  }

  const path =
    first.path.length > 0
      ? first.path.map((segment) => String(segment)).join(".")
      : "<root>";
  const suffix = issues.length > 1 ? ` (+${issues.length - 1} more)` : "";
  return `${path}: ${first.message}${suffix}`;
}

function safeGraph(
  workflowId: string,
  raw: unknown
): WorkflowResponse["graph"] {
  if (raw == null) return null;
  const parsed = graphSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  log.warn(
    `Workflow ${workflowId} has an invalid graph; returning null: ${summarizeGraphIssues(parsed.error.issues)}`
  );
  return null;
}

const OUTPUT_NODE_MEDIA_TYPES: Record<string, "image" | "video" | "audio"> = {
  "nodetool.output.ImageOutput": "image",
  "nodetool.output.VideoOutput": "video",
  "nodetool.output.AudioOutput": "audio"
};

function findTerminalMediaOutputNodes(
  workflow: WorkflowModel
): Array<{ id: string; type: string; data?: Record<string, unknown> }> {
  const graph = safeGraph(workflow.id, workflow.graph);
  const nodes = (graph?.nodes ?? []) as Array<{
    id: string;
    type: string;
    data?: Record<string, unknown>;
  }>;
  const edges = (graph?.edges ?? []) as Array<{ source?: string }>;
  const terminalOutputNodeIds = new Set(
    nodes
      .filter((n) => Object.hasOwn(OUTPUT_NODE_MEDIA_TYPES, n.type))
      .map((n) => n.id)
  );
  for (const edge of edges) {
    const sourceId = edge.source;
    if (sourceId && terminalOutputNodeIds.has(sourceId)) {
      terminalOutputNodeIds.delete(sourceId);
    }
  }
  return nodes.filter((n) => terminalOutputNodeIds.has(n.id));
}

function hasTerminalMediaOutput(workflow: WorkflowModel): boolean {
  return findTerminalMediaOutputNodes(workflow).length > 0;
}

// ── Rate-limit tracking for autosave ───────────────────────────────────────
const lastAutosaveTime = new Map<string, number>();
const AUTOSAVE_RATE_LIMIT_MS = 30_000;

// Entries older than the rate-limit window can never rate-limit again, so drop
// them. Without this the map grows one permanent entry per workflow ever
// autosaved (including deleted ones) for the lifetime of the process.
function recordAutosave(workflowId: string, now: number): void {
  for (const [id, ts] of lastAutosaveTime) {
    if (now - ts >= AUTOSAVE_RATE_LIMIT_MS) {
      lastAutosaveTime.delete(id);
    }
  }
  lastAutosaveTime.set(workflowId, now);
}

// ── toWorkflowResponse ─────────────────────────────────────────────────────

function toWorkflowResponse(workflow: WorkflowModel): WorkflowResponse {
  return {
    id: workflow.id,
    access: workflow.access,
    created_at: (workflow.created_at as string | undefined) ?? null,
    updated_at: (workflow.updated_at as string | undefined) ?? null,
    name: workflow.name,
    tool_name: workflow.tool_name ?? null,
    description: workflow.description ?? null,
    tags: workflow.tags ?? [],
    thumbnail: workflow.thumbnail ?? null,
    thumbnail_url: workflow.thumbnail_url ?? null,
    graph: safeGraph(workflow.id, workflow.graph),
    input_schema: null,
    output_schema: null,
    settings:
      (workflow.settings as WorkflowResponse["settings"] | null) ?? null,
    package_name: workflow.package_name ?? null,
    path: workflow.path ?? null,
    run_mode: workflow.run_mode ?? null,
    workspace_id: workflow.workspace_id ?? null,
    project_id: workflow.project_id,
    required_providers: null,
    required_models: null,
    html_app: workflow.html_app ?? null,
    app_doc: workflow.app_doc ?? null,
    etag: workflow.getEtag() ?? null,
    schema_version: workflow.schema_version
  };
}

// ── toVersionResponse ──────────────────────────────────────────────────────

function toVersionResponse(v: WorkflowVersionModel): VersionResponse {
  return {
    id: v.id,
    workflow_id: v.workflow_id,
    user_id: v.user_id,
    name: (v.name as string | null) ?? null,
    description: (v.description as string | null) ?? null,
    graph: v.graph ?? null,
    version: v.version,
    save_type: (v.save_type as string | null) ?? "manual",
    autosave_metadata: (v.autosave_metadata as unknown) ?? null,
    created_at: (v.created_at as string | undefined) ?? null
  };
}

function toCollaboratorItem(grant: WorkflowCollaborator) {
  return {
    workflow_id: grant.workflow_id,
    user_id: grant.user_id,
    role: grant.role,
    invited_by: grant.invited_by,
    created_at: grant.created_at ?? null,
    share_id: grant.share_id ?? null,
    options: {
      allow_history: grant.allow_history === true,
      allow_download: grant.allow_download === true,
      allow_duplicate: grant.allow_duplicate === true
    }
  };
}

function toShareItem(share: WorkflowShare) {
  return {
    id: share.id,
    workflow_id: share.workflow_id,
    token: share.token,
    role: share.role,
    created_at: share.created_at ?? null,
    revoked_at: share.disabled_at ?? null,
    disabled_at: share.disabled_at ?? null,
    options: {
      allow_history: share.allow_history === true,
      allow_download: share.allow_download === true,
      allow_duplicate: share.allow_duplicate === true
    },
    owner_notice: share.owner_notice ?? null
  };
}

/** A link of the workflow, else NOT_FOUND. */
async function requireShareOf(
  workflowId: string,
  shareId: string
): Promise<WorkflowShare> {
  const share = (await WorkflowShare.get(shareId)) as WorkflowShare | null;
  if (!share || share.workflow_id !== workflowId) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Share not found");
  }
  return share;
}

// ── Example workflow helpers ────────────────────────────────────────────────

const EXAMPLES_THUMBNAILS_PREFIX = "/api/workflows/examples/thumbnails/";

interface ExampleMetadata {
  id?: string;
  name: string;
  description?: string;
  tags?: string[];
  run_mode?: string;
}

function buildExamplesFromDir(
  examplesDir: string,
  examplesAssetsFallbackDir?: string,
  registry?: NodeRegistry
): unknown[] {
  if (!existsSync(examplesDir)) return [];
  const assetsDir = deriveExampleAssetsDir(
    examplesDir,
    examplesAssetsFallbackDir
  );
  const now = new Date().toISOString();
  const workflows: unknown[] = [];
  let files: string[];
  try {
    files = readdirSync(examplesDir)
      .filter((f) => f.toLowerCase().endsWith(".json"))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
  for (const file of files) {
    try {
      const raw = readFileSync(nodePath.join(examplesDir, file), "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const name = isString(parsed.name)
        ? parsed.name
        : file.replace(/\.json$/i, "");
      // Append ?v=<md5-8> via withCacheBuster so the browser invalidates
      // its cached thumbnail whenever the JPG is regenerated on disk.
      const jpgFile = `${name}.jpg`;
      const jpgPath = nodePath.join(assetsDir, jpgFile);
      const thumbnailUrl = existsSync(jpgPath)
        ? withCacheBuster(
            `${EXAMPLES_THUMBNAILS_PREFIX}${encodeURIComponent(jpgFile)}`,
            jpgPath
          )
        : null;
      workflows.push({
        id: file,
        access: "public",
        created_at: now,
        updated_at: now,
        name,
        tool_name: null,
        description: isString(parsed.description) ? parsed.description : "",
        tags: Array.isArray(parsed.tags)
          ? parsed.tags.filter((t: unknown) => isString(t))
          : [],
        thumbnail: thumbnailUrl ? jpgFile : null,
        thumbnail_url: thumbnailUrl,
        graph: { nodes: [], edges: [] },
        input_schema: null,
        output_schema: null,
        settings: null,
        package_name: isString(parsed.package_name)
          ? parsed.package_name
          : null,
        path: null,
        run_mode: isString(parsed.run_mode) ? parsed.run_mode : null,
        workspace_id: null,
        required_providers: null,
        required_models: null,
        needs: scanExampleNeeds(
          parsed.graph,
          (nodeType) => isComfyNodeType(nodeType)
            ? ["COMFY_API_KEY"]
            : registry?.getMetadata(nodeType)?.required_settings
        ),
        html_app: null,
        app_doc: null,
        etag: null
      });
    } catch {
      // skip invalid files
    }
  }
  return workflows;
}

function buildExampleWorkflows(apiOptions: {
  examplesDir?: string;
  examplesAssetsFallbackDir?: string;
  registry?: NodeRegistry;
  metadataRoots?: string[];
  metadataMaxDepth?: number;
}): unknown[] {
  if (apiOptions.examplesDir) {
    return buildExamplesFromDir(
      apiOptions.examplesDir,
      apiOptions.examplesAssetsFallbackDir,
      apiOptions.registry
    );
  }
  const loaded = loadPythonPackageMetadata({
    roots: apiOptions.metadataRoots,
    maxDepth: apiOptions.metadataMaxDepth
  });
  const now = new Date().toISOString();
  const workflows: unknown[] = [];
  for (const pkg of loaded.packages) {
    if (!pkg.examples || pkg.examples.length === 0) continue;
    for (const ex of pkg.examples) {
      const meta = ex as ExampleMetadata;
      workflows.push({
        id: meta.id ?? "",
        access: "public",
        created_at: now,
        updated_at: now,
        name: meta.name,
        tool_name: null,
        description: meta.description ?? "",
        tags: meta.tags ?? [],
        thumbnail: null,
        thumbnail_url: null,
        graph: { nodes: [], edges: [] },
        input_schema: null,
        output_schema: null,
        settings: null,
        package_name: pkg.name,
        path: null,
        run_mode: meta.run_mode ?? null,
        workspace_id: null,
        required_providers: null,
        required_models: null,
        html_app: null,
        app_doc: null,
        etag: null
      });
    }
  }
  return workflows;
}

// ── Router ─────────────────────────────────────────────────────────────────

export const workflowsRouter = router({
  // ── list (GET /api/workflows) ─────────────────────────────────────────────
  list: protectedProcedure
    .input(listInput)
    .output(listOutput)
    .query(async ({ ctx, input }) => {
      const [workflows, cursor] = await Workflow.paginate(ctx.userId, {
        limit: input.limit,
        runMode: input.run_mode,
        tag: input.tag,
        projectId: input.project_id,
        startKey: input.cursor
      });
      let filtered = workflows;
      if (input.mediaOutput) {
        filtered = filtered.filter((w) => hasTerminalMediaOutput(w));
      }
      return {
        workflows: filtered.map((w) => toWorkflowResponse(w)),
        // mediaOutput filtering happens in memory after DB pagination, so cursor
        // pagination is intentionally disabled for this mode.
        next: input.mediaOutput ? null : cursor || null
      };
    }),

  // ── get (GET /api/workflows/:id) ─────────────────────────────────────────
  get: protectedProcedure
    .input(getInput)
    .output(workflowResponse)
    .query(async ({ ctx, input }) => {
      const { workflow } = await requireWorkflowRole(
        input.id,
        ctx.userId,
        "viewer"
      );
      return toWorkflowResponse(workflow);
    }),

  // ── create (POST /api/workflows) ─────────────────────────────────────────
  create: protectedProcedure
    .input(createInput)
    .output(workflowResponse)
    .mutation(async ({ ctx, input }) => {
      const workflow = await runWorkflowService(() =>
        createWorkflow(
          ctx.userId,
          input,
          input.from_example_name
            ? {
                packageName: input.from_example_package ?? undefined,
                exampleName: input.from_example_name,
                apiOptions: ctx.apiOptions
              }
            : undefined
        )
      );
      return toWorkflowResponse(workflow);
    }),

  // ── update (PUT /api/workflows/:id) ──────────────────────────────────────
  update: protectedProcedure
    .input(updateInput)
    .output(workflowResponse)
    .mutation(async ({ ctx, input }) => {
      const workflow = await runWorkflowService(() =>
        updateWorkflow(ctx.userId, input.id, {
          ...input,
          legacy_client: ctx.clientProtocol == null
        })
      );
      return toWorkflowResponse(workflow);
    }),

  // ── delete (DELETE /api/workflows/:id) ───────────────────────────────────
  delete: protectedProcedure
    .input(deleteInput)
    .output(deleteOutput)
    .mutation(async ({ ctx, input }) => {
      await runWorkflowService(() => deleteWorkflow(ctx.userId, input.id));
      lastAutosaveTime.delete(input.id);
      return { ok: true as const };
    }),

  // ── autosave (POST/PUT /api/workflows/:id/autosave) ───────────────────────
  autosave: protectedProcedure
    .input(autosaveInput)
    .output(autosaveOutput)
    .mutation(async ({ ctx, input }) => {
      const { workflow, role } = await requireWorkflowRole(
        input.id,
        ctx.userId,
        "editor"
      );

      const force = input.force === true;
      const { policy: retentionPolicy } = await getStorageRetentionSettings(
        ctx.userId
      );
      const maxVersions = retentionPolicy.maxAutosavesPerWorkflow;

      // Rate-limit
      if (!force) {
        const last = lastAutosaveTime.get(input.id);
        if (last !== undefined && Date.now() - last < AUTOSAVE_RATE_LIMIT_MS) {
          return {
            version: null,
            message: "Autosave skipped (rate limited)",
            skipped: true,
            updated_at: workflow.updated_at ?? null,
            etag: workflow.getEtag()
          };
        }
      }

      const fields: Parameters<typeof Workflow.updateFieldsIfUnchanged>[2] = {
        graph: input.graph,
        schema_version: withApiRefusal(
          () =>
            acceptedSchemaVersion(
              "workflow",
              workflow.schema_version,
              input.schema_version,
              ctx.clientProtocol == null
            ),
          isDocumentSaveRefusal
        ),
        last_writer_instance: writerOf(ctx.userId, input.editing_instance)
      };
      if (input.name !== undefined) fields.name = input.name;
      // `description` and `save_type` describe the version row this autosave
      // creates (e.g. "Before execution" on a checkpoint), never the workflow.
      // Only the owner can change visibility; editors keep it as-is.
      if (
        role === "owner" &&
        (input.access === "public" || input.access === "private")
      ) {
        if (input.access === "public" && workflow.access !== "public") {
          await requirePermission(ctx.userId, "share_public");
        }
        fields.access = input.access;
      }
      const toAdmit = await checkAttach(
        "workflow",
        { id: workflow.id, user_id: workflow.user_id, before: workflow.graph ?? null },
        ctx.userId,
        input.graph
      );
      const savedWorkflow = await Workflow.updateFieldsIfUnchanged(
        input.id,
        input.expected_updated_at ?? workflow.updated_at,
        fields,
        undefined,
        revisionToKeep("workflow", workflow, {
          writer: fields.last_writer_instance ?? null,
          base: input.expected_updated_at
        })
      );
      if (!savedWorkflow) {
        throwApiError(
          ApiErrorCode.ALREADY_EXISTS,
          "Workflow was modified since last read (optimistic concurrency conflict)"
        );
      }
      await publishSave("workflow", savedWorkflow, toAdmit);
      await syncTriggerRegistrations(savedWorkflow);
      recordAutosave(input.id, Date.now());

      const saveType =
        input.save_type === "checkpoint" ? "checkpoint" : "autosave";
      let version: {
        id: string;
        version: number;
        workflow_id: string;
        save_type: string;
        created_at?: string | null;
      } | null = null;

      try {
        const nextVer = await WorkflowVersion.nextVersion(input.id);
        const wv = new WorkflowVersion({
          workflow_id: input.id,
          user_id: ctx.userId,
          graph: input.graph,
          version: nextVer,
          save_type: saveType,
          name: savedWorkflow.name,
          description: input.description ?? savedWorkflow.description
        });
        await wv.save();
        version = {
          id: wv.id,
          version: wv.version,
          workflow_id: wv.workflow_id,
          save_type: wv.save_type ?? saveType,
          created_at: (wv.created_at as string | undefined) ?? null
        };
        await WorkflowVersion.pruneOldAutosaves(input.id, maxVersions);
      } catch {
        // non-fatal — version table may not exist
      }

      return {
        version,
        message: "Autosaved successfully",
        skipped: false,
        updated_at: savedWorkflow.updated_at ?? null,
        etag: savedWorkflow.getEtag()
      };
    }),

  // ── examples (GET /api/workflows/examples) ────────────────────────────────
  examples: protectedProcedure
    .input(examplesInput)
    .output(examplesOutput)
    .query(async ({ ctx, input }) => {
      const workflows = buildExampleWorkflows(ctx.apiOptions);
      const query = (input.query ?? "").toLowerCase().trim();
      const filtered = query
        ? workflows.filter((w) => {
            const wf = w as Record<string, unknown>;
            const name = String(wf.name ?? "").toLowerCase();
            const desc = String(wf.description ?? "").toLowerCase();
            const tags = (wf.tags as string[] | undefined) ?? [];
            return (
              name.includes(query) ||
              desc.includes(query) ||
              tags.some((t) => t.toLowerCase().includes(query))
            );
          })
        : workflows;
      return { workflows: filtered, next: null };
    }),

  // ── recipes (shipped chains of example workflows) ─────────────────────────
  // Manifest files on disk, like the examples they order: no user, no database,
  // and each step resolved against the examples this install actually ships.
  recipes: protectedProcedure
    .output(z.array(exampleRecipeSummary))
    .query(({ ctx }) => listExampleRecipes(ctx.apiOptions)),

  // ── public workflows ──────────────────────────────────────────────────────
  public: router({
    list: publicProcedure
      .input(publicListInput)
      .output(publicListOutput)
      .query(async ({ input }) => {
        const [workflows] = await Workflow.paginatePublic({
          limit: input.limit
        });
        return {
          workflows: workflows.map((w) => toWorkflowResponse(w)),
          next: null
        };
      }),

    get: publicProcedure
      .input(publicGetInput)
      .output(workflowResponse)
      .query(async ({ input }) => {
        const workflow = (await Workflow.get(input.id)) as WorkflowModel | null;
        if (!workflow || workflow.access !== "public") {
          throwApiError(ApiErrorCode.WORKFLOW_NOT_FOUND, "Workflow not found");
        }
        return toWorkflowResponse(workflow);
      })
  }),

  // ── terminalOutputs (GET /api/workflows/:id/terminal-outputs) ─────────────
  // Returns the terminal media-output nodes of a workflow for the multi-output
  // selection prompt in AddClipMenu.
  terminalOutputs: protectedProcedure
    .input(terminalOutputsInput)
    .output(terminalOutputsOutput)
    .query(async ({ ctx, input }) => {
      const workflow = (await Workflow.get(input.id)) as WorkflowModel | null;
      if (!workflow)
        throwApiError(ApiErrorCode.WORKFLOW_NOT_FOUND, "Workflow not found");
      if (workflow.access !== "public" && workflow.user_id !== ctx.userId) {
        throwApiError(ApiErrorCode.WORKFLOW_NOT_FOUND, "Workflow not found");
      }

      const outputs = findTerminalMediaOutputNodes(workflow).map((n) => ({
        id: n.id,
        type: n.type,
        mediaType: OUTPUT_NODE_MEDIA_TYPES[n.type] as
          | "image"
          | "video"
          | "audio",
        name: (n.data?.name as string | undefined) ?? ""
      }));

      return { outputs };
    }),

  // ── exportScript ──────────────────────────────────────────────────────────
  // The editor's graph when sent (unsaved edits included), else the saved one.
  exportScript: protectedProcedure
    .input(exportScriptInput)
    .output(exportScriptOutput)
    .mutation(async ({ ctx, input }) => {
      const { workflow } = await requireWorkflowRole(
        input.id,
        ctx.userId,
        "viewer"
      );
      const graph = input.graph ?? workflow.graph;
      if (!graph) {
        throwApiError(ApiErrorCode.INVALID_INPUT, "Workflow has no graph");
      }
      try {
        const script = workflowToScript(
          graph as Parameters<typeof workflowToScript>[0],
          {
            target: input.target,
            workflowName: workflow.name,
            getMetadata: (nodeType) => ctx.registry.getMetadata(nodeType)
          }
        );
        const base =
          (workflow.name ?? "").replace(/[^A-Za-z0-9._-]+/g, "_") ||
          "workflow";
        return {
          ...script,
          filename: `${base}.${input.target === "node" ? "mjs" : "js"}`
        };
      } catch (error) {
        throwApiError(
          ApiErrorCode.INVALID_INPUT,
          error instanceof Error ? error.message : String(error)
        );
      }
    }),

  // ── versions ──────────────────────────────────────────────────────────────
  versions: router({
    // GET /api/workflows/:id/versions
    list: protectedProcedure
      .input(versionsListInput)
      .output(versionsListOutput)
      .query(async ({ ctx, input }) => {
        // Owners and editors see version history, and viewers with the
        // history option (AC26).
        await requireHistory(input.id, ctx.userId);
        const versions = await WorkflowVersion.listForWorkflow(input.id, {
          limit: input.limit
        });
        return { versions: versions.map(toVersionResponse) };
      }),

    // POST /api/workflows/:id/versions
    create: protectedProcedure
      .input(versionCreateInput)
      .output(versionResponse)
      .mutation(async ({ ctx, input }) => {
        const { workflow } = await requireWorkflowRole(
          input.id,
          ctx.userId,
          "editor"
        );
        const nextVer = await WorkflowVersion.nextVersion(input.id);
        const version = (await WorkflowVersion.create({
          workflow_id: input.id,
          user_id: ctx.userId,
          name: input.name ?? null,
          description: input.description ?? null,
          graph: workflow.graph,
          version: nextVer
        })) as WorkflowVersionModel;
        return toVersionResponse(version);
      }),

    // POST /api/workflows/:id/versions/:version/restore
    restore: protectedProcedure
      .input(versionRestoreInput)
      .output(workflowResponse)
      .mutation(async ({ ctx, input }) => {
        const { workflow } = await requireWorkflowRole(
          input.id,
          ctx.userId,
          "editor"
        );
        const version = await WorkflowVersion.findByVersion(
          input.id,
          input.version
        );
        if (!version)
          throwApiError(ApiErrorCode.NOT_FOUND, "Version not found");
        // Same write path as autosave: a whole-row save would overwrite a
        // concurrent edit, and the restored graph's trigger nodes must be
        // armed or disarmed like any other graph change.
        await ensureVersionSets("workflow", workflow);
        const toAdmit = await checkAttach(
          "workflow",
          { id: workflow.id, user_id: workflow.user_id, before: workflow.graph ?? null },
          ctx.userId,
          version.graph
        );
        const restored = await Workflow.updateFieldsIfUnchanged(
          input.id,
          workflow.updated_at,
          {
            graph: version.graph,
            // The server writes the restored revision, so it is in the
            // schema this server writes, and its writer is the restorer.
            schema_version: withApiRefusal(
              () =>
                acceptedSchemaVersion(
                  "workflow",
                  workflow.schema_version,
                  undefined,
                  false
                ),
              isDocumentSaveRefusal
            ),
            last_writer_instance: writerOf(ctx.userId, input.editing_instance)
          },
          undefined,
          // The current graph becomes a version in the same transaction, so
          // a restore never erases the only copy of it.
          keepBeforeRestore("workflow", input.version)
        );
        if (!restored) {
          throwApiError(
            ApiErrorCode.ALREADY_EXISTS,
            "Workflow was modified since last read (optimistic concurrency conflict)"
          );
        }
        await publishSave("workflow", restored, toAdmit);
        await syncTriggerRegistrations(restored);
        return toWorkflowResponse(restored);
      }),

    // DELETE /api/workflows/:id/versions/:versionId
    delete: protectedProcedure
      .input(versionDeleteInput)
      .output(versionDeleteOutput)
      .mutation(async ({ ctx, input }) => {
        const version = (await WorkflowVersion.get(
          input.version_id
        )) as WorkflowVersionModel | null;
        if (!version)
          throwApiError(ApiErrorCode.NOT_FOUND, "Version not found");
        // The owner may prune any version. A collaborator may delete the
        // versions they saved only while they still hold editor.
        const parent = (await Workflow.get(
          version.workflow_id
        )) as WorkflowModel | null;
        const role = parent ? await resolveWorkflowRole(parent, ctx.userId) : null;
        const allowed =
          role === "owner" ||
          (role === "editor" && version.user_id === ctx.userId);
        if (!allowed) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Version not found");
        }
        await version.delete();
        return { ok: true as const };
      })
  }),

  // ── sharing ────────────────────────────────────────────────────────────────
  // Private sharing via role-scoped links: the owner mints a link, any
  // authenticated user who redeems it becomes a collaborator (viewer/editor).
  sharing: router({
    // Collaborators + share links for the dialog. Owner only.
    get: protectedProcedure
      .input(sharingGetInput)
      .output(sharingGetOutput)
      .query(async ({ ctx, input }) => {
        const { workflow } = await requireWorkflowRole(
          input.id,
          ctx.userId,
          "owner"
        );
        const [collaborators, shares] = await Promise.all([
          WorkflowCollaborator.listForWorkflow(input.id),
          WorkflowShare.listForWorkflow(input.id)
        ]);
        return {
          collaborators: await withPersonNames(
            collaborators.map(toCollaboratorItem)
          ),
          shares: shares.map(toShareItem),
          people: await withPersonNames(
            await peopleOn(
              "workflow",
              workflow,
              collaborators.map((c) => c.user_id)
            )
          )
        };
      }),

    // Mint (or return the existing active) share link for a role.
    createLink: protectedProcedure
      .input(sharingCreateLinkInput)
      .output(shareItem)
      .mutation(async ({ ctx, input }) => {
        await requireWorkflowRole(input.id, ctx.userId, "owner");
        await requirePermission(
          ctx.userId,
          input.role === "public" ? "share_public" : "share_links"
        );
        const share = await WorkflowShare.ensure({
          workflowId: input.id,
          role: input.role,
          createdBy: ctx.userId
        });
        return toShareItem(share);
      }),

    // Disable a link: it admits nobody new. People who joined keep access,
    // and the link's options stay live for them (P3).
    revokeLink: protectedProcedure
      .input(sharingRevokeLinkInput)
      .output(sharingOkOutput)
      .mutation(async ({ ctx, input }) => {
        await requireWorkflowRole(input.id, ctx.userId, "owner");
        const share = await requireShareOf(input.id, input.share_id);
        if (!share.isRevoked) await share.revoke();
        return { ok: true as const };
      }),

    // Options are settings of the link and apply to everyone who joined
    // through it from their next request, also on a disabled link (P3).
    setLinkOptions: protectedProcedure
      .input(sharingSetLinkOptionsInput)
      .output(shareItem)
      .mutation(async ({ ctx, input }) => {
        await requireWorkflowRole(input.id, ctx.userId, "owner");
        const share = await requireShareOf(input.id, input.share_id);
        await share.setOptions(input.options);
        invalidateSharedAssets();
        return toShareItem(share);
      }),

    dismissNotice: protectedProcedure
      .input(sharingDismissNoticeInput)
      .output(sharingOkOutput)
      .mutation(async ({ ctx, input }) => {
        await requireWorkflowRole(input.id, ctx.userId, "owner");
        const share = await requireShareOf(input.id, input.share_id);
        if (share.owner_notice !== null) {
          share.owner_notice = null;
          await share.save();
        }
        return { ok: true as const };
      }),

    // Give a person from the directory access by name. Owner only. Inviting
    // someone who already has access sets their role.
    invite: protectedProcedure
      .input(sharingInviteInput)
      .output(collaboratorItem)
      .mutation(async ({ ctx, input }) => {
        const { workflow } = await requireWorkflowRole(
          input.id,
          ctx.userId,
          "owner"
        );
        await requirePermission(ctx.userId, "share_links");
        await requireInvitee(ctx.userId, input.user_id);
        const grant = await WorkflowCollaborator.invite({
          workflowId: workflow.id,
          userId: input.user_id,
          role: input.role,
          invitedBy: ctx.userId,
          options: input.options
        });
        invalidateSharedAssets(input.user_id);
        const [item] = await withPersonNames([toCollaboratorItem(grant)]);
        return item;
      }),

    // Change the options of a person's invitation. Owner only.
    setInvitationOptions: protectedProcedure
      .input(sharingSetInvitationOptionsInput)
      .output(collaboratorItem)
      .mutation(async ({ ctx, input }) => {
        await requireWorkflowRole(input.id, ctx.userId, "owner");
        const grant = await WorkflowCollaborator.findInvitation(
          input.id,
          input.user_id
        );
        if (!grant) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Invitation not found");
        }
        const updated = await WorkflowCollaborator.invite({
          workflowId: input.id,
          userId: input.user_id,
          role: grant.role,
          invitedBy: grant.invited_by,
          options: input.options,
          keepRoleLimit: true
        });
        invalidateSharedAssets(input.user_id);
        const [item] = await withPersonNames([toCollaboratorItem(updated)]);
        return item;
      }),

    // Change a collaborator's role on every grant they hold. Owner only. A
    // link the person kept grants them no more than this role afterwards.
    setRole: protectedProcedure
      .input(sharingSetRoleInput)
      .output(collaboratorItem)
      .mutation(async ({ ctx, input }) => {
        await requireWorkflowRole(input.id, ctx.userId, "owner");
        const grants = await WorkflowCollaborator.setRole(
          input.id,
          input.user_id,
          input.role,
          ctx.userId
        );
        if (grants.length === 0) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Collaborator not found");
        }
        invalidateSharedAssets(input.user_id);
        return toCollaboratorItem(grants[0]);
      }),

    // Remove a collaborator. Owner removes anyone; a collaborator may
    // remove themself ("leave"). The owner removing someone keeps them out
    // of every link until the owner invites them again.
    removeCollaborator: protectedProcedure
      .input(sharingRemoveCollaboratorInput)
      .output(sharingOkOutput)
      .mutation(async ({ ctx, input }) => {
        if (input.user_id !== ctx.userId) {
          await requireWorkflowRole(input.id, ctx.userId, "owner");
        }
        const removed = await WorkflowCollaborator.remove(
          input.id,
          input.user_id,
          ctx.userId
        );
        if (!removed) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Collaborator not found");
        }
        invalidateSharedAssets(input.user_id);
        return { ok: true as const };
      }),

    // Redeem a share link: the caller becomes a collaborator with the
    // link's role and gets the workflow back for navigation.
    accept: protectedProcedure
      .input(sharingAcceptInput)
      .output(sharingAcceptOutput)
      .mutation(async ({ ctx, input }) => {
        const share = await WorkflowShare.findByToken(input.token);
        // A public link grants nothing; see lib/public-workflow-share.ts.
        if (!share || share.isRevoked || share.role === "public") {
          throwApiError(
            ApiErrorCode.NOT_FOUND,
            "Share link is invalid or revoked"
          );
        }
        const workflow = (await Workflow.get(
          share.workflow_id
        )) as WorkflowModel | null;
        if (!workflow) {
          throwApiError(ApiErrorCode.WORKFLOW_NOT_FOUND, "Workflow not found");
        }
        // The owner opening their own link is a no-op, not a grant.
        if (workflow.user_id !== ctx.userId) {
          // The owner removed this person: the link admits them no more than
          // a disabled one would.
          if (!(await WorkflowCollaborator.redeem(share, ctx.userId))) {
            throwApiError(
              ApiErrorCode.NOT_FOUND,
              "Share link is invalid or revoked"
            );
          }
          invalidateSharedAssets(ctx.userId);
        }
        const access = await effectiveAccess(
          ctx.userId,
          "workflow",
          workflow.id
        );
        return {
          workflow: toWorkflowResponse(workflow),
          role:
            access?.role === "owner" || access?.role === "editor"
              ? "editor"
              : "viewer"
        };
      }),

    // The caller's role and options, and the grants that give them.
    access: protectedProcedure
      .input(sharingGetInput)
      .output(sharingAccessOutput)
      .query(async ({ ctx, input }) => ({
        access: await effectiveAccess(ctx.userId, "workflow", input.id)
      })),

    // Copy a publicly linked workflow into the caller's own workflows as a
    // new private row. The source stays untouched and grants nothing. The
    // read side is the unauthenticated GET /api/shared-workflows/:token.
    duplicatePublic: protectedProcedure
      .input(sharingPublicTokenInput)
      .output(workflowResponse)
      .mutation(async ({ ctx, input }) => {
        const source = await loadPublicShareWorkflow(input.token);
        const copy = await runWorkflowService(() =>
          createWorkflow(ctx.userId, {
            name: source.name,
            description: source.description,
            tags: source.tags,
            access: "private",
            graph: parseSharedGraph(source.graph),
            settings: source.settings,
            run_mode: source.run_mode
          }, undefined, { checkAttach: false })
        );
        return toWorkflowResponse(copy);
      }),

    // Workflows shared with the caller, with their role on each.
    sharedWithMe: protectedProcedure
      .input(sharedWithMeInput)
      .output(sharedWithMeOutput)
      .query(async ({ ctx, input }) => {
        const grants = await WorkflowCollaborator.listForUser(ctx.userId);
        // A person may hold an invitation and link grants on one workflow:
        // list it once, with the highest role.
        const byWorkflow = new Map<string, WorkflowCollaborator>();
        for (const grant of grants) {
          const seen = byWorkflow.get(grant.workflow_id);
          if (!seen || (seen.role === "viewer" && grant.role === "editor")) {
            byWorkflow.set(grant.workflow_id, grant);
          }
        }
        const limited = [...byWorkflow.values()].slice(0, input.limit);
        const loaded = await Promise.all(
          limited.map(async (grant) => ({
            grant,
            workflow: (await Workflow.get(
              grant.workflow_id
            )) as WorkflowModel | null
          }))
        );
        const workflows: Array<
          WorkflowResponse & { shared_role: "viewer" | "editor" }
        > = [];
        for (const { grant, workflow } of loaded) {
          // Skip grants pointing at deleted workflows.
          if (!workflow) continue;
          workflows.push({
            ...toWorkflowResponse(workflow),
            shared_role: grant.role
          });
        }
        return { workflows };
      })
  })
});
