import type { ReactElement, ReactNode } from "react";
import {
  ScriptCrossEditorProvider,
  type ScriptCrossEditorSlots
} from "../../../editor_host/script/scriptCrossEditorContext";
import { useScriptLineShotLink } from "../../../editor_host/useScriptShotLinks";
import { useBoardScriptLinkIssues } from "../../../editor_host/storyboard/useBoardScriptLinkIssues";

const SCRIPT_CROSS_EDITOR_SLOTS: ScriptCrossEditorSlots = {
  useScriptLineShotLink,
  useBoardScriptLinkIssues
};

export function ScriptCrossEditorBridge({
  children
}: {
  children: ReactNode;
}): ReactElement {
  return (
    <ScriptCrossEditorProvider value={SCRIPT_CROSS_EDITOR_SLOTS}>
      {children}
    </ScriptCrossEditorProvider>
  );
}
