/**
 * Entry point for opening a storyboard, scene, or shot on a new Creative Canvas
 * with a live `storyboard-strip` node pre-populated.
 */

import { createServerCanvas, saveServerCanvas } from "./canvasPersistence";
import { newId } from "./layout";
import type { CanvasDocument, CreatedBy, StoryboardStripItem } from "./types";
import {
  creationProjectId,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";

export const DEFAULT_STORYBOARD_STRIP_WIDTH = 960;
export const DEFAULT_STORYBOARD_STRIP_HEIGHT = 420;

export interface CreateStoryboardStripItemOptions {
  storyboardId: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  sceneId?: string;
  focusShotId?: string;
  createdBy?: CreatedBy;
}

/** Build a live `storyboard-strip` canvas item with shared defaults. */
export const createStoryboardStripItem = (
  options: CreateStoryboardStripItemOptions
): StoryboardStripItem => {
  const strip: StoryboardStripItem = {
    id: newId(),
    type: "storyboard-strip",
    x: options.x ?? 80,
    y: options.y ?? 80,
    width: options.width ?? DEFAULT_STORYBOARD_STRIP_WIDTH,
    height: options.height ?? DEFAULT_STORYBOARD_STRIP_HEIGHT,
    createdBy: options.createdBy ?? "user",
    storyboardId: options.storyboardId
  };
  if (options.sceneId) {
    strip.sceneId = options.sceneId;
  }
  if (options.focusShotId) {
    strip.focusShotId = options.focusShotId;
  }
  return strip;
};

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

  const stripItem = createStoryboardStripItem({
    storyboardId,
    sceneId,
    focusShotId: shotId
  });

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
