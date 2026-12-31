/**
 * The video flow's config: the one place that maps a sequence's `setup.stage`
 * onto a step (PRD § 6.4, § 8.1–8.3).
 *
 * Everything the flow needs is on the document, so any host — the New Project
 * tab, a workspace timeline tab, the Studio timeline page — builds the same
 * config from the open sequence and gets the same four steps back. A sequence
 * with no `setup` maps to no step: it belongs to the editor, exactly as it did
 * before this flow existed (D3, criterion 2).
 */

import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { clampShotCount } from "@nodetool-ai/protocol";
import type { TimelineSetupStage } from "@nodetool-ai/timeline";

import {
  useTimelineStore,
  useTimelineStoreApi
} from "../../../editor_host/timeline/TimelineStore";
import {
  directedPlanBrief,
  usePlanBeats,
  videoPlanFingerprint,
  type PlanBeatsContext
} from "../../../editor_host/timeline/hooks/usePlanBeats";
import type {
  SetupFlowConfig,
  SetupOperationContext,
  SetupStep
} from "../types";
import type { VideoSetupContext, VideoSetupReference } from "./setupContext";
import { readVideoSetupContext, useVideoSetupContext } from "./setupContext";

export type { VideoSetupContext, VideoSetupReference } from "./setupContext";
import { FormatStep } from "./FormatStep";
import { DirectorModelPicker } from "./DirectorModelPicker";
import { IdeaStep } from "./IdeaStep";
import { LookStep, useLookStep } from "./LookStep";
import { ReviewStep } from "./ReviewStep";
import { videoFormatById } from "./formats";
import { toLanguageModelValue, useDirectorModel } from "./directorModel";
import {
  productionBlockerText,
  productionGenerationBlocker,
  productionReviewFingerprint,
  REVIEW_REQUIRED
} from "./productionAuthoring";
import { assetIdFromLocator } from "../../../utils/mediaRef";

/**
 * A sequence's stage, with the field's absence read as `done` — an old
 * sequence has no setup and opens as the editor, as it always did.
 */
export const useVideoSetupStage = (): TimelineSetupStage =>
  useTimelineStore((state) => state.setup?.stage ?? "done");

/**
 * The document a sequence created from an entry card starts life with: the
 * typed prompt as the brief, the stage at `idea` (PRD § 6.1). The create
 * endpoint takes no document, so the host PATCHes this straight after creating
 * the sequence — before the flow reads it, so the copy the flow loads is
 * already the one the creator asked for.
 *
 * `context` is optional and only written when it holds something, so every
 * existing caller keeps the document it had.
 */
export const newVideoSetupDocument = (
  brief: string,
  context: VideoSetupContext = {}
) => {
  // Each field is added only when it holds something, so a caller with no
  // context writes the document it wrote before these existed. An explicit
  // `undefined` would not do: `timelineSetup` is a passthrough schema, and an
  // omitted key and a key holding `undefined` are different on the wire.
  const carried: {
    references?: VideoSetupReference[];
    entityIds?: string[];
    creative_context?: VideoSetupContext["creativeContext"];
  } = {};
  if (context.references && context.references.length > 0) {
    carried.references = [...context.references];
  }
  if (context.entityIds && context.entityIds.length > 0) {
    carried.entityIds = [...context.entityIds];
  }
  const carriedBindings = (context.references ?? []).flatMap((reference) => {
    const assetId = assetIdFromLocator(reference.uri);
    if (!assetId || reference.role === "inspiration") {
      return [];
    }
    return [
      {
        kind: reference.role ?? "product",
        asset_id: assetId,
        ...(reference.name && { label: reference.name })
      }
    ];
  });
  if (context.creativeContext || carriedBindings.length > 0) {
    const creativeContext: NonNullable<VideoSetupContext["creativeContext"]> = {
      schema_version: 1,
      ...context.creativeContext
    };
    if (context.creativeContext?.approved_claims) {
      creativeContext.approved_claims = [
        ...context.creativeContext.approved_claims
      ];
    }
    if (context.creativeContext?.prohibited_claims) {
      creativeContext.prohibited_claims = [
        ...context.creativeContext.prohibited_claims
      ];
    }
    const bindings = [
      ...(context.creativeContext?.reference_bindings ?? []),
      ...carriedBindings
    ].filter(
      (binding, index, all) =>
        all.findIndex(
          (candidate) =>
            candidate.kind === binding.kind &&
            candidate.asset_id === binding.asset_id
        ) === index
    );
    if (bindings.length > 0) {
      creativeContext.reference_bindings = bindings;
    }
    carried.creative_context = creativeContext;
  }
  return {
    tracks: [],
    clips: [],
    markers: [],
    setup: { stage: "idea" as const, brief, ...carried }
  };
};

/** The flow's name, above the stepper. Each step body carries its own heading. */

/**
 * What a plan was drafted from. Two runs of the Director over the same brief
 * and format produce the same kind of plan, so this is the whole test for
 * whether the plan on the document still answers the current inputs (F15).
 */
export interface VideoSetupFlowOptions {
  /**
   * Runs after the last step writes stage `done` — the host opens the cut. The
   * step stays pending until it settles, so a host can save first.
   */
  onFinish?: () => void | Promise<void>;
  /**
   * Hands the brief to the script flow (E3); its `Send to timeline` returns.
   * A host that cannot open a script passes nothing, and the card is offered
   * disabled rather than enabled with nothing behind it (F5).
   */
  onStartFromScript?: (
    brief: string,
    creativeContext?: VideoSetupContext["creativeContext"]
  ) => void;
}

export const useVideoSetupFlow = ({
  onFinish,
  onStartFromScript
}: VideoSetupFlowOptions = {}): SetupFlowConfig<TimelineSetupStage> => {
  const { t } = useTranslation();
  const labels = useMemo(() => ({ title: t("flowShell.titles.video") }), [t]);
  const stage = useVideoSetupStage();
  const [reviewError, setReviewError] = useState<string>();
  const [contextError, setContextError] = useState<string>();
  const [importingMedia, setImportingMedia] = useState(false);
  // A Generate that failed after the host had replaced the shell with its
  // wait. The shell that comes back never saw the failure, so Look keeps it.
  const [generateError, setGenerateError] = useState<string>();
  const store = useTimelineStoreApi();
  const setSetup = useTimelineStore((state) => state.setSetup);
  const brief = useTimelineStore((state) => state.setup?.brief ?? "");
  const formatId = useTimelineStore((state) => state.setup?.format);
  const persistedPlanFingerprint = useTimelineStore(
    (state) => state.setup?.["planFingerprint"]
  );
  const reviewedProduction = useTimelineStore(
    (state) => state.setup?.["production_review_fingerprint"]
  );
  const clips = useTimelineStore((state) => state.clips);
  const beats = useTimelineStore((state) => state.setup?.beats);
  const updateBeat = useTimelineStore((state) => state.updateBeat);
  const {
    plan,
    cancel: cancelPlan,
    planning,
    error: planError
  } = usePlanBeats();
  // The beats are drafted by whichever model the format step picked, so the
  // estimate, the block and the run all read the one field it writes.
  const director = useDirectorModel();

  // The two look choices, read off the document so a remount resumes with the
  // choices the creator made (F17). Voiceover is a field of its own: absent
  // means they have not said, and then the beats' own lines decide. Music is
  // per beat, which is where PRD § 8.5 puts it.
  const storedVoiceover = useTimelineStore((state) => state.setup?.voiceover);
  const [musicChoice, setMusicChoice] = useState<boolean | null>(null);
  const voiceOn =
    storedVoiceover ??
    (beats ?? []).some((beat) => (beat.voiceover ?? "").trim().length > 0);
  const musicOn = musicChoice ?? (beats ?? []).some((beat) => beat.music);
  const look = useLookStep({ voiceOn, musicOn });

  const { references, entityIds, creativeContext } = useVideoSetupContext();
  const planContext = useMemo<PlanBeatsContext>(
    () => ({
      references,
      entityIds,
      creativeContext,
      clips: clips
        .filter(
          (clip) =>
            clip.sourceType === "imported" &&
            (clip.mediaType === "video" || clip.mediaType === "image")
        )
        .slice()
        .sort((left, right) => left.startMs - right.startMs)
        .map((clip) => ({
          clipId: clip.id,
          name: clip.name,
          mediaType: clip.mediaType === "image" ? "image" : "video",
          ...(clip.currentAssetId && { assetId: clip.currentAssetId })
        }))
    }),
    [clips, creativeContext, entityIds, references]
  );
  // The persisted fingerprint is the source of truth after reload. A missing
  // value is treated as current for legacy plans, preserving their old flow.
  // The model is left out: switching it changes who drafts, not what the plan
  // answers, so it must not force a paid re-plan.
  const inputsKey = videoPlanFingerprint({
    brief,
    formatId,
    context: planContext
  });
  const hasPlan = (beats?.length ?? 0) > 0;
  const reviewKey = productionReviewFingerprint({ inputsKey, beats });
  const hasProductionContext =
    creativeContext !== undefined ||
    (beats ?? []).some((beat) => beat.production !== undefined);
  const productionBlocker = productionBlockerText(
    hasProductionContext && reviewedProduction !== reviewKey
      ? REVIEW_REQUIRED
      : productionGenerationBlocker(
          beats ?? [],
          (creativeContext?.reference_bindings?.length ?? 0) > 0
        ),
    t
  );
  // Older plans have no persisted fingerprint. Keep the old flow's
  // in-session baseline so edits still require an explicit re-plan, while a
  // reload of an old document remains eligible to continue as before.
  const [legacyPlanInputs, setLegacyPlanInputs] = useState<string | null>(null);
  if (typeof persistedPlanFingerprint !== "string") {
    if (hasPlan && legacyPlanInputs === null) {
      setLegacyPlanInputs(inputsKey);
    } else if (!hasPlan && legacyPlanInputs !== null) {
      setLegacyPlanInputs(null);
    }
  }
  const planIsCurrent =
    hasPlan &&
    (typeof persistedPlanFingerprint === "string"
      ? persistedPlanFingerprint === inputsKey
      : legacyPlanInputs === null || legacyPlanInputs === inputsKey);

  // Switching Voiceover is a decision about the output, so it is written down
  // as one. A cut that comes out silent is then the creator's word rather than
  // an inference from whether the Director happened to write any lines (F11,
  // F17).
  const handleVoice = useCallback(
    (on: boolean) => setSetup({ voiceover: on }),
    [setSetup]
  );

  // The bed is a per-beat field of the plan (PRD § 8.5), so the switch writes
  // it onto the document rather than only into this hook: a remount reads the
  // creator's choice back off the beats (F17).
  const handleMusic = useCallback(
    (on: boolean) => {
      setMusicChoice(on);
      for (const beat of beats ?? []) {
        updateBeat(beat.id, { music: on });
      }
    },
    [beats, updateBeat]
  );

  const onStageChange = useCallback(
    (next: TimelineSetupStage) => {
      setGenerateError(undefined);
      setSetup({ stage: next });
    },
    [setSetup]
  );

  // Jobs may already be away when this runs, so it never throws: a rejection
  // would put a paid retry on the button.
  const handOver = useCallback(async () => {
    try {
      await onFinish?.();
    } catch {
      // The host owns opening the cut. The document already reads `done`.
    }
  }, [onFinish]);

  // Whether a step of this flow wrote `done` and owns the hand-off.
  const handingOverRef = useRef(false);
  // Whether this flow showed a step. An empty store reads `done` before the
  // document loads, and a document loaded as `done` is the host's to finish.
  const sawStepRef = useRef(false);
  // The agent can write `done` while the flow is up (`ui_timeline_set_setup`,
  // `ui_timeline_generate_from_beats`). No step answers for it, so the host
  // would wait forever. Once any clips are away, this hands over instead.
  const clipsAway = useTimelineStore((state) => {
    const prepared = state.setup?.prepared_generation;
    return prepared === undefined || prepared.status === "submitted";
  });
  useEffect(() => {
    if (stage !== "done") {
      sawStepRef.current = true;
      handingOverRef.current = false;
      return;
    }
    if (!sawStepRef.current || handingOverRef.current || !clipsAway) {
      return;
    }
    handingOverRef.current = true;
    void handOver();
  }, [clipsAway, handOver, stage]);

  const finish = useCallback(async () => {
    handingOverRef.current = true;
    setSetup({ stage: "done" });
    await handOver();
  }, [handOver, setSetup]);

  // The creative context typed on step 1 goes too: the host discards this
  // draft, and the script carries the same fields. Read at click time, so a
  // field committed by the blur the click caused is included.
  const startFromScript = useCallback(
    () =>
      onStartFromScript?.(
        brief,
        readVideoSetupContext(store.getState().setup).creativeContext
      ),
    [brief, onStartFromScript, store]
  );

  const runPlan = useCallback(
    async (operation?: SetupOperationContext) => {
      // A second run over an edited plan sends that plan back as context, so the
      // creator's edits shape the rewrite instead of being discarded (F15).
      // Nothing else is passed: `plan` reads its own context off the sequence —
      // the composer's references and entities, and any clips the creator
      // dropped on step 1 (F4, F10, PRD § 8.1). A plan that was not written
      // returns false, so the shell stays on this step instead of advancing
      // to an empty review.
      return plan({ replan: hasPlan, signal: operation?.signal });
    },
    [hasPlan, plan]
  );

  // The planner keeps one error for every run. The review shows it only for
  // its own Re-plan, and only until the creator leaves the review: a failed
  // format-step plan, or a Re-plan that failed before Back, is not this
  // visit's news.
  const [replanErrorStage, setReplanErrorStage] =
    useState<TimelineSetupStage | null>(null);
  if (replanErrorStage !== null && replanErrorStage !== stage) {
    setReplanErrorStage(null);
  }

  const replan = useCallback(() => {
    // The review's own `Re-plan` runs outside the shell's primary button, so a
    // refusal has no button to land on. The step keeps the plan it had and
    // the review shows the hook's error.
    setReplanErrorStage("review");
    void runPlan().catch(() => undefined);
  }, [runPlan]);
  const reviewPlanError = replanErrorStage === "review" ? planError : null;

  // Nothing generated is worth carrying into the paid step: an empty beat
  // renders an empty prompt, and a beat with no length renders nothing at all
  // (F20).
  // A plan over dropped media writes one beat per placed clip, so the cost
  // line counts what `planBeats` will ask for rather than the template's.
  const placedClips = planContext.clips?.length ?? 0;
  const draftBeatCount =
    placedClips > 0
      ? clampShotCount(placedClips)
      : videoFormatById(formatId)?.beatCount;
  const draftResult =
    draftBeatCount === undefined
      ? t("flowShell.video.draft")
      : t(
          placedClips > 0
            ? "flowShell.video.draftPerClip"
            : "flowShell.video.draftCount",
          { count: draftBeatCount }
        );

  // The estimate prices what the Director is sent, not only the brief: the
  // context lines and, on a re-plan, the edited plan go with it.
  const plannedBrief = directedPlanBrief({
    brief,
    context: planContext,
    previous: hasPlan ? beats : undefined
  });

  const reviewBlocker = productionBlockerText(
    productionGenerationBlocker(beats ?? [], false),
    t
  );

  // The review's Re-plan is the same paid run as the format step's button,
  // so it carries the same model, price and wait beside it.
  const replanGeneration = useMemo(
    () => ({
      result: draftResult,
      next: t("flowShell.video.replanNext"),
      model: director.model ? toLanguageModelValue(director.model) : null,
      brief: plannedBrief,
      maxOutputTokens: 8192
    }),
    [director.model, draftResult, plannedBrief, t]
  );

  const emptyBeats = (beats ?? []).filter(
    (beat) => beat.prompt.trim().length === 0 || !(beat.duration_ms > 0)
  ).length;

  const steps = useMemo<SetupStep<TimelineSetupStage>[]>(
    () => [
      {
        stage: "idea",
        label: t("flowShell.common.idea"),
        primaryLabel: t("flowShell.common.continue"),
        // An upload still running would land after the stage moved, and the
        // plan would be drafted without that media, so Continue waits for it.
        canAdvance:
          brief.trim().length > 0 && !contextError && !importingMedia,
        blockedReason: importingMedia
          ? t("flowShell.video.uploading")
          : (contextError ??
            // Placed media alone does not advance: the brief says what to
            // make of it, as the upload notice asks.
            (placedClips > 0
              ? t("flowShell.video.sayWhat")
              : t("flowShell.video.describeOrMedia"))),
        // Change flow discards this draft, so it waits for the upload too.
        holdNavigation: importingMedia,
        render: (context) =>
          createElement(IdeaStep, {
            readOnly: context?.readOnly ?? false,
            // The blank escape hatch and the last step land in the same place:
            // stage `done` and the timeline (PRD § 8.1).
            onStartBlank: () => void finish(),
            onStartFromScript: onStartFromScript ? startFromScript : undefined,
            onValidationChange: setContextError,
            onImportingChange: setImportingMedia
          })
      },
      {
        // Format and review are both step 2, so they collapse to one stepper
        // entry (PRD § 6.2).
        stage: "format",
        label: t("flowShell.video.beats"),
        // A plan that still answers the brief and format on the document is
        // the plan the creator edited, so coming back here and pressing on
        // returns them to it rather than replacing it (F15).
        primaryLabel: planIsCurrent
          ? t("flowShell.video.continueToBeats")
          : hasPlan
            ? t("flowShell.video.replan")
            : t("flowShell.video.plan"),
        // A reopened draft carries the model it last used, which the
        // providers may have dropped since, so the plan waits for the list.
        // A plan that is kept spends nothing, so it needs no model.
        canAdvance:
          videoFormatById(formatId) !== null &&
          (planIsCurrent || (director.model !== null && !director.loading)),
        blockedReason:
          videoFormatById(formatId) === null
            ? t("flowShell.video.pickTemplate")
            : director.loading
              ? t("flowShell.video.loadingModels")
              : director.error
                ? t("flowShell.video.modelListFailed")
                : director.noProvider
                  ? t("flowShell.video.noLanguageProvider")
                  : t("flowShell.video.pickModel"),
        generation: planIsCurrent
          ? undefined
          : {
              result: draftResult,
              next: hasPlan
                ? t("flowShell.video.inputsChanged")
                : t("flowShell.video.reviewNext"),
              model: director.model
                ? toLanguageModelValue(director.model)
                : null,
              brief: plannedBrief,
              maxOutputTokens: 8192,
              concise: true,
              hideTokenEstimate: true
            },
        footerControls: (context) =>
          createElement(DirectorModelPicker, { readOnly: context.readOnly }),
        pending: planning,
        pendingLabel: t("flowShell.video.planning"),
        // The wait can be the agent's plan, which no button of this step
        // started, so Cancel stops whichever run holds the sequence.
        onCancel: cancelPlan,
        render: () => createElement(FormatStep),
        // The Director runs here and writes text only — no clip, no job (D4,
        // criterion 3). A refused run leaves the creator on the format step
        // with the reason on the button, which is what the throw is for.
        onAdvance: planIsCurrent ? undefined : runPlan
      },
      {
        stage: "review",
        label: t("flowShell.video.beats"),
        primaryLabel: t("flowShell.video.continueToLook"),
        // The look step's own check, so Continue is never offered toward a
        // Generate that refuses the plan (on-camera speech, invalid takes).
        canAdvance:
          hasPlan && emptyBeats === 0 && !reviewError && !reviewBlocker,
        blockedReason:
          reviewError ??
          reviewBlocker ??
          (hasPlan
            ? t("flowShell.video.fillBeats", { count: emptyBeats })
            : t("flowShell.video.planFirst")),
        // `Re-plan` runs outside the shell's primary button, so the shell has
        // to read its wait: the creator cannot leave the plan while the plan
        // is being rewritten under them (F2).
        pending: planning,
        pendingLabel: t("flowShell.video.replanning"),
        onCancel: cancelPlan,
        render: (context) =>
          createElement(ReviewStep, {
            onReplan: replan,
            replanPending: planning,
            error: reviewPlanError,
            onValidationChange: setReviewError,
            generation: replanGeneration,
            readOnly: context?.readOnly ?? false
          }),
        onAdvance: () => {
          setSetup({ production_review_fingerprint: reviewKey });
        }
      },
      {
        stage: "look",
        label: t("flowShell.common.look"),
        primaryLabel: t("flowShell.video.generateVideo"),
        // The agent can re-plan while Look is up. Generate would render
        // beats that are about to be replaced.
        canAdvance: !productionBlocker && !planning && look.canAdvance,
        blockedReason:
          productionBlocker ??
          (planning ? t("flowShell.video.beingPlanned") : look.blockedReason),
        primaryDetail: look.primaryDetail,
        // The placeholders are written before the first await, so a Cancel
        // could never leave the draft unchanged.
        cancelable: false,
        render: () =>
          createElement(LookStep, {
            voiceOn,
            musicOn,
            onVoiceChange: handleVoice,
            onMusicChange: handleMusic,
            musicAvailable: look.musicAvailable,
            error: generateError
          }),
        // `generate` writes the terminal stage itself, before it enqueues
        // anything (D3); the host opens the timeline once the jobs are away.
        onAdvance: async (operation) => {
          if (productionBlocker) {
            throw new Error(productionBlocker);
          }
          setGenerateError(undefined);
          handingOverRef.current = true;
          // `generate` writes `done` before its last save, and the host then
          // replaces the shell with its wait. A failure after that returns
          // to Look in a shell that never saw it, so the step shows it.
          let leftShell = false;
          const unsubscribe = store.subscribe((state) => {
            if (state.setup?.stage === "done") {
              leftShell = true;
            }
          });
          try {
            await look.generate(operation?.signal);
          } catch (cause) {
            handingOverRef.current = false;
            if (leftShell) {
              setGenerateError(
                cause instanceof Error ? cause.message : String(cause)
              );
            }
            throw cause;
          } finally {
            unsubscribe();
          }
          await handOver();
        }
      }
    ],
    [
      brief,
      cancelPlan,
      director.error,
      director.loading,
      director.model,
      director.noProvider,
      contextError,
      draftResult,
      emptyBeats,
      finish,
      formatId,
      generateError,
      handOver,
      handleMusic,
      handleVoice,
      hasPlan,
      importingMedia,
      look,
      musicOn,
      onStartFromScript,
      placedClips,
      planIsCurrent,
      plannedBrief,
      planning,
      productionBlocker,
      reviewBlocker,
      reviewKey,
      reviewError,
      reviewPlanError,
      replanGeneration,
      setSetup,
      replan,
      runPlan,
      startFromScript,
      store,
      t,
      voiceOn
    ]
  );

  return { labels, steps, stage, onStageChange };
};

export default useVideoSetupFlow;
