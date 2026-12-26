import { loadPackageAssetJson } from "@nodetool-ai/config";
import { loadCatalog, type Catalog } from "@nodetool-ai/presets";
/**
 * Storyboard nodes — a persisted board as a graph value.
 *
 * A director approves one board in the editor; a graph then re-runs it for a
 * new product, a new actor, a new SKU. These nodes are that loop: read a board
 * (`LoadStoryboard`, `StoryboardShots`), save one from a Director screenplay
 * (`CreateStoryboard`), derive a copy for a new cast (`RecastStoryboard`),
 * spend on its frames (`RenderStills`, `RenderClips`), and cut it
 * (`AssembleTimeline`). Design:
 * [docs/graph-resources/design.md](../../../../docs/graph-resources/design.md) §4.2.
 *
 * The derivation, the render plan and the render path itself come from
 * `@nodetool-ai/storyboard`, the same functions the agent capabilities and the
 * board editor call, so a board rendered from a graph matches one rendered from
 * chat.
 *
 * **Write contract.** A `StoryboardRef` is read-only unless it carries
 * `writable: true`, and only a node that created or derived the row in this run
 * sets it (`CreateStoryboard`, `RecastStoryboard`). `RenderStills`,
 * `RenderClips` and `AssembleTimeline` refuse a ref without the flag before
 * they read anything, so a picker wired straight into a render node fails
 * before any spend rather than after it.
 */

import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import { isObjectLike, isString } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  isHostError,
  imageModelSupportsTask,
  loadMediaRefBytes,
  probeVideoDurationSeconds,
  rasterizeSvgInput,
  resolveEntities,
  type StoryboardCreate,
  type StoryboardPatch
} from "@nodetool-ai/runtime";
import { parseScreenplay, shotRenderMode } from "@nodetool-ai/protocol";
import type {
  Entity,
  ImageRef,
  InputMode,
  KeyframeVersion,
  OutputCorrelation,
  Shot,
  StoryboardRef,
  VideoRef
} from "@nodetool-ai/protocol";
import type {
  ScriptSection,
  Speaker
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import {
  planShotRenders,
  recastStoryboard,
  renderShots,
  type RecastCastEntry,
  type ShotRenderOutcome,
  type ShotRenderPlan,
  type ShotRenderPlanOptions,
  type StoryboardDocument,
  type StoryboardRenderHost
} from "@nodetool-ai/storyboard";
import {
  applyMeasuredShotClipDurations,
  buildLinkedTimeline,
  buildStoryboardTimeline,
  cloneTimelineForBoard,
  foreignTimelineParts,
  frameSizeForAspect,
  makeSequence,
  refillShotClips,
  scriptLinesById,
  type AssembledTimeline,
  type RetimedShot,
  type ShotRefillInput,
  type TimelineParts,
  type TimelineSequence
} from "@nodetool-ai/timeline";
import { tagAsServer } from "@nodetool-ai/nodes-utils";

const storyboardRefDefault = {
  type: "storyboard",
  id: null,
  data: null
} as const;

/** An unset model selection: the picker's "nothing chosen" value. */
const emptyModel = (type: "image_model" | "video_model") =>
  ({
    type,
    provider: "empty",
    id: "",
    name: "",
    path: null,
    supported_tasks: []
  }) as const;

/** Structural view of the `image_model` / `video_model` prop values. */
interface ModelSelectionLike {
  type?: string;
  provider?: string;
  id?: string;
  supported_tasks?: string[];
}

interface StoryboardRefLike {
  type?: string;
  id?: string | null;
  data?: unknown;
  writable?: boolean;
}

/** What `getStoryboard` / `createStoryboard` answer with (`StoryboardResponse`). */
interface StoryboardRowLike {
  id: string;
  projectId: string;
  name: string;
  document: StoryboardDocument;
  timelineId?: string;
  updatedAt: string;
}

/** What `getScript` answers with, narrowed to what assembly reads. */
interface ScriptRowLike {
  id: string;
  document: { cast: Speaker[]; sections: ScriptSection[] };
}

/**
 * `RecastStoryboard` finds the copy a previous run made by (project,
 * `templateId`, `recastKey`). A host that wires no `listStoryboards` cannot
 * answer that, and `reuse_existing` says so rather than quietly making a
 * second row — and a second bill — on every run.
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  isObjectLike(value);

/** A board row, when a host's answer carries what the node reads off one. */
const asBoardRow = (value: unknown): StoryboardRowLike | null =>
  isRecord(value) && isString(value["id"]) && isRecord(value["document"])
    ? (value as unknown as StoryboardRowLike)
    : null;

/** The board rows a host can list, or null when it cannot list any. */
async function listBoards(
  context: ProcessingContext,
  projectId: string
): Promise<StoryboardRowLike[] | null> {
  try {
    const page = await context.host.db.storyboards.list({ limit: 1000 });
    return page.rows
      .filter((row) => !projectId || row.projectId === projectId)
      .map(asBoardRow)
      .filter((row): row is StoryboardRowLike => row !== null);
  } catch (err) {
    if (isHostError(err) && err.code === "not_granted") return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Board access
// ---------------------------------------------------------------------------

const requireContext = (
  context: ProcessingContext | undefined,
  node: string
): ProcessingContext => {
  if (!context) {
    throw new Error(`${node} requires a processing context`);
  }
  return context;
};

/**
 * The board a ref points at.
 *
 * An inline `data` document is read without touching the database — the shape
 * the debug harness and the node tests use. Anything that writes needs the row,
 * so it calls {@link loadBoardRow} instead.
 */
async function readBoard(
  ref: unknown,
  context: ProcessingContext | undefined,
  node: string
): Promise<StoryboardRowLike> {
  const boardRef = (ref ?? {}) as StoryboardRefLike;
  if (!boardRef.id) {
    if (isRecord(boardRef.data)) {
      return {
        id: "",
        projectId: "default",
        name: "",
        document: boardRef.data as unknown as StoryboardDocument,
        updatedAt: ""
      };
    }
    throw new Error(
      `${node}: storyboard input is empty — connect a Constant Storyboard node and pick a board`
    );
  }
  const ctx = requireContext(context, node);
  const row = asBoardRow(await ctx.host.db.storyboards.get(boardRef.id));
  if (!row) {
    throw new Error(`${node}: storyboard not found: ${boardRef.id}`);
  }
  return row;
}

/** The persisted row a write needs; an inline document is not one. */
async function loadBoardRow(
  ref: unknown,
  context: ProcessingContext | undefined,
  node: string
): Promise<{ row: StoryboardRowLike; context: ProcessingContext }> {
  const ctx = requireContext(context, node);
  const row = await readBoard(ref, ctx, node);
  if (!row.id) {
    throw new Error(
      `${node}: an inline storyboard document has no row to write to. Pick a persisted board.`
    );
  }
  return { row, context: ctx };
}

/**
 * Refuse a board this run did not derive.
 *
 * The question is the flag on the ref, never whether a derived row happens to
 * exist: a first run has no copies yet, and a copy picked from the library is
 * as approved as the template it came from. Checked before the board is read,
 * so a miswire costs nothing.
 */
function requireWritable(
  ref: unknown,
  allowWrites: boolean,
  node: string
): void {
  if (allowWrites) return;
  const boardRef = (ref ?? {}) as StoryboardRefLike;
  if (boardRef.writable === true) return;
  throw new Error(
    `${node} will not write a storyboard this run did not derive. Feed it the board from RecastStoryboard, or turn on allow_writes to render the board you picked.`
  );
}

/** The ref this run may keep writing to. */
const writableRef = (id: string): StoryboardRef => ({
  type: "storyboard",
  id,
  writable: true
});

/** The board's cast, read from the library. */
async function loadBoardEntities(
  context: ProcessingContext,
  doc: StoryboardDocument
): Promise<Entity[]> {
  const ids = doc.entityIds ?? [];
  if (ids.length === 0 || !context.hasModelInterface("getEntity")) return [];
  const loaded = await Promise.all(ids.map((id) => context.getEntity(id)));
  return loaded.filter((entity): entity is Entity => !!entity);
}

/**
 * Plan options from a node's model override. Both stills and clips compile a
 * shot's look and camera presets, so both carry the preset catalog.
 */
function presetCatalog(): Catalog {
  return loadCatalog(() => loadPackageAssetJson(
    { pkg: "@nodetool-ai/presets", path: "preset-catalog.json" }, import.meta.url
  ));
}

/**
 * Keeps only the preset ids the catalog knows, of the kind the field holds.
 * A Director screenplay is model output and the model is never shown the
 * catalog, so it can name a look or camera preset that does not exist (the
 * fake provider writes "fake"). Rendering such a board failed every still
 * with "Unknown preset"; dropping the id renders the shot without it.
 */
function knownPresetIds(
  ids: readonly string[] | undefined,
  kind: "look" | "camera",
  catalog: Catalog
): string[] | undefined {
  if (ids === undefined) return undefined;
  const kept = ids.filter((id) => catalog.getPreset(id)?.kind === kind);
  return kept.length > 0 ? kept : undefined;
}

function dropUnknownPresets<T extends Shot>(shot: T, catalog: Catalog): T {
  const next = { ...shot };
  const look = knownPresetIds(shot.look_preset_ids, "look", catalog);
  if (look) next.look_preset_ids = look;
  else delete next.look_preset_ids;
  if (shot.camera?.preset_ids !== undefined) {
    const camera = { ...shot.camera };
    const ids = knownPresetIds(camera.preset_ids, "camera", catalog);
    if (ids) camera.preset_ids = ids;
    else delete camera.preset_ids;
    next.camera = camera;
  }
  return next;
}

function modelOverrides(model: ModelSelectionLike): ShotRenderPlanOptions {
  const options: ShotRenderPlanOptions = {
    presetCatalog: presetCatalog()
  };
  if (model.provider && model.provider !== "empty") {
    options.provider = model.provider;
  }
  if (model.id) {
    options.model = model.id;
    if (model.supported_tasks?.length) {
      options.supportedTasks = model.supported_tasks;
    }
  }
  return options;
}

function requirePlanModel(plan: ShotRenderPlan): void {
  if (!plan.model.provider || !plan.model.model) {
    throw new Error(
      `No ${plan.kind === "keyframe" ? "still" : "clip"} model is set for shot ${plan.shotId}. Set one on the shot or board, or wire the node's model input (find_model lists the choices).`
    );
  }
}

async function validateClipModels(
  context: ProcessingContext,
  plans: ShotRenderPlan[]
): Promise<void> {
  const groups = new Map<string, ShotRenderPlan[]>();
  for (const plan of plans) {
    requirePlanModel(plan);
    if (plan.preflightError) {
      continue;
    }
    const key = JSON.stringify([plan.model.provider, plan.model.model]);
    const group = groups.get(key) ?? [];
    group.push(plan);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const model = group[0].model;
    const requiredTasks = [...new Set(group.map((plan) =>
      plan.mode === "direct" ? "text_to_video" : plan.mode === "reference" ? "reference_to_video" : "image_to_video"
    ))];
    let supportedTasks = model.supportedTasks;
    try {
      const provider = await context.getProvider(model.provider);
      const discovered = await provider.getAvailableVideoModels();
      supportedTasks =
        discovered.find((entry) => entry.id === model.model)?.supportedTasks ??
        supportedTasks;
    } catch (error) {
      if (requiredTasks.length > 1) {
        throw new Error(
          `Could not verify video model ${model.provider}/${model.model} against the selected mixed shot modes before rendering.`,
          { cause: error }
        );
      }
    }
    if (requiredTasks.length > 1 && !supportedTasks?.length) {
      throw new Error(`Could not verify video model ${model.provider}/${model.model} against the selected mixed shot modes before rendering.`);
    }
    if (supportedTasks && requiredTasks.some((task) => !supportedTasks.includes(task))) {
      throw new Error(`Video model ${model.provider}/${model.model} does not support every shot mode in the selected batch. Required capabilities: ${requiredTasks.join(", ")}.`);
    }
  }
}

/**
 * The render path's host seam (`renderShots` in `@nodetool-ai/storyboard`).
 *
 * The same four operations the agent capability implements, over the context's
 * model interfaces instead of the model classes — one render path, whether the
 * board is rendered from a graph or from chat.
 *
 * `videoDurationSeconds` is absent here because render-time MP4 inspection is
 * owned by the agent package. AssembleTimeline probes the persisted media
 * independently, so graph-rendered clips still use their delivered length.
 */
function renderHost(context: ProcessingContext): StoryboardRenderHost {
  return {
    runGeneration: async (request) => {
      const result = await context.runGeneration({
        id: request.id,
        provider: request.provider,
        capability: request.capability,
        model: request.model,
        params: request.params,
        origin: { surface: "workflow" },
        persist: request.persist,
        destination: request.destination
      });
      return { output: result.output, assets: result.assets };
    },
    getStoryboard: async (id) => {
      const row = asBoardRow(await context.host.db.storyboards.get(id));
      return row ? { document: row.document, updatedAt: row.updatedAt } : null;
    },
    updateStoryboard: async ({ id, document, baseUpdatedAt }) => {
      try {
        const saved = await context.host.db.storyboards.update(id, {
          document: document as unknown as StoryboardPatch["document"],
          baseUpdatedAt
        });
        return { document, updatedAt: saved.updatedAt };
      } catch (err) {
        if (
          isHostError(err) &&
          (err.code === "conflict" || err.code === "not_found")
        ) {
          return null;
        }
        throw err;
      }
    },
    // Video models take raster frames, so an SVG still is rendered to PNG.
    loadMedia: async (ref: KeyframeVersion | ImageRef) => {
      const bytes = await loadMediaRefBytes(ref, context);
      return bytes ? rasterizeSvgInput(bytes) : bytes;
    }
  };
}

// ---------------------------------------------------------------------------
// Shot selection
// ---------------------------------------------------------------------------

/** `targets` as the plan reads it: undefined means every shot. */
const asTargets = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const targets = value.map((entry) => String(entry).trim()).filter(Boolean);
  return targets.length > 0 ? targets : undefined;
};

const orderedShots = (doc: StoryboardDocument): Shot[] =>
  [...doc.shots].sort((a, b) => a.index - b.index);

const imageRefOf = (outcome: ShotRenderOutcome): ImageRef => ({
  type: "image",
  uri: outcome.assetUri ?? "",
  asset_id: outcome.assetId ?? null
});

const videoRefOf = (outcome: ShotRenderOutcome): VideoRef => ({
  type: "video",
  uri: outcome.assetUri ?? "",
  asset_id: outcome.assetId ?? null
});

interface RenderSelection {
  plans: ShotRenderPlan[];
  skipped: string[];
}

/** The shots that already carry a take of this kind. */
const shotsWithVersion = (
  doc: StoryboardDocument,
  kind: "keyframe" | "clip"
): Set<string> =>
  new Set(
    doc.shots
      .filter((shot) => (kind === "keyframe" ? !!shot.keyframe : !!shot.clip))
      .map((shot) => shot.id)
  );

/**
 * Drop the plans a gate refuses, keeping the shot ids each gate skipped.
 *
 * `onlyStale` skips a shot the board would render exactly as it already did —
 * which is a question only a shot that *has* a take can answer, so `rendered`
 * bounds it. A never-rendered shot reads `fresh` on the plan (nothing recorded
 * is nothing to be out of date with) and must still be rendered.
 *
 * `max_shots` truncates rather than failing: the cap is a spend gate, and a
 * board bigger than the cap renders its first N and says which it left, rather
 * than refusing the run (design §1, P4).
 */
function applyGates(
  plans: ShotRenderPlan[],
  gates: {
    onlyStale: boolean;
    rendered: ReadonlySet<string>;
    skipShotIds?: ReadonlySet<string>;
    maxShots: number;
  }
): RenderSelection {
  const skipped: string[] = [];
  let kept = plans;
  const refused = gates.skipShotIds;
  if (refused && refused.size > 0) {
    skipped.push(
      ...kept.filter((plan) => refused.has(plan.shotId)).map((plan) => plan.shotId)
    );
    kept = kept.filter((plan) => !refused.has(plan.shotId));
  }
  if (gates.onlyStale) {
    const current = (plan: ShotRenderPlan): boolean =>
      plan.fresh && gates.rendered.has(plan.shotId);
    skipped.push(...kept.filter(current).map((plan) => plan.shotId));
    kept = kept.filter((plan) => !current(plan));
  }
  const limit = Math.max(0, Math.floor(gates.maxShots));
  if (kept.length > limit) {
    skipped.push(...kept.slice(limit).map((plan) => plan.shotId));
    kept = kept.slice(0, limit);
  }
  return { plans: kept, skipped };
}

const clampConcurrency = (value: unknown): number => {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 8);
};

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await task(items[index]);
      }
    }
  );
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// LoadStoryboard
// ---------------------------------------------------------------------------

type LoadStoryboardOutputs = {
  storyboard: StoryboardRef;
  shots: Shot[];
  entities: Entity[];
  style: string;
  aspect_ratio: string;
  name: string;
  image_model: Record<string, unknown> | null;
  video_model: Record<string, unknown> | null;
  shot_count: number;
};

export class LoadStoryboardNode extends BaseNode {
  static readonly nodeType = "nodetool.storyboard.LoadStoryboard";
  static readonly title = "Load Storyboard";
  // Replaced by nodetool.constant.Storyboard. Kept registered so saved
  // graphs run, hidden because no other node yet reads a board's cast,
  // style and models.
  static readonly hidden = true;
  static readonly replacedBy = "nodetool.constant.Storyboard";
  static readonly description =
    "Read a persisted storyboard's shots, cast and settings.\n    storyboard, board, shots, entities, load\n\n    Use cases:\n    - Feed a board's shots into a batch\n    - Read the cast a board was directed with\n    - Branch a workflow on a board's shot count";
  static readonly metadataOutputTypes = {
    storyboard: "storyboard",
    shots: "list[dict]",
    entities: "list[entity]",
    style: "str",
    aspect_ratio: "str",
    name: "str",
    image_model: "image_model",
    video_model: "video_model",
    shot_count: "int"
  };
  static readonly inlineFields = ["storyboard"];
  static readonly inputFields = [];

  @prop({
    type: "storyboard",
    default: storyboardRefDefault,
    title: "Storyboard",
    description: "The board to read."
  })
  declare storyboard: StoryboardRef;

  async process(context?: ProcessingContext): Promise<LoadStoryboardOutputs> {
    const row = await readBoard(this.storyboard, context, "LoadStoryboard");
    const doc = row.document;
    const shots = orderedShots(doc);
    const entities = context ? await loadBoardEntities(context, doc) : [];
    // The ref passes through as it arrived: reading a board never earns the
    // right to write it (write contract, design §4.2).
    return {
      storyboard: { type: "storyboard", id: row.id || null },
      shots,
      entities,
      style: doc.style ?? "",
      aspect_ratio: doc.aspectRatio || "16:9",
      name: row.name,
      image_model: doc.imageModel ?? null,
      video_model: doc.videoModel ?? null,
      shot_count: shots.length
    };
  }
}

// ---------------------------------------------------------------------------
// StoryboardShots
// ---------------------------------------------------------------------------

type StoryboardShotsStreamOutputs = {
  shot: Shot | null;
  index: number | null;
  slug: string | null;
  keyframe: ImageRef | null;
  clip: VideoRef | null;
  output?: Shot[];
};

export class StoryboardShotsNode extends BaseNode {
  static readonly nodeType = "nodetool.storyboard.StoryboardShots";
  static readonly title = "Storyboard Shots";
  static readonly description =
    "Fan a persisted storyboard out into one message per shot, with its rendered still and clip.\n    storyboard, shots, iterate, keyframe, clip\n\n    Use cases:\n    - Driving a per-shot pipeline from an approved board\n    - Collecting a board's stills or clips downstream\n    - Iterating over shots without re-directing them";
  static readonly metadataOutputTypes = {
    shot: "dict",
    index: "int",
    slug: "str",
    keyframe: "image",
    clip: "video",
    output: "list[dict]"
  };
  static readonly inlineFields = ["storyboard"];
  static readonly inputFields = [];

  // Emit per-shot output_updates even when the handles are wired onward, so
  // the node shows shots as they stream regardless of downstream connections.
  static readonly alwaysEmitOutputUpdates = true;

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation = {
    shot: { kind: "iteration", source: "__execution__", group: "items" },
    index: { kind: "iteration", source: "__execution__", group: "items" },
    slug: { kind: "iteration", source: "__execution__", group: "items" },
    keyframe: { kind: "iteration", source: "__execution__", group: "items" },
    clip: { kind: "iteration", source: "__execution__", group: "items" },
    output: { kind: "single", source: "__execution__" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "storyboard",
    default: storyboardRefDefault,
    title: "Storyboard",
    description: "The board whose shots to stream."
  })
  declare storyboard: StoryboardRef;

  async process(context?: ProcessingContext): Promise<{ output: Shot[] }> {
    const shots: Shot[] = [];
    for await (const chunk of this.genProcess(context)) {
      if (chunk.shot) shots.push(chunk.shot);
    }
    return { output: shots };
  }

  async *genProcess(
    context?: ProcessingContext
  ): AsyncGenerator<StoryboardShotsStreamOutputs> {
    const row = await readBoard(this.storyboard, context, "StoryboardShots");
    const shots = orderedShots(row.document);
    for (const shot of shots) {
      yield {
        shot,
        index: shot.index,
        slug: shot.slug ?? "",
        keyframe: shot.keyframe
          ? {
              type: "image",
              uri: shot.keyframe.uri ?? "",
              asset_id: shot.keyframe.asset_id ?? null
            }
          : null,
        clip: shot.clip
          ? {
              type: "video",
              uri: shot.clip.uri ?? "",
              asset_id: shot.clip.asset_id ?? null
            }
          : null
      };
    }
    yield {
      shot: null,
      index: null,
      slug: null,
      keyframe: null,
      clip: null,
      output: shots
    };
  }
}

// ---------------------------------------------------------------------------
// CreateStoryboard
// ---------------------------------------------------------------------------

type CreateStoryboardOutputs = {
  storyboard: StoryboardRef;
  shots: Shot[];
  shot_count: number;
  created: boolean;
};

/**
 * The `recastKey` a board made by {@link CreateStoryboardNode} carries.
 *
 * `recastKey` exists so a re-run finds the row it made last time. A created
 * board has no template, so the key is the node's own identity: the name. It
 * also keeps a hand-made board with the same name out of reach, since only a
 * board this node stamped matches.
 */
const createdBoardKey = (name: string): string => `created:${name}`;

export class CreateStoryboardNode extends BaseNode {
  static readonly nodeType = "nodetool.storyboard.CreateStoryboard";
  static readonly title = "Create Storyboard";
  static readonly description =
    "Save a Director screenplay as a storyboard you can open, edit and render.\n    storyboard, create, screenplay, director, shots, board\n\n    Use cases:\n    - Turning a brief into a board: Director -> Create Storyboard -> Render Stills\n    - Handing a generated shot list to a person for review in the board editor\n    - Casting library entities into a new board";
  static readonly metadataOutputTypes = {
    storyboard: "storyboard",
    shots: "list[dict]",
    shot_count: "int",
    created: "bool"
  };
  static readonly inputFields = ["screenplay", "cast"];

  @prop({
    type: "dict",
    default: {},
    title: "Screenplay",
    description: "The screenplay to save, usually from the Director node."
  })
  declare screenplay: Record<string, unknown>;

  @prop({
    type: "str",
    default: "",
    title: "Name",
    description:
      "Board name. Defaults to the screenplay's title. With reuse_existing it is also the board's identity across runs."
  })
  declare name: string;

  @prop({
    type: "str",
    default: "",
    title: "Brief",
    description: "The brief the board was directed from, shown in the board editor."
  })
  declare brief: string;

  @prop({
    type: "list[entity]",
    default: [],
    title: "Cast",
    description:
      "Library entities the board's shots are seasoned with. A shot that names an entity gets its descriptor and reference image when rendered."
  })
  declare cast: unknown[];

  @prop({
    type: "image_model",
    default: emptyModel("image_model"),
    title: "Image Model",
    description: "The board's still model. Render Stills uses it unless its own input overrides it."
  })
  declare image_model: ModelSelectionLike;

  @prop({
    type: "video_model",
    default: emptyModel("video_model"),
    title: "Video Model",
    description: "The board's clip model. Render Clips uses it unless its own input overrides it."
  })
  declare video_model: ModelSelectionLike;

  @prop({
    type: "str",
    default: "",
    title: "Project",
    description: "Project to create the board in. Empty uses the default project."
  })
  declare project: string;

  @prop({
    type: "bool",
    default: true,
    title: "Reuse Existing",
    description:
      "Return the board this node made under the same name last run instead of creating another, so a re-run renders only what is stale."
  })
  declare reuse_existing: boolean;

  async process(context?: ProcessingContext): Promise<CreateStoryboardOutputs> {
    const ctx = requireContext(context, "CreateStoryboard");
    const raw = isRecord(this.screenplay) ? this.screenplay : {};
    const rawShots = Array.isArray(raw["shots"]) ? raw["shots"] : [];
    if (rawShots.length === 0) {
      throw new Error(
        "CreateStoryboard: the screenplay has no shots. Connect a Director node's screenplay output."
      );
    }
    const screenplay = parseScreenplay(raw, { shotCount: rawShots.length });
    const name = String(this.name ?? "").trim() || screenplay.title;
    const projectId = String(this.project ?? "").trim() || ctx.projectId || "default";
    const key = createdBoardKey(name);

    if (this.reuse_existing) {
      const boards = await listBoards(ctx, projectId);
      if (boards === null) {
        throw new Error(
          "CreateStoryboard: this host cannot look up the board a previous run made, so reuse_existing would create a new board every run. Turn reuse_existing off."
        );
      }
      const existing = boards.find(
        (board) => board.document.recastKey === key && !board.document.templateId
      );
      if (existing) {
        const shots = orderedShots(existing.document);
        return {
          storyboard: writableRef(existing.id),
          shots,
          shot_count: shots.length,
          created: false
        };
      }
    }

    const cast = await resolveEntities(this.cast, ctx);
    const catalog = presetCatalog();
    const shots = screenplay.shots.map((entry, index) => ({
      ...dropUnknownPresets(entry, catalog),
      index
    }));
    const document: StoryboardDocument = {
      screenplay: { ...screenplay, shots },
      shots,
      brief: String(this.brief ?? "").trim() || screenplay.logline || "",
      style: screenplay.style_bible ?? "",
      entityIds: cast.map((entity) => entity.id).filter(Boolean),
      aspectRatio: screenplay.aspect_ratio || "16:9",
      setupStage: "done",
      genre: screenplay.genre ?? "",
      directorModel: null,
      imageModel: selectedModel(this.image_model),
      videoModel: selectedModel(this.video_model),
      templateId: null,
      recastKey: key
    };
    const saved = asBoardRow(
      await ctx.host.db.storyboards.create({
        name,
        document: document as unknown as StoryboardCreate["document"]
      })
    );
    if (!saved) {
      throw new Error(`CreateStoryboard: could not save storyboard ${name}.`);
    }
    return {
      storyboard: writableRef(saved.id),
      shots,
      shot_count: shots.length,
      created: true
    };
  }
}

/** A model prop as the board stores it: null when nothing is selected. */
function selectedModel(
  model: ModelSelectionLike | null | undefined
): Record<string, unknown> | null {
  if (!model || !model.id || !model.provider || model.provider === "empty") {
    return null;
  }
  return { ...model };
}

// ---------------------------------------------------------------------------
// RecastStoryboard
// ---------------------------------------------------------------------------

type RecastStoryboardOutputs = {
  storyboard: StoryboardRef;
  invalidated: string[];
  kept: string[];
};

export class RecastStoryboardNode extends BaseNode {
  static readonly nodeType = "nodetool.storyboard.RecastStoryboard";
  static readonly title = "Recast Storyboard";
  static readonly description =
    "Copy an approved storyboard onto a new cast, keeping every frame whose prompt did not change.\n    storyboard, recast, variant, batch, entities\n\n    Use cases:\n    - Re-running an approved board for another product\n    - Swapping the actor or location in a template\n    - Producing one variant per SKU without re-directing";
  static readonly metadataOutputTypes = {
    storyboard: "storyboard",
    invalidated: "list[str]",
    kept: "list[str]"
  };
  static readonly inlineFields = ["storyboard"];
  static readonly inputFields = ["cast"];

  @prop({
    type: "storyboard",
    default: storyboardRefDefault,
    title: "Storyboard",
    description: "The template board to copy. It is never written."
  })
  declare storyboard: StoryboardRef;

  @prop({
    type: "list[entity]",
    default: [],
    title: "Cast",
    description:
      "Entities to put in the copy. Each replaces the board entity named in `replaces`, or the board's single entity of the same kind."
  })
  declare cast: unknown[];

  @prop({
    type: "list[str]",
    default: [],
    title: "Replaces",
    description:
      "Board entity id or name each cast member stands in for, in cast order. Leave an entry empty to infer it from the entity's kind."
  })
  declare replaces: string[];

  @prop({
    type: "str",
    default: "",
    title: "Name",
    description: "Name for the copy. Defaults to the template's name plus the new cast."
  })
  declare name: string;

  @prop({
    type: "bool",
    default: true,
    title: "Reuse Existing",
    description:
      "Re-derive the copy this mapping made last time instead of creating a second one, so a re-run pays only for what changed."
  })
  declare reuse_existing: boolean;

  async process(
    context?: ProcessingContext
  ): Promise<RecastStoryboardOutputs> {
    const { row, context: ctx } = await loadBoardRow(
      this.storyboard,
      context,
      "RecastStoryboard"
    );
    const doc = row.document;
    const entities = await resolveEntities(this.cast, ctx);
    if (entities.length === 0) {
      throw new Error(
        "RecastStoryboard: cast is empty — connect the entities that replace the template's."
      );
    }
    const replaces = Array.isArray(this.replaces) ? this.replaces : [];
    const cast: RecastCastEntry[] = entities.map((entity, index) => {
      const target = String(replaces[index] ?? "").trim();
      return target ? { entity, replaces: target } : { entity };
    });
    const boardEntities = await loadBoardEntities(ctx, doc);

    // The mapping this cast resolves to. `recastKey` depends on which board
    // entity each cast member ended up replacing, which only the derivation
    // works out — so the copy is derived once to learn the key, and again
    // against the copy that key finds. Both passes are pure.
    const probe = recastStoryboard({
      document: doc,
      sourceId: row.id,
      boardEntities,
      cast
    });
    const existing = this.reuse_existing
      ? await this.findExisting(ctx, row, probe.recastKey)
      : null;

    const result = existing
      ? recastStoryboard({
          document: doc,
          sourceId: row.id,
          boardEntities,
          cast,
          existing: existing.document
        })
      : probe;

    const name = this.copyName(row, result.substitutions.map((s) => s.to));
    const saved = asBoardRow(
      existing
        ? await ctx.host.db.storyboards.update(existing.id, {
            document: result.document as unknown as StoryboardPatch["document"]
          })
        : await ctx.host.db.storyboards.create({
            name,
            document: result.document as unknown as StoryboardCreate["document"]
          })
    );
    if (!saved) {
      throw new Error(
        `RecastStoryboard: could not save the copy of ${row.name || row.id}.`
      );
    }

    return {
      storyboard: writableRef(saved.id),
      invalidated: result.invalidatedShotIds,
      kept: result.keptShotIds
    };
  }

  /**
   * The copy this mapping made last time, when the host can look one up.
   *
   * The scoped lookup asks for that one row; the listing fallback scans what a
   * host that wires no scoped lookup can answer with, which is a window of the
   * most recently updated boards — enough for a handful of variants, not for a
   * catalog whose copies fall out of it.
   */
  private async findExisting(
    context: ProcessingContext,
    row: StoryboardRowLike,
    recastKey: string
  ): Promise<StoryboardRowLike | null> {
    try {
      const page = await context.host.db.storyboards.list({
        recastOf: { templateId: row.id, recastKey }
      });
      const match = page.rows.find((board) => board.id !== row.id);
      return match ? asBoardRow(match) : null;
    } catch (err) {
      if (isHostError(err) && err.code === "not_granted") {
        throw new Error(
          "RecastStoryboard: this host cannot look up the copy a previous run made, so reuse_existing would create a second board (and a second bill) every run. Turn reuse_existing off to make a fresh copy each time."
        );
      }
      throw err;
    }
  }

  private copyName(row: StoryboardRowLike, cast: readonly Entity[]): string {
    const given = String(this.name ?? "").trim();
    if (given) return given;
    const names = cast.map((entity) => entity.name).filter(Boolean);
    const base = row.name || "Storyboard";
    return names.length > 0 ? `${base} — ${names.join(", ")}` : `${base} (recast)`;
  }
}

// ---------------------------------------------------------------------------
// RenderStills / RenderClips
// ---------------------------------------------------------------------------

type RenderStillsOutputs = {
  storyboard: StoryboardRef;
  keyframes: ImageRef[];
  rendered: string[];
  skipped: string[];
  failed: string[];
};

export class RenderStillsNode extends BaseNode {
  static readonly nodeType = "nodetool.storyboard.RenderStills";
  static readonly title = "Render Stills";
  static readonly description =
    "Render the keyframe of every stale shot on a storyboard and save it onto the board.\n    storyboard, keyframe, still, render, batch\n\n    Use cases:\n    - Filling a recast board's frames before the clips\n    - Re-rendering only the shots a template edit changed\n    - Stopping a batch at the stills to review the spend";
  static readonly metadataOutputTypes = {
    storyboard: "storyboard",
    keyframes: "list[image]",
    rendered: "list[str]",
    skipped: "list[str]",
    failed: "list[str]"
  };
  static readonly inlineFields = ["storyboard"];
  static readonly inputFields = ["targets"];

  @prop({
    type: "storyboard",
    default: storyboardRefDefault,
    title: "Storyboard",
    description: "The board whose stills to render."
  })
  declare storyboard: StoryboardRef;

  @prop({
    type: "list[str]",
    default: [],
    title: "Targets",
    description:
      "Shot ids, indices or slugs to render. Empty renders every shot the gates allow."
  })
  declare targets: string[];

  @prop({
    type: "int",
    default: 24,
    title: "Max Shots",
    description:
      "Most shots this call renders. The rest are reported as skipped, not rendered.",
    min: 1,
    max: 200
  })
  declare max_shots: number;

  @prop({
    type: "int",
    default: 2,
    title: "Concurrency",
    description: "Renders in flight at once.",
    min: 1,
    max: 8
  })
  declare concurrency: number;

  @prop({
    type: "bool",
    default: true,
    title: "Only Stale",
    description:
      "Skip a shot whose still already matches what the board would render."
  })
  declare only_stale: boolean;

  @prop({
    type: "image_model",
    default: emptyModel("image_model"),
    title: "Image Model",
    description: "Overrides the board's still model for this call."
  })
  declare image_model: ModelSelectionLike;

  @prop({
    type: "bool",
    default: false,
    title: "Allow Writes",
    description:
      "Render the board as it was picked, rather than only one this run derived."
  })
  declare allow_writes: boolean;

  async process(context?: ProcessingContext): Promise<RenderStillsOutputs> {
    requireWritable(this.storyboard, this.allow_writes, "RenderStills");
    const { row, context: ctx } = await loadBoardRow(
      this.storyboard,
      context,
      "RenderStills"
    );
    const doc = row.document;
    const entities = await loadBoardEntities(ctx, doc);
    const targets = asTargets(this.targets);
    const options = modelOverrides(this.image_model);
    const plans = planShotRenders(doc, entities, "keyframe", targets, options);
    // A direct-mode shot renders its clip from the prompt and needs no still —
    // unless it was named, where a board frame to look at is worth having.
    const direct = new Set(
      targets
        ? []
        : doc.shots
            .filter((shot) => shotRenderMode(shot) === "direct")
            .map((shot) => shot.id)
    );
    const selection = applyGates(plans, {
      onlyStale: this.only_stale,
      rendered: shotsWithVersion(doc, "keyframe"),
      skipShotIds: direct,
      maxShots: this.max_shots
    });
    for (const plan of selection.plans) {
      requirePlanModel(plan);
      plan.stillModelTakesImages = await imageModelSupportsTask(
        ctx,
        plan.model,
        "image_to_image",
        plan.model.supportedTasks
      );
    }
    const outcomes = await renderShots(
      renderHost(ctx),
      { id: row.id },
      selection.plans,
      {
        concurrency: clampConcurrency(this.concurrency)
      }
    );

    return {
      storyboard: writableRef(row.id),
      keyframes: outcomes.filter((o) => o.ok).map(imageRefOf),
      rendered: outcomes.filter((o) => o.ok).map((o) => o.shotId),
      skipped: selection.skipped,
      failed: outcomes.filter((o) => !o.ok).map((o) => o.shotId)
    };
  }
}

type RenderClipsOutputs = {
  storyboard: StoryboardRef;
  clips: VideoRef[];
  rendered: string[];
  skipped: string[];
  failed: string[];
};

export class RenderClipsNode extends BaseNode {
  static readonly nodeType = "nodetool.storyboard.RenderClips";
  static readonly title = "Render Clips";
  static readonly description =
    "Animate every stale shot on a storyboard and save the clip onto the board.\n    storyboard, clip, video, render, batch\n\n    Use cases:\n    - Turning approved stills into shots\n    - Re-rendering only the clips a recast invalidated\n    - Bounding what one run spends on video";
  static readonly metadataOutputTypes = {
    storyboard: "storyboard",
    clips: "list[video]",
    rendered: "list[str]",
    skipped: "list[str]",
    failed: "list[str]"
  };
  static readonly inlineFields = ["storyboard"];
  static readonly inputFields = ["targets"];

  @prop({
    type: "storyboard",
    default: storyboardRefDefault,
    title: "Storyboard",
    description: "The board whose clips to render."
  })
  declare storyboard: StoryboardRef;

  @prop({
    type: "list[str]",
    default: [],
    title: "Targets",
    description:
      "Shot ids, indices or slugs to render. Empty renders every shot the gates allow."
  })
  declare targets: string[];

  @prop({
    type: "int",
    default: 8,
    title: "Max Shots",
    description:
      "Most shots this call renders. The rest are reported as skipped, not rendered.",
    min: 1,
    max: 100
  })
  declare max_shots: number;

  @prop({
    type: "bool",
    default: true,
    title: "Require Keyframe",
    description:
      "Skip a keyframe-mode shot that has no selected still, instead of spending on a clip with nothing to animate."
  })
  declare require_keyframe: boolean;

  @prop({
    type: "int",
    default: 1,
    title: "Concurrency",
    description: "Renders in flight at once.",
    min: 1,
    max: 8
  })
  declare concurrency: number;

  @prop({
    type: "bool",
    default: true,
    title: "Only Stale",
    description:
      "Skip a shot whose clip already matches what the board would render."
  })
  declare only_stale: boolean;

  @prop({
    type: "video_model",
    default: emptyModel("video_model"),
    title: "Video Model",
    description: "Overrides the board's clip model for this call."
  })
  declare video_model: ModelSelectionLike;

  @prop({
    type: "bool",
    default: false,
    title: "Allow Writes",
    description:
      "Render the board as it was picked, rather than only one this run derived."
  })
  declare allow_writes: boolean;

  async process(context?: ProcessingContext): Promise<RenderClipsOutputs> {
    requireWritable(this.storyboard, this.allow_writes, "RenderClips");
    const { row, context: ctx } = await loadBoardRow(
      this.storyboard,
      context,
      "RenderClips"
    );
    const doc = row.document;
    const entities = await loadBoardEntities(ctx, doc);
    const targets = asTargets(this.targets);
    // A linked board times its shots from the words they cover, so a clip is
    // rendered long enough to hold its voiceover.
    const script = await loadLinkedScript(ctx, doc);
    const options: ShotRenderPlanOptions = {
      ...modelOverrides(this.video_model),
      scriptLines: scriptLinesById(script?.document.sections ?? [])
    };
    const plans = planShotRenders(doc, entities, "clip", targets, options);
    // A shot whose picture is a window into another's clip has nothing of its
    // own to render, and a keyframe-mode shot with no still has nothing to
    // animate — refusing that one is what `require_keyframe` buys.
    const covered = new Set(
      doc.shots.filter((shot) => shot.covered_by?.shot_id).map((shot) => shot.id)
    );
    const unrenderable = new Set([
      ...covered,
      ...(this.require_keyframe
        ? plans
            .filter((plan) => plan.mode === "keyframe" && !plan.sourceKeyframe)
            .map((plan) => plan.shotId)
        : [])
    ]);
    const selection = applyGates(plans, {
      onlyStale: this.only_stale,
      rendered: shotsWithVersion(doc, "clip"),
      skipShotIds: unrenderable,
      maxShots: this.max_shots
    });
    await validateClipModels(ctx, selection.plans);
    const outcomes = await renderShots(
      renderHost(ctx),
      { id: row.id },
      selection.plans,
      { concurrency: clampConcurrency(this.concurrency) }
    );

    return {
      storyboard: writableRef(row.id),
      clips: outcomes.filter((o) => o.ok).map(videoRefOf),
      rendered: outcomes.filter((o) => o.ok).map((o) => o.shotId),
      skipped: selection.skipped,
      failed: outcomes.filter((o) => !o.ok).map((o) => o.shotId)
    };
  }
}

// ---------------------------------------------------------------------------
// AssembleTimeline
// ---------------------------------------------------------------------------

/** The script a board links, when it links one that can still be read. */
async function loadLinkedScript(
  context: ProcessingContext,
  doc: StoryboardDocument
): Promise<ScriptRowLike | null> {
  const scriptId = doc.screenplay?.script_id;
  if (!scriptId || !context.hasModelInterface("getScript")) return null;
  const row = (await context.getScript(scriptId)) as ScriptRowLike | null;
  return row ?? null;
}

type AssembleTimelineOutputs = {
  timeline: { type: "timeline"; id: string };
  skipped_shots: string[];
  retimed: RetimedShot[];
};

export class AssembleTimelineNode extends BaseNode {
  static readonly nodeType = "nodetool.storyboard.AssembleTimeline";
  static readonly title = "Assemble Timeline";
  static readonly description =
    "Cut a storyboard's rendered shots into a timeline, inheriting the template's cut when the board is a copy.\n    storyboard, timeline, assemble, cut, edit\n\n    Use cases:\n    - Turning a finished board into an editable sequence\n    - Giving every recast copy the approved cut, titles and music\n    - Re-cutting a board after re-rendering some shots";
  static readonly metadataOutputTypes = {
    timeline: "timeline",
    skipped_shots: "list[str]",
    retimed: "list[dict]"
  };
  static readonly inlineFields = ["storyboard"];
  static readonly inputFields = [];

  @prop({
    type: "storyboard",
    default: storyboardRefDefault,
    title: "Storyboard",
    description: "The board to cut."
  })
  declare storyboard: StoryboardRef;

  @prop({
    type: "str",
    default: "",
    title: "Name",
    description: "Name for the sequence. Defaults to the board's name."
  })
  declare name: string;

  @prop({
    type: "int",
    default: 30,
    title: "FPS",
    description: "Frame rate of the assembled sequence.",
    min: 1,
    max: 120
  })
  declare fps: number;

  @prop({
    type: "bool",
    default: false,
    title: "Allow Writes",
    description:
      "Cut the board as it was picked, rather than only one this run derived."
  })
  declare allow_writes: boolean;

  async process(
    context?: ProcessingContext
  ): Promise<AssembleTimelineOutputs> {
    requireWritable(this.storyboard, this.allow_writes, "AssembleTimeline");
    const { row, context: ctx } = await loadBoardRow(
      this.storyboard,
      context,
      "AssembleTimeline"
    );
    const doc = row.document;
    const script = await loadLinkedScript(ctx, doc);
    const scriptId = script ? doc.screenplay?.script_id ?? null : null;
    const signal = ctx.signal ?? new AbortController().signal;
    const measurements = await mapWithConcurrency(
      doc.shots,
      clampConcurrency(undefined),
      async (shot) => {
        const clip = shot.clip;
        const assetId = clip?.asset_id;
        if (shot.status !== "rendered" || !assetId) return null;
        try {
          const bytes = await loadMediaRefBytes(clip, ctx);
          const seconds = bytes?.length
            ? await probeVideoDurationSeconds(bytes, signal)
            : null;
          return seconds === null ? null : ([assetId, seconds] as const);
        } catch (error) {
          if (signal.aborted) throw error;
          return null;
        }
      }
    );
    const durations = new Map<string, number>();
    for (const measurement of measurements) {
      if (measurement) durations.set(...measurement);
    }
    const measuredShots = applyMeasuredShotClipDurations(doc.shots, durations);
    const assembled: AssembledTimeline = script
      ? buildLinkedTimeline({
          boardId: row.id,
          shots: measuredShots,
          musicPrompt: doc.screenplay?.music_prompt,
          script: {
            scriptId: script.id,
            cast: script.document.cast,
            sections: script.document.sections
          }
        })
      : buildStoryboardTimeline({
          boardId: row.id,
          shots: measuredShots,
          narration: doc.screenplay?.narration,
          musicPrompt: doc.screenplay?.music_prompt
        });
    if (assembled.clips.length === 0) {
      throw new Error(
        "AssembleTimeline: no shot has a rendered clip, so there is nothing to assemble. Run RenderStills, then RenderClips."
      );
    }

    const { width, height } = frameSizeForAspect(doc.aspectRatio);
    const fps = Math.max(1, Math.min(Math.floor(Number(this.fps) || 30), 120));
    const name = String(this.name ?? "").trim() || row.name;

    // The cut this board writes into: its own, else the one it inherits from
    // the template it was recast from, else a fresh sequence. Only the board's
    // own sequence already exists as a row; the other two are created below.
    const owned = await this.loadOwnSequence(ctx, row);
    const base = owned ?? (await this.templateCut(ctx, row));
    const { tracks, clips } = this.mergeCut(base, assembled, {
      owns: (clip) =>
        clip.storyboardBoardId === row.id ||
        (!!scriptId && clip.scriptId === scriptId),
      liveShotIds: new Set(doc.shots.map((shot) => shot.id)),
      scriptLinked: scriptId !== null
    });
    const durationMs = clips.reduce(
      (end, clip) => Math.max(end, clip.startMs + clip.durationMs),
      0
    );
    const sequence: TimelineSequence = {
      ...(base ??
        makeSequence({ projectId: row.projectId, name })),
      name,
      fps,
      width,
      height,
      durationMs,
      tracks,
      clips,
      markers: base?.markers ?? []
    };
    const saved = (owned
      ? await ctx.updateTimelineSequence(sequence.id, sequence)
      : await ctx.createTimelineSequence(sequence)) as { id: string } | null;
    if (!saved) {
      throw new Error(
        `AssembleTimeline: could not save the sequence for ${row.name || row.id}.`
      );
    }
    if (row.timelineId !== saved.id) {
      await ctx.host.db.storyboards.update(row.id, { timelineId: saved.id });
    }

    return {
      timeline: { type: "timeline", id: saved.id },
      skipped_shots: assembled.skippedShotIds,
      retimed: assembled.retimedShots
    };
  }

  /**
   * The cut this assembly writes, over the one that was there.
   *
   * An unlinked board's shot clips are refilled in place
   * ({@link refillShotClips}): a copy inherits the approved cut, and a
   * re-render lands in the edit rather than rebuilding it in board order. A
   * script-linked board is rebuilt, because there the words decide where each
   * shot sits and how long it runs, and a re-assemble has to be free to re-time
   * the cut when a line is re-voiced. Both keep every clip the board does not
   * own (design §3.2, §4.2).
   */
  private mergeCut(
    base: TimelineSequence | null,
    assembled: TimelineParts,
    how: ShotRefillInput & { scriptLinked: boolean }
  ): TimelineParts {
    if (!base) {
      return { tracks: [...assembled.tracks], clips: [...assembled.clips] };
    }
    if (how.scriptLinked) {
      const previous = foreignTimelineParts(base, how.owns);
      return {
        tracks: [...assembled.tracks, ...previous.tracks],
        clips: [...assembled.clips, ...previous.clips]
      };
    }
    return refillShotClips(base, assembled, how);
  }

  /** The sequence this board already owns, when it still exists. */
  private async loadOwnSequence(
    context: ProcessingContext,
    row: StoryboardRowLike
  ): Promise<TimelineSequence | null> {
    if (!row.timelineId) return null;
    return (await context.getTimelineSequence(
      row.timelineId
    )) as TimelineSequence | null;
  }

  /**
   * The template's cut, cloned for this copy.
   *
   * A copy inherits the approved edit rather than a bare assembly: the
   * template's shot clips are re-stamped to this board (and refilled from its
   * own renders by the assemble above), while the text overlay, the music bed
   * and every other track come across untouched. The clone is returned
   * unsaved — the assemble writes it as one row, so a failure part way leaves
   * no half-built sequence behind.
   */
  private async templateCut(
    context: ProcessingContext,
    row: StoryboardRowLike
  ): Promise<TimelineSequence | null> {
    const templateId = row.document.templateId;
    if (!templateId) return null;
    const template = asBoardRow(await context.host.db.storyboards.get(templateId));
    if (!template?.timelineId) return null;
    const source = (await context.getTimelineSequence(
      template.timelineId
    )) as TimelineSequence | null;
    if (!source) return null;
    return cloneTimelineForBoard(
      source,
      { boardId: templateId },
      { boardId: row.id }
    );
  }
}

export const STORYBOARD_NODES = tagAsServer([
  LoadStoryboardNode,
  StoryboardShotsNode,
  CreateStoryboardNode,
  RecastStoryboardNode,
  RenderStillsNode,
  RenderClipsNode,
  AssembleTimelineNode
]);
