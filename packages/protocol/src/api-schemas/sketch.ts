import { z } from "zod";
import { strictSchema } from "./strict-schema.js";
import { documentMutationId, editingInstanceId } from "./sync.js";
import { rule } from "../schema-rules/registry.js";
import { hasAnyField, someFieldSet } from "../schema-rules/common.js";

import { isNumber, isRecord, isString } from "../predicates.js";

// ── Layer version ──────────────────────────────────────────────────────────

export const layerVersion = z.object({
  id: z.string(),
  createdAt: z.string(),
  jobId: z.string(),
  assetId: z.string(),
  workflowUpdatedAt: z.string(),
  dependencyHash: z.string(),
  paramOverridesSnapshot: z.record(z.string(), z.unknown()),
  costCredits: z.number().optional(),
  durationMs: z.number().optional(),
  status: z.enum(["success", "failed", "cancelled"]),
  favorite: z.boolean().optional()
});
export type LayerVersion = z.infer<typeof layerVersion>;

// ── Layer binding (workflow-bound + direct-gen) ─────────────────────────────

export const layerBindingKind = z.enum([
  "workflow",
  "text-to-image",
  "image-to-image",
  "inpaint"
]);

/**
 * Unified per-layer generation binding. The `kind` discriminator selects
 * between workflow-bound and direct-generation modes; mode-specific fields
 * are optional so a single shape can travel through the persisted document
 * and the tRPC routers without a discriminated union schema (which would
 * complicate the legacy "no kind" → workflow back-compat path).
 */
export const layerWorkflowBinding = z.object({
  layerId: z.string(),
  /** Absent on legacy data — treat as "workflow". */
  kind: layerBindingKind.optional(),
  // Workflow-bound ──────────────────────────────────────────────────────
  workflowId: z.string().optional(),
  selectedOutputNodeId: z.string().optional(),
  paramOverrides: z.record(z.string(), z.unknown()).optional(),
  // Direct-gen ──────────────────────────────────────────────────────────
  prompt: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  sourceLayerId: z.string().nullable().optional(),
  sourceAssetId: z.string().nullable().optional(),
  maskAssetId: z.string().nullable().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  aspectRatio: z.string().optional(),
  resolution: z.string().optional(),
  strength: z.number().optional(),
  numInferenceSteps: z.number().optional(),
  /**
   * Sampling seed. Two layers that share a prompt, a size and a model and
   * differ only here are the same request asked twice — which is what makes a
   * set of variations a set rather than N unrelated pictures (PRD § 10.7,
   * criterion 4).
   */
  seed: z.number().optional(),
  // Common ───────────────────────────────────────────────────────────────
  dependencyHash: z.string().optional(),
  lastGeneratedHash: z.string().optional(),
  currentAssetId: z.string().optional(),
  status: z.enum([
    "draft",
    "queued",
    "generating",
    "generated",
    "stale",
    "failed",
    "locked",
    "missing"
  ]),
  versions: z.array(layerVersion)
});
export type LayerWorkflowBindingSchema = z.infer<typeof layerWorkflowBinding>;

// ── Sketch layer (minimal for protocol) ────────────────────────────────────

export const sketchLayerLike = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["raster", "mask", "group", "vector"]),
  visible: z.boolean(),
  locked: z.boolean(),
  parentId: z.string().nullable().optional(),
  exposedAsInput: z.boolean().optional(),
  exposedAsOutput: z.boolean().optional()
});

// ── Image flow: use cases and brief refinement ─────────────────────────────

/** A pixel size, as the size tiles and the generate call both use it. */
export interface ImageSize {
  width: number;
  height: number;
}

/**
 * One of the kinds of picture the image flow offers (PRD § 10.2). Scene comes
 * first: people asking for an everyday picture guessed Product shot when it
 * was missing (study-3-I4).
 *
 * Three defaults and a line of composition guidance, not a branch: picking one
 * writes a size and a variation count and seasons the refinement prompt, and
 * every later step can still overrule all three. It lives here because the
 * card grid, the `ui_sketch_set_setup` tool and the headless mirror all have
 * to agree on what "product shot" means.
 */
export interface ImageUseCase {
  /** Stable slug, persisted as `setup.use_case`. */
  id: string;
  title: string;
  /** One line under the title on the card. */
  description: string;
  /**
   * The 1K tier of `defaultAspectRatio` (short edge 1024), the same pixels
   * the look step's size tiles produce, so a picked use case selects a tile.
   */
  defaultSize: ImageSize;
  /** Aspect id matching `defaultSize`, for the size tiles and the provider. */
  defaultAspectRatio: string;
  /**
   * How this kind of picture is usually framed — the part a one-sentence brief
   * never states, handed to the refinement prompt.
   */
  composition: string;
  defaultVariations: number;
}

export const IMAGE_USE_CASES: readonly ImageUseCase[] = [
  {
    id: "scene",
    title: "Scene",
    description: "A picture as you describe it",
    defaultSize: { width: 1536, height: 1024 },
    defaultAspectRatio: "3:2",
    composition:
      "Frame the scene the brief describes, with its setting in view, and " +
      "add nothing the brief does not ask for.",
    defaultVariations: 4
  },
  {
    id: "product",
    title: "Product shot",
    description: "One object, clean background, ready to place",
    defaultSize: { width: 1024, height: 1024 },
    defaultAspectRatio: "1:1",
    composition:
      "The product fills the frame on a plain seamless background, lit so its " +
      "material reads and its edges stay clean.",
    defaultVariations: 4
  },
  {
    id: "portrait",
    title: "Portrait",
    description: "A person, framed head and shoulders",
    defaultSize: { width: 1024, height: 1280 },
    defaultAspectRatio: "4:5",
    composition:
      "Head and shoulders, eyes on the upper third, background falling away " +
      "behind the subject.",
    defaultVariations: 4
  },
  {
    id: "key-art",
    title: "Key art",
    description: "A poster frame with room for a title",
    defaultSize: { width: 1024, height: 1536 },
    defaultAspectRatio: "2:3",
    composition:
      "One dominant subject, deep negative space above it for a title, and a " +
      "clear read at thumbnail size.",
    defaultVariations: 2
  },
  {
    id: "social",
    title: "Social post",
    description: "A square that survives a feed",
    defaultSize: { width: 1024, height: 1024 },
    defaultAspectRatio: "1:1",
    composition:
      "One idea centred, high contrast, nothing important within a phone's " +
      "width of the edges.",
    defaultVariations: 4
  },
  {
    id: "logo",
    title: "Logo",
    description: "A flat mark on a plain field",
    defaultSize: { width: 1024, height: 1024 },
    defaultAspectRatio: "1:1",
    composition:
      "A single flat mark, centred, no gradients or photographic detail, " +
      "readable in one colour.",
    defaultVariations: 4
  },
  {
    id: "concept",
    title: "Concept art",
    description: "A world, painted wide",
    defaultSize: { width: 1536, height: 1024 },
    defaultAspectRatio: "3:2",
    composition:
      "A wide establishing view with a foreground, a middle ground and a " +
      "horizon, painted rather than photographed.",
    defaultVariations: 2
  },
  {
    id: "texture",
    title: "Texture",
    description: "A flat surface that tiles",
    defaultSize: { width: 1024, height: 1024 },
    defaultAspectRatio: "1:1",
    composition:
      "A flat surface shot square on, evenly lit, filling the frame with no " +
      "subject and no perspective.",
    defaultVariations: 2
  }
];

export const findImageUseCase = (
  id: string | undefined | null
): ImageUseCase | undefined =>
  IMAGE_USE_CASES.find((useCase) => useCase.id === id);

export const REFINE_BRIEF_TOOL_NAME = "image_brief";

export const REFINE_BRIEF_TOOL_DESCRIPTION =
  "Return the expanded brief as five fields.";

export const REFINE_BRIEF_SYSTEM_PROMPT =
  "You expand a one-line image brief into the five fields an image model " +
  "needs. Describe only what a camera or a brush could record. Keep each " +
  "field to one sentence, name concrete things rather than adjectives, and " +
  "never restate the brief verbatim. `negative` lists what must not appear, " +
  "as a short comma-separated list; leave it empty when nothing needs " +
  "excluding.";

export const REFINE_BRIEF_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    subject: {
      type: "string",
      description: "What the picture is of, stated concretely."
    },
    composition: {
      type: "string",
      description: "Framing, camera position and where the subject sits."
    },
    lighting: {
      type: "string",
      description: "Light source, direction and quality."
    },
    style_words: {
      type: "string",
      description: "Medium, era, lens or render words. No brand names."
    },
    negative: {
      type: "string",
      description: "What must not appear. Empty when nothing needs excluding."
    }
  },
  required: ["subject", "composition", "lighting", "style_words", "negative"]
};

/** What the model is asked, given the brief and the picked use case. */
export function buildRefineBriefPrompt(
  brief: string,
  useCaseId?: string | null
): string {
  const useCase = findImageUseCase(useCaseId);
  const lines = [`Brief: ${brief.trim()}`];
  if (useCase) {
    lines.push(
      `This is a ${useCase.title.toLowerCase()}. ${useCase.composition}`
    );
  }
  return lines.join("\n\n");
}

/**
 * The model's answer, read into the five fields. Missing fields read empty; an
 * answer with neither a subject nor a composition is a failed run rather than
 * an empty brief, because the review step would otherwise show five blank
 * boxes with no reason why.
 */
export function parseRefinedBrief(data: unknown): SketchRefinedBrief | null {
  if (!isRecord(data)) {
    return null;
  }
  const record = data;
  const field = (key: string): string =>
    isString(record[key]) ? record[key].trim() : "";
  const refined: SketchRefinedBrief = {
    subject: field("subject"),
    composition: field("composition"),
    lighting: field("lighting"),
    style_words: field("style_words"),
    negative: field("negative")
  };
  return refined.subject.length > 0 || refined.composition.length > 0
    ? refined
    : null;
}

/**
 * The prompt N variations are rendered from (PRD § 10.3).
 *
 * One function, because three surfaces compose it — the look step's generate
 * action, `ui_sketch_refine_brief`'s caller and the headless mirror — and a
 * prompt each of them assembled itself is a prompt they can each get subtly
 * wrong. The refined fields win over the raw brief once they exist: the
 * creator reviewed and edited them, and the brief is what the model was asked
 * to expand.
 *
 * `negative` is stated as words to avoid rather than dropped, because the
 * direct-generation RPC carries no negative-prompt field.
 */
export function composeImagePrompt(
  setup: Pick<SketchSetup, "brief" | "refined"> | undefined,
  styleDescriptor?: string
): string {
  const refined = setup?.refined;
  const parts: string[] = [];
  const subject = refined?.subject?.trim();
  parts.push(subject && subject.length > 0 ? subject : (setup?.brief ?? "").trim());
  for (const field of [refined?.composition, refined?.lighting, refined?.style_words]) {
    const value = field?.trim();
    if (value) {
      parts.push(value);
    }
  }
  const style = styleDescriptor?.trim();
  if (style) {
    parts.push(style);
  }
  const negative = refined?.negative?.trim();
  if (negative) {
    parts.push(`Avoid: ${negative}`);
  }
  return parts.filter((part) => part.length > 0).join(". ");
}

// ── Sketch document (minimal for protocol) ─────────────────────────────────

const pointLike = z.object({
  x: z.number(),
  y: z.number()
});

/** A ruler guide, in document pixels. */
const sketchGuide = z.object({
  id: z.string(),
  orientation: z.enum(["horizontal", "vertical"]),
  position: z.number()
});

const persistedHistoryEntry = z.object({
  changedLayerIds: z.array(z.string()).optional(),
  layerSnapshots: z.record(z.string(), z.string().nullable()),
  layerStructure: z.array(z.record(z.string(), z.unknown())),
  documentCanvas: z.object({
    width: z.number(),
    height: z.number(),
    backgroundColor: z.string().optional()
  }),
  activeLayerId: z.string(),
  maskLayerId: z.string().nullable(),
  selection: z.unknown().optional(),
  /** The guides at the time of the entry. Undo and redo restore them. */
  guides: z.array(sketchGuide).optional(),
  restoreMode: z.enum(["full", "structure-only"]),
  action: z.string(),
  /** Set when the checkpoint was pushed before its edit ran. */
  timing: z.literal("before").optional(),
  timestamp: z.number()
});

/**
 * Where an image sits in the guided setup (PRD § 10.5). A document made before
 * the flow existed carries no `setup` at all and opens as the editor, which is
 * what `done` means — the stage is persisted, never inferred (D3).
 */
export const sketchSetupStage = z.enum([
  "idea",
  "useCase",
  "review",
  "look",
  "done"
]);
export type SketchSetupStage = z.infer<typeof sketchSetupStage>;

/**
 * The brief after the language model expands it (PRD § 10.2). Five plain
 * strings, each editable in the review step, because the creator has to be
 * able to fix the model's reading of their sentence before anything is spent
 * (D4).
 */
export const sketchRefinedBrief = z.object({
  subject: z.string().default(""),
  composition: z.string().default(""),
  lighting: z.string().default(""),
  style_words: z.string().default(""),
  negative: z.string().default("")
});
export type SketchRefinedBrief = z.infer<typeof sketchRefinedBrief>;

/** The image flow's state, carried on the document it produces (D19). */
export const sketchSetup = z
  .object({
    stage: sketchSetupStage.default("done"),
    brief: z.string().default(""),
    use_case: z.string().optional(),
    refined: sketchRefinedBrief.optional(),
    variations: z.number().int().optional()
  })
  .passthrough();
export type SketchSetup = z.infer<typeof sketchSetup>;

export const sketchDocumentLike = z.object({
  version: z.number(),
  canvas: z.object({
    width: z.number(),
    height: z.number(),
    backgroundColor: z.string().optional()
  }),
  layers: z.array(z.unknown()),
  activeLayerId: z.string(),
  maskLayerId: z.string().nullable().optional(),
  toolSettings: z.record(z.string(), z.unknown()).optional(),
  activeTool: z.string().optional(),
  viewport: z
    .object({
      zoom: z.number(),
      pan: pointLike
    })
    .optional(),
  history: z.array(persistedHistoryEntry).optional(),
  historyIndex: z.number().optional(),
  metadata: z
    .object({
      createdAt: z.string(),
      updatedAt: z.string()
    })
    .optional(),
  /**
   * Guided-setup state. Absent on every document made before the image flow,
   * and on every document that never went through it — such a document parses
   * unchanged and opens as the editor.
   */
  setup: sketchSetup.optional(),
  /** Ruler guides placed in the editor, in document pixels. */
  guides: z.array(sketchGuide).optional()
});

// ── Image document data (persisted JSON) ───────────────────────────────────

export const imageDocumentData = z.object({
  sketch: sketchDocumentLike,
  layerBindings: z.array(layerWorkflowBinding)
});
export type ImageDocumentData = z.infer<typeof imageDocumentData>;
/** The document of a save. A key the schema does not declare is refused. */
const strictImageDocumentData = strictSchema(imageDocumentData);

// ── Image document response ────────────────────────────────────────────────

export const imageDocumentResponse = z.object({
  id: z.string(),
  projectId: z.string(),
  workflowId: z.string().optional(),
  name: z.string(),
  width: z.number(),
  height: z.number(),
  backgroundColor: z.string(),
  document: imageDocumentData,
  thumbnailAssetId: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type ImageDocumentResponse = z.infer<typeof imageDocumentResponse>;

// ── List item ──────────────────────────────────────────────────────────────

export const imageDocumentListItem = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  updatedAt: z.string()
});
export type ImageDocumentListItem = z.infer<typeof imageDocumentListItem>;

// ── create ─────────────────────────────────────────────────────────────────

export const createImageDocumentInput = z.object({
  /**
   * Client-supplied id. The caller mints it so the document is addressable
   * (agent tools, tab refs) before the create round-trip returns, and so a
   * retried create is idempotent rather than duplicating the document.
   */
  id: z.string().optional(),
  name: z.string().min(1),
  projectId: z.string().min(1),
  width: z.number().int().min(1).optional().default(1024),
  height: z.number().int().min(1).optional().default(1024),
  backgroundColor: z.string().optional().default("#ffffff")
});
export type CreateImageDocumentInput = z.infer<typeof createImageDocumentInput>;

// ── patch ──────────────────────────────────────────────────────────────────

export const patchImageDocumentInput = z
  .object({
    name: z.string().min(1).optional(),
    width: z.number().int().min(1).optional(),
    height: z.number().int().min(1).optional(),
    backgroundColor: z.string().optional(),
    document: strictImageDocumentData.optional(),
    thumbnailAssetId: z.string().optional()
  })
  .refine(rule(hasAnyField), {
    message: "at least one field is required"
  });
export type PatchImageDocumentInput = z.infer<typeof patchImageDocumentInput>;

/** The save input of `sketch.update`. */
export const imageDocumentUpdateInput = z
  .object({
    id: z.string(),
    name: z.string().min(1).optional(),
    width: z.number().int().min(1).optional(),
    height: z.number().int().min(1).optional(),
    backgroundColor: z.string().optional(),
    document: strictImageDocumentData.optional(),
    thumbnailAssetId: z.string().nullable().optional(),
    baseUpdatedAt: z.string().optional(),
    /** See `editingInstanceId` in sync.ts. */
    editingInstance: editingInstanceId.optional(),
    /** See `documentMutationId` in sync.ts. */
    mutationId: documentMutationId.optional()
  })
  .refine(
    rule(someFieldSet, ["name", "width", "height", "backgroundColor", "document", "thumbnailAssetId"]),
    { message: "at least one field is required" }
  );
export type ImageDocumentUpdateInput = z.infer<typeof imageDocumentUpdateInput>;

/** The answer of `sketch.update`: the stored row, and whether the save was committed before. */
export const imageDocumentUpdateOutput = imageDocumentResponse.extend({
  replayed: z.literal(true).optional()
});
export type ImageDocumentUpdateOutput = z.infer<typeof imageDocumentUpdateOutput>;

/** The answer of `sketch.list`. */
export const imageDocumentListOutput = z.array(imageDocumentListItem);
export type ImageDocumentListOutput = z.infer<typeof imageDocumentListOutput>;

// ── create layer (POST /api/sketch/:id/layers) ─────────────────────────────

export const createLayerInput = z.object({
  id: z.string(),
  layerId: z.string(),
  sourceWorkflowId: z.string(),
  selectedOutputNodeId: z.string().optional()
});
export type CreateLayerInput = z.infer<typeof createLayerInput>;

export const createLayerResponse = layerWorkflowBinding;
export type CreateLayerResponse = z.infer<typeof createLayerResponse>;

// ── append layer version ───────────────────────────────────────────────────

export const appendLayerVersionInput = z.object({
  jobId: z.string(),
  assetId: z.string(),
  dependencyHash: z.string(),
  workflowUpdatedAt: z.string(),
  paramOverridesSnapshot: z.record(z.string(), z.unknown()).optional(),
  costCredits: z.number().optional(),
  durationMs: z.number().optional(),
  status: z
    .enum(["success", "failed", "cancelled"])
    .optional()
    .default("success")
});
export type AppendLayerVersionInput = z.infer<typeof appendLayerVersionInput>;

// ── document version history (/api/sketch/:id/versions) ────────────────────
// Distinct from `layerVersion` above: that records one generation take on a
// single layer, this snapshots the whole sketch document.

/**
 * How a snapshot came to exist. `restore` marks the snapshot taken of the
 * *pre-restore* state, so restoring is itself undoable.
 */
export const sketchVersionSaveType = z.enum(["manual", "autosave", "restore"]);
export type SketchVersionSaveType = z.infer<typeof sketchVersionSaveType>;

/**
 * Metadata for one snapshot. Deliberately carries no `document`: a sketch
 * document holds layer bitmaps, and the history list renders from metadata
 * alone.
 */
export const sketchVersionListItem = z.object({
  id: z.string(),
  version: z.number().int(),
  name: z.string().nullable().optional(),
  saveType: sketchVersionSaveType,
  width: z.number(),
  height: z.number(),
  backgroundColor: z.string(),
  createdAt: z.string()
});
export type SketchVersionListItem = z.infer<typeof sketchVersionListItem>;

/** One snapshot including the document it captured. */
export const sketchVersionResponse = sketchVersionListItem.extend({
  document: z.unknown()
});
export type SketchVersionResponse = z.infer<typeof sketchVersionResponse>;

export const listSketchVersionsInput = z.object({
  /** Image document whose history is read. */
  id: z.string(),
  limit: z.number().int().positive().max(500).optional(),
  saveType: sketchVersionSaveType.optional()
});
export type ListSketchVersionsInput = z.infer<typeof listSketchVersionsInput>;

export const getSketchVersionInput = z.object({
  id: z.string(),
  version: z.number().int()
});
export type GetSketchVersionInput = z.infer<typeof getSketchVersionInput>;

export const createSketchVersionInput = z.object({
  id: z.string(),
  name: z.string().max(200).optional()
});
export type CreateSketchVersionInput = z.infer<typeof createSketchVersionInput>;

export const restoreSketchVersionInput = z.object({
  id: z.string(),
  version: z.number().int()
});
export type RestoreSketchVersionInput = z.infer<
  typeof restoreSketchVersionInput
>;

export const deleteSketchVersionInput = z.object({
  id: z.string(),
  version: z.number().int()
});
export type DeleteSketchVersionInput = z.infer<typeof deleteSketchVersionInput>;

// ── Layer raster payload codec ─────────────────────────────────────────────

/**
 * A layer's `data` field carries `ntlayer:<base64 JSON>` — the image (a data
 * URL, an `asset://` locator, or an http(s) URL) plus the bounds it occupies
 * on the canvas. It lives here because four surfaces read and write it: the
 * editor's serializer, the canvas runtime, the `nodetool.image` sketch nodes,
 * and the headless `edit_sketch` capability. A format they each re-derived is
 * a format they can each get subtly wrong.
 */
export const SERIALIZED_LAYER_DATA_PREFIX = "ntlayer:";

export interface SketchLayerBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SerializedSketchLayerData {
  version: 1;
  image: string | null;
  bounds: SketchLayerBounds;
}

/**
 * Base64 of a UTF-8 string. `btoa`/`atob` are globals in Node and in the
 * browser, and the byte dance around them is what keeps a non-Latin-1
 * character from throwing.
 */
function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** Inverse of {@link toBase64}. */
function fromBase64(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/** Encode a layer image plus its canvas bounds into the `data` field. */
export function encodeSketchLayerData(
  image: string | null,
  bounds: SketchLayerBounds
): string {
  const payload: SerializedSketchLayerData = { version: 1, image, bounds };
  return `${SERIALIZED_LAYER_DATA_PREFIX}${toBase64(JSON.stringify(payload))}`;
}

const numberOr = (value: unknown, fallback: number): number =>
  isNumber(value) && Number.isFinite(value) ? value : fallback;

/**
 * Decode a layer `data` field. Anything without the prefix is a legacy bare
 * image (a data URL or a locator) and is returned as the image with the
 * fallback bounds, which is what every reader did before the envelope existed.
 */
export function decodeSketchLayerData(
  data: string | null | undefined,
  fallbackWidth: number,
  fallbackHeight: number
): { image: string | null; bounds: SketchLayerBounds } {
  const fallbackBounds: SketchLayerBounds = {
    x: 0,
    y: 0,
    width: fallbackWidth,
    height: fallbackHeight
  };
  if (!data) {
    return { image: null, bounds: fallbackBounds };
  }
  if (!data.startsWith(SERIALIZED_LAYER_DATA_PREFIX)) {
    return { image: data, bounds: fallbackBounds };
  }
  try {
    const decoded: unknown = JSON.parse(
      fromBase64(data.slice(SERIALIZED_LAYER_DATA_PREFIX.length))
    );
    const payload = (decoded ?? {}) as Partial<SerializedSketchLayerData>;
    const bounds = payload.bounds;
    return {
      image: isString(payload.image) ? payload.image : null,
      bounds: {
        x: numberOr(bounds?.x, fallbackBounds.x),
        y: numberOr(bounds?.y, fallbackBounds.y),
        width: numberOr(bounds?.width, fallbackBounds.width),
        height: numberOr(bounds?.height, fallbackBounds.height)
      }
    };
  } catch {
    return { image: data, bounds: fallbackBounds };
  }
}
