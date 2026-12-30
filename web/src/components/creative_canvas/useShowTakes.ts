/**
 * Puts the takes of a shot's clip on the canvas and brings them into view.
 */

import { useCallback } from "react";

import { useCanvasStageHandleRef } from "./CanvasStageContext";
import { useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { showTakes } from "./takes";

/** Brings cards into view, also when they were added a moment ago. */
export const useRevealCards = (): ((ids: readonly string[]) => void) => {
  const stageRef = useCanvasStageHandleRef();
  return useCallback(
    (ids) => {
      if (ids.length > 0) {
        // Wait one frame so newly placed cards are committed before framing.
        requestAnimationFrame(() =>
          stageRef?.current?.fitView({
            ids,
            duration: 400,
            padding: 0.2,
            maxZoom: 1
          })
        );
      }
    },
    [stageRef]
  );
};

export const useShowTakes = (): ((boardId: string, shotId: string) => void) => {
  const store = useCreativeCanvasStoreApi();
  const reveal = useRevealCards();
  return useCallback(
    (boardId, shotId) => reveal(showTakes(store, boardId, shotId)),
    [store, reveal]
  );
};
