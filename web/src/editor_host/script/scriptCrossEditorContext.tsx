import {
  createContext,
  useContext,
  type ReactElement,
  type ReactNode
} from "react";
import type { Shot } from "@nodetool-ai/protocol";

export interface ScriptLineShotLink {
  boardId: string;
  shot: Shot;
  /** Open the board's tab and select the shot. */
  open: () => void;
}

export interface ScriptLineLink {
  shotLink: ScriptLineShotLink | null;
  /** True when a linked board carries no shot for this line. */
  orphaned: boolean;
}

export interface BoardScriptLinkIssuesSummary {
  messages: string[];
}

export interface ScriptCrossEditorSlots {
  useScriptLineShotLink: (scriptId: string, lineId: string) => ScriptLineLink;
  useBoardScriptLinkIssues: (boardId: string) => BoardScriptLinkIssuesSummary;
}

const NO_LINE_LINK: ScriptLineLink = { shotLink: null, orphaned: false };
const NO_ISSUES: BoardScriptLinkIssuesSummary = { messages: [] };

const DEFAULT_SLOTS: ScriptCrossEditorSlots = {
  useScriptLineShotLink: () => NO_LINE_LINK,
  useBoardScriptLinkIssues: () => NO_ISSUES
};

const ScriptCrossEditorContext =
  createContext<ScriptCrossEditorSlots>(DEFAULT_SLOTS);

export function ScriptCrossEditorProvider({
  value,
  children
}: {
  value: ScriptCrossEditorSlots;
  children: ReactNode;
}): ReactElement {
  return (
    <ScriptCrossEditorContext.Provider value={value}>
      {children}
    </ScriptCrossEditorContext.Provider>
  );
}

export function useScriptCrossEditorSlots(): ScriptCrossEditorSlots {
  return useContext(ScriptCrossEditorContext);
}
