/**
 * Entry point for opening a storyboard, scene, or shot on a new Creative Canvas
 * with a live `storyboard-strip` node pre-populated. A shot with a still opens
 * as the start of its story instead (`shotStory.ts`).
 */

import { startShotStory } from "./shotStory";
import { createServerCanvas, saveServerCanvas } from "./canvasPersistence";
import { newId } from "./layout";
import type { CanvasDocument, CreatedBy, StoryboardStripItem } from "./types";
import {
  creationProjectId,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { useAssetStore } from "../../stores/AssetStore";
import { useStoryboardStore } from "../../editor_host/storyboard/StoryboardStore";
import { queryClient } from "../../queryClient";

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

  try {
    const story =
      board && shotId ? startShotStory(storyboardId, board, shotId) : null;
    const stripItem = createStoryboardStripItem({
      storyboardId,
      sceneId,
      focusShotId: shotId
    });

    const doc: CanvasDocument = {
      ...created.doc,
      revision: created.doc.revision + 1,
      items: [...created.doc.items, ...(story?.items ?? [stripItem])],
      relationships: [
        ...created.doc.relationships,
        ...(story?.relationships ?? [])
      ]
    };

    await saveServerCanvas(doc, created.updatedAt);
  } catch (error) {
    try {
      await useAssetStore.getState().delete(created.id);
      void queryClient.invalidateQueries({ queryKey: [["assets"]] });
      void queryClient.invalidateQueries({ queryKey: [["documents"]] });
      void queryClient.invalidateQueries({ queryKey: [["projects"]] });
    } catch (cleanupError) {
      console.error(
        "Failed to clean up empty storyboard canvas asset after save failure",
        cleanupError
      );
    }
    throw error;
  }

  useWorkspaceTabsStore.getState().openTab({
    type: "canvas",
    ref: created.id,
    mode: "edit",
    title: created.title,
    projectId: resolvedProjectId
  });

  return created.id;
};
