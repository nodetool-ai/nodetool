/**
 * useGenerateBeatSheet
 *
 * Outlines a board's beat sheet from its brief, genre, style and cast before
 * turning it into a storyboard of shots. Uses the same `generate_text` RPC and
 * per-board lock (`directorRuns`) as {@link useDirectScreenplay}, so a beat
 * outline and a storyboard direction pass never race on the same board.
 */

import { useCallback, useContext, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  BEAT_SHEET_SYSTEM_PROMPT,
  BEAT_SHEET_TOOL_DESCRIPTION,
  BEAT_SHEET_TOOL_NAME,
  buildBeatSheetPrompt,
  buildBeatSheetSchema,
  clampShotCount,
  fallbackBeatSheet,
  parseBeatSheet,
  type Entity
} from "@nodetool-ai/protocol";

import { rpcRequest } from "../../lib/websocket/rpcRequest";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import {
  LOOSE_PROJECT_ID,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import {
  entityQueryKey,
  fetchProjectEntities
} from "../../serverState/useEntities";
import { mentionedEntityIds } from "../../components/storyboard/beatSheetMentions";
import {
  describeDirectorFailure,
  directorFailureText
} from "../../lib/storyboard/providerError";
import { refusalText } from "../../components/setup/refusalText";
import { endBoardDirecting, startBoardDirecting } from "./directorRuns";

export interface UseGenerateBeatSheetResult {
  generate: (
    boardId: string,
    beatCount: number,
    signal?: AbortSignal
  ) => Promise<boolean>;
  generating: boolean;
  error: string | null;
  errorRef: React.RefObject<string | null>;
  usedFallback: boolean;
  acceptFallback: () => void;
}

const isAwaitingBeatSheet = (stage: string | undefined): boolean =>
  stage === "idea" || stage === "genre";

export const useGenerateBeatSheet = (): UseGenerateBeatSheetResult => {
  const { t } = useTranslation();
  const [generating, setGenerating] = useState(false);
  const [usedFallback, setUsedFallback] = useState(false);
  const [error, setErrorState] = useState<string | null>(null);
  const errorRef = useRef<string | null>(null);
  const setError = useCallback((message: string | null) => {
    errorRef.current = message;
    setErrorState(message);
  }, []);
  const queryClient = useContext(QueryClientContext);

  const generate = useCallback(
    async (
      boardId: string,
      requestedBeats: number,
      signal?: AbortSignal
    ): Promise<boolean> => {
      const board = useStoryboardStore.getState().getBoard(boardId);
      const brief = board?.brief?.trim() ?? "";
      if (brief.length === 0) {
        setError("Write a brief before outlining the beat sheet.");
        return false;
      }

      let allEntities: Entity[] = [];
      if ((board?.entityIds.length ?? 0) > 0 && queryClient) {
        const activeProjectId =
          useWorkspaceTabsStore.getState().activeProjectId ?? LOOSE_PROJECT_ID;
        try {
          allEntities = await queryClient.ensureQueryData({
            queryKey: entityQueryKey(activeProjectId),
            queryFn: () => fetchProjectEntities(activeProjectId, { signal }),
            staleTime: 30_000
          });
        } catch {
          allEntities =
            queryClient.getQueryData<Entity[]>(
              entityQueryKey(activeProjectId)
            ) ?? [];
        }
      }
      const entitiesMap = new Map(allEntities.map((e) => [e.id, e]));
      const cast = (board?.entityIds ?? [])
        .map((id) => entitiesMap.get(id))
        .filter((e): e is NonNullable<typeof e> => !!e);
      const castLines = cast.map(
        (e) =>
          `- ${e.name} (${e.kind})${e.descriptor ? `: ${e.descriptor}` : ""}`
      );
      const outlineBrief = [
        brief,
        castLines.length > 0
          ? `Project references — name these verbatim in the beat lines:\n${castLines.join("\n")}`
          : ""
      ]
        .filter((part) => part !== "")
        .join("\n\n");

      const model = board?.directorModel;
      if (!model?.id) {
        setError("Pick a model before outlining the beat sheet.");
        return false;
      }

      const run = startBoardDirecting(boardId, signal);
      if (!run) {
        setError(
          "The Director is already working on this storyboard. Wait for it to finish, or cancel it."
        );
        return false;
      }
      const runSignal = run.signal;
      setError(null);
      setUsedFallback(false);
      setGenerating(true);

      const style = board?.style ?? "";
      const aspectRatio = board?.aspectRatio ?? "16:9";
      const genre = board?.genre ?? "";
      const beatCount = clampShotCount(requestedBeats);

      try {
        const result = await rpcRequest(
          "generate_text",
          {
            provider: model.provider,
            model: model.id,
            system: BEAT_SHEET_SYSTEM_PROMPT,
            prompt: buildBeatSheetPrompt(
              outlineBrief,
              style,
              beatCount,
              aspectRatio,
              genre
            ),
            max_tokens: 4096,
            schema: buildBeatSheetSchema(beatCount),
            schema_name: BEAT_SHEET_TOOL_NAME,
            schema_description: BEAT_SHEET_TOOL_DESCRIPTION
          },
          undefined,
          runSignal
        );

        const parsed = result.data
          ? parseBeatSheet(result.data, {
              beatCount,
              title: board?.title || undefined
            })
          : null;
        const fell = !parsed || parsed.beats.length === 0;
        const sheet = fell
          ? fallbackBeatSheet({ brief, beatCount })
          : parsed;

        const linkedBeats = sheet.beats.map((beat) => ({
          ...beat,
          entity_ids: mentionedEntityIds(beat.line, cast)
        }));

        setUsedFallback(fell);
        const store = useStoryboardStore.getState();
        store.setBeats(boardId, linkedBeats);
        if (!board?.title?.trim() && sheet.title.trim()) {
          store.setTitle(boardId, sheet.title.trim());
        }
        store.setSetup(boardId, { shotCount: beatCount });
        if (isAwaitingBeatSheet(store.getBoard(boardId)?.setupStage)) {
          store.setSetup(boardId, { stage: "beats" });
        }
        return true;
      } catch (err) {
        if (runSignal.aborted) {
          return false;
        }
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
        setGenerating(false);
      }
    },
    [queryClient, setError]
  );

  return {
    generate,
    generating,
    error: refusalText(error, t),
    errorRef,
    usedFallback,
    acceptFallback: useCallback(() => setUsedFallback(false), [])
  };
};

export default useGenerateBeatSheet;
