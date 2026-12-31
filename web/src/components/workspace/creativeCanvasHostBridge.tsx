/**
 * F5 workspace bridge that wires live `editor_host/{storyboard,sketch,timeline}`
 * services into Creative Canvas via `CreativeCanvasHostProvider` and
 * `registerCreativeCanvasHost`.
 */

import React, { lazy } from "react";
import {
  CreativeCanvasHostProvider,
  registerCreativeCanvasHost,
  type CreativeCanvasHostServices,
  type CreativeCanvasSceneClipBracketProps
} from "../creative_canvas/creativeCanvasHost";
import { workspaceStoryboardStore } from "./editor_bridges/storyboardWorkspaceStore";
import { workspaceSceneClipPlaybackStore } from "./editor_bridges/sceneClipPlaybackWorkspaceStore";
import { useStoryboardServerSync } from "../../editor_host/storyboard/useStoryboardServerSync";
import {
  cancelShotGeneration,
  useStoryboardGenerationStore,
  useStoryboardGenerationSubscriptions
} from "../../editor_host/storyboard/StoryboardGenerationStore";
import { useGenerateShot } from "../../editor_host/storyboard/useGenerateShot";
import { useRenderTake } from "../../editor_host/storyboard/useRenderTake";
import {
  changeTakeNote,
  markTake,
  pickTake,
  removeTakeNote,
  SAME_MOMENT_SECONDS,
  writeTakeDirection
} from "../../editor_host/storyboard/takeActions";
import {
  SceneClipBracket,
  SceneClipGroupHint,
  SCENE_CLIP_BRACKET_HEIGHT
} from "../../editor_host/storyboard/SceneClipBracket";
import SceneClipStage from "../../editor_host/storyboard/SceneClipStage";
import {
  useSceneClipBrackets,
  type SceneClipCell
} from "../../editor_host/storyboard/useSceneClipBrackets";
import { ClipStage } from "../../editor_host/storyboard/clipEdit/ClipStage";
import { getActiveSketchInstance } from "../../editor_host/sketch/stores/SketchInstance";
import { renameSketchDocument } from "../../editor_host/sketch/stores/SketchSessionStore";

const LazySceneClipDialog = lazy(
  () => import("../../editor_host/storyboard/SceneClipDialog")
);
const LazySketchRenderer = lazy(
  () => import("../../editor_host/sketch/components/SketchRenderer")
);
const LazyTimelineRenderer = lazy(
  () => import("../../editor_host/timeline/components/TimelineRenderer")
);

const HostSceneClipBracket = ({
  cell,
  overhang
}: CreativeCanvasSceneClipBracketProps): React.ReactElement => (
  <SceneClipBracket
    {...(cell as unknown as SceneClipCell)}
    overhang={overhang}
  />
);

const useStoryboardGenerationSelector: CreativeCanvasHostServices["useStoryboardGenerationSelector"] =
  (selector) => useStoryboardGenerationStore((state) => selector(state));

const renameOpenSketchDocument = async (
  sketchId: string,
  name: string
): Promise<boolean> => {
  const instance = getActiveSketchInstance();
  if (instance.session.getState().documentId === sketchId) {
    await renameSketchDocument(instance, name);
    return true;
  }
  return false;
};

let cachedHost: CreativeCanvasHostServices | null = null;

export function createWebCreativeCanvasHost(): CreativeCanvasHostServices {
  return {
    storyboardStore: workspaceStoryboardStore,
    sceneClipPlaybackStore: workspaceSceneClipPlaybackStore,
    useStoryboardServerSync,
    useStoryboardGenerationSubscriptions,
    useStoryboardGenerationSelector,
    cancelShotGeneration,
    useGenerateShot,
    useRenderTake,
    sameMomentSeconds: SAME_MOMENT_SECONDS,
    markTake,
    changeTakeNote,
    removeTakeNote,
    pickTake,
    writeTakeDirection,
    sceneClipBracketHeight: SCENE_CLIP_BRACKET_HEIGHT,
    useSceneClipBrackets,
    SceneClipBracket: HostSceneClipBracket,
    SceneClipGroupHint,
    SceneClipStage,
    SceneClipDialog: LazySceneClipDialog,
    ClipStage,
    SketchRenderer: LazySketchRenderer,
    TimelineRenderer: LazyTimelineRenderer,
    renameOpenSketchDocument
  };
}

export function registerWebCreativeCanvasHost(): CreativeCanvasHostServices {
  cachedHost ??= createWebCreativeCanvasHost();
  registerCreativeCanvasHost(cachedHost);
  return cachedHost;
}

export const WebCreativeCanvasHostProvider = ({
  children
}: {
  children: React.ReactNode;
}): React.ReactElement => {
  const host = registerWebCreativeCanvasHost();
  return (
    <CreativeCanvasHostProvider value={host}>
      {children}
    </CreativeCanvasHostProvider>
  );
};
