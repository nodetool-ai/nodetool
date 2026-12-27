/**
 * useSceneClipModel
 *
 * What scene clip grouping and rendering read besides the board: the video
 * model a clip uses when it names none, the catalog, and the entity library.
 */

import { useMemo } from "react";
import type { Entity, ShotModelRef } from "@nodetool-ai/protocol";

import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { useLastModelStore } from "../../stores/lastModelStore";
import { useEntities } from "../../serverState/useEntities";
import { useVideoModelsByProvider } from "../useModelsByProvider";
import {
  rememberedOneTakeModels,
  resolveOneTakeSettings,
  type OneTakeCatalogModel
} from "./useRenderOneTake";

export interface SceneClipModelContext {
  model: ShotModelRef | null;
  catalog: readonly OneTakeCatalogModel[];
  remembered: ShotModelRef[];
  library: readonly Entity[] | undefined;
}

export const useSceneClipModel = (boardId: string): SceneClipModelContext => {
  const board = useStoryboardStore((state) => state.boards[boardId]);
  const { data: library } = useEntities();
  const { models: catalog } = useVideoModelsByProvider();
  const byTask = useLastModelStore((state) => state.byTask);
  const byKind = useLastModelStore((state) => state.byKind);
  const remembered = useMemo(
    () => rememberedOneTakeModels(byTask, byKind),
    [byTask, byKind]
  );
  const model = useMemo(
    () => resolveOneTakeSettings(board, catalog, remembered).model,
    [board, catalog, remembered]
  );
  return useMemo(
    () => ({ model, catalog, remembered, library }),
    [model, catalog, remembered, library]
  );
};
