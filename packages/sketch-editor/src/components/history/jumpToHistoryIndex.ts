/**
 * Step undo or redo until the editor is at history entry `target`.
 *
 * Undo from an unrecorded edit first appends a snapshot of it, which can trim
 * the oldest entry and shift every index down by one; the target follows.
 */

import type { SketchStoreApi } from "../state/useSketchStore.js";
import { hasUncommittedHistoryTip } from "../state/slices/historySlice.js";
import { MAX_HISTORY_SIZE } from "../types/index.js";

export function jumpToHistoryIndex(
  editor: SketchStoreApi,
  target: number,
  undo: () => void,
  redo: () => void
): void {
  let goal = target;
  for (let step = 0; step <= MAX_HISTORY_SIZE * 2 + 1; step++) {
    const before = editor.getState();
    const dirty = hasUncommittedHistoryTip(before);
    if (!dirty && before.historyIndex === goal) {
      return;
    }
    if (dirty || before.historyIndex > goal) {
      undo();
    } else {
      redo();
    }
    const after = editor.getState();
    if (after.historyIndex === before.historyIndex && after.history === before.history) {
      return;
    }
    if (dirty) {
      // When the target itself was trimmed, stop at the oldest entry left.
      goal = Math.max(0, goal - (before.history.length + 1 - after.history.length));
    }
  }
}
