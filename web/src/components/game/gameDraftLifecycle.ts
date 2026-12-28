import { useEffect, useRef, type MutableRefObject } from "react";
import type { AnyGameDocument } from "@nodetool-ai/protocol";

import { trpcClient } from "../../trpc/client";
import { useConflictStore } from "../../stores/ConflictStore";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import { tabId } from "../../stores/WorkspaceTabsStore";
import { getGameDraftStore } from "../../stores/game/GameDraftStore";
import { flushGameDraft, type DraftSaveFlight } from "../../stores/game/draftSave";

export interface GameDraftQueryResult {
  readonly document: AnyGameDocument;
  readonly game: {
    readonly draftUpdatedAt: string;
  };
}

const gameSaveFlights = new Map<string, DraftSaveFlight>();

/** Shared per-game save flight so 2D/3D mode switches and remounts serialize writes. */
export const getGameSaveFlight = (gameId: string): DraftSaveFlight => {
  let flight = gameSaveFlights.get(gameId);
  if (!flight) {
    flight = { current: null };
    gameSaveFlights.set(gameId, flight);
  }
  return flight;
};

/** Clear any test-held save flight for `gameId` between isolated test runs. */
export const resetGameSaveFlight = (gameId: string): void => {
  gameSaveFlights.delete(gameId);
};

export const isOlderRevisionToken = (
  candidate: string,
  current: string
): boolean => {
  const candidateMs = Date.parse(candidate);
  const currentMs = Date.parse(current);
  return (
    !Number.isNaN(candidateMs) &&
    !Number.isNaN(currentMs) &&
    candidateMs < currentMs
  );
};

export const syncGameTabDraftState = (gameId: string): void => {
  const state = getGameDraftStore(gameId).getState();
  const id = tabId("game", gameId);
  const drafts = useDocumentDraftStore.getState();
  const hasUnsaved =
    state.pendingOps.length > 0 ||
    state.saveStatus === "unsaved" ||
    state.saveStatus === "error";
  drafts.setDirty(id, hasUnsaved);
  drafts.setSaving(id, state.saveStatus === "saving");
};

/**
 * Hydrates `GameDraftStore` from a `games.getDraft` query payload while
 * preventing stale cached drafts from overwriting newer acknowledged saves or
 * clearing undo/redo history on remount.
 */
export const hydrateGameDraftFromQuery = (
  gameId: string,
  data: GameDraftQueryResult | undefined,
  loadedTokenRef: MutableRefObject<string | null>
): void => {
  if (!data || loadedTokenRef.current === data.game.draftUpdatedAt) {
    return;
  }
  const store = getGameDraftStore(gameId);
  const state = store.getState();
  if (state.pendingOps.length > 0) {
    return;
  }
  if (state.document && state.baseUpdatedAt) {
    if (state.baseUpdatedAt === data.game.draftUpdatedAt) {
      loadedTokenRef.current = data.game.draftUpdatedAt;
      return;
    }
    if (isOlderRevisionToken(data.game.draftUpdatedAt, state.baseUpdatedAt)) {
      loadedTokenRef.current = state.baseUpdatedAt;
      return;
    }
  }
  state.load(data.document, data.game.draftUpdatedAt);
  loadedTokenRef.current = data.game.draftUpdatedAt;
};

/**
 * Flushes pending debounced edits when an editor unmounts (for example when
 * switching Edit -> View), unless the user explicitly discarded the dirty tab
 * or unresolved conflicts pause autosave.
 */
export const useGameDraftUnmountFlush = (
  gameId: string,
  flushDraft: () => Promise<void>,
  conflictCount: number
): void => {
  const flushDraftRef = useRef(flushDraft);
  flushDraftRef.current = flushDraft;
  const conflictCountRef = useRef(conflictCount);
  conflictCountRef.current = conflictCount;

  useEffect(() => {
    return () => {
      const store = getGameDraftStore(gameId);
      const state = store.getState();
      const gameTabId = tabId("game", gameId);
      const wasExplicitlyDiscarded =
        state.pendingOps.length > 0 &&
        useDocumentDraftStore.getState().dirtyTabs[gameTabId] === undefined;
      if (
        !wasExplicitlyDiscarded &&
        state.saveStatus === "unsaved" &&
        state.pendingOps.length > 0 &&
        conflictCountRef.current === 0
      ) {
        void flushDraftRef.current().catch(() => undefined);
      }
    };
  }, [gameId]);
};

export type RestoredGameDraftResult = Awaited<
  ReturnType<typeof trpcClient.games.restoreDraft.mutate>
>;

export interface RestoreGameRevisionOptions {
  readonly gameId: string;
  readonly revision: string;
  readonly savingFlight: DraftSaveFlight;
  readonly flushDraft: () => Promise<void>;
  readonly loadedTokenRef: MutableRefObject<string | null>;
  readonly setDraftData: (result: RestoredGameDraftResult) => void;
  readonly notReadyMessage?: string;
}

/**
 * Restores a published game revision without silently overwriting edits made
 * while the restore request is in flight. If the user edits the draft during
 * restoration, the restored document is deferred into `ConflictStore` so the
 * user can explicitly accept the restored revision or keep their edits.
 */
export const restoreGameDraftRevision = async ({
  gameId,
  revision,
  savingFlight,
  flushDraft,
  loadedTokenRef,
  setDraftData,
  notReadyMessage
}: RestoreGameRevisionOptions): Promise<boolean> => {
  await flushDraft();
  let appliedDirectly = false;
  await flushGameDraft(savingFlight, async () => {
    const store = getGameDraftStore(gameId);
    const before = store.getState();
    if (!before.baseUpdatedAt) {
      if (notReadyMessage) {
        throw new Error(notReadyMessage);
      }
      return;
    }
    const docBeforeRestore = before.document;
    const historyBeforeRestore = before.commandHistory;
    const result = await trpcClient.games.restoreDraft.mutate({
      id: gameId,
      baseUpdatedAt: before.baseUpdatedAt,
      revision
    });

    const after = store.getState();
    const hasInterveningEdits =
      after.pendingOps.length > 0 ||
      after.document !== docBeforeRestore ||
      after.commandHistory !== historyBeforeRestore;

    if (!hasInterveningEdits) {
      after.load(result.document, result.game.draftUpdatedAt);
      setDraftData(result);
      loadedTokenRef.current = result.game.draftUpdatedAt;
      syncGameTabDraftState(gameId);
      appliedDirectly = true;
      return;
    }

    // Intervening edits happened while restoration was pending: keep the
    // user's edits and undo history intact and offer explicit resolution.
    syncGameTabDraftState(gameId);
    useConflictStore.getState().addConflicts(
      `game:${gameId}`,
      [
        {
          unit: {
            kind: "document",
            id: `restore-revision:${revision}`,
            label: "Restored revision"
          },
          external: result.document,
          reason: "replaced"
        }
      ],
      {
        onAccept: () => {
          getGameDraftStore(gameId)
            .getState()
            .load(result.document, result.game.draftUpdatedAt);
          setDraftData(result);
          loadedTokenRef.current = result.game.draftUpdatedAt;
          syncGameTabDraftState(gameId);
        },
        onDiscard: () => {
          const latest = getGameDraftStore(gameId).getState();
          if (latest.document) {
            latest.applyMerged(
              latest.document,
              result.document,
              result.game.draftUpdatedAt,
              { keepHistory: true }
            );
          }
          setDraftData(result);
          loadedTokenRef.current = result.game.draftUpdatedAt;
          syncGameTabDraftState(gameId);
        }
      }
    );
  });
  return appliedDirectly;
};
