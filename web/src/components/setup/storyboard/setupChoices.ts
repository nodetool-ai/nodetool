/**
 * The storyboard flow's choices, and the two results it reports (PRD § 7.7).
 *
 * A choice that decides what the flow produces or what it costs is a field on
 * the board: how many shots the Director writes (`setupShotCount`) and what
 * the screenplay on the board was directed from (`setupDirectedFrom`). Both
 * reach the server, both survive a reload on another machine, and a headless
 * caller reads the same values.
 *
 * What is held here instead is what neither the document nor the server has
 * any use for: the last shotlist import's report, which the look step shows
 * once and the creator dismisses, and the screenplay a rewrite replaced, which
 * is an undo for the button just pressed. Both are re-derivable or expendable,
 * and neither changes what the board renders.
 */

import { useCallback, useSyncExternalStore } from "react";
import type { Screenplay } from "@nodetool-ai/protocol";
import { DEFAULT_SETUP_SHOT_COUNT } from "@nodetool-ai/protocol/api-schemas/storyboards.js";

import { useStoryboardStore } from "../../../stores/storyboard/StoryboardStore";
import type { StoryboardBoard } from "../../../stores/storyboard/StoryboardStore";
import type { ShotlistReportEntry } from "../../../lib/storyboard/parseShotlistCsv";
import type { EntitySuggestion } from "./entitySuggestions";
// The Director run records the fingerprint itself, so the comparison the genre
// step makes and the value the run writes cannot drift apart.
import { directionFingerprint } from "../../../hooks/storyboard/directionFingerprint";

export { DEFAULT_SETUP_SHOT_COUNT, directionFingerprint };

/** What a shotlist import wrote, and what it could not read (§ 7.7.8). */
export interface ShotlistImportSummary {
  shotCount: number;
  entries: readonly ShotlistReportEntry[];
}

/** How many shots the Director is asked for on this board. */
export function useSetupShotCount(boardId: string): number {
  return useStoryboardStore(
    (state) => state.boards[boardId]?.setupShotCount ?? DEFAULT_SETUP_SHOT_COUNT
  );
}

/** The inputs the board's current screenplay was directed from, if recorded. */
export function useDirectedFrom(boardId: string): string | null {
  return useStoryboardStore(
    (state) => state.boards[boardId]?.setupDirectedFrom ?? null
  );
}

export function setSetupShotCount(boardId: string, shotCount: number): void {
  useStoryboardStore.getState().setSetup(boardId, { shotCount });
}

// ── Session-only reports ────────────────────────────────────────────────────

const listeners = new Set<() => void>();
const announce = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const shotlistImports = new Map<string, ShotlistImportSummary>();

export function setShotlistImport(
  boardId: string,
  summary: ShotlistImportSummary | null
): void {
  if (summary) {
    shotlistImports.set(boardId, summary);
  } else {
    shotlistImports.delete(boardId);
  }
  announce();
}

/** The last shotlist import's report, until the creator dismisses it. */
export function useShotlistImportSummary(
  boardId: string
): ShotlistImportSummary | undefined {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => shotlistImports.get(boardId), [boardId])
  );
}

/**
 * The screenplay a re-direct replaced, so the review step can put it back
 * (F15). It is an undo for the button just pressed, so it is held for the
 * session rather than saved.
 */
const previous = new Map<string, Screenplay>();

/**
 * The board as a screenplay, so a restore puts back what the creator was
 * reading rather than the Director's first draft. Review edits go to
 * `board.shots`, `board.title` and the rest of the board's own fields;
 * `board.screenplay.shots` is still the model's original output, so saving that
 * would silently drop every edit made since (F2).
 *
 * Null when the board has neither a screenplay nor shots — there is nothing to
 * put back.
 */
export function boardScreenplaySnapshot(
  board: StoryboardBoard | undefined
): Screenplay | null {
  if (!board || (board.screenplay === null && board.shots.length === 0)) {
    return null;
  }
  const base: Screenplay = board.screenplay ?? {
    type: "screenplay",
    id: crypto.randomUUID(),
    title: board.title,
    shots: []
  };
  return {
    ...base,
    title: board.title,
    shots: [...board.shots],
    brief: board.brief,
    style_bible: board.style,
    aspect_ratio: board.aspectRatio,
    entity_ids: [...board.entityIds]
  };
}

export function keepPreviousScreenplay(
  boardId: string,
  screenplay: Screenplay | null | undefined
): void {
  if (screenplay && screenplay.shots.length > 0) {
    previous.set(boardId, screenplay);
  } else {
    previous.delete(boardId);
  }
  announce();
}

export function getPreviousScreenplay(boardId: string): Screenplay | undefined {
  return previous.get(boardId);
}

export function forgetPreviousScreenplay(boardId: string): void {
  previous.delete(boardId);
  announce();
}

/** The screenplay a rewrite replaced, re-read when one is kept or dropped. */
export function usePreviousScreenplay(
  boardId: string
): Screenplay | undefined {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => getPreviousScreenplay(boardId), [boardId])
  );
}

/**
 * What `Find entities` found for a board. It is a paid model call, so the list
 * outlives the step: a canceled creation or a trip back to the screenplay
 * remounts the step, and it must not have to be bought again.
 */
const entitySuggestions = new Map<string, readonly EntitySuggestion[]>();
const NO_SUGGESTIONS: readonly EntitySuggestion[] = [];

export function getEntitySuggestions(
  boardId: string
): readonly EntitySuggestion[] {
  return entitySuggestions.get(boardId) ?? NO_SUGGESTIONS;
}

export function setEntitySuggestions(
  boardId: string,
  suggestions: readonly EntitySuggestion[]
): void {
  if (suggestions.length > 0) {
    entitySuggestions.set(boardId, suggestions);
  } else {
    entitySuggestions.delete(boardId);
  }
  announce();
}

/** The board's entity suggestions, re-read when they change. */
export function useEntitySuggestions(
  boardId: string
): readonly EntitySuggestion[] {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => getEntitySuggestions(boardId), [boardId])
  );
}

/**
 * The `Find entities` call running for a board, and whether the last one
 * found nothing. Continue and Back remount the step while the call runs, and
 * a step that forgot it offered Find again and paid for it twice.
 */
const entityFinds = new Map<string, AbortController>();
const emptyFinds = new Set<string>();
/**
 * Why the board's last find failed. Kept here, not in the step, so a failure
 * that lands after Continue or Back is still shown when the step comes back.
 */
const findErrors = new Map<string, string>();

/** Start a find for the board, stopping any that is still running. */
export function startEntityFind(boardId: string): AbortController {
  entityFinds.get(boardId)?.abort();
  const controller = new AbortController();
  entityFinds.set(boardId, controller);
  emptyFinds.delete(boardId);
  findErrors.delete(boardId);
  announce();
  return controller;
}

/**
 * Record what a find answered, or why it failed. Returns false when it was
 * canceled or replaced, so its answer is dropped.
 */
export function finishEntityFind(
  boardId: string,
  controller: AbortController,
  found: readonly EntitySuggestion[] | null,
  error?: string
): boolean {
  if (entityFinds.get(boardId) !== controller) {
    return false;
  }
  entityFinds.delete(boardId);
  if (error !== undefined) {
    findErrors.set(boardId, error);
  }
  if (found !== null) {
    if (found.length === 0) {
      emptyFinds.add(boardId);
    }
    setEntitySuggestions(boardId, found);
  }
  announce();
  return true;
}

export function cancelEntityFind(boardId: string): void {
  const controller = entityFinds.get(boardId);
  if (controller) {
    controller.abort();
    entityFinds.delete(boardId);
    announce();
  }
}

/** True while `Find entities` is running for the board. */
export function useEntityFindRunning(boardId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => entityFinds.has(boardId), [boardId])
  );
}

/** True when the board's last finished find found nothing. */
export function useEntityFindEmpty(boardId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => emptyFinds.has(boardId), [boardId])
  );
}

/** Why the board's last find failed, or null. */
export function useEntityFindError(boardId: string): string | null {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => findErrors.get(boardId) ?? null, [boardId])
  );
}

/** Drop a board's session reports — used by the suites between cases. */
export function clearSetupReports(boardId: string): void {
  shotlistImports.delete(boardId);
  previous.delete(boardId);
  entitySuggestions.delete(boardId);
  entityFinds.get(boardId)?.abort();
  entityFinds.delete(boardId);
  emptyFinds.delete(boardId);
  findErrors.delete(boardId);
  announce();
}
