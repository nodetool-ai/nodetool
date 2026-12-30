import type { ReactElement, ReactNode } from "react";
import { DocumentCrossEditorBridge } from "./DocumentCrossEditorBridge";
import { ScriptCrossEditorBridge } from "./ScriptCrossEditorBridge";
import { StoryboardCrossEditorBridge } from "./StoryboardCrossEditorBridge";
import { WebTimelineCrossEditorProvider } from "../timelineCrossEditorBridge";

/**
 * Provides workspace-level cross-editor composition slots for document,
 * script, and storyboard surfaces without creating sibling editor_host edges.
 */
export function WorkspaceCrossEditorBridges({
  children
}: {
  children: ReactNode;
}): ReactElement {
  return (
    <WebTimelineCrossEditorProvider>
      <DocumentCrossEditorBridge>
        <ScriptCrossEditorBridge>
          <StoryboardCrossEditorBridge>{children}</StoryboardCrossEditorBridge>
        </ScriptCrossEditorBridge>
      </DocumentCrossEditorBridge>
    </WebTimelineCrossEditorProvider>
  );
}
