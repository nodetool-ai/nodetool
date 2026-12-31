import { useEffect, useMemo, type ReactElement } from "react";
import { EnglishEditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { TimelineRoot, type TimelineEditorProps, type TimelineSyncProps } from "./TimelineEditor.js";
import { useTimelineStoreApi } from "./stores/TimelineStore.js";
import { applyTimelineSequenceToStore, clearTimelineSequence } from "./timelineSnapshot.js";
import english from "./locales/en.js";

export type TimelineViewerProps = Omit<TimelineEditorProps, "language" | "live">;

function SnapshotSync({ sequence }: TimelineSyncProps): null {
  const store = useTimelineStoreApi();
  useEffect(() => {
    if (sequence) {
      if (store.getState().liveSession) {
        store.getState().detachLiveSession();
      }
      applyTimelineSequenceToStore(store, sequence);
    } else {
      clearTimelineSequence(store);
    }
  }, [store, sequence]);
  useEffect(() => () => clearTimelineSequence(store), [store]);
  return null;
}

/** English snapshot viewer. Live sessions and draft writers belong to the editor entry. */
export function TimelineViewer(props: TimelineViewerProps): ReactElement {
  const services = useMemo(() => ({ ...props.services, readOnly: true }), [props.services]);
  return (
    <EnglishEditorLocaleProvider english={english}>
      <TimelineRoot {...props} services={services} live={false} Sync={SnapshotSync} />
    </EnglishEditorLocaleProvider>
  );
}
