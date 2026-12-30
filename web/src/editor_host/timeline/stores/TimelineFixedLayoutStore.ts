/**
 * Fixed layout state for the timeline editor.
 *
 * Built-in layouts (`simple`, `edit`, `script`, `audio`) render through one
 * chrome-free fixed split shell with per-preset persisted pane sizes.
 * Freeform panel docking (`DockCanvas`) mounts only when the user explicitly
 * selects `custom` (or a saved custom layout), or when migrating an existing
 * user whose stored `nodetool.timeline-layout.v1` differs from its preset.
 */

import { create } from "zustand";

import useAuth from "../../../stores/useAuth";
import { browserDockLayoutStorage } from "../../../stores/dock/browserDockLayoutStores";
import {
  dockLayoutStorageKey,
  type DockLayoutStorage
} from "../../../stores/dock/DockLayoutStore";
import { timelineDockLayoutModel } from "@nodetool-ai/timeline-editor/stores/TimelineDockLayout";
import {
  DEFAULT_TIMELINE_EDITOR_MODE,
  timelineEditorModeKey,
  useTimelineEditorModeStore
} from "../TimelineEditorMode";

export type TimelineFixedPreset = "simple" | "edit" | "script" | "audio";
export type TimelineWorkspaceLayout = TimelineFixedPreset | "custom";
export type TimelineRightPaneTab = "inspector" | "assistant" | "instruments";

export interface FixedPaneSizes {
  readonly leftWidthPx: number;
  readonly rightWidthPx: number;
  /** `null` lets the editor auto-size tracks (~55% height, preview capped ~45%). */
  readonly tracksHeightPx: number | null;
}

export const MIN_LEFT_PANE_WIDTH_PX = 220;
export const MAX_LEFT_PANE_WIDTH_PX = 560;
export const MIN_RIGHT_PANE_WIDTH_PX = 260;
export const MAX_RIGHT_PANE_WIDTH_PX = 560;
export const MIN_FIXED_TRACKS_HEIGHT_PX = 120;
export const MAX_FIXED_TRACKS_HEIGHT_PX = 600;

export const DEFAULT_FIXED_PANE_SIZES: Record<TimelineFixedPreset, FixedPaneSizes> = {
  simple: { leftWidthPx: 300, rightWidthPx: 320, tracksHeightPx: null },
  edit: { leftWidthPx: 300, rightWidthPx: 340, tracksHeightPx: null },
  script: { leftWidthPx: 380, rightWidthPx: 320, tracksHeightPx: null },
  audio: { leftWidthPx: 300, rightWidthPx: 320, tracksHeightPx: null }
};

const LAYOUT_KEY_PREFIX = "nodetool.timeline-workspace.v1";
const SIZES_KEY_PREFIX = "nodetool.timeline-fixed-sizes.v1";

const VALID_LAYOUTS = new Set<TimelineWorkspaceLayout>([
  "simple",
  "edit",
  "script",
  "audio",
  "custom"
]);

const clamp = (value: number, min: number, max: number): number =>
  Math.round(Math.min(max, Math.max(min, value)));

function userScope(userId: string | null): string {
  return userId === null ? "anonymous" : `user:${userId}`;
}

export function timelineWorkspaceLayoutKey(userId: string | null): string {
  return `${LAYOUT_KEY_PREFIX}:${userScope(userId)}`;
}

export function timelineFixedSizesKey(userId: string | null): string {
  return `${SIZES_KEY_PREFIX}:${userScope(userId)}`;
}

/**
 * Migration guardrail (T1): true when the user has a persisted dock layout in
 * `nodetool.timeline-layout.v1` that diverges from its built-in preset (saved
 * custom layouts, detached layout, or modified sizes/panels/groups).
 */
export function hasCustomizedTimelineDockLayout(
  userId: string | null,
  storage: DockLayoutStorage = browserDockLayoutStorage
): boolean {
  let raw: string | null = null;
  try {
    const key = dockLayoutStorageKey(
      timelineDockLayoutModel,
      userId === null ? { anonymous: true } : { userId }
    );
    raw = storage.getItem(key);
  } catch {
    return false;
  }
  if (!raw) return false;

  let parsed: {
    state?: {
      activeLayoutName?: unknown;
      customLayouts?: unknown;
      layout?: unknown;
    };
    activeLayoutName?: unknown;
    customLayouts?: unknown;
    layout?: unknown;
  };
  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    return false;
  }

  const envelope =
    parsed.state && typeof parsed.state === "object" ? parsed.state : parsed;

  const activeName =
    typeof envelope.activeLayoutName === "string"
      ? envelope.activeLayoutName
      : envelope.activeLayoutName === null
        ? null
        : undefined;

  if (activeName === null) {
    return true;
  }

  const customNames = Array.isArray(envelope.customLayouts)
    ? envelope.customLayouts
        .map((entry) =>
          entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string"
            ? (entry as { name: string }).name
            : null
        )
        .filter((name): name is string => name !== null)
    : [];

  if (activeName && customNames.includes(activeName)) {
    return true;
  }

  if (
    activeName &&
    (timelineDockLayoutModel.presets as readonly string[]).includes(activeName) &&
    envelope.layout !== undefined
  ) {
    const validated = timelineDockLayoutModel.schema.safeParse(envelope.layout);
    if (!validated.success) return false;
    const presetLayout = timelineDockLayoutModel.createLayout(activeName);
    return JSON.stringify(validated.data) !== JSON.stringify(presetLayout);
  }

  return false;
}

/**
 * Resolves the active timeline workspace layout for a user from storage:
 * 1. Explicit persisted workspace layout (`nodetool.timeline-workspace.v1`).
 * 2. Migration guardrail: customized `nodetool.timeline-layout.v1` → `"custom"`.
 * 3. Legacy `nodetool.timeline-mode.v1`: `"expert"` → `"edit"`, else `"simple"`.
 */
export function resolveInitialTimelineLayout(
  userId: string | null,
  storage: DockLayoutStorage = browserDockLayoutStorage
): TimelineWorkspaceLayout {
  try {
    const saved = storage.getItem(timelineWorkspaceLayoutKey(userId));
    if (saved && VALID_LAYOUTS.has(saved as TimelineWorkspaceLayout)) {
      return saved as TimelineWorkspaceLayout;
    }
  } catch {
    // Unreadable storage falls through to defaults.
  }

  if (hasCustomizedTimelineDockLayout(userId, storage)) {
    return "custom";
  }

  try {
    const legacyMode = storage.getItem(timelineEditorModeKey(userId));
    if (legacyMode === "expert") return "edit";
    if (legacyMode === "simple") return "simple";
  } catch {
    // Ignore storage errors.
  }

  return DEFAULT_TIMELINE_EDITOR_MODE === "simple" ? "simple" : "edit";
}

function writeStoredLayout(
  userId: string | null,
  layout: TimelineWorkspaceLayout,
  storage: DockLayoutStorage = browserDockLayoutStorage
): void {
  try {
    storage.setItem(timelineWorkspaceLayoutKey(userId), layout);
  } catch {
    // Private windows keep the choice in memory.
  }
}

function sanitizeSizes(
  preset: TimelineFixedPreset,
  candidate: unknown
): FixedPaneSizes {
  const defaults = DEFAULT_FIXED_PANE_SIZES[preset];
  if (!candidate || typeof candidate !== "object") return defaults;
  const raw = candidate as Partial<Record<keyof FixedPaneSizes, unknown>>;
  const leftWidthPx =
    typeof raw.leftWidthPx === "number" && Number.isFinite(raw.leftWidthPx)
      ? clamp(raw.leftWidthPx, MIN_LEFT_PANE_WIDTH_PX, MAX_LEFT_PANE_WIDTH_PX)
      : defaults.leftWidthPx;
  const rightWidthPx =
    typeof raw.rightWidthPx === "number" && Number.isFinite(raw.rightWidthPx)
      ? clamp(raw.rightWidthPx, MIN_RIGHT_PANE_WIDTH_PX, MAX_RIGHT_PANE_WIDTH_PX)
      : defaults.rightWidthPx;
  const tracksHeightPx =
    typeof raw.tracksHeightPx === "number" && Number.isFinite(raw.tracksHeightPx)
      ? clamp(
          raw.tracksHeightPx,
          MIN_FIXED_TRACKS_HEIGHT_PX,
          MAX_FIXED_TRACKS_HEIGHT_PX
        )
      : null;
  return { leftWidthPx, rightWidthPx, tracksHeightPx };
}

function readStoredSizes(
  userId: string | null,
  storage: DockLayoutStorage = browserDockLayoutStorage
): Record<TimelineFixedPreset, FixedPaneSizes> {
  try {
    const raw = storage.getItem(timelineFixedSizesKey(userId));
    if (!raw) return { ...DEFAULT_FIXED_PANE_SIZES };
    const parsed = JSON.parse(raw) as Partial<Record<TimelineFixedPreset, unknown>>;
    return {
      simple: sanitizeSizes("simple", parsed.simple),
      edit: sanitizeSizes("edit", parsed.edit),
      script: sanitizeSizes("script", parsed.script),
      audio: sanitizeSizes("audio", parsed.audio)
    };
  } catch {
    return { ...DEFAULT_FIXED_PANE_SIZES };
  }
}

function writeStoredSizes(
  userId: string | null,
  sizes: Record<TimelineFixedPreset, FixedPaneSizes>,
  storage: DockLayoutStorage = browserDockLayoutStorage
): void {
  try {
    storage.setItem(timelineFixedSizesKey(userId), JSON.stringify(sizes));
  } catch {
    // Ignore private-mode / quota errors.
  }
}

interface TimelineFixedLayoutState {
  layouts: Record<string, TimelineWorkspaceLayout>;
  sizes: Record<string, Record<TimelineFixedPreset, FixedPaneSizes>>;
  setLayout: (userId: string | null, layout: TimelineWorkspaceLayout) => void;
  setPaneSize: (
    userId: string | null,
    preset: TimelineFixedPreset,
    patch: Partial<FixedPaneSizes>
  ) => void;
  resetPresetSizes: (userId: string | null, preset: TimelineFixedPreset) => void;
}

export const useTimelineFixedLayoutStore = create<TimelineFixedLayoutState>(
  (set, get) => ({
    layouts: {},
    sizes: {},
    setLayout: (userId, layout) => {
      const key = timelineWorkspaceLayoutKey(userId);
      writeStoredLayout(userId, layout);
      set((state) => ({
        layouts: { ...state.layouts, [key]: layout }
      }));
    },
    setPaneSize: (userId, preset, patch) => {
      const key = timelineFixedSizesKey(userId);
      const currentAll = get().sizes[key] ?? readStoredSizes(userId);
      const current = currentAll[preset] ?? DEFAULT_FIXED_PANE_SIZES[preset];
      const nextPreset = sanitizeSizes(preset, { ...current, ...patch });
      const nextAll: Record<TimelineFixedPreset, FixedPaneSizes> = {
        ...currentAll,
        [preset]: nextPreset
      };
      writeStoredSizes(userId, nextAll);
      set((state) => ({
        sizes: { ...state.sizes, [key]: nextAll }
      }));
    },
    resetPresetSizes: (userId, preset) => {
      const key = timelineFixedSizesKey(userId);
      const currentAll = get().sizes[key] ?? readStoredSizes(userId);
      const nextAll: Record<TimelineFixedPreset, FixedPaneSizes> = {
        ...currentAll,
        [preset]: DEFAULT_FIXED_PANE_SIZES[preset]
      };
      writeStoredSizes(userId, nextAll);
      set((state) => ({
        sizes: { ...state.sizes, [key]: nextAll }
      }));
    }
  })
);

export interface TimelineFixedLayoutApi {
  readonly layout: TimelineWorkspaceLayout;
  readonly sizes: FixedPaneSizes;
  readonly setLayout: (layout: TimelineWorkspaceLayout) => void;
  readonly setPaneSize: (patch: Partial<FixedPaneSizes>) => void;
  readonly resetPaneSizes: () => void;
}

/**
 * Signed-in user's active timeline layout and per-preset pane sizes.
 * Honors legacy `useTimelineEditorModeStore` writes (used by tests & older
 * callers) when no explicit workspace layout has been selected in this session.
 */
export function useTimelineFixedLayout(): TimelineFixedLayoutApi {
  const userId = useAuth((state) => state.user?.id ?? null);
  const layoutKey = timelineWorkspaceLayoutKey(userId);
  const sizesKey = timelineFixedSizesKey(userId);
  const modeKey = timelineEditorModeKey(userId);

  const storedLayout = useTimelineFixedLayoutStore((s) => s.layouts[layoutKey]);
  const legacyInMemoryMode = useTimelineEditorModeStore((s) => s.modes[modeKey]);
  const storedSizes = useTimelineFixedLayoutStore((s) => s.sizes[sizesKey]);
  const setLayoutInStore = useTimelineFixedLayoutStore((s) => s.setLayout);
  const setPaneSizeInStore = useTimelineFixedLayoutStore((s) => s.setPaneSize);
  const resetPresetSizesInStore = useTimelineFixedLayoutStore(
    (s) => s.resetPresetSizes
  );

  let layout: TimelineWorkspaceLayout;
  if (storedLayout !== undefined) {
    layout = storedLayout;
  } else if (legacyInMemoryMode !== undefined) {
    if (legacyInMemoryMode === "simple") {
      layout = "simple";
    } else {
      layout = hasCustomizedTimelineDockLayout(userId) ? "custom" : "edit";
    }
  } else {
    layout = resolveInitialTimelineLayout(userId);
  }

  const presetForSizes: TimelineFixedPreset =
    layout === "custom" ? "edit" : layout;
  const allSizes = storedSizes ?? readStoredSizes(userId);
  const sizes = allSizes[presetForSizes] ?? DEFAULT_FIXED_PANE_SIZES[presetForSizes];

  return {
    layout,
    sizes,
    setLayout: (next) => setLayoutInStore(userId, next),
    setPaneSize: (patch) => setPaneSizeInStore(userId, presetForSizes, patch),
    resetPaneSizes: () => resetPresetSizesInStore(userId, presetForSizes)
  };
}
