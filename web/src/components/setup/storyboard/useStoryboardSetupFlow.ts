/**
 * The storyboard flow's config: the one place that maps a board's
 * `setupStage` onto a step (PRD § 6.4, § 7.1–7.3).
 *
 * Everything the flow needs is on the document, so any host — the New Project
 * tab, a workspace storyboard tab, a Studio page — builds the same config from
 * a board id and gets the same three steps back (Idea, Story, References).
 * Finishing opens the board directly without rendering stills. `done` (and any
 * legacy removed stage such as `look`) maps to no step: the board belongs to
 * the editor from there on (D3).
 *
 * The flow owns the one `useDirectScreenplay` instance the whole of step 2
 * runs on. The review step's `Rewrite from brief` is the same call as the
 * genre step's button, so the shell has to see that wait too — otherwise the
 * creator can leave a screenplay that is being replaced under them (F2).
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
import type { TFunction } from "i18next";
import { clampShotCount } from "@nodetool-ai/protocol";
import type {
  StoryboardDocumentSchema,
  StoryboardSetupStage
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";

import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { useDirectScreenplay } from "../../../editor_host/storyboard/useDirectScreenplay";
import { useGenerateBeatSheet } from "../../../editor_host/storyboard/useGenerateBeatSheet";
import { useImportSource } from "../../../editor_host/storyboard/useImportSource";
import {
  cancelBoardDirecting,
  useBoardDirecting
} from "../../../editor_host/storyboard/directorRuns";
import { openPageTab } from "../../workspace/openPageTab";
import type { SetupFlowConfig, SetupStep } from "../types";
import { BeatSheetStep } from "./BeatSheetStep";
import { GenreFooterControls, GenreStep } from "./GenreStep";
import { EntitiesStep, type EntityCreation } from "./EntitiesStep";
import { IdeaStep } from "./IdeaStep";
import { ReviewStep } from "./ReviewStep";
import { beatsFromShots } from "../../../editor_host/storyboard/beatSheetMentions";
import {
  DEFAULT_SETUP_SHOT_COUNT,
  boardScreenplaySnapshot,
  keepPreviousScreenplay,
  setSetupShotCount,
  useDirectedFrom,
  useSetupShotCount
} from "./setupChoices";
import {
  boardDirectionFingerprint,
  storyboardCreativeContextOf
} from "../../../editor_host/storyboard/directionFingerprint";
import {
  productionAuthoringBlocker,
  productionBlockerText,
  productionReviewFingerprint
} from "../video/productionAuthoring";
import { noteFirstResult } from "../../../lib/firstResult";

/** Stages that currently render a guided step. Legacy stages (e.g. `look`) open the board. */
const ACTIVE_SETUP_STAGES: ReadonlySet<string> = new Set([
  "idea",
  "beats",
  "genre",
  "review",
  "entities"
]);

/**
 * A board's stage, with absent or retired stages (such as `look`) read as
 * `done` — old boards and finished drafts open directly as the editor (D3).
 */
export const useStoryboardSetupStage = (
  boardId: string
): StoryboardSetupStage =>
  useStoryboardStore((state) => {
    const stage = state.boards[boardId]?.setupStage;
    return stage && ACTIVE_SETUP_STAGES.has(stage) ? stage : "done";
  });

/**
 * The document a board created from an entry card starts life with: the typed
 * prompt as the brief, the stage at `idea` (PRD § 6.1). Written at create time
 * rather than patched afterwards, so the server copy the flow then loads is
 * already the one the creator asked for.
 */
export const newStoryboardSetupDocument = (
  brief: string
): StoryboardDocumentSchema => ({
  screenplay: null,
  shots: [],
  brief,
  style: "",
  entityIds: [],
  aspectRatio: "16:9",
  setupStage: "idea",
  genre: "",
  directorModel: null,
  imageModel: null,
  videoModel: null
});

/**
 * The flow's name, beside the stepper. Each step body carries its own heading
 * and description (PRD § 7.1–7.3), so this says what is being made and no more.
 */

/** What the Beat Sheet outline pass is allowed to answer with, for the cost estimate. */
const BEAT_SHEET_MAX_OUTPUT_TOKENS = 4096;
/** What the Director is allowed to answer with, for the cost estimate. */
const DIRECTOR_MAX_OUTPUT_TOKENS = 8192;
/**
 * What the camera pass over a script kept as written may answer with. It
 * mirrors `useDirectScreenplay`, which asks for this instead of a screenplay.
 */
const CAMERA_PASS_MAX_OUTPUT_TOKENS = 4096;
const EMPTY_ENTITY_IDS: string[] = [];

const shotsLabel = (count: number, t: TFunction): string =>
  t("flowShell.storyboard.shotCount", { count });

export interface StoryboardSetupFlowOptions {
  boardId: string;
  /**
   * Runs after the last step writes stage `done` — the host's cue to show the
   * board it just built (open its tab, navigate to it).
   */
  onFinish?: () => void;
  /**
   * Runs when the creator leaves the review step, before references.
   *
   * Studio extracts the board's linked script here (PRD D9, criterion 6): the
   * words come from the screenplay the creator actually reviewed, not from the
   * Director's first draft, and extracting at the prompt would have used the
   * draft. Hosts with no linked script pass nothing.
   */
  onReviewed?: () => void | Promise<void>;
}

export const useStoryboardSetupFlow = ({
  boardId,
  onFinish,
  onReviewed
}: StoryboardSetupFlowOptions): SetupFlowConfig<StoryboardSetupStage> => {
  const { t } = useTranslation();
  const labels = useMemo(
    () => ({ title: t("flowShell.titles.storyboard") }),
    [t]
  );
  const stage = useStoryboardSetupStage(boardId);
  const [reviewError, setReviewError] = useState<string>();
  const [contextError, setContextError] = useState<string>();
  const [importingFile, setImportingFile] = useState(false);
  const setSetup = useStoryboardStore((state) => state.setSetup);
  const setBeats = useStoryboardStore((state) => state.setBeats);
  // The values a step writes before its button means anything. Read off the
  // document, so the button follows what the step actually wrote.
  const brief = useStoryboardStore(
    (state) => state.boards[boardId]?.brief ?? ""
  );
  const genre = useStoryboardStore(
    (state) => state.boards[boardId]?.genre ?? ""
  );
  const style = useStoryboardStore(
    (state) => state.boards[boardId]?.style ?? ""
  );
  const aspectRatio = useStoryboardStore(
    (state) => state.boards[boardId]?.aspectRatio ?? "16:9"
  );
  const screenplay = useStoryboardStore(
    (state) => state.boards[boardId]?.screenplay
  );
  const storedCreativeContext = useStoryboardStore(
    (state) => state.boards[boardId]?.creativeContext
  );
  const creativeContext =
    storedCreativeContext ?? storyboardCreativeContextOf(screenplay);
  const shots = useStoryboardStore((state) => state.boards[boardId]?.shots);
  const beats = useStoryboardStore((state) => state.boards[boardId]?.beats);
  const entityIds = useStoryboardStore(
    (state) => state.boards[boardId]?.entityIds ?? EMPTY_ENTITY_IDS
  );
  const directorModel = useStoryboardStore(
    (state) => state.boards[boardId]?.directorModel ?? null
  );
  // Beat sheet generation (Step 1 -> Step 2) and screenplay direction
  // (Step 2 -> Storyboard) share the per-board lock in `directorRuns`.
  const {
    generate: generateBeats,
    generating: generatingBeats,
    error: beatError,
    errorRef: beatErrorRef,
    usedFallback: beatUsedFallback,
    acceptFallback: acceptBeatFallback
  } = useGenerateBeatSheet();
  const {
    direct,
    directing: flowDirecting,
    error: directError,
    errorRef: directErrorRef,
    usedFallback,
    acceptFallback
  } = useDirectScreenplay();
  // The agent's `ui_storyboard_direct` writes the same screenplay through its
  // own hook. Its run holds these steps too, so a press here cannot pay for a
  // second screenplay while it writes.
  const boardDirecting = useBoardDirecting(boardId);
  const directing = flowDirecting || generatingBeats || boardDirecting;
  const imported = useImportSource(boardId);
  // The Director's length decides what the run writes and what it costs, so
  // it is a field on the board rather than component state a remount drops
  // (PRD § 7.7, F17).
  const shotCount = useSetupShotCount(boardId);
  const directedFrom = useDirectedFrom(boardId);
  const setShotCount = useCallback(
    (count: number) => setSetupShotCount(boardId, count),
    [boardId]
  );

  // The Director needs a language model. The footer's model field fills in
  // a default from the models this account can reach and says when there are
  // none, so the button only has to wait for a model to be on the board.
  const hasDirectorModel = Boolean(directorModel?.id);
  const directorModelReason = hasDirectorModel
    ? undefined
    : t("flowShell.storyboard.pickDirector");

  const onStageChange = useCallback(
    (next: StoryboardSetupStage) => setSetup(boardId, { stage: next }),
    [boardId, setSetup]
  );

  // PRD § 7.1: the tutorial alternative is the existing tutorials entry, which
  // opens as a workspace tab from wherever the flow is hosted.
  const openTutorial = useCallback(() => openPageTab("tutorials"), []);

  // Whether a step of this flow wrote `done` and owns the hand-off.
  const handingOverRef = useRef(false);
  // Whether this flow showed a step. An empty store reads `done` before the
  // board loads, and a board loaded as `done` is the host's to finish.
  const sawStepRef = useRef(false);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  // The agent's `ui_storyboard_set_setup`, or another tab, can write `done`
  // while the flow is up. No step answers for it, so the New tab waited on
  // "Opening your storyboard" forever. The flow hands over itself.
  useEffect(() => {
    if (stage !== "done") {
      sawStepRef.current = true;
      handingOverRef.current = false;
      return;
    }
    if (!sawStepRef.current || handingOverRef.current) {
      return;
    }
    handingOverRef.current = true;
    onFinishRef.current?.();
  }, [stage]);

  const finish = useCallback(() => {
    handingOverRef.current = true;
    setSetup(boardId, { stage: "done" });
    onFinish?.();
  }, [boardId, onFinish, setSetup]);

  const hasScreenplay = (shots?.length ?? 0) > 0;
  const hasBeats = (beats?.length ?? 0) > 0;
  const effectiveBeatShotCount = clampShotCount(
    hasBeats ? (beats?.length ?? shotCount) : shotCount
  );
  // What the run would be asked for now. A screenplay written from exactly
  // these inputs is the screenplay the button would produce, so the step
  // continues to it instead of spending on the same answer twice (F15).
  const fingerprint = useMemo(
    () =>
      boardDirectionFingerprint(
        {
          brief,
          genre,
          style,
          aspectRatio,
          entityIds,
          beats,
          creativeContext: storedCreativeContext,
          screenplay: screenplay ?? null,
          shots: shots ?? [],
          setupShotCount: hasBeats ? effectiveBeatShotCount : shotCount,
          directorModel
        },
        imported?.kind ?? "none"
      ),
    [
      aspectRatio,
      beats,
      brief,
      directorModel,
      effectiveBeatShotCount,
      entityIds,
      genre,
      hasBeats,
      imported?.kind,
      screenplay,
      shotCount,
      shots,
      storedCreativeContext,
      style
    ]
  );
  const upToDate = hasScreenplay && directedFrom === fingerprint;
  // A script kept as written is directed shot for shot: the run adds camera
  // work to the imported shots, so their count is the length and the picker
  // has nothing to change (F13).
  const cameraPass = imported?.preserveWords === true && hasScreenplay;
  const directedShotCount = cameraPass
    ? (shots?.length ?? 0)
    : hasBeats
      ? effectiveBeatShotCount
      : shotCount;
  const reviewKey = productionReviewFingerprint({
    brief,
    genre,
    creativeContext,
    shots
  });

  /**
   * Run the Director, keeping the screenplay it replaces so the review step
   * can put it back (F15). What the run was answering is recorded by the run
   * itself, so the UI and the headless path cannot disagree about it. The
   * snapshot is taken before the call but kept only when a screenplay lands:
   * a failed or canceled run replaced nothing, and must not drop the undo an
   * earlier rewrite left.
   */
  const runDirector = useCallback(
    async (requestedShots: number, signal?: AbortSignal): Promise<boolean> => {
      const board = useStoryboardStore.getState().getBoard(boardId);
      const replaced = boardScreenplaySnapshot(board);
      // The Director currently reads context from the screenplay envelope.
      // Mirror the canonical root value through the setup action before planning.
      if (board?.creativeContext) {
        setSetup(boardId, { creative_context: board.creativeContext });
      }
      const directed = await direct(boardId, requestedShots, signal);
      if (directed) {
        keepPreviousScreenplay(boardId, replaced);
        noteFirstResult("storyboard");
      }
      return directed;
    },
    [boardId, direct, setSetup]
  );

  // The review step's own rewrite. It asks for the shot count the board
  // already has rather than resetting the piece's length. It runs outside the
  // shell's button, so the flow keeps its controller and the shell's Cancel
  // aborts it (F16).
  // The run records that count as the board's length, so the genre step's
  // fingerprint answers it and its button continues to the rewrite.
  const rewriteShotCount = clampShotCount(
    hasScreenplay ? (shots?.length ?? shotCount) : shotCount
  );
  const rewriteControllerRef = useRef<AbortController | null>(null);
  // The hook keeps one error for both buttons. A failed run on the genre step
  // is reported there, so the review step only shows the failure of its own
  // rewrite, not a genre-step failure the creator stepped past.
  const [rewriteRan, setRewriteRan] = useState(false);
  const [beatRewriteRan, setBeatRewriteRan] = useState(false);
  // A failed rewrite belongs to that visit to the step. Leaving drops it,
  // so a later visit that ran nothing does not show it again.
  useEffect(() => {
    if (stage !== "review") {
      setRewriteRan(false);
    }
    if (stage !== "beats") {
      setBeatRewriteRan(false);
    }
  }, [stage]);
  const rewrite = useCallback(() => {
    setRewriteRan(true);
    rewriteControllerRef.current?.abort();
    const controller = new AbortController();
    rewriteControllerRef.current = controller;
    void runDirector(rewriteShotCount, controller.signal).finally(() => {
      if (rewriteControllerRef.current === controller) {
        rewriteControllerRef.current = null;
      }
    });
  }, [rewriteShotCount, runDirector]);
  const rewriteBeats = useCallback(() => {
    setBeatRewriteRan(true);
    rewriteControllerRef.current?.abort();
    const controller = new AbortController();
    rewriteControllerRef.current = controller;
    const count = clampShotCount(hasBeats ? (beats?.length ?? shotCount) : shotCount);
    void generateBeats(boardId, count, controller.signal).finally(() => {
      if (rewriteControllerRef.current === controller) {
        rewriteControllerRef.current = null;
      }
    });
  }, [beats?.length, boardId, generateBeats, hasBeats, shotCount]);
  const cancelRewrite = useCallback(() => {
    rewriteControllerRef.current?.abort();
    rewriteControllerRef.current = null;
  }, []);
  useEffect(() => cancelRewrite, [cancelRewrite]);
  // Cancel on either story step stops the board's run, whoever started it.
  const cancelDirecting = useCallback(() => {
    cancelRewrite();
    cancelBoardDirecting(boardId);
  }, [boardId, cancelRewrite]);

  // Entities being created from suggestions. Counted here rather than in the
  // step, so a creation that outlives the step still holds the count until it
  // lands, and the shell's Cancel stops every one in flight (F9).
  const [creatingEntities, setCreatingEntities] = useState(0);
  const entityCreationRef = useRef(new AbortController());
  const startEntityCreation = useCallback((): EntityCreation => {
    setCreatingEntities((count) => count + 1);
    let settled = false;
    return {
      signal: entityCreationRef.current.signal,
      done: () => {
        if (!settled) {
          settled = true;
          setCreatingEntities((count) => Math.max(0, count - 1));
        }
      }
    };
  }, []);
  const cancelEntityCreation = useCallback(() => {
    entityCreationRef.current.abort();
    entityCreationRef.current = new AbortController();
  }, []);

  // Every shot the creator is about to pay to render needs something to
  // render. An empty action line reaches the prompt as nothing at all (F20).
  const emptyShots = (shots ?? []).filter(
    (shot) => shot.action.trim().length === 0
  ).length;
  const reviewBlockedReason =
    reviewError ??
    productionBlockerText(productionAuthoringBlocker(shots ?? []), t) ??
    (!hasScreenplay
      ? t("flowShell.storyboard.writeOneShot")
      : emptyShots > 0
        ? t("flowShell.storyboard.emptyShots", { count: emptyShots })
        : undefined);

  const steps = useMemo<SetupStep<StoryboardSetupStage>[]>(
    () => [
      {
        stage: "idea",
        label: t("flowShell.common.idea"),
        // Step 1 always leads into the Beat Sheet. When beats (or imported
        // shots) already exist, Continue opens the Beat Sheet directly without
        // paying for another outline pass.
        primaryLabel:
          hasBeats || hasScreenplay
            ? t("flowShell.common.continue")
            : t("storyboardBeatSheet.writeBeatSheet", {
                defaultValue: "Write beat sheet"
              }),
        // An imported script that is kept verbatim is the story, so the brief
        // beside it is optional (F3).
        // A file being read lands on the brief, so Continue waits for it
        // rather than leaving it to land on a step that has moved on (F9).
        canAdvance:
          !importingFile &&
          !contextError &&
          (brief.trim().length > 0 || imported?.preserveWords === true) &&
          (hasBeats || hasScreenplay || hasDirectorModel),
        blockedReason: importingFile
          ? t("flowShell.storyboard.readingFile")
          : (contextError ??
            (brief.trim().length > 0 || imported?.preserveWords === true
              ? directorModelReason
              : t("flowShell.storyboard.sentenceOrScript"))),
        // Change flow discards this draft, so it waits for the file too.
        holdNavigation: importingFile,
        pending: hasBeats || hasScreenplay ? undefined : directing,
        pendingLabel: t("storyboardBeatSheet.writingBeatSheet", {
          count: shotCount,
          defaultValue: "Writing {{count}}-beat sheet…"
        }),
        onCancel:
          !hasBeats && !hasScreenplay && directing
            ? cancelDirecting
            : undefined,
        generation:
          hasBeats || hasScreenplay
            ? undefined
            : {
                result: t("storyboardBeatSheet.beatSheetResult", {
                  count: shotCount,
                  defaultValue: "Outline a {{count}}-beat sheet"
                }),
                next: t("storyboardBeatSheet.beatSheetNext", {
                  defaultValue:
                    "No storyboard shots or images are generated yet."
                }),
                model: directorModel,
                brief,
                maxOutputTokens: BEAT_SHEET_MAX_OUTPUT_TOKENS,
                noModelCall: false
              },
        // The model and length sit here too, so the creator sees which model
        // will outline the beat sheet before writing the brief.
        footerControls:
          hasBeats || hasScreenplay
            ? undefined
            : (context) =>
                createElement(GenreFooterControls, {
                  boardId,
                  readOnly: context.readOnly,
                  shotCount,
                  onShotCountChange: setShotCount,
                  hideShotCount: false
                }),
        onAdvance: hasBeats
          ? undefined
          : hasScreenplay
            ? () => {
                const board = useStoryboardStore.getState().getBoard(boardId);
                if (
                  board &&
                  (board.beats?.length ?? 0) === 0 &&
                  board.shots.length > 0
                ) {
                  setBeats(boardId, beatsFromShots(board.shots));
                }
              }
            : async (context) => {
                setBeatRewriteRan(false);
                const generated = await generateBeats(
                  boardId,
                  shotCount,
                  context?.signal
                );
                if (!generated) {
                  throw new Error(
                    beatErrorRef.current ??
                      t("storyboardBeatSheet.directorNoBeats", {
                        defaultValue:
                          "The model did not return a beat sheet. Try again."
                      })
                  );
                }
                return false;
              },
        render: (context) =>
          createElement(IdeaStep, {
            boardId,
            readOnly: context?.readOnly,
            // The blank escape hatch and the last step land in the same
            // place: stage `done` and the board (PRD § 7.1).
            onStartBlank: finish,
            onOpenTutorial: openTutorial,
            onValidationChange: setContextError,
            onImportingChange: setImportingFile
          })
      },
      ...(stage === "genre"
        ? [
            {
              // Legacy and first-run starter stage before the Beat Sheet.
              stage: "genre" as const,
              label: t("storyboardBeatSheet.mode", {
                defaultValue: "Beat sheet"
              }),
              primaryLabel: upToDate
                ? t("flowShell.storyboard.continueToScreenplay")
                : hasScreenplay
                  ? t("flowShell.storyboard.redirect")
                  : t("flowShell.storyboard.generateScreenplay"),
              canAdvance: upToDate || hasDirectorModel,
              blockedReason: directorModelReason,
              pending: directing,
              pendingLabel: cameraPass
                ? t("flowShell.storyboard.directing", {
                    shots: shotsLabel(directedShotCount, t)
                  })
                : t("flowShell.storyboard.writingShots", {
                    shots: shotsLabel(directedShotCount, t)
                  }),
              onCancel: directing ? cancelDirecting : undefined,
              generation: upToDate
                ? undefined
                : {
                    result: cameraPass
                      ? t("flowShell.storyboard.cameraResult", {
                          count: directedShotCount
                        })
                      : t("flowShell.storyboard.screenplayResult", {
                          count: shotCount
                        }),
                    next: t("flowShell.storyboard.next"),
                    model: directorModel,
                    brief,
                    maxOutputTokens: cameraPass
                      ? CAMERA_PASS_MAX_OUTPUT_TOKENS
                      : DIRECTOR_MAX_OUTPUT_TOKENS,
                    noModelCall: false
                  },
              footerControls: (context: { readOnly?: boolean }) =>
                createElement(GenreFooterControls, {
                  boardId,
                  readOnly: context.readOnly,
                  shotCount,
                  onShotCountChange: setShotCount,
                  hideShotCount: cameraPass
                }),
              render: (context?: { readOnly?: boolean }) =>
                createElement(GenreStep, {
                  boardId,
                  readOnly: context?.readOnly,
                  directing,
                  upToDate,
                  cameraPass
                }),
              onAdvance: upToDate
                ? () => {
                    setSetup(boardId, { stage: "review" });
                    return false;
                  }
                : async (context?: { signal?: AbortSignal }) => {
                    setRewriteRan(false);
                    const directed = await runDirector(
                      shotCount,
                      context?.signal
                    );
                    if (!directed) {
                      throw new Error(
                        directErrorRef.current ??
                          t("flowShell.storyboard.directorNoScreenplay")
                      );
                    }
                    return false;
                  }
            }
          ]
        : []),
      {
        // Step 2 is always the Beat Sheet. References come next, and turning
        // into a storyboard happens after references are locked.
        stage: "beats",
        label: t("storyboardBeatSheet.mode", { defaultValue: "Beat sheet" }),
        primaryLabel: t("flowShell.storyboard.setUpReferences"),
        canAdvance: hasBeats,
        blockedReason: !hasBeats
          ? t("storyboardBeatSheet.needOneBeat", {
              defaultValue:
                "Write at least one beat before setting up references."
            })
          : undefined,
        pending: generatingBeats || boardDirecting,
        pendingLabel: t("storyboardBeatSheet.writingBeatSheet", {
          count: directedShotCount,
          defaultValue: "Writing {{count}}-beat sheet…"
        }),
        onCancel:
          generatingBeats || boardDirecting ? cancelDirecting : undefined,
        onAdvance: () => {
          setSetup(boardId, { stage: "entities" });
          return false;
        },
        render: (context) =>
          createElement(BeatSheetStep, {
            boardId,
            readOnly: context?.readOnly,
            onRewrite: rewriteBeats,
            rewriting: directing,
            error: beatRewriteRan ? beatError : null,
            usedFallback: beatUsedFallback,
            onKeepFallback: acceptBeatFallback,
            model: directorModel,
            maxOutputTokens: BEAT_SHEET_MAX_OUTPUT_TOKENS
          })
      },
      ...(stage === "review"
        ? [
            {
              // Legacy screenplay review step for persisted boards already at `review`.
              stage: "review" as const,
              label: t("storyboardBeatSheet.mode", {
                defaultValue: "Beat sheet"
              }),
              primaryLabel: t("flowShell.storyboard.setUpReferences"),
              canAdvance: reviewBlockedReason === undefined,
              blockedReason: reviewBlockedReason,
              pending: directing,
              pendingLabel: directing
                ? cameraPass
                  ? t("flowShell.storyboard.directing", {
                      shots: shotsLabel(directedShotCount, t)
                    })
                  : t("flowShell.storyboard.rewritingShots", {
                      shots: shotsLabel(rewriteShotCount, t)
                    })
                : t("flowShell.storyboard.saving"),
              onCancel: directing ? cancelDirecting : undefined,
              cancelable: false,
              render: (context?: { readOnly?: boolean }) =>
                createElement(ReviewStep, {
                  boardId,
                  readOnly: context?.readOnly,
                  onRewrite: rewrite,
                  rewriting: directing,
                  error: rewriteRan ? directError : null,
                  usedFallback,
                  onKeepFallback: acceptFallback,
                  model: directorModel,
                  maxOutputTokens: cameraPass
                    ? CAMERA_PASS_MAX_OUTPUT_TOKENS
                    : DIRECTOR_MAX_OUTPUT_TOKENS,
                  onValidationChange: setReviewError
                }),
              onAdvance: async () => {
                await onReviewed?.();
                setSetup(boardId, { production_review_fingerprint: reviewKey });
              }
            }
          ]
        : []),
      {
        // Step 3: References. When the board came through Beat Sheet and does
        // not have an up-to-date storyboard yet, advancing here turns the beat
        // sheet + locked references into the storyboard and opens it.
        stage: "entities",
        label: t("flowShell.storyboard.references"),
        primaryLabel:
          hasBeats && (!hasScreenplay || !upToDate)
            ? hasScreenplay
              ? t("storyboardBeatSheet.updateStoryboard", {
                  defaultValue: "Update storyboard"
                })
              : t("storyboardBeatSheet.createStoryboard", {
                  defaultValue: "Create storyboard"
                })
            : t("flowShell.storyboard.openStoryboard"),
        canAdvance:
          !(hasBeats && (!hasScreenplay || !upToDate)) || hasDirectorModel,
        blockedReason:
          hasBeats && (!hasScreenplay || !upToDate)
            ? directorModelReason
            : undefined,
        generation:
          hasBeats && (!hasScreenplay || !upToDate)
            ? {
                result: cameraPass
                  ? t("flowShell.storyboard.cameraResult", {
                      count: directedShotCount
                    })
                  : t("flowShell.storyboard.screenplayResult", {
                      count: directedShotCount
                    }),
                next: t("flowShell.storyboard.next"),
                model: directorModel,
                brief,
                maxOutputTokens: cameraPass
                  ? CAMERA_PASS_MAX_OUTPUT_TOKENS
                  : DIRECTOR_MAX_OUTPUT_TOKENS,
                noModelCall: false
              }
            : undefined,
        onAdvance: async (context) => {
          if (hasBeats && (!hasScreenplay || !upToDate)) {
            setRewriteRan(false);
            const boardBeats =
              useStoryboardStore.getState().getBoard(boardId)?.beats ?? [];
            const targetCount = clampShotCount(
              cameraPass
                ? (shots?.length ?? shotCount)
                : boardBeats.length > 0
                  ? boardBeats.length
                  : shotCount
            );
            const directed = await runDirector(targetCount, context?.signal);
            if (!directed) {
              throw new Error(
                directErrorRef.current ??
                  t("flowShell.storyboard.directorNoScreenplay")
              );
            }
            await onReviewed?.();
            const currentBoard = useStoryboardStore.getState().getBoard(boardId);
            setSetup(boardId, {
              production_review_fingerprint: productionReviewFingerprint({
                brief: currentBoard?.brief ?? brief,
                genre: currentBoard?.genre ?? genre,
                creativeContext:
                  currentBoard?.creativeContext ??
                  storyboardCreativeContextOf(currentBoard?.screenplay),
                shots: currentBoard?.shots ?? shots
              })
            });
          }
          finish();
          return false;
        },
        pending: creatingEntities > 0 || directing,
        pendingLabel:
          creatingEntities > 0
            ? creatingEntities === 1
              ? t("flowShell.storyboard.creatingReferences", { count: 1 })
              : t("flowShell.storyboard.creatingReferences", {
                  count: creatingEntities
                })
            : cameraPass
              ? t("flowShell.storyboard.directing", {
                  shots: shotsLabel(directedShotCount, t)
                })
              : t("flowShell.storyboard.writingShots", {
                  shots: shotsLabel(directedShotCount, t)
                }),
        onCancel:
          creatingEntities > 0
            ? cancelEntityCreation
            : directing
              ? cancelDirecting
              : undefined,
        render: (context) =>
          createElement(EntitiesStep, {
            boardId,
            readOnly: context?.readOnly,
            onCreationStart: startEntityCreation
          })
      }
    ],
    [
      acceptBeatFallback,
      acceptFallback,
      beatError,
      beatErrorRef,
      beatRewriteRan,
      beatUsedFallback,
      boardDirecting,
      boardId,
      brief,
      cameraPass,
      cancelDirecting,
      cancelEntityCreation,
      contextError,
      creatingEntities,
      directError,
      directErrorRef,
      directedShotCount,
      directing,
      directorModel,
      directorModelReason,
      finish,
      generateBeats,
      generatingBeats,
      genre,
      hasBeats,
      hasDirectorModel,
      hasScreenplay,
      imported?.preserveWords,
      importingFile,
      onReviewed,
      openTutorial,
      reviewBlockedReason,
      reviewKey,
      rewrite,
      rewriteBeats,
      rewriteRan,
      rewriteShotCount,
      runDirector,
      setBeats,
      setSetup,
      setShotCount,
      shotCount,
      shots,
      stage,
      startEntityCreation,
      t,
      upToDate,
      usedFallback
    ]
  );

  return { labels, steps, stage, onStageChange };
};

export { DEFAULT_SETUP_SHOT_COUNT };
