import { useMemo, type ReactElement } from "react";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { TimelineRoot, type TimelineEditorProps, type TimelineSyncProps } from "./TimelineEditor.js";
import { useLoadTimelineIntoStore } from "./hooks/useLoadTimelineIntoStore.js";
import { useTimelineAutosave } from "./hooks/useTimelineAutosave.js";
import { useTimelineExternalSync } from "./hooks/useTimelineExternalSync.js";
import { fablesynthDevices } from "./components/daw/devices/fablesynthDevices.js";
import { timelineLocale } from "./locales.js";

export type { TimelineEditorHost, TimelineEditorProps, TimelineEditorSlots, TimelineView } from "./TimelineEditor.js";
export { TimelineBindingsContext, type TimelineBindings, type TimelineDrop } from "./bindings.js";
export * from "./stores/TimelineInstance.js";
export * from "./stores/TimelineStore.js";
export * from "./stores/timelineLiveSession.js";
export * from "./services.js";
export { readTimeline } from "./readTimeline.js";

function EditorSync({ sequence, live, onLiveError }: TimelineSyncProps): null {
  useTimelineAutosave();
  useLoadTimelineIntoStore(sequence, { live, onLiveError });
  useTimelineExternalSync(sequence?.id ?? null);
  return null;
}

export function TimelineEditor(props: TimelineEditorProps): ReactElement {
  const services = useMemo(() => ({
    liveDevices: fablesynthDevices,
    ...props.services
  }), [props.services]);
  return (
    <EditorLocaleProvider {...timelineLocale} language={props.language}>
      <TimelineRoot {...props} services={services} Sync={EditorSync} />
    </EditorLocaleProvider>
  );
}
