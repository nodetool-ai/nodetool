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
  sceneClipStatus,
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
  syncRenderedClipsToTimeline: (
    context: ProcessingContext,
    row: { id: string; timeline_id: string | null },
    outcomes: readonly ShotRenderOutcome[]
  ) => Promise<string[]>;
}

/** The document fields the models-layer type does not name yet. */
type BoardDoc = StoryboardDocument & {
  one_take?: OneTakeDirection;
  scene_clips?: SceneClipDirection[];
};

interface PlannedClip {
  group: SceneClipGroup;
  clip: SceneClipDirection;
  compiled: CompiledOneTake;
  ownerShotId: string;
  provider: string;
  model: string;
  aspectRatio: string;
  resolution: string;
  /** Set when this is a new take, which waits beside the clip in the film. */
  take?: ClipTakeOrigin;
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
): Promise<{ assetId: string; generationId: string } | ToolError> {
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
  if (!asset?.asset_id) {
    return {
      error:
        "The render succeeded but could not be saved as an asset, so it cannot be attached to the shots."
    };
  }
  const clip: ClipVersion = {
    type: "video",
    asset_id: asset.asset_id,
    uri: asset.uri,
    covers: planned.compiled.steps,
    ...(planned.take && { take: planned.take })
  };
  if (result.output instanceof Uint8Array) {
    const length = mp4DurationSeconds(result.output);
    if (length !== null) clip.duration = length;
  }

  const { Storyboard: Boards } = await import("@nodetool-ai/models");
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const row = await Boards.findById(storyboardId);
    if (!row) break;
    const doc = row.toDocument() as BoardDoc;
    const owner = doc.shots.find((shot) => shot.id === planned.ownerShotId);
    if (!owner) break;
    // A new take waits until someone picks it, so the clip in the film and the
    // shots that play from it stay as they are.
    const waits = Boolean(planned.take && owner.clip);
    const patches = new Map<string, Partial<Shot>>(
      waits
        ? []
        : clipCoveragePatches(
            doc.shots,
            planned.ownerShotId,
            planned.compiled.steps
          ).map(({ shotId, patch }) => [shotId, patch])
    );
    const { failure_reason: _cleared, ...rest } = owner;
    const landed: Shot = {
      ...rest,
      ...patches.get(owner.id),
      clip: waits ? owner.clip : clip,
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
    if (saved) return { assetId: asset.asset_id, generationId };
  }
  return {
    error: `The clip was rendered as asset ${asset.asset_id} but the board could not be saved. Put it on shot ${planned.ownerShotId} instead of rendering again.`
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
              : offered[0])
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
      const outcomes: ShotRenderOutcome[] = [];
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
          results[index] = {
            shot_ids: plan.group.shot_ids,
            ok: true,
            asset_id: result.assetId,
            ...(plan.take && { waits_for_pick: true }),
            generation_id: result.generationId,
            duration_seconds: plan.compiled.duration_seconds
          };
          rendered++;
          // A take that waits does not reach the timeline.
          if (plan.take) continue;
          outcomes.push({
            shotId: plan.ownerShotId,
            index: doc.shots.findIndex((shot) => shot.id === plan.ownerShotId),
            kind: "clip",
            mode: "reference",
            ok: true,
            assetId: result.assetId
          });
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
      const synced = await host.syncRenderedClipsToTimeline(
        context,
        row,
        outcomes
      );
      return {
        ...summary,
        rendered,
        failed: plans.length - rendered,
        results,
        ...(synced.length > 0 && {
          timeline_id: row.timeline_id,
          timeline_synced_shot_ids: synced
        })
      };
    }
  };
}
