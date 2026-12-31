import { lazy, type ReactElement, type ReactNode } from "react";
import {
  StoryboardCrossEditorProvider,
  type StoryboardCrossEditorSlots
} from "../../../editor_host/storyboard/storyboardCrossEditorContext";
import ShotDesignFrame from "../../../editor_host/ShotDesignFrame";
import ShotScriptPanel from "../../../editor_host/ShotScriptPanel";
import { WebStoryboardPlayer } from "../../../editor_host/WebStoryboardPlayer";
import { WebTimelineCrossEditorProvider } from "../timelineCrossEditorBridge";

const LazyTimelineEditor = lazy(
  () => import("../../../editor_host/timeline/components/TimelineEditor")
);

const STORYBOARD_CROSS_EDITOR_SLOTS: StoryboardCrossEditorSlots = {
  renderShotDesignFrame: ({ boardId, shot, hoverControls }) => (
    <ShotDesignFrame
      boardId={boardId}
      shot={shot}
      hoverControls={hoverControls}
    />
  ),
  renderShotScriptPanel: ({ boardId, shot, readOnly, onEditInScript }) => (
    <ShotScriptPanel
      boardId={boardId}
      shot={shot}
      readOnly={readOnly}
      onEditInScript={onEditInScript}
    />
  ),
  renderCutTimelineEditor: ({ sequenceId, active, embedded }) => (
    <WebTimelineCrossEditorProvider>
      <LazyTimelineEditor
        sequenceId={sequenceId}
        active={active}
        embedded={embedded}
      />
    </WebTimelineCrossEditorProvider>
  ),
  renderStoryboardPlayer: ({ scene, ariaLabel }) => (
    <WebStoryboardPlayer scene={scene} ariaLabel={ariaLabel} />
  )
};

export function StoryboardCrossEditorBridge({
  children
}: {
  children: ReactNode;
}): ReactElement {
  return (
    <StoryboardCrossEditorProvider value={STORYBOARD_CROSS_EDITOR_SLOTS}>
      {children}
    </StoryboardCrossEditorProvider>
  );
}
