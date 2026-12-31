import {
  createContext,
  useContext,
  type ReactElement,
  type ReactNode
} from "react";
import type { ScriptSpeaker } from "@nodetool-ai/script-editor/store";

export interface DocumentCrossEditorSlots {
  renderTimelinePlayer?: (props: {
    sequenceId: string;
    active: boolean;
  }) => ReactNode;
  renderScriptSpeakerAvatar?: (props: {
    speaker: ScriptSpeaker | null;
    size: number;
  }) => ReactNode;
}

const DEFAULT_SLOTS: DocumentCrossEditorSlots = {};

const DocumentCrossEditorContext =
  createContext<DocumentCrossEditorSlots>(DEFAULT_SLOTS);

export function DocumentCrossEditorProvider({
  value,
  children
}: {
  value: DocumentCrossEditorSlots;
  children: ReactNode;
}): ReactElement {
  return (
    <DocumentCrossEditorContext.Provider value={value}>
      {children}
    </DocumentCrossEditorContext.Provider>
  );
}

export function useDocumentCrossEditorSlots(): DocumentCrossEditorSlots {
  return useContext(DocumentCrossEditorContext);
}
