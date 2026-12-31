/**
 * storyboardSaveRegistry
 *
 * Lets a caller that wrote into the storyboard store learn whether the write
 * reached the server. Debounced autosaves mean a caller returning right after
 * a write would otherwise report "done" while the save is still pending or has
 * failed. Each open board registers its saver here; {@link flushStoryboardSave}
 * runs the pending save now and reports the outcome.
 */

import type { StoryboardSaveResult } from "./StoryboardProvider.js";

export type StoryboardSaveFlush = () => Promise<StoryboardSaveResult>;

const savers = new Map<string, StoryboardSaveFlush>();
const listeners = new Set<() => void>();

function formatSaveError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== "") {
    return error.message;
  }
  if (typeof error === "string" && error.trim() !== "") {
    return error;
  }
  return fallback;
}

/**
 * Register (or clear, with null) the saver for one board id. Clearing with the
 * saver itself removes it only while it is still the registered one, so a
 * second editor of the board closing does not unregister the first.
 */
export function registerStoryboardSaver(
  boardId: string,
  flush: StoryboardSaveFlush | null,
  owner?: StoryboardSaveFlush
): void {
  if (flush) {
    savers.set(boardId, flush);
  } else if (!owner || savers.get(boardId) === owner) {
    savers.delete(boardId);
  }
  for (const listener of [...listeners]) {
    listener();
  }
}

/** Whether some open editor is saving this board to the server. */
export function hasStoryboardSaver(boardId: string): boolean {
  return savers.has(boardId);
}

/** Hear about savers registering and clearing. Returns the unsubscribe. */
export function subscribeStoryboardSavers(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Cancel the debounce, save the board now, and report the outcome. Never
 * rejects. A board with no registered saver — headless runs, evals — resolves
 * ok with a null revision.
 */
export async function flushStoryboardSave(
  boardId: string
): Promise<StoryboardSaveResult> {
  const flush = savers.get(boardId);
  if (!flush) return { ok: true, updatedAt: null };
  try {
    return await flush();
  } catch (error) {
    return {
      ok: false,
      error: formatSaveError(error, "Storyboard save failed")
    };
  }
}
