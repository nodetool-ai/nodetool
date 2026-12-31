import { createSourceDurations, type SourceDurations } from "../sourceDurations.js";
import React, {
  createContext,
  useContext,
  useEffect,
  useMemo
} from "react";

import { useStoreWithEqualityFn } from "zustand/traditional";
import { createStore, useStore, type StoreApi } from "zustand";
import { createClipClipboard, type ClipClipboard } from "./clipboardOps.js";
import { createCameraDragStore } from "./Model3DCameraDragStore.js";
import { createHarmonyUIStore, type HarmonyUIState } from "./HarmonyUIStore.js";
import { createTimelineLayoutStore, type TimelineLayoutState } from "./TimelineLayoutStore.js";
import { AutomationRecorder } from "./automationRecorder.js";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import type { TimelinePreferences, TimelineAssetRevisions, TimelineServices } from "../services.js";
import { createTimelineStore, type TimelineStoreApi, type TimelineStoreState } from "./TimelineStore.js";
import {
  createTimelineUIStore,
  type TimelineUIState,
  type TimelineUIStoreApi
} from "./TimelineUIStore.js";
import {
  createTimelinePlaybackStore,
  type TimelinePlaybackState,
  type TimelinePlaybackStoreApi
} from "./TimelinePlaybackStore.js";

// ── Instance bundle ─────────────────────────────────────────────────────────

export interface TimelineInstance {
  readonly viewId: string;
  readonly services: TimelineServices;
  readonly recorder: AutomationRecorder;
  readonly clipClipboard: ClipClipboard;
  readonly section: { clipboard: import("@nodetool-ai/timeline/ops").SectionContent | null };
  readonly revisions: StoreApi<TimelineAssetRevisions>;
  readonly preferences: StoreApi<TimelinePreferences>;
  readonly cameraDrag: ReturnType<typeof createCameraDragStore>;
  readonly harmony: StoreApi<HarmonyUIState>;
  readonly layout: StoreApi<TimelineLayoutState>;
  readonly sourceDurations: SourceDurations;
  doc: TimelineStoreApi;
  ui: TimelineUIStoreApi;
  playback: TimelinePlaybackStoreApi;
}

/**
 * Build a fresh, isolated bundle of timeline stores. Exported so a host that
 * needs the instance's store APIs up front (e.g. the demo harness seeding a
 * synthetic sequence before first paint) can create one and hand it to
 * `TimelineProvider` via its `instance` prop instead of letting the provider
 * create — and hide — its own.
 */
export function createTimelineInstance(options: TimelineServices = {}): TimelineInstance {
  const sourceDurations = createSourceDurations();
  const services: TimelineServices = {
    ...options,
    editingInstance: options.editingInstance ?? createEditingInstance(),
    getSourceDurationMs: options.getSourceDurationMs ?? sourceDurations.get
  };
  const doc = createTimelineStore({}, services);
  const playback = createTimelinePlaybackStore();
  const recorder = new AutomationRecorder(doc, playback);
  return {
    viewId: createEditingInstance(),
    services, doc, playback, recorder, sourceDurations,
    clipClipboard: services.clipClipboard ?? createClipClipboard(),
    section: { clipboard: null },
    ui: createTimelineUIStore(),
    cameraDrag: createCameraDragStore(),
    harmony: createHarmonyUIStore(),
    layout: services.layout ?? createTimelineLayoutStore(),
    preferences: services.preferences ?? createStore<TimelinePreferences>(() => ({
      keyboardPreset: "premiere",
      previewDecoder: "element"
    })),
    revisions: services.revisions ?? createStore<TimelineAssetRevisions>(set => ({
      revisions: {},
      bump: id => set(({ revisions }) => ({
        revisions: { ...revisions, [id]: (revisions[id] ?? 0) + 1 }
      }))
    }))
  };
}

export function updateTimelineInstanceServices(
  instance: TimelineInstance,
  options: TimelineServices
): void {
  const resolved: TimelineServices = {
    ...options,
    editingInstance: instance.services.editingInstance,
    readOnly: instance.services.readOnly,
    getSourceDurationMs:
      options.getSourceDurationMs ?? instance.sourceDurations.get
  };
  const record = instance.services as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    delete record[key];
  }
  Object.assign(record, resolved);
  instance.doc.updateServices(resolved);
}

export function useTimelinePreferences<T>(select: (state: TimelinePreferences) => T): T {
  return useStore(useTimelineInstance().preferences, select);
}

export function useAssetRevisionStore<T>(select: (state: TimelineAssetRevisions) => T): T {
  return useStore(useTimelineInstance().revisions, select);
}

export function useAssetRevision(id: string | undefined): number {
  return useAssetRevisionStore(state => id ? state.revisions[id] ?? 0 : 0);
}

/**
 * Keep UI clip references valid: whenever the document's clips change
 * (delete, undo/redo, track removal, sequence load), drop selection, hover,
 * and word-selection entries that point at clips which no longer exist.
 * Returns the unsubscribe function.
 */
export const attachUiPruning = (
  doc: TimelineStoreApi,
  ui: TimelineUIStoreApi
): (() => void) =>
  doc.subscribe((state, prev) => {
    if (state.clips === prev.clips) return;

    const uiState = ui.getState();
    const hovered = uiState.hoveredClipId;
    const selected = uiState.selectedClipIds;
    const ws = uiState.wordSelection;
    const audition = uiState.audition;

    // Pruning drops UI references to clips that no longer exist. When the UI
    // references nothing (the common case during generation/drag/status
    // ticks), there is nothing to prune — skip the O(n) id-scan entirely.
    if (hovered === null && selected.size === 0 && ws === null && audition === null) {
      return;
    }

    // A referenced clip can only vanish on a removal (delete / undo / track
    // removal / sequence load). Build the id set once and prune the few
    // referenced ids that are gone.
    const ids = new Set(state.clips.map((c) => c.id));

    if (hovered !== null && !ids.has(hovered)) {
      uiState.setHoveredClipId(null);
    }
    if (selected.size > 0) {
      const selectedArr = [...selected];
      const valid = selectedArr.filter((id) => ids.has(id));
      if (valid.length !== selectedArr.length) {
        uiState.setSelection(valid);
      }
    }
    if (
      ws !== null &&
      (!ids.has(ws.anchor.clipId) || !ids.has(ws.focus.clipId))
    ) {
      uiState.clearWordSelection();
    }
    const auditionClip = audition
      ? state.clips.find((clip) => clip.id === audition.clipId)
      : undefined;
    if (
      audition !== null &&
      (!auditionClip ||
        !(auditionClip.versions ?? []).some(
          (version) => version.id === audition.takeId
        ))
    ) {
      uiState.clearAudition();
    }
  });

const TimelineContext = createContext<TimelineInstance | null>(null);

export function useOptionalTimelineInstance(): TimelineInstance | null {
  return useContext(TimelineContext);
}

export const useTimelineInstance = (): TimelineInstance => {
  const instance = useOptionalTimelineInstance();
  if (!instance) {
    throw new Error("Mount a TimelineProvider before reading timeline state");
  }
  return instance;
};

const TimelineActiveContext = createContext(true);

export const useTimelineIsActive = (): boolean => useContext(TimelineActiveContext);

interface TimelineProviderProps {
  /** Whether this surface handles keyboard and transport input. */
  active?: boolean;
  /**
   * Use this pre-built instance instead of creating a new one. Lets a caller
   * seed the stores (e.g. `loadSequence`) before the provider's subtree
   * mounts, rather than reaching for the instance reactively after the fact.
   */
  instance?: TimelineInstance;
  children: React.ReactNode;
}

export const TimelineProvider = ({
  active = true,
  instance: providedInstance,
  children
}: TimelineProviderProps) => {
  const instance = useMemo(
    () => providedInstance ?? createTimelineInstance(),
    [providedInstance]
  );

  useEffect(() => attachUiPruning(instance.doc, instance.ui), [instance]);

  // One recording-pass recorder per instance, alive while the provider is,
  // whether or not a mixer strip or readout is mounted (automation AU7).
  useEffect(() => {
    const recorder = instance.recorder;
    recorder.attach();
    return () => recorder.dispose();
  }, [instance]);

  return (
    <TimelineContext.Provider value={instance}>
      <TimelineActiveContext.Provider value={active}>
        {children}
      </TimelineActiveContext.Provider>
    </TimelineContext.Provider>
  );
};

export const useTimelineStoreApi = (): TimelineStoreApi => useTimelineInstance().doc;

export function useTimelineStore<T>(
  select: (state: TimelineStoreState) => T,
  equal?: (a: T, b: T) => boolean
): T {
  return useStoreWithEqualityFn(useTimelineStoreApi(), select, equal);
}

export const useTimelineUIStoreApi = (): TimelineUIStoreApi => useTimelineInstance().ui;

export function useTimelineUIStore<T>(
  select: (state: TimelineUIState) => T,
  equal?: (a: T, b: T) => boolean
): T {
  return useStoreWithEqualityFn(useTimelineUIStoreApi(), select, equal);
}

export const useTimelinePlaybackStoreApi = (): TimelinePlaybackStoreApi => useTimelineInstance().playback;

export function useTimelinePlaybackStore<T>(
  select: (state: TimelinePlaybackState) => T,
  equal?: (a: T, b: T) => boolean
): T {
  return useStoreWithEqualityFn(useTimelinePlaybackStoreApi(), select, equal);
}

export const useIsClipSelected = (id: string): boolean =>
  useTimelineUIStore((state) => state.selectedClipIds.has(id));
