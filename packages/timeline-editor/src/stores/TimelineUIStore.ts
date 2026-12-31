/**
 * TimelineUIStore
 *
 * Manages UI-only state for the timeline editor:
 *   - selection (single + multi)
 *   - zoom (msPerPx)
 *   - horizontal scroll position (scrollLeftPx)
 *   - hover state
 *   - fullscreen flag
 *   - drag/trim gesture feedback (snap guide, geometry readout)
 *
 * Kept separate from TimelineStore so clip-geometry mutations (move, trim)
 * never force the selection panel to re-render and vice versa.
 */

import { create, type StoreApi, type UseBoundStore } from "zustand";
import type {
  DropMode,
  KeyframeProperty,
  QuantizeDivision,
  TempoGridDivision
} from "@nodetool-ai/timeline";

/** The note value a Time Quantize snaps to. */
export type QuantizeValue = QuantizeDivision;

export interface QuantizeSettings {
  value: QuantizeValue;
  /** 0..100 percent. */
  strengthPct: number;
  /** 0..100 percent. */
  swingPct: number;
}

export const DEFAULT_QUANTIZE_SETTINGS: QuantizeSettings = {
  value: "1/16",
  strengthPct: 100,
  swingPct: 0
};

/** The tools of the piano roll. */
export type PianoRollTool =
  | "pointer"
  | "pencil"
  | "eraser"
  | "brush"
  | "scissors"
  | "glue"
  | "mute"
  | "velocity"
  | "quantize";

/** What the piano roll snaps to: the zoom-driven step, or a fixed grid. */
export type PianoRollSnapValue = "smart" | TempoGridDivision;

/** UI state of the piano roll. In memory only, like the grid division. */
export interface PianoRollSettings {
  snapOn: boolean;
  snapValue: PianoRollSnapValue;
  /** The tool a plain left click uses. */
  tool: PianoRollTool;
  /** The tool a Cmd-click (Ctrl on Windows and Linux) uses. */
  altTool: PianoRollTool;
  collapse: boolean;
  /** The lane area under the grid. */
  midiDraw: boolean;
  midiOut: boolean;
  catchPlayhead: boolean;
  link: boolean;
  /** `null` = the default for the panel width. */
  inspector: boolean | null;
  noteColor: "velocity" | "clip";
  /** Show each note's pitch name inside it. Off by default, as in Logic. */
  noteNames: boolean;
  /** Height of the velocity or controller lane under the grid, in px. */
  laneHeightPx: number;
  dragMode: "overlap" | "noOverlap";
  /** Pitch class of the scale root. `null` = the document key, else C. */
  scaleRoot: number | null;
  /** `"chromatic"` or a `SCALES` id. */
  scaleId: string;
  snapToScale: boolean;
}

/** Bounds of the piano roll's resizable velocity or controller lane. */
export const MIN_PIANO_ROLL_LANE_HEIGHT_PX = 40;
export const MAX_PIANO_ROLL_LANE_HEIGHT_PX = 240;

export const DEFAULT_PIANO_ROLL_SETTINGS: PianoRollSettings = {
  snapOn: true,
  snapValue: "smart",
  tool: "pointer",
  altTool: "pencil",
  collapse: false,
  midiDraw: true,
  midiOut: true,
  catchPlayhead: true,
  link: true,
  inspector: null,
  noteColor: "velocity",
  noteNames: false,
  laneHeightPx: 80,
  dragMode: "overlap",
  scaleRoot: null,
  scaleId: "chromatic",
  snapToScale: false
};

/** The views of the clip-editor panel. */
export type ClipEditorTab = "pianoRoll" | "stepEditor" | "stepSequencer";

/** The tools of the Step Editor. */
export type StepEditorTool = "pointer" | "pencil" | "line" | "eraser";

/** Which lanes the Step Editor lists. */
export type StepLaneSet = "automatic" | "gmDrums";

/** Per-lane Step Editor parameters. In memory only. */
export interface StepLaneParams {
  grid: QuantizeDivision;
  /** Beam width in px, 1..16. */
  penWidth: number;
  style: "noFrames" | "frames";
  /** Length of a note the editor creates, in ticks. `null` = one grid step. */
  length: number | null;
}

export const DEFAULT_STEP_LANE_PARAMS: StepLaneParams = {
  grid: "1/16",
  penWidth: 5,
  style: "noFrames",
  length: null
};

/** UI state of the Step Editor. In memory only. MIDI Out and Catch follow the piano roll. */
export interface StepEditorSettings {
  laneSet: StepLaneSet;
  tool: StepEditorTool;
  /** The tool a Cmd-click (Ctrl on Windows and Linux) uses. */
  altTool: StepEditorTool;
  /** `null` = the default for the panel width. */
  inspector: boolean | null;
  /** Parameters by lane key. A lane without an entry has the defaults. */
  laneParams: Record<string, StepLaneParams>;
}

export const DEFAULT_STEP_EDITOR_SETTINGS: StepEditorSettings = {
  laneSet: "automatic",
  tool: "pointer",
  altTool: "pencil",
  inspector: null,
  laneParams: {}
};

/**
 * Pointer tools, after Premiere's Tools panel. "select" moves, trims and
 * selects; "trackSelect" and "trackSelectBackward" select every clip from
 * the click point on or before it; "ripple" and "roll" turn an edge drag
 * into a ripple or a rolling edit; "rateStretch" retimes a clip by dragging
 * its end; "cut" splits at the click; "slip" drags a clip's source window
 * under a fixed clip; "slide" moves a clip and trims its neighbours to
 * follow; "hand" pans the lanes; "zoom" zooms in at the click (Alt zooms
 * out).
 */
export type TimelineTool =
  | "select"
  | "trackSelect"
  | "trackSelectBackward"
  | "ripple"
  | "roll"
  | "rateStretch"
  | "cut"
  | "slip"
  | "slide"
  | "hand"
  | "zoom";

/**
 * What the ruler counts. `"timecode"` is minutes and seconds; `"bars"` reads
 * the same milliseconds against the document tempo, which is what a part
 * written in bars is edited in.
 */
export type RulerMode = "timecode" | "bars";

/**
 * Rubber-band marquee rectangle in lanes-content space (the coordinate space
 * of the lanes container, so the band can span several track lanes).
 */
export interface TimelineRubberBand {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Which clip edge a pointer gesture is moving. */
export type GestureKind = "move" | "trim-start" | "trim-end";

/**
 * Live geometry of the clip under a pointer gesture, for the readout pill.
 * `inPointMs` is the source in-point (0 when the clip has none).
 */
export interface GestureReadout {
  clipId: string;
  kind: GestureKind;
  startMs: number;
  durationMs: number;
  inPointMs: number;
}

/** A reference to one transcript word: its clip and the word index within it. */
interface WordRef {
  clipId: string;
  wordIndex: number;
}

/** A transcript word selection — an inclusive range between two endpoints. */
interface WordSelection {
  anchor: WordRef;
  focus: WordRef;
}

export interface SelectedEdit {
  clipId: string;
  edge: "start" | "end";
}

/** Preview-only take selection. Never serialized with the timeline document. */
export interface TimelineAudition {
  clipId: string;
  takeId: string;
}

/** Source viewer marks; they belong to the asset they were set on. */
export interface TimelineSourceRange {
  assetId: string;
  inMs: number;
  outMs: number;
}

export interface TimelineUIState {
  /** Set of selected clip IDs. */
  selectedClipIds: Set<string>;
  /** ID of the clip the pointer is currently hovering, or null. */
  hoveredClipId: string | null;
  /** Active pointer tool; see `TimelineTool`. */
  activeTool: TimelineTool;
  /**
   * Ripple mode: trims and deletes close the gap they would otherwise open,
   * pulling every later clip along (Premiere's ripple tools, FCP's default).
   * Off, a trim or delete leaves the rest of the sequence where it is.
   */
  rippleMode: boolean;
  /**
   * What a dropped clip does to the clips under it: overwrite them
   * (Premiere's default), insert and push them right, or overlap and let the
   * renderer cross-fade. Ctrl/Cmd during a drag forces insert.
   */
  dropMode: DropMode;
  /**
   * The edit point the keyboard trims act on: one edge of one clip, picked by
   * clicking a trim handle without dragging. Cleared with the clip selection.
   */
  selectedEdit: SelectedEdit | null;
  /** Magnet: edges snap to clips, the playhead and the grid. Alt-drag bypasses. */
  snapEnabled: boolean;
  /** During playback the lanes scroll to keep the playhead in view. */
  followPlayhead: boolean;
  /** Whether the ruler counts seconds or bars. */
  rulerMode: RulerMode;
  /**
   * The musical grid the ruler draws and snapping offers, as a note value
   * ("1/16"), a beat, or a bar. Read against the document tempo.
   */
  gridDivision: TempoGridDivision;
  /** The piano roll's quantize settings: the Q buttons and the Q key read them. */
  quantizeSettings: QuantizeSettings;
  /** The piano roll's view, tool and snap state. */
  pianoRollSettings: PianoRollSettings;
  /**
   * Visible width of the lanes viewport (px), written by the tracks region's
   * resize observer. The tempo grid is built for what is on screen, so a
   * sixteenth grid over a long document never asks for more lines than the
   * view can hold.
   */
  lanesViewportWidthPx: number;
  /** Width of the desktop track-header column in pixels. */
  trackHeaderWidthPx: number;
  /** The property Alt+K keyframes; the inspector's last-touched row. */
  keyframeProperty: KeyframeProperty;
  /** The candidate currently shown in the preview, or null for the accepted take. */
  audition: TimelineAudition | null;
  /** In and out on the source viewer's asset, clip-source milliseconds. */
  sourceRange: TimelineSourceRange | null;
  /**
   * Milliseconds per pixel — the primary zoom metric.
   * Default 10 ms/px ≈ 100 px/s. Smaller = zoomed in.
   */
  msPerPx: number;
  /** View-only scale for track-row heights. */
  verticalZoom: number;
  /** Horizontal scroll offset in pixels. */
  scrollLeftPx: number;
  /** Whether the tracks area is in fullscreen mode. */
  fullscreen: boolean;
  /**
   * Counts requests to show the Program monitor full screen (Ctrl+`). The
   * preview toggles full screen whenever it changes, so a key handler far
   * from the preview can ask without holding a reference to it.
   */
  previewFullscreenRequest: number;
  requestPreviewFullscreen: () => void;
  /**
   * Preview shows the selected clip's generated matte instead of the frame it
   * cuts, so the mask can be judged on its own. A view, not a document field —
   * it changes nothing that is saved.
   */
  matteViewEnabled: boolean;
  /**
   * ID of the audio track whose DSP chain editor is currently expanded
   * inline below the track row, or null if none. Only one chain editor is
   * shown at a time to keep vertical layout tractable.
   */
  expandedFxTrackId: string | null;
  /**
   * Show Automation: every track that supports it draws its automation header
   * row and the curve of its shown parameter on the main lane. Off by default.
   */
  showAutomation: boolean;
  /** The shown parameter per track, as an `automationTargetKey`. */
  automationShownParams: Record<string, string>;
  /** Tracks whose sub-lanes are open. Counts only while `showAutomation` is on. */
  automationOpenTrackIds: string[];

  /** Id of the track currently being drag-reordered, or null. */
  draggingTrackId: string | null;
  /**
   * The drop target during a track drag: which track row the pointer is over
   * and whether the dragged track would land before or after it. Null when no
   * valid target is hovered (e.g. over a different-type track).
   */
  trackDropTarget: { trackId: string; position: "before" | "after" } | null;

  // ── Selection ────────────────────────────────────────────────────────────

  /**
   * The empty stretch of a track the user clicked, Premiere's gap selection:
   * Delete closes it. Any clip selection clears it.
   */
  selectedGap: { trackId: string; startMs: number; endMs: number } | null;
  setSelectedGap: (
    gap: { trackId: string; startMs: number; endMs: number } | null
  ) => void;

  /** Replace the selection with a single clip. */
  selectClip: (id: string) => void;
  /** Add a clip to the current selection (shift-click). */
  addToSelection: (id: string) => void;
  /** Remove a specific clip from the selection. */
  removeFromSelection: (id: string) => void;
  /** Toggle a clip's selection membership. */
  toggleSelection: (id: string) => void;
  /** Clear all selected clips. */
  clearSelection: () => void;
  /** Replace the selection with a new set of IDs (rubber-band). */
  setSelection: (ids: string[]) => void;
  /**
   * The in-progress rubber-band rect, or null when no band gesture is active.
   * The band starts on one lane but is drawn and hit-tested across all of
   * them, so it lives here rather than in the lane that owns the gesture.
   */
  rubberBand: TimelineRubberBand | null;
  /** Set (or clear, with null) the rubber-band rect. */
  setRubberBand: (rect: TimelineRubberBand | null) => void;
  /**
   * The time range picked across all tracks (CE4, D48): Shift+drag in the
   * ruler. Section actions (Cut, Copy, Paste, Delete, Insert Silence,
   * Duplicate Section) act on it.
   */
  sectionRange: { fromMs: number; toMs: number } | null;
  setSectionRange: (range: { fromMs: number; toMs: number } | null) => void;

  // ── Gesture feedback ─────────────────────────────────────────────────────

  /**
   * Timeline position (ms) the active drag/trim gesture is snapped to, or
   * null when no snap is engaged. Drawn as a vertical guide over the lanes.
   */
  snapGuideMs: number | null;
  /** Set (or clear, with null) the snap guide position. */
  setSnapGuide: (ms: number | null) => void;
  /** Geometry of the clip under an active drag/trim gesture, or null. */
  gestureReadout: GestureReadout | null;
  /** Set (or clear, with null) the gesture readout. */
  setGestureReadout: (readout: GestureReadout | null) => void;

  // ── Transcript word selection ──────────────────────────────────────────────

  /** Selected transcript word range, or null when nothing is selected. */
  wordSelection: WordSelection | null;
  /** Start a word selection collapsed at `ref` (anchor === focus). */
  beginWordSelection: (ref: WordRef) => void;
  /** Move the selection's focus to `ref` (drag / shift-click). */
  extendWordSelection: (ref: WordRef) => void;
  /** Clear the word selection. */
  clearWordSelection: () => void;

  // ── Hover ────────────────────────────────────────────────────────────────

  setHoveredClipId: (id: string | null) => void;

  // ── Zoom / scroll ────────────────────────────────────────────────────────

  setZoom: (msPerPx: number) => void;
  setVerticalZoom: (zoom: number) => void;
  setScrollLeftPx: (px: number) => void;
  /**
   * A timeline position the lanes should bring into view. The lanes scroll
   * themselves — `scrollLeftPx` is written *from* their scroll handler, so it
   * is a readout, not a control. Each request is a fresh object so asking for
   * the same position twice still moves the view.
   */
  revealRequest: { timeMs: number } | null;
  /** Ask the lanes to scroll `timeMs` into view. */
  revealAt: (timeMs: number) => void;

  // ── Fullscreen ───────────────────────────────────────────────────────────

  setFullscreen: (full: boolean) => void;
  toggleFullscreen: () => void;

  /** Turn the preview's matte view on or off. */
  setMatteViewEnabled: (on: boolean) => void;
  toggleMatteView: () => void;

  // ── Tool ─────────────────────────────────────────────────────────────────

  setActiveTool: (tool: TimelineTool) => void;
  setRippleMode: (on: boolean) => void;
  toggleRippleMode: () => void;
  setDropMode: (mode: DropMode) => void;
  setSelectedEdit: (edit: SelectedEdit | null) => void;
  toggleSnap: () => void;
  toggleFollowPlayhead: () => void;
  setRulerMode: (mode: RulerMode) => void;
  toggleRulerMode: () => void;
  setGridDivision: (division: TempoGridDivision) => void;
  setQuantizeSettings: (patch: Partial<QuantizeSettings>) => void;
  setPianoRollSettings: (patch: Partial<PianoRollSettings>) => void;
  /** Which view the clip-editor panel shows. Default the piano roll. */
  clipEditorTab: ClipEditorTab;
  setClipEditorTab: (tab: ClipEditorTab) => void;
  stepEditorSettings: StepEditorSettings;
  setStepEditorSettings: (patch: Partial<StepEditorSettings>) => void;
  /** Merge a patch into one lane's Step Editor parameters. */
  setStepLaneParams: (laneKey: string, patch: Partial<StepLaneParams>) => void;
  setLanesViewportWidthPx: (px: number) => void;
  /** Resize the desktop track-header column, clamped to its bounds. */
  setTrackHeaderWidthPx: (px: number) => void;
  setKeyframeProperty: (property: KeyframeProperty) => void;
  /** Show a successful take in the preview without changing the document. */
  setAudition: (audition: TimelineAudition | null) => void;
  /** Return preview to the accepted take. */
  clearAudition: () => void;
  setSourceRange: (range: TimelineSourceRange | null) => void;
  /**
   * Where match frame (F) parked the source monitor: the asset and the
   * source time to show. The monitor seeks there when it shows that asset.
   */
  sourceCue: { assetId: string; timeMs: number } | null;
  setSourceCue: (cue: { assetId: string; timeMs: number } | null) => void;

  // ── FX panel ─────────────────────────────────────────────────────────────

  /**
   * Expand the DSP chain editor for the given track inline below its row.
   * Pass null to collapse any open editor.
   */
  setExpandedFxTrackId: (trackId: string | null) => void;
  /** Toggle the inline DSP chain editor for the given track. */
  toggleExpandedFx: (trackId: string) => void;
  /** Turn Show Automation on or off. */
  setShowAutomation: (show: boolean) => void;
  /** Choose the parameter a track's main lane shows. */
  setAutomationShownParam: (trackId: string, key: string) => void;
  /** Open or close a track's sub-lanes. */
  toggleAutomationSubLanes: (trackId: string) => void;

  // ── Piano roll ────────────────────────────────────────────────────────────

  /**
   * Id of the midi clip open in the clip-editor panel below the tracks, or
   * null when the panel is closed. One clip at a time, the way a DAW's clip
   * view works: the panel is a view onto the selected part, not a window
   * manager.
   */
  pianoRollClipId: string | null;
  /** Height of the clip-editor panel, in px. In memory, like the tracks height. */
  pianoRollHeightPx: number;
  /** Open the clip editor on a clip. */
  openPianoRoll: (clipId: string) => void;
  /** Close the clip editor. */
  closePianoRoll: () => void;
  /** Resize the clip-editor panel, clamped to its bounds. */
  setPianoRollHeightPx: (px: number) => void;

  // ── Instrument panel ──────────────────────────────────────────────────────

  /**
   * Id of the MIDI track selected in the right-panel Instruments tab.
   */
  expandedInstrumentTrackId: string | null;
  panelTab:
    | "inspector"
    | "effectControls"
    | "motion"
    | "color"
    | "ai"
    | "shot"
    | "source"
    | "instrument"
    | "agent"
    | "history"
    | "script"
    | "code";
  /**
   * Counts every request to show `panelTab`, including one for the tab that is
   * already current. The desktop dock opens the matching panel when it changes.
   */
  panelTabRequest: number;
  setPanelTab: (tab: TimelineUIState["panelTab"]) => void;
  /**
   * Whether the Code panel has edits not yet baked or discarded.
   * `hooks/timeline/useGuardedPanelTab` reads this to confirm before leaving
   * a dirty "code" tab; `setPanelTab` itself only clears the flag on leave.
   */
  codePanelDirty: boolean;
  setCodePanelDirty: (dirty: boolean) => void;
  instrumentKeyboards: Record<string, boolean>;
  toggleInstrumentKeyboard: (trackId: string) => void;
  /** Open the Instruments tab for the given MIDI track. */
  toggleExpandedInstrument: (trackId: string) => void;

  // ── Track drag-reorder ─────────────────────────────────────────────────────

  /** Begin dragging a track; clears any stale drop target. */
  beginTrackDrag: (trackId: string) => void;
  /** Set (or clear, with null) the current drop target during a track drag. */
  setTrackDropTarget: (
    target: { trackId: string; position: "before" | "after" } | null
  ) => void;
  /** End a track drag, clearing both the dragged id and the drop target. */
  endTrackDrag: () => void;
}

export const MIN_MS_PER_PX = 0.5;
export const DEFAULT_MS_PER_PX = 10;

export const DEFAULT_PIANO_ROLL_HEIGHT_PX = 360;
export const MIN_PIANO_ROLL_HEIGHT_PX = 160;
export const MAX_PIANO_ROLL_HEIGHT_PX = 720;
export const DEFAULT_TRACK_HEADER_WIDTH_PX = 184;
export const MIN_TRACK_HEADER_WIDTH_PX = 148;
export const MAX_TRACK_HEADER_WIDTH_PX = 480;
export const MIN_TIMELINE_LANES_WIDTH_PX = 240;

export const maxTrackHeaderWidthForViewport = (
  viewportWidthPx: number
): number =>
  Math.min(
    MAX_TRACK_HEADER_WIDTH_PX,
    Math.max(
      MIN_TRACK_HEADER_WIDTH_PX,
      viewportWidthPx - MIN_TIMELINE_LANES_WIDTH_PX
    )
  );

export const MAX_MS_PER_PX = 500;
export const MIN_VERTICAL_ZOOM = 0.75;
export const MAX_VERTICAL_ZOOM = 2;

export type TimelineUIStoreApi = UseBoundStore<StoreApi<TimelineUIState>>;

/** Create an isolated UI store for one timeline-editor instance. */
export const createTimelineUIStore = (): TimelineUIStoreApi =>
  create<TimelineUIState>((set, get) => ({
    selectedClipIds: new Set(),
    hoveredClipId: null,
    activeTool: "select",
    rippleMode: false,
    dropMode: "overwrite",
    selectedEdit: null,
    selectedGap: null,
    snapEnabled: true,
    followPlayhead: true,
    rulerMode: "timecode",
    gridDivision: "beat",
    quantizeSettings: DEFAULT_QUANTIZE_SETTINGS,
    pianoRollSettings: DEFAULT_PIANO_ROLL_SETTINGS,
    clipEditorTab: "pianoRoll",
    stepEditorSettings: DEFAULT_STEP_EDITOR_SETTINGS,
    lanesViewportWidthPx: 0,
    trackHeaderWidthPx: DEFAULT_TRACK_HEADER_WIDTH_PX,
    keyframeProperty: "opacity",
    audition: null,
    sourceRange: null,
    sourceCue: null,
    msPerPx: DEFAULT_MS_PER_PX,
    verticalZoom: 1,
    scrollLeftPx: 0,
    revealRequest: null,
    fullscreen: false,
    previewFullscreenRequest: 0,
    matteViewEnabled: false,
    expandedFxTrackId: null,
    showAutomation: false,
    automationShownParams: {},
    automationOpenTrackIds: [],
    expandedInstrumentTrackId: null,
    panelTab: "inspector",
    panelTabRequest: 0,
    // Pure switch — clears the dirty flag whenever the Code tab is left.
    // Confirming that a dirty leave is intended is a component-layer concern
    // (see `hooks/timeline/useGuardedPanelTab`), not something a store
    // should ask the user about directly.
    setPanelTab: (panelTab) =>
      set((state) => {
        const leavingCode = state.panelTab === "code" && panelTab !== "code";
        const request = state.panelTabRequest + 1;
        return leavingCode
          ? { panelTab, panelTabRequest: request, codePanelDirty: false }
          : { panelTab, panelTabRequest: request };
      }),
    codePanelDirty: false,
    setCodePanelDirty: (dirty) => set({ codePanelDirty: dirty }),
    instrumentKeyboards: {},
    toggleInstrumentKeyboard: (trackId) => set(state => ({
      instrumentKeyboards: {...state.instrumentKeyboards, [trackId]: !state.instrumentKeyboards[trackId]}
    })),
    pianoRollClipId: null,
    pianoRollHeightPx: DEFAULT_PIANO_ROLL_HEIGHT_PX,
    draggingTrackId: null,
    trackDropTarget: null,
    selectClip: (id) =>
      set({ selectedClipIds: new Set([id]), selectedEdit: null, selectedGap: null, audition: null }),

    addToSelection: (id) =>
      set((state) => ({
        selectedClipIds: new Set([...state.selectedClipIds, id]),
        selectedGap: null,
        audition: null
      })),

    removeFromSelection: (id) =>
      set((state) => {
        const next = new Set(state.selectedClipIds);
        next.delete(id);
        return { selectedClipIds: next, audition: null };
      }),

    toggleSelection: (id) => {
      const { selectedClipIds } = get();
      if (selectedClipIds.has(id)) {
        get().removeFromSelection(id);
      } else {
        get().addToSelection(id);
      }
    },

    setSelectedGap: (selectedGap) =>
      set(
        selectedGap
          ? { selectedGap, selectedClipIds: new Set(), selectedEdit: null }
          : { selectedGap: null }
      ),

    clearSelection: () =>
      set({ selectedClipIds: new Set(), selectedEdit: null, selectedGap: null, audition: null }),

    setSelection: (ids) =>
      set({ selectedClipIds: new Set(ids), selectedEdit: null, selectedGap: null, audition: null }),

    rubberBand: null,

    setRubberBand: (rect) => set({ rubberBand: rect }),

    sectionRange: null,

    setSectionRange: (range) => set({ sectionRange: range }),

    snapGuideMs: null,

    setSnapGuide: (ms) => set({ snapGuideMs: ms }),

    gestureReadout: null,

    setGestureReadout: (readout) => set({ gestureReadout: readout }),

    wordSelection: null,

    beginWordSelection: (ref) =>
      set({ wordSelection: { anchor: ref, focus: ref } }),

    extendWordSelection: (ref) =>
      set((state) => ({
        wordSelection: {
          anchor: state.wordSelection?.anchor ?? ref,
          focus: ref
        }
      })),

    clearWordSelection: () => set({ wordSelection: null }),

    setHoveredClipId: (id) => set({ hoveredClipId: id }),

    setZoom: (msPerPx) =>
      set({
        msPerPx: Math.min(MAX_MS_PER_PX, Math.max(MIN_MS_PER_PX, msPerPx))
      }),

    setVerticalZoom: (zoom) =>
      set({
        verticalZoom: Math.min(
          MAX_VERTICAL_ZOOM,
          Math.max(MIN_VERTICAL_ZOOM, zoom)
        )
      }),

    setScrollLeftPx: (px) => set({ scrollLeftPx: Math.max(0, px) }),

    revealAt: (timeMs) =>
      set({ revealRequest: { timeMs: Math.max(0, timeMs) } }),

    requestPreviewFullscreen: () =>
      set((state) => ({ previewFullscreenRequest: state.previewFullscreenRequest + 1 })),

    setFullscreen: (full) => set({ fullscreen: full }),

    toggleFullscreen: () => set((state) => ({ fullscreen: !state.fullscreen })),

    setMatteViewEnabled: (on) => set({ matteViewEnabled: on }),

    toggleMatteView: () =>
      set((state) => ({ matteViewEnabled: !state.matteViewEnabled })),

    setActiveTool: (tool) => set({ activeTool: tool }),

    setRippleMode: (on) => set({ rippleMode: on }),

    toggleRippleMode: () => set((state) => ({ rippleMode: !state.rippleMode })),

    setDropMode: (mode) => set({ dropMode: mode }),

    setSelectedEdit: (edit) => set({ selectedEdit: edit }),

    toggleSnap: () => set((state) => ({ snapEnabled: !state.snapEnabled })),

    toggleFollowPlayhead: () =>
      set((state) => ({ followPlayhead: !state.followPlayhead })),

    setRulerMode: (mode) => set({ rulerMode: mode }),

    toggleRulerMode: () =>
      set((state) => ({
        rulerMode: state.rulerMode === "bars" ? "timecode" : "bars"
      })),

    setGridDivision: (division) => set({ gridDivision: division }),

    setQuantizeSettings: (patch) =>
      set((state) => ({
        quantizeSettings: { ...state.quantizeSettings, ...patch }
      })),

    setPianoRollSettings: (patch) =>
      set((state) => ({
        pianoRollSettings: { ...state.pianoRollSettings, ...patch }
      })),

    setClipEditorTab: (tab) => set({ clipEditorTab: tab }),

    setStepEditorSettings: (patch) =>
      set((state) => ({
        stepEditorSettings: { ...state.stepEditorSettings, ...patch }
      })),

    setStepLaneParams: (laneKey, patch) =>
      set((state) => ({
        stepEditorSettings: {
          ...state.stepEditorSettings,
          laneParams: {
            ...state.stepEditorSettings.laneParams,
            [laneKey]: {
              ...(state.stepEditorSettings.laneParams[laneKey] ??
                DEFAULT_STEP_LANE_PARAMS),
              ...patch
            }
          }
        }
      })),

    setLanesViewportWidthPx: (px) =>
      set((state) =>
        state.lanesViewportWidthPx === px
          ? state
          : { lanesViewportWidthPx: Math.max(0, px) }
      ),

    setTrackHeaderWidthPx: (px) =>
      set({
        trackHeaderWidthPx: Math.min(
          MAX_TRACK_HEADER_WIDTH_PX,
          Math.max(MIN_TRACK_HEADER_WIDTH_PX, px)
        )
      }),

    setKeyframeProperty: (property) => set({ keyframeProperty: property }),

    setAudition: (audition) => set({ audition }),

    clearAudition: () => set({ audition: null }),

    setSourceRange: (range) => set({ sourceRange: range }),
    setSourceCue: (sourceCue) => set({ sourceCue }),

    setExpandedFxTrackId: (trackId) => set({ expandedFxTrackId: trackId }),

    toggleExpandedFx: (trackId) =>
      set((state) => ({
        expandedFxTrackId: state.expandedFxTrackId === trackId ? null : trackId
      })),

    setShowAutomation: (showAutomation) => set({ showAutomation }),

    setAutomationShownParam: (trackId, key) =>
      set((state) =>
        state.automationShownParams[trackId] === key
          ? state
          : { automationShownParams: { ...state.automationShownParams, [trackId]: key } }
      ),

    toggleAutomationSubLanes: (trackId) =>
      set((state) => ({
        automationOpenTrackIds: state.automationOpenTrackIds.includes(trackId)
          ? state.automationOpenTrackIds.filter((id) => id !== trackId)
          : [...state.automationOpenTrackIds, trackId]
      })),

    openPianoRoll: (clipId) => set({ pianoRollClipId: clipId }),

    closePianoRoll: () => set({ pianoRollClipId: null }),

    setPianoRollHeightPx: (px) =>
      set({
        pianoRollHeightPx: Math.min(
          MAX_PIANO_ROLL_HEIGHT_PX,
          Math.max(MIN_PIANO_ROLL_HEIGHT_PX, px)
        )
      }),

    toggleExpandedInstrument: (trackId) =>
      set((state) => ({
        expandedInstrumentTrackId: trackId,
        panelTab: "instrument",
        panelTabRequest: state.panelTabRequest + 1
      })),

    beginTrackDrag: (trackId) =>
      set({ draggingTrackId: trackId, trackDropTarget: null }),

    setTrackDropTarget: (target) => set({ trackDropTarget: target }),

    endTrackDrag: () => set({ draggingTrackId: null, trackDropTarget: null })
  }));

// Context-bound hooks are defined against the active instance in the instance
// module and re-exported so existing imports keep resolving from this path.
export {
  useTimelineUIStore,
  useTimelineUIStoreApi,
  useIsClipSelected
} from "./TimelineInstance.js";
