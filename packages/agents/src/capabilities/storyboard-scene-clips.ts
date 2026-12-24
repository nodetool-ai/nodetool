/**
 * `render_storyboard_scene_clips`: the headless form of the board's scene clip
 * batch. The groups come from `sceneClipGroups` and the request text from
 * `compileSceneClip`, as in the editor, so both render the same clips.
 *
 * The board helpers are handed in by `storyboards.ts`, which owns them.
 */

import {
  clipCoveragePatches,
  compileSceneClip,
  sceneClipDurationFor,
  sceneClipGroups,
  sceneClipReferenceChosen,
  sceneClipReferenceSource,
  sceneClipRun,
  sceneClipShotAllowed,
  sceneClipStatus,
  sceneForShot,
  takeNotesOf,
  withTakeDirection,
  SCENE_CLIP_NO_IMAGE_BLOCKER
} from "@nodetool-ai/protocol";
import type {
  ClipTakeOrigin,
  ClipVersion,
  CompiledOneTake,
  Entity,
  OneTakeDirection,
  SceneClipDirection,
  SceneClipGroup,
  Shot,
  ShotModelRef
} from "@nodetool-ai/protocol";
import type { ScriptLine } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { ProcessingContext, VideoModel } from "@nodetool-ai/runtime";
import type { Storyboard, StoryboardDocument } from "@nodetool-ai/models";
import type {
  ShotRenderOutcome,
  ShotRenderPlanOptions
} from "@nodetool-ai/storyboard";
import type { CapabilityExport, CapabilityRun } from "./types.js";
import { renderStoryboardSceneClipsSpec } from "./storyboards.specs.js";
import { clampConcurrency } from "./concurrency.js";

const TASK = "reference_to_video";
/** The most reference images one request takes. */
const MAX_REFERENCE_IMAGES = 9;
const PREFERRED_RESOLUTION = "1080p";
const CAS_ATTEMPTS = 5;

type ToolError = { error: string };

export interface TimelineSourceWindow {
  startSeconds: number;
  endSeconds: number;
}

export type SceneClipTimelineOutcome = ShotRenderOutcome & {
  sourceWindow?: TimelineSourceWindow;
};

export interface SceneClipFollowerExpectation {
  shotId: string;
  startSeconds: number;
  endSeconds: number;
}

export interface SceneClipTimelineSyncGroup {
  ownerShotId?: string;
  timelineId?: string | null;
  outcomes: readonly SceneClipTimelineOutcome[];
  expectedFollowers?: readonly SceneClipFollowerExpectation[];
  uncoveredShotIds: readonly string[];
}

export interface SceneClipTimelineSyncResult {
  timelineId?: string | null;
  syncedShotIds: string[];
  reassemblyNeeded: boolean;
  reassemblyShotIds: string[];
}

export interface SceneClipCapabilityHost {
  loadBoard: (
    run: CapabilityRun,
    storyboardId: unknown
  ) => Promise<{ row: Storyboard; doc: StoryboardDocument } | ToolError>;
  loadBoardEntities: (
    context: ProcessingContext,
    doc: StoryboardDocument
  ) => Promise<Entity[]>;
  modelOverrides: (
    params: Record<string, unknown>
  ) => ShotRenderPlanOptions | ToolError;
  selectShots: (
    shots: Shot[],
    targets: unknown,
    fallback: (shot: Shot) => boolean
  ) => Shot[] | ToolError;
  shotHasPicture: (shot: Shot, shots: readonly Shot[]) => boolean;
  /** The linked script's lines, empty for an unlinked board. */
  scriptLines: (
    run: CapabilityRun,
    row: Storyboard,
    doc: StoryboardDocument
  ) => Promise<Map<string, ScriptLine>>;
  syncSceneClipsToTimeline: (
    context: ProcessingContext,
    row: { id: string; timeline_id: string | null },
    groups: readonly SceneClipTimelineSyncGroup[]
  ) => Promise<SceneClipTimelineSyncResult>;
}

/** The document fields the models-layer type does not name yet. */
type BoardDoc = StoryboardDocument & {
  one_take?: OneTakeDirection;
  scene_clips?: SceneClipDirection[];
};

interface ShotLandingSnapshot {
  id: string;
  durationSeconds: number | null;
  scriptLineIds: string[];
  clipKey: string | null;
  coveredByKey: string | null;
  inputsKey: string;
}

interface PlanLandingExpectation {
  sceneId: string | null;
  sceneLighting: string;
  style: string;
  referenceSourceChoice: string | null;
  savedClipSettingsKey: string | null;
  referencedStillAssets: ReadonlyArray<{ shotId: string; assetId: string }>;
  shots: readonly ShotLandingSnapshot[];
}

interface PlannedClip {
  group: SceneClipGroup;
  clip: SceneClipDirection;
  compiled: CompiledOneTake;
  ownerShotId: string;
  provider: string;
  model: string;
  aspectRatio: string;
  resolution: string;
  landing: PlanLandingExpectation;
  /** Set when this is a new take, which waits beside the clip in the film. */
  take?: ClipTakeOrigin;
}

interface RenderClipResult {
  assetId: string;
  generationId: string;
  active: boolean;
  staleReason?: string;
  timelineId: string | null;
  syncGroup?: SceneClipTimelineSyncGroup;
}

/**
 * The rendered scene clip the targets play from, for a new take of it. A take
 * covers the same shots as the clip, whatever the automatic groups are now.
 */
const renderedRun = (
  shots: readonly Shot[],
  targets: readonly Shot[]
): { owner: Shot; shot_ids: string[] } | ToolError => {
  const owners = new Set(
    targets.map((shot) => shot.covered_by?.shot_id ?? shot.id)
  );
  const [ownerId] = owners;
  const owner = shots.find((shot) => shot.id === ownerId);
  const covered = shots
    .filter((shot) => shot.covered_by?.shot_id === ownerId)
    .map((shot) => shot.id);
  if (owners.size !== 1 || !owner?.clip || covered.length === 0) {
    return {
      error:
        "`direction` makes a new take of one rendered scene clip. Name a shot of that clip in `targets`."
    };
  }
  return { owner, shot_ids: [owner.id, ...covered] };
};

const isError = (value: unknown): value is ToolError =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as ToolError).error === "string";

const seconds = (value: number): string => `${Math.round(value * 10) / 10}s`;

const clipIdentityKey = (shot: Shot): string | null => {
  if (!shot.clip) return null;
  if (shot.clip.asset_id) return `asset:${shot.clip.asset_id}`;
  if (shot.clip.uri) return `uri:${shot.clip.uri}`;
  if (shot.clip.temp_id) return `temp:${shot.clip.temp_id}`;
  return "present";
};

const coverageKey = (shot: Shot): string | null =>
  shot.covered_by
    ? JSON.stringify({
        shot_id: shot.covered_by.shot_id,
        start_seconds: shot.covered_by.start_seconds ?? null,
        end_seconds: shot.covered_by.end_seconds ?? null
      })
    : null;

const shotInputsKey = (shot: Shot): string =>
  JSON.stringify({
    action: shot.action?.trim() ?? "",
    motion: shot.motion?.trim() ?? "",
    end_state: shot.end_state?.trim() ?? "",
    camera: {
      framing: shot.camera?.framing?.trim() ?? "",
      angle: shot.camera?.angle?.trim() ?? "",
      lens: shot.camera?.lens?.trim() ?? "",
      movement: shot.camera?.movement?.trim() ?? "",
      equipment: shot.camera?.equipment?.trim() ?? ""
    },
    sound: shot.sound?.trim() ?? "",
    dialogue: shot.dialogue?.trim() ?? "",
    narration: shot.narration?.trim() ?? ""
  });

const savedClipSettingsKey = (clip: SceneClipDirection): string =>
  JSON.stringify({
    duration_seconds: clip.duration_seconds ?? null,
    aspect_ratio: clip.aspect_ratio ?? null,
    resolution: clip.resolution ?? null,
    reference_source: clip.reference_source ?? null,
    reference_shot_ids: clip.reference_shot_ids ?? null,
    reference_entity_ids: clip.reference_entity_ids ?? null,
    model: clip.model
      ? { provider: clip.model.provider, id: clip.model.id }
      : null
  });

const buildLandingExpectation = (
  doc: BoardDoc,
  group: SceneClipGroup,
  compiled: CompiledOneTake
): PlanLandingExpectation => {
  const byId = new Map(doc.shots.map((shot) => [shot.id, shot]));
  const runShots = group.shot_ids
    .map((id) => byId.get(id))
    .filter((shot): shot is Shot => shot !== undefined);
  const first = runShots[0];
  return {
    sceneId: first?.scene_id ?? null,
    sceneLighting: first
      ? (sceneForShot(first, doc.screenplay?.scenes)?.lighting?.trim() ?? "")
      : "",
    style: doc.style?.trim() ?? "",
    referenceSourceChoice:
      group.clip?.reference_source ?? doc.one_take?.reference_source ?? null,
    savedClipSettingsKey: group.clip ? savedClipSettingsKey(group.clip) : null,
    referencedStillAssets: compiled.references
      .filter(
        (ref): ref is { shot_id: string; asset_id: string; label: string } =>
          typeof ref.shot_id === "string"
      )
      .map((ref) => ({ shotId: ref.shot_id, assetId: ref.asset_id })),
    shots: runShots.map((shot) => ({
      id: shot.id,
      durationSeconds: shot.duration_seconds ?? null,
      scriptLineIds: [...(shot.script_line_ids ?? [])],
      clipKey: clipIdentityKey(shot),
      coveredByKey: coverageKey(shot),
      inputsKey: shotInputsKey(shot)
    }))
  };
};

/**
 * Validate that the board's group membership, shot ordering, scene membership,
 * and render inputs still match `planned` before writing coverage or
 * `scene_clips`. Returns a reason string when stale, or null when safe to land
 * as the active clip.
 */
function stalePlanReason(doc: BoardDoc, planned: PlannedClip): string | null {
  const plannedIds = planned.group.shot_ids;
  const plannedIdSet = new Set(plannedIds);

  const run = sceneClipRun(doc.shots, plannedIds);
  if (run.issue) {
    return run.issue;
  }

  // `sceneClipRun` sorts matched board positions, so verify exact order too.
  if (
    run.shots.length !== plannedIds.length ||
    run.shots.some((shot, index) => shot.id !== plannedIds[index])
  ) {
    return "The shots in this scene clip were reordered while rendering.";
  }

  const { landing } = planned;
  if (run.shots.some((shot) => (shot.scene_id ?? null) !== landing.sceneId)) {
    return "The shots in this scene clip moved to another scene while rendering.";
  }

  const savedClips = doc.scene_clips ?? [];
  const overlapping = savedClips.filter((entry) =>
    entry.shot_ids.some((id) => plannedIdSet.has(id))
  );
  let currentSavedClip: SceneClipDirection | undefined;
  if (planned.group.clip) {
    const candidate = overlapping.length === 1 ? overlapping[0] : undefined;
    const sameMembers =
      candidate !== undefined &&
      candidate.id === planned.group.clip.id &&
      candidate.shot_ids.length === plannedIds.length &&
      new Set(candidate.shot_ids).size === plannedIds.length &&
      candidate.shot_ids.every((id) => plannedIdSet.has(id));
    if (!sameMembers) {
      return "The scene clip group changed while rendering.";
    }
    if (
      landing.savedClipSettingsKey !== null &&
      savedClipSettingsKey(candidate) !== landing.savedClipSettingsKey
    ) {
      return "The scene clip settings changed while rendering.";
    }
    currentSavedClip = candidate;
  } else {
    if (overlapping.length > 0) {
      return "The scene clip group changed while rendering.";
    }
    if (
      run.shots.some(
        (shot) =>
          shot.render_mode === "direct" || shot.render_mode === "keyframe"
      )
    ) {
      return "A shot in this scene clip changed render mode while rendering.";
    }
  }

  if (!run.shots.every(sceneClipShotAllowed)) {
    return "A shot in this scene clip no longer allows reference video generation.";
  }
  if ((doc.style?.trim() ?? "") !== landing.style) {
    return "The storyboard style changed while rendering.";
  }
  const currentReferenceSourceChoice =
    currentSavedClip?.reference_source ?? doc.one_take?.reference_source ?? null;
  if (currentReferenceSourceChoice !== landing.referenceSourceChoice) {
    return "The reference source changed while rendering.";
  }
  const currentAspectRatio =
    currentSavedClip?.aspect_ratio ??
    doc.one_take?.aspect_ratio ??
    (doc.aspectRatio || "16:9");
  if (currentAspectRatio !== planned.aspectRatio) {
    return "The aspect ratio changed while rendering.";
  }
  const currentLighting =
    sceneForShot(run.shots[0], doc.screenplay?.scenes)?.lighting?.trim() ?? "";
  if (currentLighting !== landing.sceneLighting) {
    return "The scene lighting changed while rendering.";
  }

  const currentById = new Map(run.shots.map((shot) => [shot.id, shot]));
  for (const ref of landing.referencedStillAssets) {
    const shot = currentById.get(ref.shotId);
    if (!shot || shot.keyframe?.asset_id !== ref.assetId) {
      return "A referenced still changed while rendering.";
    }
  }

  for (const expected of landing.shots) {
    const current = currentById.get(expected.id);
    if (!current) {
      return "A shot in this scene clip was deleted.";
    }
    if ((current.duration_seconds ?? null) !== expected.durationSeconds) {
      return "A shot duration changed while rendering.";
    }
    const currentLines = current.script_line_ids ?? [];
    if (
      currentLines.length !== expected.scriptLineIds.length ||
      currentLines.some((id, index) => id !== expected.scriptLineIds[index])
    ) {
      return "A shot's linked script lines changed while rendering.";
    }
    if (shotInputsKey(current) !== expected.inputsKey) {
      return "A shot's direction changed while rendering.";
    }
    const currentClipKey = clipIdentityKey(current);
    if (currentClipKey !== expected.clipKey) {
      return currentClipKey === null
        ? "A shot's active clip was cleared while rendering."
        : "A shot received a newer clip while rendering.";
    }
    const currentCoverage = coverageKey(current);
    if (currentCoverage !== expected.coveredByKey) {
      return currentCoverage === null
        ? "A shot's coverage was cleared while rendering."
        : "A shot received newer coverage while rendering.";
    }
  }

  return null;
}

/** The saved entries with `clip` in place, keeping each shot in one of them. */
const withSceneClip = (
  saved: readonly SceneClipDirection[],
  clip: SceneClipDirection
): SceneClipDirection[] => [
  ...saved.filter(
    (other) =>
      other.id !== clip.id &&
      !other.shot_ids.some((id) => clip.shot_ids.includes(id))
  ),
  clip
];

async function videoModel(
  context: ProcessingContext,
  cache: Map<string, Promise<VideoModel[]>>,
  provider: string,
  model: string
): Promise<VideoModel | undefined> {
  let models = cache.get(provider);
  if (!models) {
    // A provider without model discovery renders with no declared limits.
    models = (async () =>
      (await context.getProvider(provider)).getAvailableVideoModels())().catch(
      () => []
    );
    cache.set(provider, models);
  }
  return (await models).find((entry) => entry.id === model);
}

/** Render one planned clip and put it on its shots. */
async function renderClip(
  context: ProcessingContext,
  storyboardId: string,
  planned: PlannedClip
): Promise<RenderClipResult | ToolError> {
  const { loadMediaRefBytes, mp4DurationSeconds, rasterizeSvgInput } =
    await import("@nodetool-ai/runtime");
  const { randomUUID } = await import("node:crypto");

  const images: Uint8Array[] = [];
  for (const reference of planned.compiled.references) {
    const bytes = await loadMediaRefBytes(
      {
        type: "image",
        asset_id: reference.asset_id,
        uri: `asset://${reference.asset_id}`
      },
      context
    );
    if (!bytes?.length) {
      return {
        error: `Reference image ${reference.asset_id} could not be read from storage.`
      };
    }
    images.push(await rasterizeSvgInput(bytes));
  }

  const generationId = randomUUID();
  const params = {
    prompt: withTakeDirection(
      planned.compiled.prompt,
      planned.take?.direction ?? ""
    ),
    reference_images: images,
    aspect_ratio: planned.aspectRatio,
    resolution: planned.resolution,
    duration_seconds: planned.compiled.duration_seconds
  };
  const result = await context.runGeneration({
    id: generationId,
    provider: planned.provider,
    capability: TASK,
    model: planned.model,
    params,
    origin: { surface: "capability" },
    persist: { name: "scene-clip", mime: "video/mp4" },
    destination: {
      document_id: storyboardId,
      target_type: "storyboard_clip",
      target_id: planned.ownerShotId,
      selected: !planned.take
    }
  });
  const asset = result.assets[0];
  const assetId = asset?.asset_id;
  if (!asset || !assetId) {
    return {
      error:
        "The render succeeded but could not be saved as an asset, so it cannot be attached to the shots."
    };
  }
  const clip: ClipVersion = {
    type: "video",
    asset_id: assetId,
    uri: asset.uri,
    covers: planned.compiled.steps,
    ...(planned.take && { take: planned.take })
  };
  let clipDuration: number | null = null;
  if (result.output instanceof Uint8Array) {
    clipDuration = mp4DurationSeconds(result.output);
    if (clipDuration !== null) {
      clip.duration = clipDuration;
    }
  }

  const { Storyboard: Boards } = await import("@nodetool-ai/models");
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const row = await Boards.findById(storyboardId);
    if (!row) break;
    const doc = row.toDocument() as BoardDoc;
    const owner = doc.shots.find((shot) => shot.id === planned.ownerShotId);
    if (!owner) break;

    // A new take always waits for an explicit pick, even if owner.clip was
    // cleared or owner became covered while rendering. A regular scene clip
    // also stays inactive if the board's group, ordering, scene, or render
    // inputs changed while rendering.
    const staleReason = planned.take ? null : stalePlanReason(doc, planned);
    const inactive = Boolean(planned.take) || staleReason !== null;

    if (inactive) {
      const existingVersions =
        owner.clip_versions ?? (owner.clip ? [owner.clip] : []);
      const inactiveClip: ClipVersion = {
        ...clip,
        waits_for_pick: true
      };
      const landed: Shot = {
        ...owner,
        clip_versions: [...existingVersions, inactiveClip]
      };
      const shots = doc.shots.map((shot): Shot =>
        shot.id === owner.id ? landed : shot
      );
      const saved = await Boards.updateFieldsIfUnchanged(
        storyboardId,
        row.updated_at,
        {
          document: JSON.stringify({
            ...doc,
            shots,
            ...(doc.screenplay && {
              screenplay: { ...doc.screenplay, shots }
            })
          })
        },
        {
          ops: [{ tool: "update_shot", input: { id: owner.id } }]
        }
      );
      if (saved) {
        return {
          assetId,
          generationId,
          active: false,
          timelineId: saved.timeline_id,
          ...(staleReason && { staleReason })
        };
      }
      continue;
    }

    const coveragePatches = clipCoveragePatches(
      doc.shots,
      planned.ownerShotId,
      planned.compiled.steps
    );
    const patches = new Map<string, Partial<Shot>>(
      coveragePatches.map(({ shotId, patch }) => [shotId, patch])
    );
    const stepShotIds = new Set(
      planned.compiled.steps.map((step) => step.shot_id)
    );
    const uncoveredShotIds = coveragePatches
      .filter(
        ({ shotId, patch }) =>
          !stepShotIds.has(shotId) && patch.covered_by === null
      )
      .map(({ shotId }) => shotId);
    const { failure_reason: _cleared, ...rest } = owner;
    const landed: Shot = {
      ...rest,
      ...patches.get(owner.id),
      clip,
      clip_versions: [
        ...(owner.clip_versions ?? (owner.clip ? [owner.clip] : [])),
        clip
      ],
      status: "rendered"
    };
    const touched = new Set([owner.id, ...patches.keys()]);
    const shots = doc.shots.map((shot): Shot => {
      if (shot.id === owner.id) return landed;
      const patch = patches.get(shot.id);
      if (!patch) return shot;
      const next: Shot = { ...shot, ...patch };
      return patch.covered_by ? { ...next, status: "rendered" } : next;
    });
    const sceneClips = withSceneClip(doc.scene_clips ?? [], planned.clip);
    const saved = await Boards.updateFieldsIfUnchanged(
      storyboardId,
      row.updated_at,
      {
        document: JSON.stringify({
          ...doc,
          shots,
          scene_clips: sceneClips,
          ...(doc.screenplay && {
            screenplay: { ...doc.screenplay, shots }
          })
        })
      },
      {
        ops: [
          { tool: "set_board", input: { scene_clips: sceneClips } },
          ...[...touched].map((id) => ({
            tool: "update_shot",
            input: { id }
          }))
        ]
      }
    );
    if (saved) {
      const indexById = new Map(shots.map((shot, idx) => [shot.id, idx]));
      const outcomes: SceneClipTimelineOutcome[] = planned.compiled.steps.map(
        (step) => {
          const endSeconds =
            clipDuration !== null && clipDuration < step.end_seconds
              ? Math.max(step.start_seconds, clipDuration)
              : step.end_seconds;
          return {
            shotId: step.shot_id,
            index: indexById.get(step.shot_id) ?? -1,
            kind: "clip",
            mode: "reference",
            ok: true,
            assetId,
            sourceWindow: {
              startSeconds: step.start_seconds,
              endSeconds
            }
          };
        }
      );
      const expectedFollowers: SceneClipFollowerExpectation[] =
        planned.compiled.steps
          .filter((step) => step.shot_id !== planned.ownerShotId)
          .map((step) => ({
            shotId: step.shot_id,
            startSeconds: step.start_seconds,
            endSeconds: step.end_seconds
          }));
      return {
        assetId,
        generationId,
        active: true,
        timelineId: saved.timeline_id,
        syncGroup: {
          ownerShotId: planned.ownerShotId,
          timelineId: saved.timeline_id,
          outcomes,
          expectedFollowers,
          uncoveredShotIds
        }
      };
    }
  }
  return {
    error: `The clip was rendered as asset ${assetId} but the board could not be saved. Put it on shot ${planned.ownerShotId} instead of rendering again.`
  };
}

export function createRenderStoryboardSceneClips(
  host: SceneClipCapabilityHost
): CapabilityExport {
  return {
    spec: renderStoryboardSceneClipsSpec,
    impl: async (run, params) => {
      const context = run.context;
      const board = await host.loadBoard(run, params["storyboard_id"]);
      if (isError(board)) return board;
      const { row } = board;
      const doc = board.doc as BoardDoc;
      const overrides = host.modelOverrides(params);
      if (isError(overrides)) return overrides;

      const targeted =
        Array.isArray(params["targets"]) && params["targets"].length > 0;
      const selected = host.selectShots(
        doc.shots,
        params["targets"],
        (shot) =>
          !host.shotHasPicture(shot, doc.shots) &&
          shot.production?.media_strategy !== "still_motion_graphics"
      );
      if (isError(selected)) return selected;
      const words =
        typeof params["direction"] === "string"
          ? params["direction"].trim()
          : "";
      const rerun = words
        ? renderedRun(doc.shots, targeted ? selected : [])
        : null;
      if (rerun && isError(rerun)) return rerun;
      const filmClipId = rerun?.owner.clip?.asset_id ?? "";
      const take: ClipTakeOrigin | undefined = rerun
        ? {
            id: crypto.randomUUID(),
            from_asset_id: filmClipId,
            note_ids: takeNotesOf(rerun.owner, filmClipId).map(
              (note) => note.id
            ),
            direction: words
          }
        : undefined;
      const targetIds = new Set(
        rerun ? rerun.shot_ids : selected.map((shot) => shot.id)
      );

      const entities = await host.loadBoardEntities(context, doc);
      const library = [...entities];
      const chosenIds = (doc.scene_clips ?? []).flatMap(
        (clip) => clip.reference_entity_ids ?? []
      );
      const extraIds = chosenIds.filter(
        (id) => !library.some((entity) => entity.id === id)
      );
      if (extraIds.length > 0) {
        library.push(
          ...(await host.loadBoardEntities(context, {
            ...doc,
            entityIds: [...new Set(extraIds)]
          }))
        );
      }

      const catalog = new Map<string, Promise<VideoModel[]>>();
      const modelFor = (
        clip: SceneClipDirection | null
      ): { provider: string; model: string } | null => {
        const own: ShotModelRef | null =
          clip?.model ?? doc.one_take?.model ?? null;
        const stored = own ?? (doc.videoModel as ShotModelRef | null);
        const provider = overrides.provider ?? stored?.provider;
        const model = overrides.model ?? stored?.id;
        return provider && model ? { provider, model } : null;
      };
      const fallback = modelFor(null);
      const declared = fallback
        ? await videoModel(context, catalog, fallback.provider, fallback.model)
        : undefined;
      const requestedMax = Number(params["max_seconds"]);
      const maxSeconds =
        requestedMax > 0
          ? requestedMax
          : declared?.durations?.length
            ? Math.max(...declared.durations)
            : null;

      // Audio-timed shots render as long as their takes, as a single shot does.
      const { shotsWithAudioDurations } = await import("@nodetool-ai/timeline");
      const shots = shotsWithAudioDurations(
        doc.shots,
        await host.scriptLines(run, row, doc)
      );

      const groups: SceneClipGroup[] = rerun
        ? [
            {
              id: rerun.owner.id,
              shot_ids: rerun.shot_ids,
              clip:
                doc.scene_clips?.find(
                  (clip) => clip.shot_ids.join() === rerun.shot_ids.join()
                ) ?? null,
              issue: null
            }
          ]
        : sceneClipGroups(shots, doc.scene_clips, {
            maxSeconds,
            ...(targeted && {
              replaceShotIds: targetIds,
              onlyShotIds: targetIds
            })
          });

      const plans: PlannedClip[] = [];
      const blocked: { shot_ids: string[]; blockers: string[] }[] = [];
      const skipped: { shot_ids: string[]; reason: string }[] = [];
      const grouped = new Set<string>();
      for (const group of groups) {
        group.shot_ids.forEach((id) => grouped.add(id));
        const status = group.clip
          ? sceneClipStatus(doc.shots, group.clip)
          : null;
        if (status === "rendering") {
          skipped.push({ shot_ids: group.shot_ids, reason: "rendering" });
          continue;
        }
        if (status === "rendered" && !targeted) {
          skipped.push({ shot_ids: group.shot_ids, reason: "rendered" });
          continue;
        }
        if (!group.shot_ids.some((id) => targetIds.has(id))) {
          continue;
        }
        if (group.issue) {
          blocked.push({ shot_ids: group.shot_ids, blockers: [group.issue] });
          continue;
        }
        const chosen = modelFor(group.clip);
        if (!chosen) {
          blocked.push({
            shot_ids: group.shot_ids,
            blockers: [
              `No video model chosen. Pass model: nodetool.models.pick("${TASK}") or set one on the board.`
            ]
          });
          continue;
        }
        const limits = await videoModel(
          context,
          catalog,
          chosen.provider,
          chosen.model
        );
        const base: SceneClipDirection = group.clip ?? {
          id: crypto.randomUUID(),
          prompt: "",
          shot_ids: group.shot_ids
        };
        const choice: SceneClipDirection = {
          ...base,
          reference_source:
            base.reference_source ?? doc.one_take?.reference_source ?? null
        };
        const cast = library.filter(
          (entity) =>
            (doc.entityIds ?? []).includes(entity.id) ||
            choice.reference_entity_ids?.includes(entity.id)
        );
        const direction: SceneClipDirection = {
          ...choice,
          reference_source: sceneClipReferenceSource(
            sceneClipRun(doc.shots, choice.shot_ids).shots,
            choice,
            cast
          )
        };
        const compileWith = (duration: number | null): CompiledOneTake =>
          compileSceneClip(
            shots,
            { ...direction, duration_seconds: duration },
            cast,
            {
              scenes: doc.screenplay?.scenes,
              style: doc.style
            }
          );
        let compiled = compileWith(direction.duration_seconds ?? null);
        const snapped =
          direction.duration_seconds ??
          sceneClipDurationFor(compiled.shot_total_seconds, limits?.durations);
        if (snapped) compiled = compileWith(snapped);

        const blockers: string[] = [];
        const count = compiled.references.length;
        if (count === 0) {
          blockers.push(
            !sceneClipReferenceChosen(choice)
              ? SCENE_CLIP_NO_IMAGE_BLOCKER
              : compiled.reference_source === "entities"
                ? "Give an entity on the board a reference image first."
                : "Render a still for at least one shot."
          );
        } else if (count > MAX_REFERENCE_IMAGES) {
          blockers.push(
            `${count} reference images is over the limit of ${MAX_REFERENCE_IMAGES}.`
          );
        }
        if (
          limits?.supportedTasks?.length &&
          !limits.supportedTasks.includes(TASK)
        ) {
          blockers.push(
            `${chosen.provider}/${chosen.model} does not support ${TASK}.`
          );
        }
        if (
          limits?.durations?.length &&
          !limits.durations.includes(compiled.duration_seconds)
        ) {
          blockers.push(
            `${chosen.model} does not offer a ${seconds(compiled.duration_seconds)} clip. It offers ${limits.durations.map(seconds).join(", ")}.`
          );
        }
        const ownerShotId = compiled.steps[0]?.shot_id;
        if (blockers.length > 0 || !ownerShotId) {
          blocked.push({ shot_ids: group.shot_ids, blockers });
          continue;
        }
        const offered = limits?.resolutions ?? [];
        const stored =
          (typeof params["resolution"] === "string"
            ? params["resolution"]
            : null) ??
          base.resolution ??
          doc.one_take?.resolution;
        plans.push({
          group,
          // Saved with the settings the creator chose, not the fallbacks.
          clip: base,
          compiled,
          ownerShotId,
          take,
          provider: chosen.provider,
          model: chosen.model,
          aspectRatio:
            base.aspect_ratio ??
            doc.one_take?.aspect_ratio ??
            (doc.aspectRatio || "16:9"),
          resolution:
            stored ??
            (offered.length === 0 || offered.includes(PREFERRED_RESOLUTION)
              ? PREFERRED_RESOLUTION
              : offered[0]),
          landing: buildLandingExpectation(doc, group, compiled)
        });
      }

      const singles = selected
        .filter((shot) => !grouped.has(shot.id))
        .map((shot) => shot.id);
      const summary = {
        storyboard_id: row.id,
        blocked,
        skipped,
        single_shot_ids: singles
      };
      if (params["dry_run"] === true) {
        return {
          ...summary,
          dry_run: true,
          scene_clips: plans.map((plan) => ({
            shot_ids: plan.group.shot_ids,
            duration_seconds: plan.compiled.duration_seconds,
            reference_images: plan.compiled.references.length,
            provider: plan.provider,
            model: plan.model
          }))
        };
      }

      const results = new Array<Record<string, unknown>>(plans.length);
      const syncGroups: SceneClipTimelineSyncGroup[] = [];
      let timelineId: string | null = row.timeline_id;
      let next = 0;
      let rendered = 0;
      const worker = async (): Promise<void> => {
        while (next < plans.length) {
          const index = next++;
          const plan = plans[index];
          const result = await renderClip(context, row.id, plan).catch(
            (error: unknown): ToolError => ({
              error: error instanceof Error ? error.message : String(error)
            })
          );
          if (isError(result)) {
            results[index] = {
              shot_ids: plan.group.shot_ids,
              ok: false,
              error: result.error
            };
            continue;
          }
          if (result.timelineId) {
            timelineId = result.timelineId;
          }
          results[index] = {
            shot_ids: plan.group.shot_ids,
            ok: true,
            asset_id: result.assetId,
            ...(!result.active && { waits_for_pick: true }),
            ...(result.staleReason && {
              stale: true,
              stale_reason: result.staleReason
            }),
            generation_id: result.generationId,
            duration_seconds: plan.compiled.duration_seconds
          };
          rendered++;
          // An inactive take or stale candidate does not reach the timeline.
          if (!result.active || !result.syncGroup) {
            continue;
          }
          syncGroups.push(result.syncGroup);
        }
      };
      await Promise.all(
        Array.from(
          {
            length: Math.min(
              clampConcurrency(params["concurrency"]),
              plans.length
            )
          },
          worker
        )
      );
      const sync = await host.syncSceneClipsToTimeline(
        context,
        { id: row.id, timeline_id: timelineId },
        syncGroups
      );
      const syncedTimelineId = sync.timelineId ?? timelineId;
      return {
        ...summary,
        rendered,
        failed: plans.length - rendered,
        results,
        ...((sync.syncedShotIds.length > 0 || sync.reassemblyNeeded) && {
          timeline_id: syncedTimelineId
        }),
        ...(sync.syncedShotIds.length > 0 && {
          timeline_synced_shot_ids: sync.syncedShotIds
        }),
        ...(sync.reassemblyNeeded && {
          timeline_reassembly_needed: true,
          timeline_reassembly_shot_ids: sync.reassemblyShotIds
        })
      };
    }
  };
}
