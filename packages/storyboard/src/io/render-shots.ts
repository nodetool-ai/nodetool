/**
 * Running a storyboard render plan: the IO half of `planShotRenders`.
 *
 * One render path for the agent capability and the `nodetool.storyboard.*`
 * nodes (design §3.1), so what a graph spends and what chat spends are the same
 * call, and both stamp the record `stale_only` later reads.
 *
 * The host seam is structural rather than a `ProcessingContext` import: this
 * package sits on protocol + timeline, below runtime and models. The caller
 * supplies the four operations below and keeps its own ownership checks,
 * generation origin and conflict handling.
 */

import {
  assertProductionGenerationAllowed,
  CLIP_RESOLUTION,
  STILL_RESOLUTION,
  storyboardRenderVersion,
  stampRenderInputs
} from "@nodetool-ai/protocol";
import { productionCandidateIdentityForDestination } from "@nodetool-ai/timeline";
import type {
  ClipVersion,
  ImageRef,
  KeyframeVersion,
  Shot,
  StoryboardRenderProvenance
} from "@nodetool-ai/protocol";
import type { StoryboardDocument } from "../document.js";
import type { ShotRenderPlan } from "../render-plan.js";

/** The generation request body the renderer builds for one shot. */
type RenderParams = {
  prompt: string;
  entities: ShotRenderPlan["entities"];
  aspect_ratio: string;
  resolution: string;
  batch_scope?: string;
  duration_seconds?: number;
  image?: Uint8Array;
  images?: Uint8Array[];
  reference_images?: Array<Uint8Array | null | undefined>;
};

/** The provider call a plan turns into. */
export interface RenderGenerationRequest {
  /** Minted by the caller of `runGeneration`, so a background caller has it early. */
  id: string;
  provider: string;
  capability:
    | "text_to_image"
    | "image_to_image"
    | "image_to_video"
    | "reference_to_video"
    | "text_to_video";
  model: string;
  params: RenderParams;
  /** Save the result as an asset: the board can only reference persisted media. */
  persist: { name: string; mime?: string };
  /** Server-side destination retained if the caller disappears before attach. */
  destination: {
    document_id: string;
    target_type: "storyboard_keyframe" | "storyboard_clip";
    target_id: string;
    selected: boolean;
    provenance: StoryboardRenderProvenance;
  };
}

export interface RenderGenerationResult {
  output: unknown;
  assets: Array<{ asset_id?: string | null; uri?: string | null }>;
}

/** The board as it stands, with the token a write has to present. */
export interface StoryboardSnapshot {
  document: StoryboardDocument;
  updatedAt: string;
}

export interface StoryboardRenderHost {
  /** Run one generation through the seam that records and persists it. */
  runGeneration(
    request: RenderGenerationRequest
  ): Promise<RenderGenerationResult>;
  /** Read the board; null when it is gone or not owned. */
  getStoryboard(id: string): Promise<StoryboardSnapshot | null>;
  /**
   * Write the document if `baseUpdatedAt` is still current; null on a
   * concurrent write, which {@link renderShots} answers by re-reading. `shotId`
   * names the shot that moved, so an open editor merges the write into its
   * draft per shot instead of treating the board as replaced.
   */
  updateStoryboard(args: {
    id: string;
    document: StoryboardDocument;
    baseUpdatedAt: string;
    shotId: string;
    /** Additional shot ids modified in the same save (e.g. cleared followers). */
    touchedShotIds?: string[];
  }): Promise<StoryboardSnapshot | null>;
  /** Read a stored still back as bytes — the seed a keyframe-mode clip animates. */
  loadMedia?(ref: KeyframeVersion | ImageRef): Promise<Uint8Array | null>;
  /**
   * The real length of a rendered clip. A video model quantizes the duration it
   * was asked for, and assembly lays down what the ref says.
   */
  videoDurationSeconds?(bytes: Uint8Array): number | null;
}

export interface RenderShotsOptions {
  /** Renders in flight at once. Defaults to 1. */
  concurrency?: number;
  /** Named resolution tier, overriding the shared still or clip default. */
  resolution?: string;
  /** Ids for the generation rows. Defaults to `crypto.randomUUID`. */
  newId?: () => string;
  /**
   * The still model supports `image_to_image`. A still whose entities carry
   * reference images then renders through it, and the provider layer passes
   * those images as inputs. Otherwise stills render from text alone.
   */
  stillModelTakesImages?: boolean;
  /**
   * Optional per-invocation batch scope forwarded as `params.batch_scope` on
   * multi-shot still renders (`plans.length > 1`, `kind === "keyframe"`), so
   * coalescing providers group shots from the same board render without ever
   * mixing concurrent boards or users.
   */
  batchScope?: string;
}

/** One shot's outcome, in plan order. */
export interface ShotRenderOutcome {
  shotId: string;
  index: number;
  slug?: string;
  kind: "keyframe" | "clip";
  mode: "keyframe" | "direct" | "reference";
  ok: boolean;
  assetId?: string;
  assetUri?: string;
  /** The ledger row for this render; `get_generation` reads its cost. */
  generationId?: string;
  status?: string;
  /** Former follower shot IDs whose `covered_by` pointer was cleared by this render. */
  clearedFollowerShotIds?: string[];
  error?: string;
}

interface PatchError {
  error: string;
}

interface PatchShotResult {
  shot: Shot;
  clearedFollowerShotIds: string[];
}

/**
 * Attempts to land a document write. Every retry re-reads the board and
 * re-applies the patch (ADR 0001). An open editor autosaves while a render
 * runs, and a write that loses every attempt leaves a paid render off its
 * shot, so one retry is not enough.
 */
const CAS_ATTEMPTS = 5;

/** The status a shot rests on when no render is running. */
const restingStatus = (shot: Shot): Shot["status"] =>
  shot.clip || shot.covered_by
    ? "rendered"
    : shot.keyframe
      ? "keyframe_ready"
      : "planned";

/** Run `task` over `items`, at most `limit` in flight. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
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

/**
 * Runs each task once the one queued before it has settled. One render call's
 * shot writes go through one queue: renders finishing together would otherwise
 * all read the same update token, and every CAS but one would fail.
 */
function serialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

/**
 * Apply `patch` to one shot and persist the board.
 *
 * Renders run concurrently against a single row, so the write is a CAS on the
 * board's update token: on conflict the row is re-read and the patch re-applied
 * to the fresher document, never to the stale copy the render started from.
 */
async function patchShot(
  host: StoryboardRenderHost,
  storyboardId: string,
  shotId: string,
  patch: (shot: Shot) => Shot,
  options?: { clearFollowers?: boolean }
): Promise<PatchShotResult | PatchError> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const snapshot = await host.getStoryboard(storyboardId);
    if (!snapshot) {
      return { error: `Storyboard ${storyboardId} was not found.` };
    }
    const { document, updatedAt } = snapshot;
    const index = document.shots.findIndex((s) => s.id === shotId);
    if (index === -1) {
      return { error: `Shot ${shotId} is no longer on the board.` };
    }
    const updated = patch(document.shots[index]);
    const clearedFollowerShotIds: string[] = [];
    const shots = document.shots.map((candidate, candidateIndex) => {
      if (candidateIndex === index) {
        return updated;
      }
      if (
        options?.clearFollowers &&
        candidate.covered_by?.shot_id === shotId
      ) {
        clearedFollowerShotIds.push(candidate.id);
        const cleared: Shot = {
          ...candidate,
          covered_by: null
        };
        if (candidate.status === "rendered" && !candidate.clip) {
          cleared.status = restingStatus(cleared);
        }
        return cleared;
      }
      return candidate;
    });
    const touchedShotIds = [shotId, ...clearedFollowerShotIds];
    const saved = await host.updateStoryboard({
      id: storyboardId,
      document: { ...document, shots },
      baseUpdatedAt: updatedAt,
      shotId,
      ...(touchedShotIds.length > 1 && { touchedShotIds })
    });
    if (saved) return { shot: updated, clearedFollowerShotIds };
  }
  return {
    error: `Storyboard ${storyboardId} is being modified concurrently; the render finished but could not be saved. Retry the call.`
  };
}

const isError = (value: PatchShotResult | PatchError): value is PatchError =>
  "error" in value;

const hasReferenceImages = (plan: ShotRenderPlan): boolean =>
  plan.entities.some((entity) => entity.reference_images.length > 0);

/** The provider capability a plan calls. */
const capabilityFor = (
  plan: ShotRenderPlan,
  stillModelTakesImages: boolean
): RenderGenerationRequest["capability"] =>
  plan.kind === "keyframe"
    ? stillModelTakesImages && hasReferenceImages(plan)
      ? "image_to_image"
      : "text_to_image"
    : plan.mode === "reference"
      ? "reference_to_video"
      : plan.mode === "direct"
        ? "text_to_video"
        : "image_to_video";

/**
 * Render every plan and write each result onto its shot.
 *
 * A plan already marked `fresh` is still rendered: skipping is the caller's
 * decision (`stale_only`, `only_stale`), taken before the plans reach here.
 */
export async function renderShots(
  host: StoryboardRenderHost,
  ref: { id: string },
  plans: readonly ShotRenderPlan[],
  options: RenderShotsOptions = {}
): Promise<ShotRenderOutcome[]> {
  const newId = options.newId ?? (() => crypto.randomUUID());
  const batchScope =
    plans.length > 1 && options.batchScope
      ? options.batchScope.trim() || undefined
      : undefined;
  const serialize = serialQueue();
  const writeShot = (
    shotId: string,
    patch: (shot: Shot) => Shot,
    patchOptions?: { clearFollowers?: boolean }
  ) =>
    serialize(() => patchShot(host, ref.id, shotId, patch, patchOptions));
  return mapWithConcurrency(plans, options.concurrency ?? 1, async (plan) => {
    const base: ShotRenderOutcome = {
      shotId: plan.shotId,
      index: plan.index,
      kind: plan.kind,
      mode: plan.mode,
      ok: false
    };
    if (plan.slug !== undefined) base.slug = plan.slug;
    if (plan.preflightError !== undefined) {
      return { ...base, error: plan.preflightError };
    }
    const capability = capabilityFor(
      plan,
      plan.stillModelTakesImages ?? options.stillModelTakesImages === true
    );
    if (capability === "image_to_video" && !plan.sourceKeyframe) {
      return {
        ...base,
        error:
          'Shot has no still to animate. Run render_storyboard_stills first, or set its render_mode to "direct".'
      };
    }
    const clearedFollowerIds = new Set<string>();
    const withClearedFollowers = (
      result: ShotRenderOutcome
    ): ShotRenderOutcome =>
      clearedFollowerIds.size > 0
        ? { ...result, clearedFollowerShotIds: [...clearedFollowerIds] }
        : result;
    try {
      const params: RenderParams = {
        ...plan.presetParams,
        prompt: plan.prompt,
        entities: plan.entities,
        aspect_ratio: plan.aspectRatio,
        resolution:
          options.resolution ??
          (plan.kind === "keyframe" ? STILL_RESOLUTION : CLIP_RESOLUTION)
      };
      if (plan.kind === "keyframe" && batchScope !== undefined) {
        params.batch_scope = batchScope;
      }
      if (plan.kind === "clip" && plan.durationSeconds !== undefined) {
        params.duration_seconds = plan.durationSeconds;
      }
      if (capability === "image_to_video" && plan.sourceKeyframe) {
        const seed = host.loadMedia
          ? await host.loadMedia(plan.sourceKeyframe)
          : null;
        if (!seed || seed.length === 0) {
          return {
            ...base,
            error: "The shot's still could not be read back from storage."
          };
        }
        params.image = seed;
        // Keep the historical serialized shape for callers that inspect the
        // generation request. It contains exactly the one selected start frame.
        params.images = [seed];
      }
      if (capability === "reference_to_video" && !host.loadMedia) {
        return {
          ...base,
          error: "Entity reference images cannot be read from storage."
        };
      }
      if (capability === "reference_to_video" && host.loadMedia) {
        const references = await Promise.all(
          plan.referenceImages.map((reference) => host.loadMedia?.(reference))
        );
        if (
          references.some(
            (value) => !(value instanceof Uint8Array) || value.length === 0
          )
        ) {
          return {
            ...base,
            error:
              "A storyboard entity reference image could not be read from storage."
          };
        }
        params.reference_images = references;
      }
      const candidates = plan.productionCandidates ?? [undefined];
      const batchId =
        plan.productionCandidates !== undefined ? newId() : undefined;
      let outcome: ShotRenderOutcome = base;
      for (const candidate of candidates) {
        const generationId = newId();
        const identity =
          candidate !== undefined && batchId !== undefined
            ? productionCandidateIdentityForDestination(
                batchId,
                "storyboard_shot",
                plan.shotId,
                candidate.identity.variationIndex
              )
            : undefined;
        const productionSnapshot =
          candidate !== undefined && identity !== undefined
            ? { ...candidate.snapshot, ...identity }
            : undefined;
        const provenance: StoryboardRenderProvenance = {
          render_inputs: stampRenderInputs({
            ...plan.renderInputs,
            camera_preset_ids: plan.renderInputs.camera_preset_ids ?? [],
            look_preset_ids: plan.renderInputs.look_preset_ids ?? [],
            generation: {
              mode:
                capability === "text_to_image"
                  ? "image"
                  : capability === "image_to_image"
                    ? "image_edit"
                    : capability === "text_to_video"
                      ? "video"
                      : capability,
              provider: plan.model.provider,
              prompt: params.prompt,
              params: {
                ...plan.presetParams,
                aspect_ratio: params.aspect_ratio,
                resolution: params.resolution,
                ...(plan.durationSeconds !== undefined && {
                  duration_seconds: plan.durationSeconds
                }),
                entities: plan.entities,
                ...(capability === "image_to_video" && {
                  image: plan.sourceKeyframe
                }),
                ...(capability === "reference_to_video" && {
                  reference_images: plan.referenceImages
                })
              }
            }
          }),
          ...(identity !== undefined && {
            candidateId: identity.candidateId,
            batchId: identity.batchId,
            requestId: identity.requestId,
            variationId: identity.variationId,
            variationIndex: identity.variationIndex,
            productionSnapshot
          })
        };
        const persist: RenderGenerationRequest["persist"] =
          plan.kind === "keyframe"
            ? { name: `shot-${plan.index + 1}-still` }
            : { name: `shot-${plan.index + 1}-clip`, mime: "video/mp4" };
        const current = await host.getStoryboard(ref.id);
        const currentShot = current?.document.shots.find((shot) => shot.id === plan.shotId);
        if (!currentShot) throw new Error(`Shot ${plan.shotId} no longer exists.`);
        assertProductionGenerationAllowed(currentShot.production, capability);
        // Shown by an open editor while the provider works, so the render is
        // visible and not started a second time. A miss here is not a reason
        // to skip the render.
        await writeShot(plan.shotId, (shot) => ({
          ...shot,
          status:
            plan.kind === "keyframe" ? "keyframe_generating" : "clip_generating"
        }));
        const result = await host.runGeneration({
          id: generationId,
          provider: plan.model.provider,
          capability,
          model: plan.model.model,
          params,
          persist,
          destination: {
            document_id: ref.id,
            target_type:
              plan.kind === "keyframe"
                ? "storyboard_keyframe"
                : "storyboard_clip",
            target_id: plan.shotId,
            selected: true,
            provenance
          }
        });
        const asset = result.assets[0];
        if (!asset?.asset_id) {
          await writeShot(plan.shotId, (shot) => ({
            ...shot,
            status: restingStatus(shot)
          }));
          return withClearedFollowers({
            ...base,
            error:
              "The render succeeded but could not be saved as an asset, so it cannot be attached to the shot. This host has no asset storage wired."
          });
        }
        const assetId = asset.asset_id;
        const assetUri = asset.uri ?? "";
        const updated = await writeShot(
          plan.shotId,
          (current) => {
            if (plan.kind === "keyframe") {
              const keyframe: KeyframeVersion = storyboardRenderVersion(
                {
                  type: "image",
                  asset_id: assetId,
                  uri: assetUri
                },
                provenance
              );
              const versions =
                current.keyframe_versions ??
                (current.keyframe ? [current.keyframe] : []);
              const { failure_reason: _cleared, ...rest } = current;
              const next: Shot = {
                ...rest,
                keyframe,
                keyframe_versions: [...versions, keyframe]
              };
              next.status = restingStatus(next);
              return next;
            }
            const clip: ClipVersion = storyboardRenderVersion(
              {
                type: "video",
                asset_id: assetId,
                uri: assetUri
              },
              provenance
            );
            const bytes = result.output;
            if (bytes instanceof Uint8Array && host.videoDurationSeconds) {
              const seconds = host.videoDurationSeconds(bytes);
              if (seconds !== null) clip.duration = seconds;
            }
            const versions =
              current.clip_versions ?? (current.clip ? [current.clip] : []);
            const { failure_reason: _cleared, ...rest } = current;
            return {
              ...rest,
              ...(current.covered_by && { covered_by: null }),
              clip,
              clip_versions: [...versions, clip],
              status: "rendered"
            };
          },
          plan.kind === "clip" ? { clearFollowers: true } : undefined
        );
        if (isError(updated)) {
          return withClearedFollowers({ ...base, error: updated.error });
        }
        for (const id of updated.clearedFollowerShotIds) {
          clearedFollowerIds.add(id);
        }
        outcome = withClearedFollowers({
          ...base,
          ok: true,
          assetId,
          assetUri,
          generationId,
          status: updated.shot.status
        });
      }
      return outcome;
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      try {
        await writeShot(plan.shotId, (current) => ({
          ...current,
          status: "failed",
          // Saved on the shot so the board can say why after the call returns.
          failure_reason: reason
        }));
      } catch {
        // Best-effort status persistence; do not abort sibling renders in the batch.
      }
      return withClearedFollowers({
        ...base,
        error: `${capability} failed: ${reason}`
      });
    }
  });
}
