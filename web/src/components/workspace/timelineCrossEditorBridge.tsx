/**
 * F5 workspace composition bridge supplying live Script and Storyboard host
 * services and UI slots to the Timeline editor host.
 */

import React from "react";
import {
  TimelineCrossEditorProvider,
  type TimelineCrossEditorServices
} from "../../editor_host/timeline/timelineCrossEditorContext";
import { useScriptStore } from "../../editor_host/script/ScriptStore";
import { useExtractScript } from "../../editor_host/script/useExtractScript";
import {
  scriptSpeed,
  useLinkedScriptId,
  useLinkedScriptSync,
  useScriptTimelineLink,
  voiceLine
} from "../../editor_host/timelineScript";
import { useStoryboardStore } from "../../editor_host/storyboard/StoryboardStore";
import { useStoryboards } from "../../editor_host/storyboard/useStoryboards";
import { useStoryboardServerSync } from "../../editor_host/storyboard/useStoryboardServerSync";
import {
  hasStoryboardSaver,
  subscribeStoryboardSavers
} from "../../editor_host/storyboard/storyboardSaveRegistry";
import {
  useLinkedShotTakes,
  useTimelineShotError
} from "../../editor_host/timelineShots";
import ShotRenderDialog from "../../editor_host/storyboard/ShotRenderDialog";
import ShotTakesGallery from "../../editor_host/storyboard/ShotTakesGallery";
import ShotStatusPill from "../../editor_host/storyboard/ShotStatusPill";
import EntityTilesField from "../../editor_host/storyboard/EntityTilesField";

export const webTimelineCrossEditorServices: TimelineCrossEditorServices = {
  useScriptStore,
  useLinkedScriptId,
  useLinkedScriptSync,
  useScriptTimelineLink,
  voiceLine,
  scriptSpeed,
  useExtractScript,

  useStoryboardStore,
  useStoryboards,
  useStoryboardServerSync,
  hasStoryboardSaver,
  subscribeStoryboardSavers,
  useLinkedShotTakes,
  useTimelineShotError,

  ShotRenderDialog,
  ShotTakesGallery,
  ShotStatusPill,
  EntityTilesField
};

export const WebTimelineCrossEditorProvider: React.FC<{
  overrides?: Partial<TimelineCrossEditorServices>;
  children: React.ReactNode;
}> = ({ overrides, children }) => (
  <TimelineCrossEditorProvider
    services={
      overrides
        ? { ...webTimelineCrossEditorServices, ...overrides }
        : webTimelineCrossEditorServices
    }
  >
    {children}
  </TimelineCrossEditorProvider>
);
