import {
  createContext,
  useContext,
  type ReactElement,
  type ReactNode
} from "react";
import type { Shot } from "@nodetool-ai/protocol";
import type { StoryboardPreview as StoryboardPreviewScene } from "@nodetool-ai/storyboard-editor/previewSequence";

export interface StoryboardCrossEditorSlots {
  renderShotDesignFrame?: (props: {
    boardId: string;
    shot: Shot;
    hoverControls?: boolean;
  }) => ReactNode;
  renderShotScriptPanel?: (props: {
    boardId: string;
    shot: Shot;
    readOnly?: boolean;
    onEditInScript?: () => void;
  }) => ReactNode;
  renderCutTimelineEditor?: (props: {
    sequenceId: string;
    active: boolean;
    embedded: boolean;
  }) => ReactNode;
  renderStoryboardPlayer?: (props: {
    scene: StoryboardPreviewScene;
    ariaLabel: string;
  }) => ReactNode;
}

const DEFAULT_SLOTS: StoryboardCrossEditorSlots = {};

const StoryboardCrossEditorContext =
  createContext<StoryboardCrossEditorSlots>(DEFAULT_SLOTS);

export function StoryboardCrossEditorProvider({
  value,
  children
}: {
  value: StoryboardCrossEditorSlots;
  children: ReactNode;
}): ReactElement {
  return (
    <StoryboardCrossEditorContext.Provider value={value}>
      {children}
    </StoryboardCrossEditorContext.Provider>
  );
}

export function useStoryboardCrossEditorSlots(): StoryboardCrossEditorSlots {
  return useContext(StoryboardCrossEditorContext);
}
