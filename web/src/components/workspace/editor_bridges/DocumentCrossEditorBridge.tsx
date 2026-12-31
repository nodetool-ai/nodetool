import { lazy, type ReactElement, type ReactNode } from "react";
import {
  DocumentCrossEditorProvider,
  type DocumentCrossEditorSlots
} from "../../../editor_host/document/documentCrossEditorContext";
import ScriptSpeakerAvatar from "../../../editor_host/script/ScriptSpeakerAvatar";

const LazyTimelinePlayer = lazy(
  () => import("../../../editor_host/timeline/components/TimelinePlayer")
);

const DOCUMENT_CROSS_EDITOR_SLOTS: DocumentCrossEditorSlots = {
  renderTimelinePlayer: ({ sequenceId, active }) => (
    <LazyTimelinePlayer sequenceId={sequenceId} active={active} />
  ),
  renderScriptSpeakerAvatar: ({ speaker, size }) => (
    <ScriptSpeakerAvatar speaker={speaker} size={size} />
  )
};

export function DocumentCrossEditorBridge({
  children
}: {
  children: ReactNode;
}): ReactElement {
  return (
    <DocumentCrossEditorProvider value={DOCUMENT_CROSS_EDITOR_SLOTS}>
      {children}
    </DocumentCrossEditorProvider>
  );
}
