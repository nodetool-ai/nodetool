/**
 * Server-backed persistence for creative canvas documents.
 *
 * Each canvas is stored as a NodeTool project asset with MIME type
 * `application/vnd.nodetool.canvas+json` and filename `<title>.canvas.json`.
 */

import { z } from "zod";

import { emptyDocument } from "./CreativeCanvasStore";
import { reconcileImageUploadItems } from "./imageUploadState";
import { REFERENCE_ROLES, type CanvasDocument } from "./types";
import { trpcClient } from "../../trpc/client";
import { useAssetStore } from "../../stores/AssetStore";
import { queryClient } from "../../queryClient";
import { getErrorMessage } from "../../utils/errorHandling";
import { resolveMediaUri } from "../../utils/resolveMediaUri";

export const CANVAS_MIME_TYPE = "application/vnd.nodetool.canvas+json";
export const CANVAS_FILE_SUFFIX = ".canvas.json";

const finiteNumber = z.number().finite();
const nonNegativeNumber = z.number().finite().nonnegative();
const createdBySchema = z.enum(["user", "agent"]);
const decisionStatusSchema = z.enum(["candidate", "picked", "set_aside", "approved"]);
const linkedResourceKindSchema = z.enum([
  "asset",
  "sketch",
  "storyboard",
  "shot",
  "timeline",
  "script",
  "workflow",
  "document",
  "entity"
]);
const inkColorSchema = z.enum(["red", "amber", "blue", "white", "black"]);
const imageUploadStatusSchema = z.enum(["pending", "failed"]);

const canvasItemBaseShape = {
  id: z.string().min(1),
  x: finiteNumber,
  y: finiteNumber,
  width: nonNegativeNumber,
  height: nonNegativeNumber,
  parentId: z.string().min(1).optional(),
  locked: z.boolean().optional(),
  createdBy: createdBySchema
};

const imageItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("image"),
    mediaKey: z.string(),
    caption: z.string().optional(),
    status: decisionStatusSchema.optional(),
    reason: z.string().optional(),
    requestId: z.string().optional(),
    assetId: z.string().optional(),
    uploadStatus: imageUploadStatusSchema.optional(),
    uploadError: z.string().optional(),
    usedInShot: z
      .object({
        storyboardId: z.string().min(1),
        shotId: z.string().min(1),
        sceneId: z.string().min(1).optional()
      })
      .strict()
      .optional()
  })
  .strict();

const svgItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("svg"),
    svg: z.string(),
    title: z.string().optional(),
    caption: z.string().optional(),
    status: decisionStatusSchema.optional(),
    reason: z.string().optional()
  })
  .strict();

const textItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("text"),
    content: z.string()
  })
  .strict();

const noteItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("note"),
    content: z.string(),
    pin: z
      .object({
        x: finiteNumber,
        y: finiteNumber
      })
      .strict()
      .optional()
  })
  .strict();

const frameItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("frame"),
    title: z.string()
  })
  .strict();

const inkItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("ink"),
    points: z.array(z.tuple([finiteNumber, finiteNumber])),
    color: inkColorSchema.optional(),
    text: z.string().optional()
  })
  .strict();

const slotItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("slot"),
    requestId: z.string().min(1),
    index: z.number().int().nonnegative(),
    error: z.string().optional()
  })
  .strict();

const linkedItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("linked"),
    kind: linkedResourceKindSchema,
    refId: z.string().min(1),
    shotId: z.string().min(1).optional(),
    title: z.string().optional(),
    contentType: z.string().optional(),
    projectId: z.string().optional(),
    filePath: z.string().optional(),
    status: decisionStatusSchema.optional(),
    reason: z.string().optional()
  })
  .strict();

const storyboardStripItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("storyboard-strip"),
    storyboardId: z.string().min(1),
    sceneId: z.string().min(1).optional(),
    focusShotId: z.string().min(1).optional(),
    collapsedSceneIds: z.array(z.string().min(1)).optional()
  })
  .strict();

const storyboardShotItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("storyboard-shot"),
    storyboardId: z.string().min(1),
    shotId: z.string().min(1),
    sceneId: z.string().min(1).optional(),
    stripId: z.string().min(1),
    status: decisionStatusSchema.optional(),
    reason: z.string().optional()
  })
  .strict();

const takeItemSchema = z
  .object({
    ...canvasItemBaseShape,
    type: z.literal("take"),
    storyboardId: z.string().min(1),
    shotId: z.string().min(1),
    assetId: z.string().min(1).optional(),
    takeId: z.string().min(1).optional(),
    stillAssetId: z.string().min(1).optional(),
    wasInFilm: z.boolean().optional()
  })
  .strict();

export const canvasItemSchema = z.discriminatedUnion("type", [
  imageItemSchema,
  svgItemSchema,
  textItemSchema,
  noteItemSchema,
  frameItemSchema,
  inkItemSchema,
  slotItemSchema,
  linkedItemSchema,
  storyboardStripItemSchema,
  storyboardShotItemSchema,
  takeItemSchema
]);

export const canvasRelationshipSchema = z
  .object({
    id: z.string().min(1),
    source: z.string().min(1),
    target: z.string().min(1),
    type: z.enum(["annotation", "derived_from"]),
    label: z.string().optional()
  })
  .strict();

export const generationInputSchema = z
  .object({
    itemId: z.string().min(1),
    role: z.enum(REFERENCE_ROLES)
  })
  .strict();

export const generationRequestSchema = z
  .object({
    id: z.string().min(1),
    prompt: z.string(),
    inputs: z.array(generationInputSchema),
    count: z.number().int().nonnegative(),
    frameId: z.string().min(1),
    slotIds: z.array(z.string().min(1)),
    createdAt: finiteNumber,
    kind: z.enum(["image", "simulate"]).optional(),
    model: z
      .object({
        provider: z.string().min(1),
        id: z.string().min(1),
        name: z.string().optional()
      })
      .strict()
      .optional(),
    aspectRatio: z.string().optional(),
    resolution: z.string().optional()
  })
  .strict();

export const canvasViewportSchema = z
  .object({
    x: finiteNumber,
    y: finiteNumber,
    zoom: z.number().finite().positive()
  })
  .strict();

export const recoverableCompletionSchema = z
  .object({
    slotId: z.string().min(1),
    requestId: z.string().min(1).optional(),
    assetId: z.string().min(1).optional(),
    mediaKey: z.string(),
    kind: z.enum(["image", "simulate"]).optional(),
    prompt: z.string().optional(),
    caption: z.string().optional(),
    width: nonNegativeNumber,
    height: nonNegativeNumber,
    completedAt: finiteNumber
  })
  .strict();

export const canvasDocumentSchema = z
  .object({
    id: z.string().optional(),
    title: z.string().optional(),
    revision: z.number().int().nonnegative().default(0),
    projectId: z.string().optional(),
    updatedAt: z.string().optional(),
    items: z.array(canvasItemSchema).default([]),
    relationships: z.array(canvasRelationshipSchema).default([]),
    requests: z.array(generationRequestSchema).default([]),
    tags: z.record(z.string(), z.number().int().positive()).default({}),
    nextTag: z.number().int().positive().default(1),
    viewport: canvasViewportSchema.default({ x: 0, y: 0, zoom: 1 }),
    recoverableCompletions: z.array(recoverableCompletionSchema).optional()
  })
  .strict()
  .superRefine((doc, ctx) => {
    const itemById = new Map<string, (typeof doc.items)[number]>();
    for (let i = 0; i < doc.items.length; i += 1) {
      const item = doc.items[i];
      if (itemById.has(item.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["items", i, "id"],
          message: `Duplicate item id "${item.id}"`
        });
        continue;
      }
      itemById.set(item.id, item);
    }

    // Three-state iterative traversal (unvisited / visiting=1 / done=2) detects
    // cycles in O(n) time and reports each cyclic component once.
    const visitState = new Map<string, 1 | 2>();
    const reportedCycleMembers = new Set<string>();
    for (let i = 0; i < doc.items.length; i += 1) {
      const item = doc.items[i];
      if (!item.parentId || visitState.get(item.id) === 2) {
        visitState.set(item.id, 2);
        continue;
      }
      const path: string[] = [];
      const pathIndex = new Map<string, number>();
      let currentId: string | undefined = item.id;
      while (currentId) {
        const currentState = visitState.get(currentId);
        if (currentState === 2) {
          break;
        }
        if (currentState === 1) {
          const cycleStart = pathIndex.get(currentId) ?? 0;
          if (!reportedCycleMembers.has(currentId)) {
            for (let k = cycleStart; k < path.length; k += 1) {
              reportedCycleMembers.add(path[k]);
            }
            ctx.addIssue({
              code: "custom",
              path: ["items", i, "parentId"],
              message: `Cyclic parentId reference involving item "${currentId}"`
            });
          }
          break;
        }
        visitState.set(currentId, 1);
        pathIndex.set(currentId, path.length);
        path.push(currentId);
        const current = itemById.get(currentId);
        currentId = current?.parentId;
      }
      for (const id of path) {
        visitState.set(id, 2);
      }
    }
  });

export type ParsedCanvasDocument = z.infer<typeof canvasDocumentSchema>;

/** Raised when a canvas save fails optimistic concurrency validation on the server. */
export class CanvasSaveConflictError extends Error {
  constructor(message = "Canvas was modified since last read", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CanvasSaveConflictError";
  }
}

export const isCanvasConflictError = (error: unknown): boolean => {
  if (error instanceof CanvasSaveConflictError) {
    return true;
  }
  if (typeof error === "object" && error !== null && "data" in error) {
    const data = (error as { data?: { code?: unknown; apiCode?: unknown } }).data;
    if (data?.code === "CONFLICT" || data?.apiCode === "ALREADY_EXISTS") {
      return true;
    }
  }
  return /modified since last read|modified concurrently|optimistic concurrency conflict/i.test(
    getErrorMessage(error, "")
  );
};

export const parseCanvasDocument = (raw: unknown): ParsedCanvasDocument => {
  const result = canvasDocumentSchema.safeParse(raw);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const path = firstIssue?.path.length ? firstIssue.path.join(".") : "document";
    const reason = firstIssue?.message ?? "schema validation failed";
    throw new Error(`Invalid canvas document (${path}): ${reason}`);
  }
  const reconciledItems = reconcileImageUploadItems(result.data.items);
  if (reconciledItems === result.data.items) {
    return result.data;
  }
  return {
    ...result.data,
    items: reconciledItems
  };
};

export const canvasFileName = (title: string): string => {
  const clean = title.trim().replace(/\.canvas\.json$/i, "") || "Untitled canvas";
  return `${clean}${CANVAS_FILE_SUFFIX}`;
};

export const canvasDisplayTitle = (name: string): string =>
  name.replace(/\.canvas\.json$/i, "").trim() || "Untitled canvas";

const stripCanvasAssetExtension = (name: string): string =>
  name.trim().replace(/(?:\.canvas)?\.json$/i, "").trim();

export interface LoadedCanvas {
  doc: CanvasDocument;
  serverUpdatedAt: string | null;
}

/** Create a new server-backed `.canvas.json` project asset. */
export const createServerCanvas = async (options: {
  title?: string;
  projectId?: string;
}): Promise<{ id: string; title: string; doc: CanvasDocument; updatedAt: string | null }> => {
  const title = options.title?.trim() || "Untitled canvas";
  const initialDoc = emptyDocument("pending", options.projectId);
  initialDoc.title = title;
  const blob = new Blob([JSON.stringify(initialDoc)], { type: CANVAS_MIME_TYPE });
  const file = new File([blob], canvasFileName(title), { type: CANVAS_MIME_TYPE });
  const asset = await useAssetStore
    .getState()
    .createAsset(file, undefined, undefined, undefined, "file", options.projectId);

  const resolvedProjectId = options.projectId ?? asset.project_id ?? undefined;
  const doc: CanvasDocument = {
    ...initialDoc,
    id: asset.id,
    projectId: resolvedProjectId,
    updatedAt: asset.updated_at ?? asset.created_at ?? new Date().toISOString()
  };

  // Write the final document carrying the minted asset id.
  const updatePayload: Parameters<typeof trpcClient.assets.update.mutate>[0] = {
    id: asset.id,
    data: JSON.stringify(doc)
  };
  if (asset.updated_at) {
    updatePayload.expected_updated_at = asset.updated_at;
  }
  const updated = await trpcClient.assets.update.mutate(updatePayload);

  void queryClient.invalidateQueries({ queryKey: [["assets"]] });
  void queryClient.invalidateQueries({ queryKey: [["documents"]] });
  void queryClient.invalidateQueries({ queryKey: [["projects"]] });

  return {
    id: asset.id,
    title,
    doc,
    updatedAt: updated.updated_at ?? asset.updated_at ?? null
  };
};

/** Load and validate a canvas document from the server asset store. */
export const loadServerCanvas = async (
  canvasId: string,
  projectId?: string
): Promise<LoadedCanvas> => {
  const asset = await trpcClient.assets.get.query({ id: canvasId });
  if (
    !asset ||
    (asset.content_type !== CANVAS_MIME_TYPE && !asset.name.endsWith(CANVAS_FILE_SUFFIX))
  ) {
    throw new Error("Canvas document not found");
  }
  const resolvedUrl = await resolveMediaUri(asset.get_url ?? `asset://${asset.id}`);
  if (!resolvedUrl) {
    throw new Error("Could not resolve canvas document URL");
  }
  const sep = resolvedUrl.includes("?") ? "&" : "?";
  const version = asset.updated_at ?? asset.created_at ?? String(Date.now());
  const response = await fetch(`${resolvedUrl}${sep}v=${encodeURIComponent(version)}`);
  if (!response.ok) {
    throw new Error(`Could not load canvas document (${response.status})`);
  }

  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error) {
    throw new Error("Invalid canvas document: malformed JSON", { cause: error });
  }

  const parsed = parseCanvasDocument(raw);
  const maxTag = Object.values(parsed.tags).reduce(
    (max, value) => (value > max ? value : max),
    0
  );
  const resolvedProjectId = asset.project_id ?? projectId;

  const itemIds = new Set(parsed.items.map((item) => item.id));
  const recoverableCompletions = parsed.recoverableCompletions?.filter(
    (entry) => !itemIds.has(entry.slotId)
  );

  const assetTitle = stripCanvasAssetExtension(asset.name ?? "");
  const resolvedTitle =
    assetTitle ||
    (parsed.title ? canvasDisplayTitle(parsed.title) : "Untitled canvas");

  const doc: CanvasDocument = {
    id: asset.id,
    title: resolvedTitle,
    revision: parsed.revision,
    projectId: resolvedProjectId,
    updatedAt: asset.updated_at ?? asset.created_at ?? parsed.updatedAt,
    items: parsed.items,
    relationships: parsed.relationships,
    requests: parsed.requests,
    tags: parsed.tags,
    nextTag: Math.max(parsed.nextTag, maxTag + 1),
    viewport: parsed.viewport
  };
  if (recoverableCompletions && recoverableCompletions.length > 0) {
    doc.recoverableCompletions = recoverableCompletions;
  }
  return {
    doc,
    serverUpdatedAt: asset.updated_at ?? asset.created_at ?? null
  };
};

/** Save a canvas document back to its server asset with optimistic concurrency. */
export const saveServerCanvas = async (
  doc: CanvasDocument,
  serverUpdatedAt?: string | null
): Promise<string | null> => {
  const payload: Parameters<typeof trpcClient.assets.update.mutate>[0] = {
    id: doc.id,
    name: canvasFileName(doc.title),
    data: JSON.stringify(doc)
  };
  if (serverUpdatedAt) {
    payload.expected_updated_at = serverUpdatedAt;
  }
  try {
    const updated = await trpcClient.assets.update.mutate(payload);
    void queryClient.invalidateQueries({ queryKey: [["assets"]] });
    return updated.updated_at ?? new Date().toISOString();
  } catch (error) {
    if (isCanvasConflictError(error)) {
      throw new CanvasSaveConflictError(
        getErrorMessage(error, "Canvas was modified since last read"),
        { cause: error }
      );
    }
    throw error;
  }
};

/** Save local canvas contents into a brand-new server asset so conflicting edits are preserved. */
export const saveServerCanvasCopy = async (
  doc: CanvasDocument,
  projectId?: string
): Promise<{ id: string; title: string; updatedAt: string | null }> => {
  const copyTitle = `${canvasDisplayTitle(doc.title)} (Copy)`;
  const resolvedProjectId = projectId ?? doc.projectId;
  const created = await createServerCanvas({
    title: copyTitle,
    projectId: resolvedProjectId
  });
  const copyDoc: CanvasDocument = {
    ...doc,
    id: created.id,
    title: copyTitle,
    projectId: resolvedProjectId ?? created.doc.projectId,
    revision: Math.max(1, doc.revision)
  };
  const updatedAt = await saveServerCanvas(copyDoc, created.updatedAt);
  return { id: created.id, title: copyTitle, updatedAt };
};
