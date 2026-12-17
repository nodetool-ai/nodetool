/**
 * Timeline router — tRPC.
 *
 * Procedures:
 *   list        (query)    — TimelineSequenceListItem[]
 *   get         (query)    — TimelineSequenceResponse
 *   create      (mutation) — TimelineSequenceResponse
 *   update      (mutation) — TimelineSequenceResponse (optional baseUpdatedAt for optimistic concurrency)
 *   delete      (mutation) — { ok: true }
 *   clips.create        (mutation) — TimelineClipResponse
 *   versions.list       (query)    — TimelineVersionListItem[]
 *   versions.get        (query)    — TimelineVersionResponse
 *   versions.create     (mutation) — TimelineVersionListItem (manual snapshot)
 *   versions.restore    (mutation) — TimelineSequenceResponse (snapshots the
 *                                    pre-restore state first, so it is undoable)
 *   versions.delete     (mutation) — { ok: true }
 *   blockout.createSet  (mutation) — the new set asset (a ground-plane GLB)
 *   blockout.addModel   (mutation) — the name of the object added to a set
 *   blockout.renderReference (mutation) — a 3D clip's reference video, stored
 *                                    on the clip through `edit_timeline`
 *   blockout.forShot    (mutation) — what a shot render sends for the shot's
 *                                    blockout clip, rendering its reference
 *                                    first when the model takes one
 *   applyTools          (mutation) — shared ui_timeline_* tool calls run on a
 *                                    document the caller sends, returned unsaved
 *
 * Auth: every procedure uses `protectedProcedure`. Ownership is enforced by
 * comparing `seq.user_id` against `ctx.userId`.
 */

import { z } from "zod";
import {
  Asset,
  TimelineSequence,
  TimelineSequenceConflictError,
  TimelineSequenceVersion,
  Workflow,
  createTimeOrderedUuid,
  getSecret
} from "@nodetool-ai/models";
import type { TimelineDocument } from "@nodetool-ai/models";
import {
  DEFAULT_MODEL3D_REFERENCE_PASS,
  blockoutClipForShot,
  computeModel3DReferenceHash,
  describeModel3DCameraMove,
  makeClip,
  model3dBlockoutTakeKey,
  type TimelineClip
} from "@nodetool-ai/timeline";
import {
  contextSecretAvailability,
  createCapabilityRun,
  applyTimelineToolsToDocument,
  createServerStepPatternLibrary,
  gateFromContext
} from "@nodetool-ai/agents";
import {
  PERMISSION_GATE_CONTEXT_KEY,
  ProcessingContext,
  headlessGate
} from "@nodetool-ai/runtime";
import { computeDependencyHash } from "@nodetool-ai/timeline/dependencyHash.js";
import {
  createClipInput,
  createTimelineInput,
  deleteStepPatternFolderInput,
  deleteStepPatternFolderOutput,
  exampleTimelineSummary,
  installExampleTimelineInput,
  createTimelineVersionInput,
  deleteTimelineVersionInput,
  getTimelineVersionInput,
  listTimelineVersionsInput,
  renameStepPatternFolderInput,
  renameStepPatternFolderOutput,
  restoreTimelineVersionInput,
  timelineClipResponse,
  timelineDocument,
  timelineVersionListItem,
  timelineVersionResponse
} from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { createDocument, removeDocument } from "@nodetool-ai/document-services/lifecycle";
import { getTimeline, listTimelines } from "@nodetool-ai/document-services/reads/timelines";
import { saveDocumentOf } from "../../lib/document-save-host.js";
import { ApiErrorCode } from "../../error-codes.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import {
  throwApiError,
  withApiRefusal,
  withDocumentRefusal
} from "../error-formatter.js";
import * as checks from "@nodetool-ai/protocol/schema-checks/timeline.js";
import {
  acceptedSchemaVersion,
  isDocumentSaveRefusal,
  keepBeforeRestore,
  writerOf
} from "../../lib/document-save-rules.js";
import { isString } from "../../lib/wire-values.js";
import { installExampleTimeline, listExampleTimelines } from "../../lib/example-timelines.js";
import {
  effectiveAccess,
  hasDocumentRole,
  mayReadHistory,
  type DocumentRole
} from "../../lib/document-access.js";
import {
  checkAttach,
  publishSave,
  ensureVersionSets
} from "../../lib/document-refs.js";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { serverModelInterfaces } from "../../session/model-interfaces.js";
import { blockoutSetOperations, modelObjectName } from "@nodetool-ai/model3d";

/** A decoded JSON value: what a stored document or graph carries. */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

// ── input shapes specific to this router ────────────────────────────────────

const listInput = z.object({
  projectId: z.string().optional()
});

// ── timeline.code — authoring code, baked and merged onto the document ─────
//
// This sub-router is a thin translation over the `get_timeline_code` /
// `set_timeline_code` / `edit_timeline_code` / `rebake_timeline_code` /
// `detach_timeline_code` capabilities in `@nodetool-ai/agents` — the same
// implementation an agent reaches through the sandbox object model
// (`nodetool.timelines.code.*`), so the editor and an agent write the exact
// same bytes. The wire shape here is the fixed contract this surface was
// designed against: `code.get` answers camelCase (`bakedAt`, `groupId`),
// `code.set`/`code.rebake` answer `timeline_id` (snake_case, matching the
// capability's own field) alongside camelCase `scenes`/`conflicts` entries.

const timelineCodeForceInput = z
  .union([z.boolean(), z.array(z.string())])
  .optional();

const timelineCodeSetInput = z.object({
  id: z.string(),
  code: z.string(),
  force: timelineCodeForceInput
});

const timelineCodeRebakeInput = z.object({
  id: z.string(),
  force: timelineCodeForceInput
});

const timelineCodeDetachInput = z.object({
  id: z.string(),
  scenes: z.union([z.literal("all"), z.array(z.string()).min(1)])
});

const timelineCodeSceneReport = z.object({
  name: z.string(),
  groupId: z.string(),
  edited: z.boolean()
});

const timelineCodeGetOutput = z.object({
  code: z.string().nullable(),
  bakedAt: z.string().nullable(),
  scenes: z.array(timelineCodeSceneReport)
});

const timelineCodeConflict = z.object({
  scene: z.string(),
  reason: z.string()
});

const timelineCodeWriteOutput = z.object({
  timeline_id: z.string(),
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
  conflicts: z.array(timelineCodeConflict),
  scenes: z.array(timelineCodeSceneReport)
});

const timelineCodeDetachOutput = z.object({
  scenes: z.array(z.string())
});

const TIMELINE_CODE_HOST = "timeline.code";

/**
 * A run over the timeline-code capabilities. There is nobody to ask (a route
 * handler, not a chat turn), so it runs the same headless `auto` gate every
 * other server-side capability call does.
 */
function timelineCodeRun(userId: string) {
  const context = new ProcessingContext({
    jobId: `timeline-code-${Date.now()}`,
    userId,
    secretResolver: getSecret
  });
  context.set(PERMISSION_GATE_CONTEXT_KEY, headlessGate(TIMELINE_CODE_HOST));
  return createCapabilityRun({
    context,
    gate: gateFromContext(context, TIMELINE_CODE_HOST),
    availableSecrets: contextSecretAvailability(context)
  });
}

type TimelineCodeSceneRow = { name: string; group_id: string; edited: boolean };

function mapTimelineCodeScenes(
  scenes: readonly TimelineCodeSceneRow[] | undefined
) {
  return (scenes ?? []).map((scene) => ({
    name: scene.name,
    groupId: scene.group_id,
    edited: scene.edited
  }));
}

/**
 * A capability-level `{error}` with no `timeline_id` is a refusal before any
 * bake ran — bad ownership, an empty `code`, no authoring code to edit or
 * rebake. Thrown as a tRPC error rather than folded into the write-result
 * shape, which is reserved for a call that found the timeline and tried.
 */
function throwTimelineCodeError(error: string): never {
  const code = /was not found/i.test(error)
    ? ApiErrorCode.NOT_FOUND
    : ApiErrorCode.INVALID_INPUT;
  throwApiError(code, error);
}

function timelineCodeCapabilityError(result: unknown): string | null {
  if (
    result !== null &&
    typeof result === "object" &&
    typeof (result as { error?: unknown }).error === "string" &&
    !("timeline_id" in (result as Record<string, unknown>))
  ) {
    return (result as { error: string }).error;
  }
  return null;
}

function mapTimelineCodeWriteResult(result: Record<string, unknown>) {
  return {
    timeline_id: String(result["timeline_id"]),
    errors: Array.isArray(result["errors"])
      ? (result["errors"] as string[])
      : [],
    warnings: Array.isArray(result["warnings"])
      ? (result["warnings"] as string[])
      : [],
    conflicts: Array.isArray(result["conflicts"])
      ? (result["conflicts"] as Array<{ scene: string; reason: string }>)
      : [],
    scenes: mapTimelineCodeScenes(
      result["scenes"] as TimelineCodeSceneRow[] | undefined
    )
  };
}

const idInput = z.object({ id: z.string() });

const createInput = createTimelineInput.extend({
  document: timelineDocument.optional()
});

const okOutput = z.object({ ok: z.literal(true) });

// ── helpers ─────────────────────────────────────────────────────────────────

/**
 * A version row carries its document as JSON text on SQLite and as an object on
 * Postgres, so parse only when it is a string.
 */
function parseVersionDocument(raw: unknown): TimelineDocument {
  const value = isString(raw) ? JSON.parse(raw) : raw;
  return (value ?? { tracks: [], clips: [], markers: [] }) as TimelineDocument;
}

function toVersionListItem(
  version: InstanceType<typeof TimelineSequenceVersion>
) {
  return {
    id: version.id,
    timelineId: version.timeline_id,
    version: version.version,
    name: version.name ?? null,
    saveType: version.save_type as "manual" | "autosave" | "restore",
    fps: version.fps,
    width: version.width,
    height: version.height,
    durationMs: version.duration_ms,
    createdAt: version.created_at
  };
}

/**
 * Load a timeline the caller holds at least `minimum` on: reads take "viewer",
 * saves "editor", and delete stays with the owner. See lib/document-access.ts.
 */
async function loadOwned(
  ctxUserId: string | null,
  id: string,
  minimum: DocumentRole = "owner"
): Promise<TimelineSequence> {
  if (!ctxUserId) throwApiError(ApiErrorCode.UNAUTHORIZED, "Unauthorized");
  const seq = await TimelineSequence.findById(id);
  if (
    !seq ||
    !(await hasDocumentRole("timeline", seq, ctxUserId, minimum))
  ) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Timeline sequence not found");
  }
  return seq;
}

/**
 * Load a timeline whose versions the caller may read: the owner, an editor,
 * or a viewer with the history option (RF11, AC26). Anyone else gets the
 * NOT_FOUND a missing timeline gets.
 */
async function loadWithHistory(
  ctxUserId: string | null,
  id: string
): Promise<TimelineSequence> {
  const seq = await loadOwned(ctxUserId, id, "viewer");
  if (seq.user_id === ctxUserId) return seq;
  if (!mayReadHistory(await effectiveAccess(ctxUserId ?? "", "timeline", seq.id))) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Timeline sequence not found");
  }
  return seq;
}

// ── Node-type helpers ────────────────────────────────────────────────────────

/** Known terminal media-output node type suffixes → mediaType */
const OUTPUT_NODE_MEDIA_TYPES: Record<string, "image" | "video" | "audio"> = {
  "nodetool.output.ImageOutput": "image",
  "nodetool.output.VideoOutput": "video",
  "nodetool.output.AudioOutput": "audio"
};

function isOutputNode(nodeType: string): boolean {
  return nodeType in OUTPUT_NODE_MEDIA_TYPES;
}

function mediaTypeForOutputNode(
  nodeType: string
): "image" | "video" | "audio" | null {
  return OUTPUT_NODE_MEDIA_TYPES[nodeType] ?? null;
}

function isInputNode(nodeType: string): boolean {
  return nodeType.startsWith("nodetool.input.");
}

/** Extract the node's `name` property from its `data` or `dynamic_properties`. */
function inputNodeName(node: Record<string, unknown>): string | null {
  const data = node.data as Record<string, unknown> | undefined;
  return (
    (data?.name as string | undefined) ??
    ((node.dynamic_properties as Record<string, unknown> | undefined)?.name as
      | string
      | undefined) ??
    null
  );
}

/** Extract the default value for an input node from its `data`. */
function inputNodeDefault(node: Record<string, unknown>): JsonValue {
  // SAFETY: the graph is stored as JSON, so a node's `data` holds JSON members.
  const data = node.data as { [key: string]: JsonValue } | undefined;
  return data?.value ?? null;
}

/** Default durationMs for each media type. */
const DEFAULT_DURATION_MS: Record<string, number> = {
  image: 4000,
  video: 4000,
  audio: 4000,
  overlay: 4000
};

async function mutateTimelineDocument<T>(
  id: string,
  mutator: (
    document: TimelineDocument,
    sequence: TimelineSequence
  ) => T | Promise<T>
) {
  try {
    return await TimelineSequence.mutateDocument(id, mutator);
  } catch (error) {
    if (error instanceof TimelineSequenceConflictError) {
      throwApiError(
        ApiErrorCode.ALREADY_EXISTS,
        "Timeline changed concurrently; retry the operation"
      );
    }
    throw error;
  }
}

// ── clips sub-router input ───────────────────────────────────────────────────

// (defined in protocol; re-used here)

// ── blockout sets ───────────────────────────────────────────────────────────

const BLOCKOUT_HOST = "timeline.blockout";

/**
 * A capability run for the blockout procedures and applyTools. Blockout goes
 * through `create_model3d` and `edit_model3d`, so a set made or changed here
 * is the one an agent makes, and `add_model` loads both files through the same
 * ownership check. New assets land in `projectId`.
 */
function blockoutRun(userId: string, projectId: string | null) {
  const context = new ProcessingContext({
    jobId: `timeline-blockout-${Date.now()}`,
    userId,
    projectId,
    secretResolver: getSecret,
    assetStorage: getAssetAdapter()
  });
  context.setModelInterfaces(serverModelInterfaces());
  context.set(PERMISSION_GATE_CONTEXT_KEY, headlessGate(BLOCKOUT_HOST));
  return createCapabilityRun({
    context,
    gate: gateFromContext(context, BLOCKOUT_HOST),
    availableSecrets: contextSecretAvailability(context)
  });
}

/** A capability refusal: a missing or foreign asset reads as NOT_FOUND. */
function throwBlockoutError(error: string): never {
  throwApiError(
    /was not found/i.test(error) ? ApiErrorCode.NOT_FOUND : ApiErrorCode.INVALID_INPUT,
    error
  );
}

const blockoutCreateSetInput = z.object({
  /** The timeline the set is for: the set goes into its project. */
  timelineId: z.string().min(1),
  name: z.string().trim().min(1).max(200)
});

const blockoutSetAsset = z.object({
  id: z.string(),
  name: z.string(),
  content_type: z.string()
});

const blockoutAddModelInput = z.object({
  setId: z.string().min(1),
  modelId: z.string().min(1),
  /** The model's file name. The object takes it without the extension. */
  name: z.string().optional(),
  /** Where the model's bottom center stands, metres. */
  position: z.tuple([z.number(), z.number(), z.number()])
});

const blockoutAddModelOutput = z.object({
  /** The name of the object the model became, or null when none came back. */
  object: z.string().nullable()
});

const referencePass = z.enum(["clay", "depth", "normal"]);

const blockoutReference = z.object({
  assetId: z.string(),
  dependencyHash: z.string(),
  pass: referencePass,
  assetRevision: z.string().optional()
});

const blockoutRenderReferenceInput = z.object({
  timelineId: z.string().min(1),
  clipId: z.string().min(1),
  /** Omitted: the clip's stored pass, or clay. */
  pass: referencePass.optional(),
  /** Render even when the stored reference still shows the clip. */
  force: z.boolean().optional()
});

const blockoutRenderReferenceOutput = z.object({
  reference: blockoutReference,
  /** False when the stored reference was current and kept. */
  rendered: z.boolean()
});

const blockoutForShotInput = z.object({
  timelineId: z.string().min(1),
  boardId: z.string().min(1),
  shotId: z.string().min(1),
  /** The selected model declares `reference_to_video`. */
  takesReferenceVideo: z.boolean()
});

const blockoutForShotOutput = z
  .object({
    clipId: z.string(),
    /** `describeModel3DCameraMove` of the clip. */
    cameraMove: z.string(),
    /** `model3dBlockoutTakeKey`: the reference hash with the set's revision. */
    referenceHash: z.string(),
    /** Set when the model takes reference video. */
    referenceAssetId: z.string().optional()
  })
  .nullable();

type BlockoutReference = z.infer<typeof blockoutReference>;

interface ReferenceEditResult {
  error?: string;
  failed?: number;
  ops?: Array<{
    ok?: boolean;
    error?: string;
    result?: { reference?: BlockoutReference; referenceRendered?: boolean; note?: string };
  }>;
}

/**
 * Run `render_model3d_reference` on the stored timeline, the path an agent and
 * `nodetool timeline reference` take: the op keeps a reference that still
 * shows the clip and its set, and writes `model3dStyle.reference` itself.
 */
async function renderBlockoutReference(
  userId: string,
  seq: TimelineSequence,
  clipId: string,
  pass: z.infer<typeof referencePass> | undefined,
  force: boolean | undefined
): Promise<{ reference: BlockoutReference; rendered: boolean }> {
  const edited = (await blockoutRun(userId, seq.project_id ?? null).invoke("edit_timeline", {
    timeline_id: seq.id,
    ops: [
      {
        op: "render_model3d_reference",
        target: clipId,
        ...(pass && { pass }),
        ...(force && { force: true })
      }
    ]
  })) as ReferenceEditResult;
  const op = edited.ops?.[0];
  if (edited.error || !op || op.ok === false || (edited.failed ?? 0) > 0) {
    throwBlockoutError(edited.error ?? op?.error ?? "The reference render did not run.");
  }
  const reference = op.result?.reference;
  if (!reference) {
    throwApiError(
      ApiErrorCode.SERVICE_UNAVAILABLE,
      op.result?.note ?? "This server could not render the reference."
    );
  }
  return { reference, rendered: op.result?.referenceRendered ?? false };
}

// ── shared tools on a held document ─────────────────────────────────────────

const applyToolsInput = z.object({
  /** The stored timeline the document belongs to. */
  id: z.string().min(1),
  /** The caller's live document, which may be ahead of the stored one. */
  document: timelineDocument,
  /** Shared tool calls, `{op, ...args}`, run in order. */
  ops: z.array(z.record(z.string(), z.unknown())).min(1).max(20)
});

const applyToolsOutput = z.object({
  records: z.array(
    z.object({
      op: z.string(),
      ok: z.boolean(),
      result: z.unknown().optional(),
      error: z.string().optional()
    })
  ),
  document: timelineDocument
});

// ── router ──────────────────────────────────────────────────────────────────

function stepPatternFolderContext(userId: string): ProcessingContext {
  const context = new ProcessingContext({
    jobId: `step-pattern-folder-${Date.now()}`,
    userId,
    secretResolver: getSecret,
    assetStorage: getAssetAdapter()
  });
  context.setModelInterfaces(serverModelInterfaces());
  return context;
}

function rethrowStepPatternFolderError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (
    /^No step pattern folder found|^Parent step pattern folder .* was not found/i.test(
      message
    )
  ) {
    throwApiError(ApiErrorCode.NOT_FOUND, message);
  }
  if (/already exists\.?$/i.test(message)) {
    throwApiError(ApiErrorCode.ALREADY_EXISTS, message);
  }
  if (
    /^(Step pattern folder|Pattern folder|Invalid step pattern folder|Short folder id|Folder "|Cannot modify root folder)/i.test(
      message
    )
  ) {
    throwApiError(ApiErrorCode.INVALID_INPUT, message);
  }
  throw error;
}

export const timelineRouter = router({
  examples: protectedProcedure
    .output(z.array(exampleTimelineSummary))
    .query(({ ctx }) => listExampleTimelines(ctx.apiOptions)),

  installExample: protectedProcedure
    .input(installExampleTimelineInput)
    .output(checks.timelineSequenceResponse)
    .mutation(({ ctx, input }) => installExampleTimeline(ctx.userId, ctx.apiOptions, input)),

  list: protectedProcedure
    .input(listInput)
    .output(checks.timelineListOutput)
    .query(async ({ ctx, input }) => {
      return listTimelines(ctx.userId, input);
    }),

  get: protectedProcedure
    .input(idInput)
    .output(checks.timelineSequenceResponse)
    .query(async ({ ctx, input }) => {
      const seq = await getTimeline(ctx.userId, input.id);
      if (!seq) throwApiError(ApiErrorCode.NOT_FOUND, "Timeline sequence not found");
      return seq;
    }),

  create: protectedProcedure
    .input(createInput)
    .output(checks.timelineSequenceResponse)
    .mutation(async ({ ctx, input }) => {
      const seq = await withDocumentRefusal(() =>
        createDocument({ kind: "timeline", userId: ctx.userId, body: input })
      );
      return seq.toTimelineSequence();
    }),

  update: protectedProcedure
    .input(checks.timelineUpdateInput)
    .output(checks.timelineUpdateOutput)
    .mutation(({ ctx, input }) =>
      withDocumentRefusal(() =>
        saveDocumentOf(
          { kind: "timeline", ...input, legacyClient: ctx.clientProtocol == null },
          { userId: ctx.userId }
        )
      )
    ),

  delete: protectedProcedure
    .input(idInput)
    .output(okOutput)
    .mutation(async ({ ctx, input }) => {
      await withDocumentRefusal(() =>
        removeDocument({ kind: "timeline", id: input.id, userId: ctx.userId })
      );
      return { ok: true as const };
    }),

  versions: router({
    list: protectedProcedure
      .input(listTimelineVersionsInput)
      .output(z.array(timelineVersionListItem))
      .query(async ({ ctx, input }) => {
        const seq = await loadWithHistory(ctx.userId, input.id);
        const versions = await TimelineSequenceVersion.listForTimeline(
          seq.id,
          { limit: input.limit, saveType: input.saveType }
        );
        return versions.map(toVersionListItem);
      }),

    get: protectedProcedure
      .input(getTimelineVersionInput)
      .output(timelineVersionResponse)
      .query(async ({ ctx, input }) => {
        const seq = await loadWithHistory(ctx.userId, input.id);
        const version = await TimelineSequenceVersion.findByVersion(
          seq.id,
          input.version
        );
        if (!version) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Timeline version not found");
        }
        return {
          ...toVersionListItem(version),
          document: parseVersionDocument(version.document)
        };
      }),

    create: protectedProcedure
      .input(createTimelineVersionInput)
      .output(timelineVersionListItem)
      .mutation(async ({ ctx, input }) => {
        const seq = await loadOwned(ctx.userId, input.id, "editor");
        const version = await TimelineSequenceVersion.snapshot(seq, {
          saveType: "manual",
          name: input.name ?? null
        });
        return toVersionListItem(version);
      }),

    restore: protectedProcedure
      .input(restoreTimelineVersionInput)
      .output(checks.timelineSequenceResponse)
      .mutation(async ({ ctx, input }) => {
        const seq = await loadOwned(ctx.userId, input.id, "editor");
        const version = await TimelineSequenceVersion.findByVersion(
          seq.id,
          input.version
        );
        if (!version) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Timeline version not found");
        }

        const document = parseVersionDocument(version.document);
        await ensureVersionSets("timeline", seq);
        const toAdmit = await checkAttach(
          "timeline",
          { id: seq.id, user_id: seq.user_id, before: seq.document },
          ctx.userId,
          document
        );
        const updated = await TimelineSequence.updateFieldsIfUnchanged(
          seq.id,
          seq.updated_at,
          {
            document: JSON.stringify(document),
            fps: version.fps,
            width: version.width,
            height: version.height,
            duration_ms: version.duration_ms,
            // The server writes the restored revision, so it is in the
            // schema this server writes, and its writer is the restorer.
            schema_version: withApiRefusal(
              () =>
                acceptedSchemaVersion(
                  "timeline",
                  seq.schema_version,
                  undefined,
                  false
                ),
              isDocumentSaveRefusal
            ),
            last_writer_instance: writerOf(ctx.userId, input.editingInstance)
          },
          undefined,
          // What is about to be overwritten becomes a version in the same
          // transaction, so a restore is itself undoable.
          keepBeforeRestore("timeline", input.version)
        );
        if (!updated) {
          throwApiError(
            ApiErrorCode.ALREADY_EXISTS,
            "Timeline has been modified since last load"
          );
        }
        await publishSave("timeline", updated, toAdmit);
        return updated.toTimelineSequence();
      }),

    delete: protectedProcedure
      .input(deleteTimelineVersionInput)
      .output(okOutput)
      .mutation(async ({ ctx, input }) => {
        const seq = await loadOwned(ctx.userId, input.id);
        const version = await TimelineSequenceVersion.findByVersion(
          seq.id,
          input.version
        );
        if (!version) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Timeline version not found");
        }
        await version.delete();
        return { ok: true as const };
      })
  }),

  code: router({
    get: protectedProcedure
      .input(idInput)
      .output(timelineCodeGetOutput)
      .query(async ({ ctx, input }) => {
        const result = (await timelineCodeRun(ctx.userId!).invoke(
          "get_timeline_code",
          { timeline_id: input.id }
        )) as {
          error?: string;
          code?: string | null;
          baked_at?: string | null;
          scenes?: TimelineCodeSceneRow[];
        };
        if (result.error !== undefined) {
          throwTimelineCodeError(result.error);
        }
        return {
          code: result.code ?? null,
          bakedAt: result.baked_at ?? null,
          scenes: mapTimelineCodeScenes(result.scenes)
        };
      }),

    set: protectedProcedure
      .input(timelineCodeSetInput)
      .output(timelineCodeWriteOutput)
      .mutation(async ({ ctx, input }) => {
        const params: Record<string, unknown> = {
          timeline_id: input.id,
          code: input.code
        };
        if (input.force !== undefined) params.force = input.force;
        const result = (await timelineCodeRun(ctx.userId!).invoke(
          "set_timeline_code",
          params
        )) as Record<string, unknown>;
        const error = timelineCodeCapabilityError(result);
        if (error !== null) throwTimelineCodeError(error);
        return mapTimelineCodeWriteResult(result);
      }),

    rebake: protectedProcedure
      .input(timelineCodeRebakeInput)
      .output(timelineCodeWriteOutput)
      .mutation(async ({ ctx, input }) => {
        const params: Record<string, unknown> = { timeline_id: input.id };
        if (input.force !== undefined) params.force = input.force;
        const result = (await timelineCodeRun(ctx.userId!).invoke(
          "rebake_timeline_code",
          params
        )) as Record<string, unknown>;
        const error = timelineCodeCapabilityError(result);
        if (error !== null) throwTimelineCodeError(error);
        return mapTimelineCodeWriteResult(result);
      }),

    detach: protectedProcedure
      .input(timelineCodeDetachInput)
      .output(timelineCodeDetachOutput)
      .mutation(async ({ ctx, input }) => {
        const result = (await timelineCodeRun(ctx.userId!).invoke(
          "detach_timeline_code",
          { timeline_id: input.id, scenes: input.scenes }
        )) as { error?: string; scenes?: string[] };
        if (result.error !== undefined) {
          throwTimelineCodeError(result.error);
        }
        return { scenes: result.scenes ?? [] };
      })
  }),

  clips: router({
    create: protectedProcedure
      .input(createClipInput)
      .output(timelineClipResponse)
      .mutation(async ({ ctx, input }) => {
        await loadOwned(ctx.userId, input.id, "editor");

        // Validate access to the source workflow.
        const source = await Workflow.find(ctx.userId!, input.sourceWorkflowId);
        if (!source) {
          throwApiError(
            ApiErrorCode.NOT_FOUND,
            "Source workflow not found or not accessible"
          );
        }

        const nodes = source.graph?.nodes ?? [];

        const outputNodes = nodes.filter((n) => isOutputNode(n.type as string));

        if (outputNodes.length === 0) {
          throwApiError(
            ApiErrorCode.TIMELINE_NO_MEDIA_OUTPUT,
            "Source workflow has no media output node (ImageOutput, VideoOutput, or AudioOutput)"
          );
        }

        let selectedOutputNode: Record<string, unknown>;
        if (input.selectedOutputNodeId) {
          const found = outputNodes.find(
            (n) => n.id === input.selectedOutputNodeId
          );
          if (!found) {
            throwApiError(
              ApiErrorCode.INVALID_INPUT,
              `selectedOutputNodeId ${input.selectedOutputNodeId} is not a terminal output node in the source graph`
            );
          }
          selectedOutputNode = found;
        } else if (outputNodes.length === 1) {
          selectedOutputNode = outputNodes[0]!;
        } else {
          throwApiError(
            ApiErrorCode.INVALID_INPUT,
            "Source workflow has multiple terminal output nodes; provide selectedOutputNodeId"
          );
        }

        const rawMediaType =
          mediaTypeForOutputNode(selectedOutputNode.type as string) ?? "image";
        const mediaType: "image" | "video" | "audio" | "overlay" =
          input.mediaTypeOverride === "overlay" && rawMediaType === "video"
            ? "overlay"
            : rawMediaType;

        const paramOverrides: Record<string, unknown> = {};
        for (const node of nodes) {
          if (!isInputNode(node.type as string)) continue;
          const name = inputNodeName(node);
          if (name) {
            paramOverrides[name] = inputNodeDefault(node);
          }
        }

        const durationMsInput = nodes.find(
          (n) =>
            isInputNode(n.type as string) && inputNodeName(n) === "duration_ms"
        );
        const durationMs: number =
          (durationMsInput
            ? (inputNodeDefault(durationMsInput) as number | null)
            : null) ??
          DEFAULT_DURATION_MS[mediaType] ??
          4000;

        const workflowUpdatedAt = source.updated_at ?? new Date().toISOString();
        const dependencyHash = computeDependencyHash({
          workflowId: source.id,
          workflowUpdatedAt,
          paramOverrides,
          inputAssetHashes: [],
          selectedOutputNodeId: selectedOutputNode.id as string
        });

        // Clip name inherits the source workflow's name so users can
        // identify clip origins in the timeline before renaming.
        const clipId = createTimeOrderedUuid();
        const newClip = makeClip({
          id: clipId,
          name: source.name,
          trackId: input.trackId,
          startMs: input.startMs,
          durationMs,
          mediaType,
          sourceType: "generated",
          workflowId: source.id,
          selectedOutputNodeId: selectedOutputNode.id as string,
          paramOverrides,
          dependencyHash,
          status: "draft",
          locked: false,
          versions: []
        });

        const outcome = await mutateTimelineDocument(input.id, (doc) => {
          doc.clips.push(newClip);
        });
        if (!outcome) {
          throwApiError(ApiErrorCode.NOT_FOUND, "Timeline sequence not found");
        }

        return newClip;
      })
  }),

  stepPatternFolders: router({
    rename: protectedProcedure
      .input(renameStepPatternFolderInput)
      .output(renameStepPatternFolderOutput)
      .mutation(async ({ ctx, input }) => {
        const library = createServerStepPatternLibrary({
          context: stepPatternFolderContext(ctx.userId!)
        });
        try {
          return await library.renameFolder({
            folder: input.folder,
            newName: input.newName,
            kind: input.kind
          });
        } catch (error) {
          rethrowStepPatternFolderError(error);
        }
      }),

    delete: protectedProcedure
      .input(deleteStepPatternFolderInput)
      .output(deleteStepPatternFolderOutput)
      .mutation(async ({ ctx, input }) => {
        const library = createServerStepPatternLibrary({
          context: stepPatternFolderContext(ctx.userId!)
        });
        try {
          return await library.deleteFolder({
            folder: input.folder,
            kind: input.kind
          });
        } catch (error) {
          rethrowStepPatternFolderError(error);
        }
      })
  }),

  /**
   * The native editor's shared tools: the same ops engine edit_timeline runs,
   * on the document the editor holds. Nothing is saved: the editor applies the
   * returned document as one undo step and saves it as it saves any edit.
   */
  applyTools: protectedProcedure
    .input(applyToolsInput)
    .output(applyToolsOutput)
    .mutation(async ({ ctx, input }) => {
      const seq = await loadOwned(ctx.userId, input.id, "editor");
      const result = await applyTimelineToolsToDocument(
        blockoutRun(ctx.userId!, seq.project_id ?? null),
        seq,
        input.document as TimelineDocument,
        input.ops
      );
      if ("error" in result) throwApiError(ApiErrorCode.INVALID_INPUT, result.error);
      return result as z.infer<typeof applyToolsOutput>;
    }),

  blockout: router({
    createSet: protectedProcedure
      .input(blockoutCreateSetInput)
      .output(blockoutSetAsset)
      .mutation(async ({ ctx, input }) => {
        const seq = await loadOwned(ctx.userId, input.timelineId, "editor");
        const name = input.name.replace(/\.(glb|gltf)$/i, "");
        const result = (await blockoutRun(ctx.userId!, seq.project_id ?? null).invoke(
          "create_model3d",
          { name: `${name}.glb`, ops: blockoutSetOperations() }
        )) as { error?: string; model_id?: string; name?: string };
        if (result.error !== undefined) throwBlockoutError(result.error);
        if (!result.model_id) {
          throwApiError(ApiErrorCode.INTERNAL_ERROR, "The set was created without an id.");
        }
        return {
          id: result.model_id,
          name: result.name ?? `${name}.glb`,
          content_type: "model/gltf-binary"
        };
      }),

    addModel: protectedProcedure
      .input(blockoutAddModelInput)
      .output(blockoutAddModelOutput)
      .mutation(async ({ ctx, input }) => {
        const result = (await blockoutRun(ctx.userId!, null).invoke("edit_model3d", {
          model_id: input.setId,
          ops: [
            {
              op: "add_model",
              model: input.modelId,
              name: modelObjectName(input.name ?? ""),
              position: input.position
            }
          ]
        })) as { error?: string; applied?: Array<{ object?: { name?: unknown } | null }> };
        if (result.error !== undefined) throwBlockoutError(result.error);
        const name = result.applied?.[0]?.object?.name;
        return { object: typeof name === "string" ? name : null };
      }),

    renderReference: protectedProcedure
      .input(blockoutRenderReferenceInput)
      .output(blockoutRenderReferenceOutput)
      .mutation(async ({ ctx, input }) => {
        const seq = await loadOwned(ctx.userId, input.timelineId, "editor");
        return renderBlockoutReference(ctx.userId!, seq, input.clipId, input.pass, input.force);
      }),

    forShot: protectedProcedure
      .input(blockoutForShotInput)
      .output(blockoutForShotOutput)
      .mutation(async ({ ctx, input }) => {
        const seq = await loadOwned(ctx.userId, input.timelineId, "editor");
        const clips = (JSON.parse(seq.document) as { clips?: TimelineClip[] }).clips ?? [];
        const clip = blockoutClipForShot(clips, input.boardId, input.shotId);
        if (!clip) return null;
        const cameraMove = describeModel3DCameraMove(clip);
        if (input.takesReferenceVideo) {
          const { reference } = await renderBlockoutReference(ctx.userId!, seq, clip.id, undefined, false);
          return {
            clipId: clip.id,
            cameraMove,
            referenceHash: model3dBlockoutTakeKey(reference.dependencyHash, reference.assetRevision),
            referenceAssetId: reference.assetId
          };
        }
        const set = clip.currentAssetId ? await Asset.find(ctx.userId!, clip.currentAssetId) : null;
        const pass = clip.model3dStyle?.reference?.pass ?? DEFAULT_MODEL3D_REFERENCE_PASS;
        const hash = computeModel3DReferenceHash(
          clip,
          { fps: seq.fps, width: seq.width, height: seq.height },
          pass
        );
        return {
          clipId: clip.id,
          cameraMove,
          referenceHash: model3dBlockoutTakeKey(hash, set?.updated_at ?? undefined)
        };
      })
  })
});
