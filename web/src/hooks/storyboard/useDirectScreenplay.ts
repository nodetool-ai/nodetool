/**
 * useDirectScreenplay
 *
 * Wires the Storyboard's "Direct" button — and the setup flow's "Review your
 * screenplay" — to a real Director run: one `generate_text` request against the
 * board's brief, genre, style, aspect ratio, cast and requested shot count,
 * answered as structured output against the screenplay schema. No workflow and
 * no job row — the same shape as the per-shot renders in
 * {@link useGenerateShot}, but board-scoped.
 *
 * The system prompt, the schema, the prompt shaping and the parse all come
 * from `@nodetool-ai/protocol`, so a screenplay directed here and one directed
 * by the `nodetool.creative.Director` node are authored the same way.
 *
 * An imported script is directed differently (D10). An FDX already carries the
 * words and the scene order, so the run asks for camera, motion and duration
 * only and `verifyImportedText` restores anything the answer changed. A PDF or
 * DOCX has no structure to keep, so it is directed normally and the same
 * post-check flags the source lines no shot picked up.
 */

import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Screenplay } from "@nodetool-ai/protocol";
import {
  DIRECTOR_SYSTEM_PROMPT,
  SCREENPLAY_TOOL_DESCRIPTION,
  SCREENPLAY_TOOL_NAME,
  beatStartSeconds,
  buildDirectorPrompt,
  buildScreenplaySchema,
  clampShotCount,
  fallbackScreenplay,
  formatBeatTimecode,
  linkBeatsToShots,
  parseScreenplay
} from "@nodetool-ai/protocol";
import { rpcRequest } from "../../lib/websocket/rpcRequest";
import type { FdxImport } from "../../lib/storyboard/parseFdx";
import {
  boardDirectionFingerprint,
  screenplayWithCreativeContext,
  storyboardCreativeContextOf
} from "./directionFingerprint";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { useEntities } from "../../serverState/useEntities";
import { endBoardDirecting, startBoardDirecting } from "./directorRuns";
import {
  CAMERA_PASS_SYSTEM_PROMPT,
  CAMERA_PASS_TOOL_DESCRIPTION,
  CAMERA_PASS_TOOL_NAME,
  applyCameraPass,
  buildCameraPassPrompt,
  buildCameraPassSchema
} from "../../lib/storyboard/cameraPass";
import {
  getImportSource,
  setImportNotice
} from "../../lib/storyboard/importSource";
import {
  describeDirectorFailure,
  directorFailureText
} from "../../lib/storyboard/providerError";
import {
  verifyImportedFdx,
  verifyImportedPlainText
} from "../../lib/storyboard/verifyImportedText";
import { refusalText } from "../../components/setup/refusalText";

interface UseDirectScreenplayResult {
  /**
   * Run the Director for a board. Resolves `true` when a screenplay was
   * applied and `false` when the run was refused or the provider failed — the
   * message is in {@link UseDirectScreenplayResult.error}. It never rejects,
   * because the board surface fires it from a click handler; a caller that
   * must not advance on failure (the setup flow's genre step) reads the
   * boolean.
   */
  direct: (
    boardId: string,
    shotCount: number,
    signal?: AbortSignal
  ) => Promise<boolean>;
  directing: boolean;
  error: string | null;
  /**
   * The same reason as {@link UseDirectScreenplayResult.error}, written before
   * `direct` resolves. A caller that reads the reason in the continuation of
   * its own `await` — the setup flow, which turns a refused run into a throw —
   * cannot use the state: that lands a render later, and the flow would report
   * a generic message instead of what the provider said.
   */
  errorRef: React.RefObject<string | null>;
  /**
   * True when the last run produced the local placeholder outline instead of a
   * screenplay the model wrote — a provider without structured output, or an
   * answer with no shots in it. The review step says so and lets the creator
   * keep it or run the Director again, rather than presenting a locally
   * generated draft as the model's work (F9).
   */
  usedFallback: boolean;
  /** The creator kept the placeholder outline. Drops the notice. */
  acceptFallback: () => void;
}

/**
 * Whether a legacy setup stage is waiting for its screenplay: the genre step
 * moves on to review when a screenplay lands. The `beats` step advances to
 * `entities` itself once `onReviewed` finishes.
 */
const isAwaitingScreenplay = (stage: string | undefined): boolean =>
  stage === "genre";

const preserveNonDirectorIntent = (
  previous: Screenplay | null | undefined,
  next: Screenplay
): Screenplay => {
  if (!previous) return next;
  const oldById = new Map(previous.shots.map((shot) => [shot.id, shot]));
  return {
    ...next,
    motion_design: previous.motion_design,
    shots: next.shots.map((shot) => {
      const old = oldById.get(shot.id);
      if (!old) return shot;
      const retained = { ...shot };
      if (old.graphics !== undefined) retained.graphics = old.graphics;
      if (old.production !== undefined) retained.production = old.production;
      return retained;
    })
  };
};

export const useDirectScreenplay = (): UseDirectScreenplayResult => {
  const { t } = useTranslation();
  const [directing, setDirecting] = useState(false);
  const [usedFallback, setUsedFallback] = useState(false);
  const [error, setErrorState] = useState<string | null>(null);
  const errorRef = useRef<string | null>(null);
  const setError = useCallback((message: string | null) => {
    errorRef.current = message;
    setErrorState(message);
  }, []);
  const { data: allEntities } = useEntities();

  const direct = useCallback(
    async (
      boardId: string,
      requestedShots: number,
      signal?: AbortSignal
    ): Promise<boolean> => {
      const board = useStoryboardStore.getState().getBoard(boardId);
      const imported = getImportSource(boardId);
      const brief = board?.brief?.trim() ?? "";
      // An imported script that is used verbatim carries the words itself, so
      // the brief beside it is optional (F3).
      if (brief.length === 0 && imported?.preserveWords !== true) {
        setError("Write a brief before directing.");
        return false;
      }
      // Tell the Director about the board's cast so the screenplay references
      // entities by their exact names (which is what activates them per shot).
      const entitiesMap = new Map(allEntities?.map((e) => [e.id, e]));
      const cast = (board?.entityIds ?? [])
        .map((id) => entitiesMap.get(id))
        .filter((e): e is NonNullable<typeof e> => !!e);
      const castLines = cast.map(
        (e) => `- ${e.name} (${e.kind})${e.descriptor ? `: ${e.descriptor}` : ""}`
      );
      const beatLines = (board?.beats ?? []).map((beat, idx, all) => {
        const tc = formatBeatTimecode(beatStartSeconds(all, idx));
        const dur = beat.duration_seconds ? ` (${beat.duration_seconds}s)` : "";
        return `- [${tc}] ${beat.label}${dur}: ${beat.line}`;
      });
      // The cast and beat sheet reach the model but not the fallback: placeholder
      // shots are built from the brief the user wrote.
      const directedBrief = [
        brief,
        beatLines.length > 0
          ? `Beat sheet — follow this pacing and beat order:\n${beatLines.join("\n")}`
          : "",
        castLines.length > 0
          ? `Cast & ingredients — reference these by exact name in the shots:\n${castLines.join("\n")}`
          : ""
      ]
        .filter((part) => part !== "")
        .join("\n\n");
      const model = board?.directorModel;
      if (!model?.id) {
        setError("Pick a model before directing.");
        return false;
      }
      // One run per board, whichever caller started it: the flow, the board's
      // Direct button and the agent each hold their own hook.
      const run = startBoardDirecting(boardId, signal);
      if (!run) {
        setError(
          "The Director is already writing this storyboard. Wait for it to finish, or cancel it."
        );
        return false;
      }
      const runSignal = run.signal;
      setError(null);
      setUsedFallback(false);
      setDirecting(true);

      const style = board?.style ?? "";
      const aspectRatio = board?.aspectRatio ?? "16:9";
      // Picked in step 2 before any screenplay exists, so it comes off the
      // board rather than from the caller (PRD § 7.2, criterion 3).
      const genre = board?.genre ?? "";
      const shotCount = clampShotCount(requestedShots);
      const creativeContext = storyboardCreativeContextOf(board?.screenplay);

      // What this run answers, recorded on the board when it lands. The genre
      // step reads it back to decide whether its button continues to the
      // screenplay or offers a re-direct (F15). It is read off the board the
      // answer produced, with the length this run asked for as the board's
      // length, so it is the value the step computes from the same board. The
      // headless path runs through here too, so both write the same value.
      const recordDirection = (): void => {
        const store = useStoryboardStore.getState();
        const directed = store.getBoard(boardId);
        if (!directed) {
          return;
        }
        store.setSetup(boardId, {
          shotCount,
          directedFrom: boardDirectionFingerprint(
            { ...directed, setupShotCount: shotCount },
            imported?.kind ?? "none"
          )
        });
      };

      // The imported script is the board, not a copy kept beside it: the
      // scenes, the shots and the text the run must preserve are the ones the
      // creator has been reading and editing (PRD § 7.7, F3).
      const preserved: FdxImport | null =
        imported?.preserveWords === true && (board?.shots.length ?? 0) > 0
          ? {
              scenes: board?.screenplay?.scenes ?? [],
              shots: board?.shots ?? [],
              text: board?.brief ?? ""
            }
          : null;

      try {
        if (preserved) {
          const answer = await rpcRequest("generate_text", {
            provider: model.provider,
            model: model.id,
            system: CAMERA_PASS_SYSTEM_PROMPT,
            prompt: buildCameraPassPrompt(preserved, genre, style),
            max_tokens: 4096,
            schema: buildCameraPassSchema(
              preserved.shots.map((shot) => shot.id)
            ),
            schema_name: CAMERA_PASS_TOOL_NAME,
            schema_description: CAMERA_PASS_TOOL_DESCRIPTION
          }, undefined, runSignal);
          const returned = applyCameraPass(preserved, answer.data);
          const verified = verifyImportedFdx(preserved, returned);
          const store = useStoryboardStore.getState();
          const screenplay: Screenplay = screenplayWithCreativeContext(
            {
            type: "screenplay",
            id: `fdx-${boardId}`,
            title: board?.title ?? "",
            shots: verified.shots,
            scenes: verified.scenes,
            genre,
            aspect_ratio: aspectRatio
            },
            creativeContext
          );
          store.setScreenplay(boardId, screenplay);
          const currentBeats = store.getBoard(boardId)?.beats;
          if (currentBeats && currentBeats.length > 0) {
            store.setBeats(
              boardId,
              linkBeatsToShots(currentBeats, screenplay.shots)
            );
          }
          recordDirection();
          setImportNotice(boardId, {
            kind: "fdx",
            correctedShotIds: verified.correctedShotIds
          });
          if (isAwaitingScreenplay(store.getBoard(boardId)?.setupStage)) {
            store.setSetup(boardId, { stage: "review" });
          }
          return true;
        }

        const result = await rpcRequest("generate_text", {
          provider: model.provider,
          model: model.id,
          system: DIRECTOR_SYSTEM_PROMPT,
          prompt: buildDirectorPrompt(
            directedBrief,
            style,
            shotCount,
            aspectRatio,
            genre
          ),
          max_tokens: 8192,
          schema: buildScreenplaySchema(shotCount),
          schema_name: SCREENPLAY_TOOL_NAME,
          schema_description: SCREENPLAY_TOOL_DESCRIPTION
        }, undefined, runSignal);
        // The ratio is the creator's, sent to the Director as an input. An
        // answer that names another one (the fake provider's "fake") must not
        // replace it: the board renders and sizes every still from it.
        const parsed = result.data
          ? {
              ...parseScreenplay(result.data, { shotCount, aspectRatio, genre }),
              aspect_ratio: aspectRatio
            }
          : null;
        // No usable answer — a provider without tool support, or the fake
        // provider — falls back to placeholder shots derived from the brief,
        // the same rule the Director node applies. The board keeps flowing
        // and the user can edit the beats; only a provider error throws.
        const fell = !parsed || parsed.shots.length === 0;
        const directed = screenplayWithCreativeContext(
          fell
          ? fallbackScreenplay({ brief, style, shotCount, aspectRatio })
          : parsed,
          creativeContext
        );
        // Director owns camera/story direction, not graphics, production policy,
        // or whole-board motion design already approved on retained shot ids.
        const screenplay = preserveNonDirectorIntent(board?.screenplay, directed);
        // The review step names it as locally written, so nobody edits a
        // placeholder believing the Director wrote it (F9).
        setUsedFallback(fell);
        const store = useStoryboardStore.getState();
        store.setScreenplay(boardId, screenplay);
        const currentBeats = store.getBoard(boardId)?.beats;
        if (currentBeats && currentBeats.length > 0) {
          store.setBeats(
            boardId,
            linkBeatsToShots(currentBeats, screenplay.shots)
          );
        }
        recordDirection();
        if (imported && !imported.preserveWords) {
          // The source text is the brief the creator is looking at, so the
          // check names the lines their own words did not reach.
          const check = verifyImportedPlainText(brief, screenplay.shots);
          setImportNotice(boardId, {
            kind: "text",
            missingLines: check.missingLines
          });
        }
        // Only a run that was waiting for its screenplay moves the stage on.
        // The same hook drives the board's own Direct button, where the board
        // is finished (`done`) and must not be thrown back into setup.
        if (isAwaitingScreenplay(store.getBoard(boardId)?.setupStage)) {
          store.setSetup(boardId, { stage: "review" });
        }
        return true;
      } catch (err) {
        // A canceled run leaves the board as it was and says nothing: the
        // creator asked for it to stop.
        if (runSignal.aborted) {
          return false;
        }
        // The provider's own words, rewritten as one sentence plus the thing
        // to try next — the raw body carries a status code, a JSON blob and a
        // billing URL, and reads as a crash under a guided step.
        setError(
          directorFailureText(
            describeDirectorFailure(
              err instanceof Error ? err.message : String(err),
              model
            )
          )
        );
        return false;
      } finally {
        endBoardDirecting(boardId, run);
        setDirecting(false);
      }
    },
    [allEntities, setError]
  );

  return {
    direct,
    directing,
    error: refusalText(error, t),
    errorRef,
    usedFallback,
    acceptFallback: useCallback(() => setUsedFallback(false), [])
  };
};

export default useDirectScreenplay;
