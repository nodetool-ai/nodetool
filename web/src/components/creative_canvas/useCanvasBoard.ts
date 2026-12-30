/**
 * The storyboard behind a canvas card. It is read from the server when no open
 * tab or other card has loaded it yet.
 */

import { useEffect, useState } from "react";

import type { StoryboardBoard } from "@nodetool-ai/storyboard-editor/store";
import { responseToBoard } from "@nodetool-ai/storyboard-editor/sync";
import {
  useCanvasStoryboardStore,
  useCreativeCanvasHost
} from "./creativeCanvasHost";
import { trpcClient } from "../../trpc/client";

export interface CanvasBoard {
  board: StoryboardBoard | undefined;
  loading: boolean;
  loadError: string | null;
}

export const useCanvasBoard = (boardId: string): CanvasBoard => {
  const { storyboardStore } = useCreativeCanvasHost();
  const board = useCanvasStoryboardStore((state) => state.boards[boardId]);
  const [loading, setLoading] = useState(!board);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const existing = storyboardStore.getState().boards[boardId];
    if (existing) {
      setLoading(false);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    trpcClient.storyboards.get
      .query({ id: boardId })
      .then((res) => {
        if (cancelled) {
          return;
        }
        const store = storyboardStore.getState();
        if (!store.boards[boardId]) {
          const serverBoard = responseToBoard(res);
          store.loadBoard(boardId, serverBoard);
          store.setServerRevision(boardId, res.updatedAt, {
            ...serverBoard,
            id: boardId,
            updatedAt: 0
          });
        }
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        console.error("Failed to load storyboard for a canvas card:", error);
        setLoadError("Storyboard unavailable");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [boardId, storyboardStore]);

  return { board, loading, loadError };
};
