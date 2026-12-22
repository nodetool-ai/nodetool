/**
 * Puts the takes of a shot's clip on the canvas and brings them into view.
 */

import { useCallback } from "react";
import { useReactFlow } from "@xyflow/react";

import { useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { showTakes } from "./takes";

/** Brings cards into view, also when they were added a moment ago. */
export const useRevealCards = (): ((ids: readonly string[]) => void) => {
  const { fitView } = useReactFlow();
  return useCallback(
    (ids) => {
      if (ids.length > 0) {
        // React Flow knows a new card after the next render.
        requestAnimationFrame(
          () =>
            void fitView({
              nodes: ids.map((id) => ({ id })),
              duration: 400,
              padding: 0.2,
              maxZoom: 1
            })
        );
      }
    },
    [fitView]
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
