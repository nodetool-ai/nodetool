/**
 * planBeats — the video flow's step 2 planner (PRD § 8.2, D20).
 *
 * D20: no second planner for video. A beat is a direct-mode shot without a
 * still, so this runs the same Director that writes a storyboard's screenplay
 * and composes each beat's prompt through the same `shot-prompt` module. A
 * board and a timeline built from the same brief therefore send the same words
 * to the same model, and the two flows cannot drift apart in what they ask for.
 *
 * D4: this is the cheap step. It returns text and writes it onto the sequence's
 * `setup.beats`. It creates no clip, enqueues no job, and issues exactly one
 * RPC — `generate_text`. Nothing costs a render until `generateFromBeats` runs.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from "react";
import { useTranslation } from "react-i18next";
import {
  DIRECTOR_SYSTEM_PROMPT,
  SCREENPLAY_TOOL_DESCRIPTION,
  SCREENPLAY_TOOL_NAME,
  buildDirectorPrompt,
  buildScreenplaySchema,
  clampShotCount,
  directClipPrompt,
  fallbackScreenplay,
  parseScreenplay,
  sceneForShot
} from "@nodetool-ai/protocol";
import type { Screenplay, Shot } from "@nodetool-ai/protocol";
import type { TimelineBeat } from "@nodetool-ai/timeline";
import { createTimeOrderedUuid } from "@nodetool-ai/timeline";

import { rpcRequest } from "../../../lib/websocket/rpcRequest";
import {
  useTimelineStoreApi,
  type TimelineStoreApi
} from "../TimelineStore";
import { STUDIO_DIRECTOR_MODEL } from "../../../studio/curatedModels";
import {
  defaultBeatDurationMs,
  videoFormatById,
  type VideoFormat
} from "../../../components/setup/video/formats";
import {
  readVideoSetupContext,
  type VideoSetupReference
} from "../../../components/setup/video/setupContext";
import {
  deterministicFingerprint,
  productionRequirementsFrom,
  type CreativeContext
} from "@nodetool-ai/storyboard-editor/productionContext";
import { refusalText } from "../../../components/setup/refusalText";

/** What asks the model. Injectable so the planner is testable without a socket. */
export type PlanRequest = (
  command: string,
  data: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<Record<string, unknown>>;

/**
 * Everything the creator brought that is not the brief: what the composer was
 * holding when the card was clicked (F4) and what they dropped on the timeline
 * (F10, PRD § 8.1). Without it the Director plans a video beside the media
 * instead of one that describes it.
 *
 * A reference is a durable `asset://` locator, never inline bytes — the same
 * rule the document itself keeps. Nothing here is fetched or resolved: the
 * names travel into the prompt as text.
 */
export interface PlanBeatsContext {
  references?: readonly VideoSetupReference[];
  entityIds?: readonly string[];
  creativeContext?: CreativeContext;
  /** Imported clips already placed, in timeline order and kept as edit sources. */
  clips?: readonly {
    clipId: string;
    name: string;
    mediaType: "video" | "image";
    assetId?: string;
  }[];
}

export interface VideoPlanFingerprintInputs {
  brief: string;
  formatId: string | undefined;
  context: PlanBeatsContext;
}

/**
 * The persisted identity of the inputs answered by one Video plan. The
 * Director model is not an input: a different model drafts the same request.
 */
export function videoPlanFingerprint({
  brief,
  formatId,
  context
}: VideoPlanFingerprintInputs): string {
  return deterministicFingerprint({
    kind: "video-plan",
    brief: brief.trim(),
    formatId: formatId ?? "",
    context
  });
}

export interface PlanBeatsOptions {
  brief: string;
  format: VideoFormat;
  /** The Director's model. Studio pins it; a host may pass its own. */
  model?: { id: string; provider: string };
  /**
   * The plan already on the sequence. `Re-plan` sends it back as context, so a
   * second run rewrites what the creator edited rather than ignoring it.
   */
  previous?: readonly TimelineBeat[];
  /**
   * References, entities and placed clips. Absent or empty plans from the
   * brief alone, exactly as before.
   */
  context?: PlanBeatsContext;
  request?: PlanRequest;
  /** Stops both the provider wait and adoption into the document. */
  signal?: AbortSignal;
}

/** A beat's spoken line, or nothing when the format has no voice lane. */
const voiceoverFor = (shot: Shot, format: VideoFormat): string | undefined => {
  if (!format.tracks.some((track) => track.name === "Voiceover")) {
    return undefined;
  }
  const line = (shot.narration ?? shot.dialogue ?? "").trim();
  return line.length > 0 ? line : undefined;
};

/**
 * One shot → one beat. The prompt is the direct-mode composition: there is no
 * still to carry framing, lighting and style into the render, so the beat
 * prompt carries all of it (`shot-prompt`, PRD § 7.7.5).
 */
const beatFromShot = (
  shot: Shot,
  screenplay: Screenplay,
  format: VideoFormat,
  wantsMusic: boolean
): TimelineBeat => {
  const seconds = shot.duration_seconds;
  const production = productionRequirementsFrom(shot);
  const beat: TimelineBeat = {
    id: createTimeOrderedUuid(),
    prompt: directClipPrompt(shot, {
      scene: sceneForShot(shot, screenplay.scenes),
      style: screenplay.style_bible
    }),
    duration_ms:
      typeof seconds === "number" && seconds > 0
        ? Math.round(seconds * 1000)
        : defaultBeatDurationMs(format),
    // The Director writes no transitions, and inventing one per beat would put
    // a directorial choice in the plan that nobody made. A beat with none is a
    // straight cut; the review is where a creator asks for a dissolve.
    voiceover: voiceoverFor(shot, format),
    music: wantsMusic
  };
  if (production) {
    beat.production = production;
  }
  return beat;
};

/**
 * The context lines: what is on the timeline already, what the creator
 * attached, and who is in it. Each block is written only when it has
 * something, so a plan with no context sends the brief and nothing else.
 */
const contextNote = ({
  clips = [],
  references = [],
  entityIds = [],
  creativeContext
}: PlanBeatsContext): string => {
  const lines: string[] = [];
  if (clips.length > 0) {
    lines.push(
      "The creator has already placed this media on the timeline, in this order. Write one beat per clip, describing the clip that is there — do not invent shots to render instead:",
      ...clips.map(
        (clip, index) =>
          `${index + 1}. ${clip.name} (source clip ${clip.clipId})`
      )
    );
  }
  if (references.length > 0) {
    lines.push(
      "Reference images the creator attached — match what they show:",
      ...references.map((reference) => `- ${reference.name ?? reference.uri}`)
    );
  }
  if (entityIds.length > 0) {
    lines.push(`Keep these entities consistent: ${entityIds.join(", ")}`);
  }
  if (creativeContext) {
    const creative = creativeContext;
    lines.push(
      "Creative context — use only the approved product facts:",
      ...(creative.product_name ? [`Product: ${creative.product_name}`] : []),
      ...(creative.product_description
        ? [`Description: ${creative.product_description}`]
        : []),
      ...(creative.audience ? [`Audience: ${creative.audience}`] : []),
      ...(creative.objective ? [`Objective: ${creative.objective}`] : []),
      ...(creative.tone ? [`Tone: ${creative.tone}`] : []),
      ...(creative.approved_claims?.length
        ? [`Approved claims: ${creative.approved_claims.join("; ")}`]
        : []),
      ...(creative.prohibited_claims?.length
        ? [`Do not assert: ${creative.prohibited_claims.join("; ")}`]
        : [])
    );
  }
  return lines.length > 0 ? ["", ...lines].join("\n") : "";
};

/** The context line a re-plan carries: what the creator had, in their edits. */
const previousPlanNote = (previous: readonly TimelineBeat[]): string =>
  [
    "",
    "The current plan, as the creator has edited it — keep what works and fix what does not:",
    ...previous.map(
      (beat, index) =>
        `${index + 1}. (${Math.round(beat.duration_ms / 1000)}s) ${beat.prompt}` +
        (beat.voiceover ? ` — voiceover: ${beat.voiceover}` : "")
    )
  ].join("\n");

/**
 * The brief the Director is actually sent: the creator's words, the context
 * lines and, on a re-plan, the edited plan. The format step prices this text,
 * so the estimate counts the same input the run sends.
 */
export const directedPlanBrief = ({
  brief,
  context,
  previous
}: {
  brief: string;
  context?: PlanBeatsContext;
  previous?: readonly TimelineBeat[];
}): string =>
  [
    brief.trim(),
    context ? contextNote(context) : "",
    previous && previous.length > 0 ? previousPlanNote(previous) : ""
  ]
    .filter((part) => part.length > 0)
    .join("\n");

/**
 * Draft the beat list. Returns the beats; writing them onto the sequence is
 * {@link applyBeatPlan}'s job, so a caller can review the result before it
 * touches a document.
 */
export async function planBeats({
  brief,
  format,
  model = STUDIO_DIRECTOR_MODEL,
  previous,
  context,
  request = (command, data, signal) =>
    rpcRequest(command, data, undefined, signal),
  signal
}: PlanBeatsOptions): Promise<TimelineBeat[]> {
  const trimmed = brief.trim();
  if (trimmed.length === 0) {
    throw new Error("Write what the video is before planning the beats.");
  }
  // One beat per placed clip: the plan describes the timeline the creator
  // already built, so its length is the clip count and not the format's.
  const placed = context?.clips?.length ?? 0;
  const shotCount = clampShotCount(placed > 0 ? placed : format.beatCount);
  const directedBrief = directedPlanBrief({
    brief: trimmed,
    context,
    previous
  });

  const result = await request(
    "generate_text",
    {
      provider: model.provider,
      model: model.id,
      system: DIRECTOR_SYSTEM_PROMPT,
      prompt: buildDirectorPrompt(
        directedBrief,
        "",
        shotCount,
        format.aspectRatio,
        ""
      ),
      max_tokens: 8192,
      schema: buildScreenplaySchema(shotCount),
      schema_name: SCREENPLAY_TOOL_NAME,
      schema_description: SCREENPLAY_TOOL_DESCRIPTION
    },
    signal
  );

  const parsed = result["data"]
    ? parseScreenplay(result["data"], {
        shotCount,
        aspectRatio: format.aspectRatio
      })
    : null;
  // A provider without structured output, or the fake one, still leaves the
  // creator with an editable plan — the same rule the Director node applies.
  const screenplay =
    parsed && parsed.shots.length > 0
      ? parsed
      : fallbackScreenplay({
          brief: trimmed,
          style: "",
          shotCount,
          aspectRatio: format.aspectRatio
        });
  const wantsMusic = format.tracks.some((track) => track.name === "Music");
  return screenplay.shots.map((shot, index) => {
    const beat = beatFromShot(shot, screenplay, format, wantsMusic);
    const source = context?.clips?.[index];
    if (source) {
      beat.source_clip_id = source.clipId;
    }
    return beat;
  });
}

/** Write a drafted plan onto the sequence and stop at the review (PRD § 8.2). */
export function applyBeatPlan(
  store: TimelineStoreApi,
  beats: readonly TimelineBeat[],
  planFingerprint?: string
): void {
  // A finished sequence is in the editor. A new plan updates its beats and
  // leaves it there rather than reopening the guided review.
  const finished = store.getState().setup?.stage === "done";
  const patch: {
    beats: TimelineBeat[];
    stage: "review" | "done";
    planFingerprint?: string;
  } = {
    beats: [...beats],
    stage: finished ? "done" : "review"
  };
  if (planFingerprint) {
    patch.planFingerprint = planFingerprint;
  }
  // `timelineSetup` is intentionally passthrough, but the store action's
  // public patch type predates this additive persisted field. Keep the cast at
  // this one boundary until the shared store contract is widened.
  // SAFETY: the patch carries the fields the store's setup patch type names,
  // plus the additive persisted `planFingerprint` that type predates.
  store
    .getState()
    .setSetup(
      patch as unknown as Parameters<
        ReturnType<TimelineStoreApi["getState"]>["setSetup"]
      >[0]
    );
}

/**
 * What a beat can describe: a picture. An allowlist rather than a filter on
 * what to skip — a dropped video also places its extracted audio as a second
 * imported clip, and excluding that one name pattern would have let the next
 * companion clip through just as quietly.
 */
const SHOT_MEDIA_TYPES = new Set(["video", "image"]);

/**
 * The plan's context, read off the sequence itself: the composer's references
 * and entities from `setup`, and the clips already placed. A clip is the
 * creator's own until step 3 generates one, so an imported picture clip is
 * exactly the dropped media the plan has to describe (PRD § 8.1).
 */
export const planContextOf = (store: TimelineStoreApi): PlanBeatsContext => {
  const state = store.getState();
  const { references, entityIds, creativeContext } = readVideoSetupContext(
    state.setup
  );
  return {
    references,
    entityIds,
    creativeContext,
    clips: state.clips
      .filter(
        (clip) =>
          clip.sourceType === "imported" && SHOT_MEDIA_TYPES.has(clip.mediaType)
      )
      .slice()
      .sort((left, right) => left.startMs - right.startMs)
      .map((clip) => ({
        clipId: clip.id,
        name: clip.name,
        mediaType: clip.mediaType === "image" ? "image" : "video",
        ...(clip.currentAssetId && { assetId: clip.currentAssetId })
      }))
  };
};

/**
 * Why a finished plan was not written: the sequence's setup changed at the
 * same stage while the Director was writing, so the answer no longer matches
 * what is on screen.
 */
export const PLAN_INPUTS_CHANGED =
  "The video setup changed while the beats were being planned. Plan the beats again.";

/** Why a second Director run on the same sequence was refused. */
export const PLAN_IN_PROGRESS =
  "The beats are already being planned. Wait for that plan, or cancel it.";

/** What the agent is told when the creator canceled its plan. */
export const PLAN_CANCELED = "The plan was canceled before it was written.";

/**
 * The Director run on each sequence, whichever caller started it. The flow and
 * the agent bridge each plan on their own, so without one registry both could
 * pay for a plan, and the second write threw the first one away.
 */
const activePlans = new WeakMap<TimelineStoreApi, AbortController>();
const planListeners = new Set<() => void>();
const notifyPlans = (): void => {
  planListeners.forEach((listener) => listener());
};
const subscribePlans = (listener: () => void): (() => void) => {
  planListeners.add(listener);
  return () => {
    planListeners.delete(listener);
  };
};

/**
 * Claims the sequence for one Director run. Throws {@link PLAN_IN_PROGRESS}
 * when another caller's run holds it. `replacing` is the caller's own earlier
 * run, which a new run supersedes. Returns the release.
 */
export const beginPlanRun = (
  store: TimelineStoreApi,
  controller: AbortController,
  replacing: AbortController | null = null
): (() => void) => {
  const active = activePlans.get(store);
  if (active && active !== replacing && !active.signal.aborted) {
    throw new Error(PLAN_IN_PROGRESS);
  }
  activePlans.set(store, controller);
  notifyPlans();
  return () => {
    if (activePlans.get(store) === controller) {
      activePlans.delete(store);
      notifyPlans();
    }
  };
};

/** Stops whichever caller's run holds the sequence. */
export const cancelPlanRun = (store: TimelineStoreApi): void => {
  const active = activePlans.get(store);
  if (active) {
    active.abort();
    activePlans.delete(store);
    notifyPlans();
  }
};

/** Whether any caller is planning this sequence, as React state. */
const usePlanRunActive = (store: TimelineStoreApi): boolean =>
  useSyncExternalStore(subscribePlans, () => activePlans.has(store));

export interface UsePlanBeatsResult {
  /**
   * Draft and apply, reading the brief and format off the sequence. `context`
   * defaults to the sequence's own references, entities and placed clips; pass
   * `{}` to plan from the brief alone.
   *
   * Resolves true when the plan was written onto the sequence and false when
   * it was dropped because the run was canceled, superseded, or the creator
   * left the stage. A plan dropped because the setup changed at the same stage
   * rejects with {@link PLAN_INPUTS_CHANGED}, so the caller does not advance
   * to an empty review.
   */
  plan: (options?: {
    replan?: boolean;
    context?: PlanBeatsContext;
    signal?: AbortSignal;
  }) => Promise<boolean>;
  /** Stop the active request and prevent any late result from being adopted. */
  cancel: () => void;
  planning: boolean;
  error: string | null;
}

export function usePlanBeats(): UsePlanBeatsResult {
  const { t } = useTranslation();
  const store = useTimelineStoreApi();
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Which request the hook is still waiting for. A Director call can outlive
  // the stage that asked for it, so an older answer must not overwrite the
  // beats a newer one wrote, nor clear the wait a newer one owns.
  const requestRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);
  // The agent's plan holds the steps too, so the creator can wait or cancel.
  const runActive = usePlanRunActive(store);

  const cancel = useCallback(() => {
    requestRef.current += 1;
    activeControllerRef.current?.abort();
    activeControllerRef.current = null;
    cancelPlanRun(store);
    setPlanning(false);
  }, [store]);

  useEffect(
    () => () => {
      requestRef.current += 1;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
    },
    []
  );

  const plan = useCallback(
    async ({
      replan = false,
      context,
      signal
    }: {
      replan?: boolean;
      context?: PlanBeatsContext;
      signal?: AbortSignal;
    } = {}): Promise<boolean> => {
      const setup = store.getState().setup;
      const format = videoFormatById(setup?.format);
      if (!format) {
        const message = "Choose a format before planning the beats.";
        setError(message);
        throw new Error(message);
      }
      const controller = new AbortController();
      let release: () => void;
      try {
        release = beginPlanRun(store, controller, activeControllerRef.current);
      } catch (cause) {
        setError(PLAN_IN_PROGRESS);
        throw cause;
      }
      const token = (requestRef.current += 1);
      activeControllerRef.current?.abort();
      activeControllerRef.current = controller;
      const abortOwnedRequest = () => controller.abort();
      if (signal?.aborted === true) {
        controller.abort();
      } else {
        signal?.addEventListener("abort", abortOwnedRequest, { once: true });
      }
      const originStage = setup?.stage;
      const selectedModel = setup?.directorModel
        ? {
            id: setup.directorModel.id,
            provider: setup.directorModel.provider
          }
        : STUDIO_DIRECTOR_MODEL;
      const planContext = context ?? planContextOf(store);
      const fingerprint = videoPlanFingerprint({
        brief: setup?.brief ?? "",
        formatId: setup?.format,
        context: planContext
      });
      setError(null);
      setPlanning(true);
      try {
        const beats = await planBeats({
          brief: setup?.brief ?? "",
          format,
          // The flow's format step writes the creator's pick here, so a
          // re-plan and the estimate they saw run on the same model. Absent —
          // an agent-driven sequence, or a document older than the picker —
          // keeps the curated director.
          model: selectedModel,
          previous: replan ? setup?.beats : undefined,
          context: planContext,
          signal: controller.signal
        });
        // The creator left the stage this plan was asked from, so the plan
        // they are looking at now stays: a late answer neither replaces their
        // draft nor pulls them back to the review.
        if (
          token !== requestRef.current ||
          controller.signal.aborted ||
          store.getState().setup?.stage !== originStage
        ) {
          return false;
        }
        // Same stage, different setup: the answer is for inputs that are no
        // longer on screen. The drop is a failure, so the caller stays on
        // this stage with the reason instead of advancing to an empty review.
        if (store.getState().setup !== setup) {
          throw new Error(PLAN_INPUTS_CHANGED);
        }
        applyBeatPlan(store, beats, fingerprint);
        return true;
      } catch (cause) {
        if (token !== requestRef.current || controller.signal.aborted) {
          return false;
        }
        setError(cause instanceof Error ? cause.message : String(cause));
        throw cause;
      } finally {
        release();
        signal?.removeEventListener("abort", abortOwnedRequest);
        if (activeControllerRef.current === controller) {
          activeControllerRef.current = null;
        }
        if (token === requestRef.current) {
          setPlanning(false);
        }
      }
    },
    [store]
  );

  return {
    plan,
    cancel,
    planning: planning || runActive,
    error: refusalText(error, t)
  };
}

export default usePlanBeats;
