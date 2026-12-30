import React, { useEffect, useMemo, type ReactNode } from "react";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { createInstanceHook } from "@nodetool-ai/editor-kit/instanceStoreHook";
import type { TemporalState } from "@nodetool-ai/editor-kit/temporal";
import {
  createTimelineInstance as createPortableInstance,
  TimelineProvider as InstanceProvider,
  useOptionalTimelineInstance,
  useTimelineIsActive,
  type TimelineInstance
} from "@nodetool-ai/timeline-editor/instance";
import {
  timelineTemporalOf,
  type TimelineStoreApi,
  type TimelineStoreState,
  type TimelinePartializedState
} from "@nodetool-ai/timeline-editor/store";
import type {
  TimelineUIState, TimelineUIStoreApi
} from "@nodetool-ai/timeline-editor/stores/TimelineUIStore";
import type {
  TimelinePlaybackState, TimelinePlaybackStoreApi
} from "@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore";
import type { TimelineServices } from "@nodetool-ai/timeline-editor/services";

import { useSettingsStore } from "../../stores/SettingsStore";
import { getWebEditorHost, useWebEditorHost } from "../webEditorHost";
import { createWebTimelineServices } from "./webTimelineServices";

export { attachUiPruning } from "@nodetool-ai/timeline-editor/instance";
export { useTimelineIsActive, type TimelineInstance };

export function createTimelineInstance(options: TimelineServices = {}): TimelineInstance {
  return createPortableInstance({ ...createWebTimelineServices(getWebEditorHost()), ...options });
}

// Only legacy synchronous callers use these static accessors. Work tied to a
// document captures the store from its provider before starting an operation.
let defaultInstance: TimelineInstance | null = null;
const getDefaultInstance = (): TimelineInstance =>
  (defaultInstance ??= createTimelineInstance());

const activationStack: TimelineInstance[] = [];

const pushActive = (instance: TimelineInstance): void => {
  activationStack.push(instance);
};

const popActive = (instance: TimelineInstance): void => {
  const idx = activationStack.lastIndexOf(instance);
  if (idx !== -1) {
    activationStack.splice(idx, 1);
  }
};

const currentInstance = (): TimelineInstance =>
  activationStack[activationStack.length - 1] ?? getDefaultInstance();

export function useTimelineInstance(): TimelineInstance {
  return useOptionalTimelineInstance() ?? getDefaultInstance();
}

export function WebTimelineScope({ children }: { children: ReactNode }): React.JSX.Element {
  const instance = useTimelineInstance();
  const active = useTimelineIsActive();
  const keyboardPreset = useSettingsStore(s => s.settings.timelineKeyboardPreset);
  const previewDecoder = useSettingsStore(s => s.settings.timelinePreviewDecoder);
  useEffect(() => {
    instance.preferences.setState({ keyboardPreset, previewDecoder });
  }, [instance, keyboardPreset, previewDecoder]);
  useEffect(() => {
    if (!active) {
      return;
    }
    pushActive(instance);
    return () => popActive(instance);
  }, [active, instance]);
  return <>{children}</>;
}

/** Isolated previews, players and setup surfaces run without the full workspace layout. */
export function TimelineProvider({ instance, active = true, children }: {
  instance?: TimelineInstance;
  active?: boolean;
  children: ReactNode;
}): React.JSX.Element {
  const host = useWebEditorHost();
  const view = useMemo(
    () => instance ?? createPortableInstance(createWebTimelineServices(host)),
    [instance, host]
  );
  return (
    <EditorHostProvider host={host}>
      <InstanceProvider instance={view} active={active}>
        <WebTimelineScope>{children}</WebTimelineScope>
      </InstanceProvider>
    </EditorHostProvider>
  );
}

export const useTimelineStore = createInstanceHook<TimelineStoreState>(
  () => useTimelineInstance().doc,
  () => currentInstance().doc
);

/** Raw document store for the surrounding instance. */
export const useTimelineStoreApi = (): TimelineStoreApi =>
  useTimelineInstance().doc;

/** Undo/redo temporal state of the active timeline instance. */
export const getTimelineTemporal = (): TemporalState<TimelinePartializedState> =>
  timelineTemporalOf(currentInstance().doc);

// UI store --------------------------------------------------------------------

export const useTimelineUIStore = createInstanceHook<TimelineUIState>(
  () => useTimelineInstance().ui,
  () => currentInstance().ui
);

/** Raw UI store for the surrounding instance. */
export const useTimelineUIStoreApi = (): TimelineUIStoreApi =>
  useTimelineInstance().ui;

/** Returns true when the given clip ID is selected (surrounding instance). */
export const useIsClipSelected = (id: string): boolean =>
  useTimelineUIStore((state) => state.selectedClipIds.has(id));

// Playback store --------------------------------------------------------------

export const useTimelinePlaybackStore =
  createInstanceHook<TimelinePlaybackState>(
    () => useTimelineInstance().playback,
    () => currentInstance().playback
  );

/** Raw playback store for the surrounding instance. */
export const useTimelinePlaybackStoreApi = (): TimelinePlaybackStoreApi =>
  useTimelineInstance().playback;
