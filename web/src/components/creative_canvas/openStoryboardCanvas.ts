/**
 * Entry point for opening a storyboard, scene, or shot on a new Creative Canvas
 * with a live `storyboard-strip` node pre-populated.
 */

import { createServerCanvas, saveServerCanvas } from "./canvasPersistence";
import type { CanvasDocument, StoryboardStripItem } from "./types";
import {
  creationProjectId,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";

export interface OpenStoryboardOnCanvasOptions {
  storyboardId: string;
  title?: string;
  sceneId?: string;
  shotId?: string;
  projectId?: string;
}

export const openStoryboardOnCanvas = async (
  options: OpenStoryboardOnCanvasOptions
): Promise<string> => {
  const { storyboardId, sceneId, shotId } = options;
  const resolvedProjectId = options.projectId ?? creationProjectId();
  const board = useStoryboardStore.getState().getBoard(storyboardId);
  const resolvedTitle =
    options.title?.trim() ||
    (board?.title?.trim()
      ? `${board.title.trim()} Canvas`
      : "Storyboard canvas");

  const created = await createServerCanvas({
    title: resolvedTitle,
    projectId: resolvedProjectId
  });

  const stripItem: StoryboardStripItem = {
    id: crypto.randomUUID(),
    type: "storyboard-strip",
    x: 80,
    y: 80,
    width: 960,
    height: 420,
    createdBy: "user",
    storyboardId,
    ...(sceneId ? { sceneId } : {}),
    ...(shotId ? { focusShotId: shotId } : {})
  };

  const doc: CanvasDocument = {
    ...created.doc,
    revision: created.doc.revision + 1,
    items: [...created.doc.items, stripItem]
  };

  await saveServerCanvas(doc, created.updatedAt);

  useWorkspaceTabsStore.getState().openTab({
    type: "canvas",
    ref: created.id,
    mode: "edit",
    title: created.title,
    projectId: resolvedProjectId
  });

  return created.id;
};
