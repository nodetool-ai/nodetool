import { useHost } from "@nodetool-ai/editor-kit/host";
import "../../styles/tracksCore.css";
/**
 * TrackHeader
 *
 * Left-hand strip showing track metadata and controls:
 *   - Type glyph + name + index chip (V1, A1, …) on the top row
 *   - Visibility / lock / mute / solo / fx / delete row beneath
 *   - Height resize handle at the bottom edge
 *   - Right-click (or touch hold) context menu: rename, duplicate, insert a
 *     same-type track above/below, remove
 */

import React, { memo, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@nodetool-ai/ui/legacy";
import { VisibilityOutlinedIcon, VisibilityOffOutlinedIcon, LockOutlinedIcon, LockOpenOutlinedIcon, SyncOutlinedIcon, SyncDisabledOutlinedIcon, VolumeOffOutlinedIcon, VolumeUpOutlinedIcon, DeleteOutlineOutlinedIcon, GraphicEqOutlinedIcon, DragIndicatorIcon, DriveFileRenameOutlineIcon, MoreVertIcon, TuneOutlinedIcon, PianoOutlinedIcon, ContentCopyIcon, VerticalAlignTopIcon, VerticalAlignBottomIcon, CreateNewFolderOutlinedIcon, FolderOutlinedIcon, RadioButtonCheckedOutlinedIcon } from "@nodetool-ai/ui/icons";
import { trackSupportsAutomation } from "./automation/automationLayout.js";

import { findInstrumentPreset } from "@nodetool-ai/timeline";
import {
  DEFAULT_TIMELINE_INSTRUMENT,
  INSTRUMENT_TYPE_OPTIONS,
  instrumentForType,
  instrumentSelection
} from "../../stores/instrumentPresets.js";
import type { TimelineTrack } from "@nodetool-ai/timeline";
import {
  useTimelineStore,
  useTimelineStoreApi
} from "../../stores/TimelineStore.js";
import { useTimelineHistoryBatch } from "../../stores/useTimelineHistoryBatch.js";
import {
  DEFAULT_TRACK_HEADER_WIDTH_PX,
  useTimelineUIStore,
  useTimelineUIStoreApi
} from "../../stores/TimelineUIStore.js";
import {
  computeReorderedTrackIds,
  type TrackDropPosition
} from "./trackReorder.js";
import {
  ConfirmDialog,
  ContextMenu,
  MenuItemPrimitive,
  SelectField,
  Tooltip,
  InlineEditableText
} from "@nodetool-ai/ui";
import { useLongPress } from "../../hooks/useLongPress.js";
import type { LongPressPoint } from "../../hooks/useLongPress.js";
import {
  MAX_TRACK_HEIGHT_PX,
  MIN_TRACK_HEIGHT_PX,
  TRACK_HEADER_FULL_CONTROLS_PX,
  TRACK_HEADER_LOCK_MIN_PX,
  trackRowHeightPx
} from "./trackHeight.js";
import { useTimelineLayoutStore } from "../../stores/TimelineLayoutStore.js";
import { useTimelineSimpleMode } from "../../stores/TimelineEditorMode.js";
import { trackTypeMeta, trackTypeAccent } from "./trackVisuals.js";
export const TRACK_HEADER_WIDTH_PX = DEFAULT_TRACK_HEADER_WIDTH_PX;
/**
 * Phone header width. 192px is half a 390px viewport — the lanes get less room
 * than the labels. 132px is the narrowest that still fits the full control row
 * (five 24px buttons + padding) once the reorder grip is dropped.
 */
export const MOBILE_TRACK_HEADER_WIDTH_PX = 132;
/**
 * The header width is read by four separate style blocks across three files
 * (this header, the script lane header, the TRACKS label, the lane offsets).
 * TracksRegion sets this custom property on its container so all of them
 * follow one value without threading a prop through every layer.
 */
export const TRACK_HEADER_WIDTH_VAR = "--timeline-track-header-width";
export const trackHeaderWidthCss = `var(${TRACK_HEADER_WIDTH_VAR}, ${TRACK_HEADER_WIDTH_PX}px)`;
/**
 * Private drag MIME for track-reorder drags. Distinct from the asset-drop
 * types ("asset" / "selectedAssetIds") so the lane/empty-area asset-drop
 * handlers never react to a track being reordered.
 */
const TRACK_DRAG_MIME = "application/x-nodetool-timeline-track";
const RESIZE_KEY_STEP_PX = 8;
const RESIZE_KEY_STEP_LARGE_PX = 32;

/**
 * A DAW-mode midi row is tall enough to give the instrument its own line
 * between the name and the controls, so the preset name reads in full.
 */
const DAW_INSTRUMENT_ROW_MIN_HEIGHT_PX = 120;

interface TrackHeaderProps {
  track: TimelineTrack;
  /** Pre-computed 1-based index within the track's type group. */
  typedIndex: number;
  /**
   * Phone layout: tighter padding, and the type glyph and reorder grip give up
   * their space to the name. The grip is no loss — it drives HTML5 drag-and-
   * drop, which doesn't fire from touch — and the index chip (V1 / A1) already
   * carries the type the glyph was showing.
   */
  compact?: boolean;
}

export const TrackHeader: React.FC<TrackHeaderProps> = memo(
  ({ track, typedIndex, compact = false }) => {
    const theme = useTheme();
    const { t } = useTranslation();
    // Simple mode: one row with the type, the name and a show or mute
    // toggle. The context menu keeps every track command.
    const simple = useTimelineSimpleMode();

    const setTrackVisible = useTimelineStore((s) => s.setTrackVisible);
    const setTrackLocked = useTimelineStore((s) => s.setTrackLocked);
    const targeted = useTimelineStore(
      (s) => !s.untargetedTrackIds.has(track.id)
    );
    const syncLocked = useTimelineStore(
      (s) => !s.syncLockOffTrackIds.has(track.id)
    );
    const setTrackTargeted = useTimelineStore((s) => s.setTrackTargeted);
    const setTrackSyncLocked = useTimelineStore((s) => s.setTrackSyncLocked);
    const setTrackMuted = useTimelineStore((s) => s.setTrackMuted);
    const setTrackSolo = useTimelineStore((s) => s.setTrackSolo);
    const setTrackHeight = useTimelineStore((s) => s.setTrackHeight);
    const setTrackName = useTimelineStore((s) => s.setTrackName);
    const removeTrack = useTimelineStore((s) => s.removeTrack);
    const reorderTracks = useTimelineStore((s) => s.reorderTracks);
    const insertTrack = useTimelineStore((s) => s.insertTrack);
    const duplicateTrack = useTimelineStore((s) => s.duplicateTrack);
    const trackFolders = useTimelineStore((s) => s.trackFolders);
    const createTrackFolderForTrack = useTimelineStore((s) => s.createTrackFolderForTrack);
    const setTrackFolder = useTimelineStore((s) => s.setTrackFolder);

    const verticalZoom = useTimelineUIStore((s) => s.verticalZoom);
    const dawMode = useTimelineLayoutStore((s) => s.dawMode);
    const authoredHeightPx = trackRowHeightPx(track, dawMode);
    const heightPx = authoredHeightPx * verticalZoom;
    const meta = trackTypeMeta(track.type);
    // Sentence case in menu labels; acronyms such as MIDI stay upper case.
    const menuTypeLabel =
      meta.label === meta.label.toUpperCase()
        ? meta.label
        : meta.label.toLowerCase();
    const accent = trackTypeAccent(theme, track.type);
    const TypeIcon = meta.Icon;

    const [editingName, setEditingName] = useState(false);
    const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
    const [contextMenuPos, setContextMenuPos] = useState<{
      x: number;
      y: number;
    } | null>(null);

    // `InlineEditableText` owns the draft, the deferred focus (the input is
    // read-only until the edit render lands, and the focus has to outrun the
    // closing menu), and the guard against a stale blur committing after Escape.
    const startRename = useCallback(() => {
      setEditingName(true);
    }, []);

    const commitName = useCallback(
      (next: string) => {
        setTrackName(track.id, next);
      },
      [setTrackName, track.id]
    );

    const dragStartYRef = useRef(0);
    const dragStartHeightRef = useRef(authoredHeightPx);
    // Gesture-ownership flag: the move handler only runs when this handle's
    // pointerdown started the gesture (not when another drag passes over it).
    const isResizingRef = useRef(false);

    const timelineStoreApi = useTimelineStoreApi();

    // Undo batching: begin on pointerdown, mark() after each mutation (pauses
    // history once the pre-resize state is checkpointed), end() on pointerup, so
    // the whole resize collapses into one undo entry.
    const history = useTimelineHistoryBatch();

    const handleResizePointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragStartYRef.current = e.clientY;
        dragStartHeightRef.current = authoredHeightPx;
        isResizingRef.current = true;
        history.begin();
      },
      [authoredHeightPx, history]
    );

    const handleResizePointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (!isResizingRef.current || e.buttons !== 1) {
          return;
        }
        const deltaY = e.clientY - dragStartYRef.current;
        const newHeight = Math.min(
          MAX_TRACK_HEIGHT_PX,
          Math.max(
            MIN_TRACK_HEIGHT_PX,
            dragStartHeightRef.current + deltaY / verticalZoom
          )
        );
        setTrackHeight(track.id, newHeight);
        // First effective mutation recorded the pre-resize state; batch the rest.
        history.mark();
      },
      [setTrackHeight, track.id, history, verticalZoom]
    );

    const handleResizePointerEnd = useCallback(() => {
      isResizingRef.current = false;
      history.end();
    }, [history]);

    // Keyboard path for the resize separator: each arrow press is one
    // undoable height step.
    const handleResizeKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? RESIZE_KEY_STEP_LARGE_PX : RESIZE_KEY_STEP_PX;
        const next = Math.min(
          MAX_TRACK_HEIGHT_PX,
          Math.max(
            MIN_TRACK_HEIGHT_PX,
            authoredHeightPx + (e.key === "ArrowDown" ? step : -step)
          )
        );
        if (next !== authoredHeightPx) {
          setTrackHeight(track.id, next);
        }
      },
      [authoredHeightPx, setTrackHeight, track.id]
    );

    // Context menu: right-click anywhere on the header, or a touch hold. The
    // resize handle and the drag grip stop pointer/contextmenu propagation so a
    // resize or reorder gesture never opens it.

    const openHeaderMenuAt = useCallback(
      (x: number, y: number) => {
        if (editingName) {
          return;
        }
        setContextMenuPos({ x, y });
      },
      [editingName]
    );

    const headerLongPress = useLongPress(
      useCallback(
        (point: LongPressPoint) => {
          openHeaderMenuAt(point.clientX, point.clientY);
        },
        [openHeaderMenuAt]
      )
    );

    const handleHeaderContextMenu = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (editingName) {
          return;
        }
        e.preventDefault();
        openHeaderMenuAt(e.clientX, e.clientY);
      },
      [editingName, openHeaderMenuAt]
    );

    const closeContextMenu = useCallback(() => setContextMenuPos(null), []);

    const stopPointerPropagation = useCallback(
      (e: React.SyntheticEvent) => e.stopPropagation(),
      []
    );

    const positionOf = useCallback(
      () =>
        timelineStoreApi.getState().tracks.findIndex((t) => t.id === track.id),
      [timelineStoreApi, track.id]
    );

    const handleMenuRename = useCallback(() => {
      closeContextMenu();
      startRename();
    }, [closeContextMenu, startRename]);

    const handleMenuDuplicate = useCallback(() => {
      closeContextMenu();
      duplicateTrack(track.id);
    }, [closeContextMenu, duplicateTrack, track.id]);

    const handleMenuInsertAbove = useCallback(() => {
      closeContextMenu();
      insertTrack(track.type, positionOf());
    }, [closeContextMenu, insertTrack, positionOf, track.type]);

    const handleMenuInsertBelow = useCallback(() => {
      closeContextMenu();
      insertTrack(track.type, positionOf() + 1);
    }, [closeContextMenu, insertTrack, positionOf, track.type]);

    const handleMenuRemove = useCallback(() => {
      closeContextMenu();
      setConfirmRemoveOpen(true);
    }, [closeContextMenu]);

    // A midi track is mixed like an audio one: it carries gain, mute/solo and
    // a DSP chain, and has no picture to show or hide.
    const isSoundTrack = track.type === "audio" || track.type === "midi";
    const supportsEffects = isSoundTrack || track.type === "video";
    const effectsCount = track.effects?.length ?? 0;
    const hasActiveEffects = track.effects?.some((e) => e.enabled) ?? false;

    const isMidi = track.type === "midi";
    const setTrackInstrument = useTimelineStore((s) => s.setTrackInstrument);
    const selection = instrumentSelection(
      track.instrument ?? DEFAULT_TIMELINE_INSTRUMENT
    );
    const handleTypeChange = useCallback(
      (value: string) => {
        const instrument = instrumentForType(value);
        if (instrument) {
          setTrackInstrument(track.id, instrument);
        }
      },
      [setTrackInstrument, track.id]
    );
    const handlePresetChange = useCallback(
      (value: string) => {
        const preset = findInstrumentPreset(value);
        if (preset) {
          setTrackInstrument(track.id, preset.instrument);
        }
      },
      [setTrackInstrument, track.id]
    );

    const instrumentExpanded = useTimelineUIStore(
      (s) => s.panelTab === "instrument" && s.expandedInstrumentTrackId === track.id
    );
    const toggleExpandedInstrument = useTimelineUIStore(
      (s) => s.toggleExpandedInstrument
    );
    const handleInstrumentToggle = useCallback(() => {
      toggleExpandedInstrument(track.id);
    }, [toggleExpandedInstrument, track.id]);
    const instrumentOnOwnRow =
      isMidi && dawMode && heightPx >= DAW_INSTRUMENT_ROW_MIN_HEIGHT_PX;
    // D65: a header control never truncates. Below the full width the
    // instrument selects become one icon menu, and row 2 drops effects,
    // then lock, in that order. Mute and Solo always stay.
    const headerWidthPx = useTimelineUIStore((s) => s.trackHeaderWidthPx);
    const narrowHeader = !compact && headerWidthPx < TRACK_HEADER_FULL_CONTROLS_PX;
    const hideLock = !compact && headerWidthPx < TRACK_HEADER_LOCK_MIN_PX;
    const [instrumentMenuAnchor, setInstrumentMenuAnchor] = useState<HTMLElement | null>(null);
    const closeInstrumentMenu = useCallback(() => setInstrumentMenuAnchor(null), []);

    const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
    const showAutomation = useTimelineUIStore((s) => s.showAutomation);
    const setShowAutomation = useTimelineUIStore((s) => s.setShowAutomation);
    const automationOpen = useTimelineUIStore((s) =>
      s.automationOpenTrackIds.includes(track.id)
    );
    const toggleTrackAutomation = useTimelineUIStore(
      (s) => s.toggleAutomationSubLanes
    );
    const supportsAutomation = trackSupportsAutomation(track);
    const handleToggleAutomation = useCallback(() => {
      if (!showAutomation) {
        setShowAutomation(true);
        if (!automationOpen) toggleTrackAutomation(track.id);
      } else {
        toggleTrackAutomation(track.id);
      }
      setMoreAnchor(null);
      setContextMenuPos(null);
    }, [automationOpen, setShowAutomation, showAutomation, toggleTrackAutomation, track.id]);

    const fxExpanded = useTimelineUIStore(
      (s) => s.expandedFxTrackId === track.id
    );
    const toggleExpandedFx = useTimelineUIStore((s) => s.toggleExpandedFx);
    const handleFxToggle = useCallback(() => {
      toggleExpandedFx(track.id);
    }, [toggleExpandedFx, track.id]);


    // Drag-reorder: the grip is the HTML5 drag source; the whole header is the drop target.
    // Reordering is constrained to same-type tracks (see trackReorder). The drop
    // target / indicator state lives in the UI store so sibling headers can show
    // the insertion line; the per-header selector returns the edge only for the
    // hovered row, so other headers don't re-render on every dragover.

    const headerRef = useRef<HTMLDivElement>(null);
    const { notify } = useHost();
    const uiStoreApi = useTimelineUIStoreApi();
    const beginTrackDrag = useTimelineUIStore((s) => s.beginTrackDrag);
    const setTrackDropTarget = useTimelineUIStore((s) => s.setTrackDropTarget);
    const endTrackDrag = useTimelineUIStore((s) => s.endTrackDrag);
    const dropEdge = useTimelineUIStore((s) =>
      s.trackDropTarget?.trackId === track.id
        ? s.trackDropTarget.position
        : null
    );

    const handleDragStart = useCallback(
      (e: React.DragEvent) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(TRACK_DRAG_MIME, track.id);
        if (headerRef.current) {
          e.dataTransfer.setDragImage(headerRef.current, 12, 12);
        }
        beginTrackDrag(track.id);
      },
      [beginTrackDrag, track.id]
    );

    const handleDragEnd = useCallback(() => {
      endTrackDrag();
    }, [endTrackDrag]);

    const handleDragOver = useCallback(
      (e: React.DragEvent) => {
        const draggingId = uiStoreApi.getState().draggingTrackId;
        if (!draggingId || draggingId === track.id) {
          return;
        }
        const dragged = timelineStoreApi
          .getState()
          .tracks.find((t) => t.id === draggingId);
        // Only accept same-type drops; a cross-type hover shows no indicator.
        if (!dragged || dragged.type !== track.type) {
          if (uiStoreApi.getState().trackDropTarget?.trackId === track.id) {
            setTrackDropTarget(null);
          }
          return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const rect = e.currentTarget.getBoundingClientRect();
        const position: TrackDropPosition =
          e.clientY < rect.top + rect.height / 2 ? "before" : "after";
        const current = uiStoreApi.getState().trackDropTarget;
        if (current?.trackId !== track.id || current.position !== position) {
          setTrackDropTarget({ trackId: track.id, position });
        }
      },
      [uiStoreApi, timelineStoreApi, setTrackDropTarget, track.id, track.type]
    );

    const handleDrop = useCallback(
      (e: React.DragEvent) => {
        const draggingId = uiStoreApi.getState().draggingTrackId;
        const position = uiStoreApi.getState().trackDropTarget?.position;
        endTrackDrag();
        if (!draggingId || !position) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const ordered = computeReorderedTrackIds(
          timelineStoreApi.getState().tracks,
          draggingId,
          track.id,
          position
        );
        if (ordered) {
          reorderTracks(ordered);
        }
      },
      [uiStoreApi, timelineStoreApi, endTrackDrag, reorderTracks, track.id]
    );

    const instrumentSelectClassName =
      instrumentOnOwnRow || (dawMode && !simple && !compact)
        ? "nt-timeline-track-instrument-select"
        : "nt-timeline-track-preset-select";

    const instrumentControls = isMidi ? (
      <>
        {narrowHeader ? (
          <>
            <Tooltip title={`${INSTRUMENT_TYPE_OPTIONS.find((o) => o.value === selection.type)?.label ?? ""}${selection.presetOptions.length > 1 ? ` · ${selection.presetOptions.find((o) => o.value === selection.presetId)?.label ?? ""}` : ""}`}>
              <button
                type="button"
                className="nt-timeline-track-icon-btn"
                onClick={(e) => setInstrumentMenuAnchor(e.currentTarget)}
                aria-label={t("i18n-next6.trackHeader.instrumentFor", { name: track.name })}
                aria-haspopup="menu"
                data-testid={`track-instrument-menu-${track.id}`}
              >
                <PianoOutlinedIcon />
              </button>
            </Tooltip>
            <ContextMenu
              open={instrumentMenuAnchor !== null}
              anchorEl={instrumentMenuAnchor}
              onClose={closeInstrumentMenu}
            >
              {INSTRUMENT_TYPE_OPTIONS.map((o) => (
                <MenuItemPrimitive
                  key={o.value}
                  label={o.label}
                  checkable="radio"
                  checked={o.value === selection.type}
                  onClick={() => {
                    handleTypeChange(o.value);
                    closeInstrumentMenu();
                  }}
                />
              ))}
              {selection.presetOptions.length > 1 &&
                selection.presetOptions.map((o, i) => (
                  <MenuItemPrimitive
                    key={`p-${o.value}`}
                    label={o.label}
                    checkable="radio"
                    checked={o.value === selection.presetId}
                    dividerBefore={i === 0}
                    onClick={() => {
                      handlePresetChange(o.value);
                      closeInstrumentMenu();
                    }}
                  />
                ))}
            </ContextMenu>
          </>
        ) : (
          <>
        <SelectField
          label={t("i18n-next6.trackHeader.instrumentFor", { name: track.name })}
          hideLabel
          size="small"
          appearance="inspector"
          variant="outlined"
          value={selection.type}
          options={INSTRUMENT_TYPE_OPTIONS}
          onChange={handleTypeChange}
          className={instrumentSelectClassName}
        />
        {/* A sampler or a VST has one starting point, so no preset to pick. */}
        {selection.presetOptions.length > 1 && (
          <SelectField
            label={t("i18n-next6.trackHeader.presetFor", { name: track.name })}
            hideLabel
            size="small"
            appearance="inspector"
            variant="outlined"
            value={selection.presetId}
            options={selection.presetOptions}
            onChange={handlePresetChange}
            className={instrumentSelectClassName}
          />
        )}
          </>
        )}
        <Tooltip title={t("i18n-next6.trackHeader.editInstrument")}>
          <button
            type="button"
            className="nt-timeline-track-icon-btn"
            data-tone={instrumentExpanded ? undefined : "dim"}
            onClick={handleInstrumentToggle}
            aria-label={t("i18n-next6.trackHeader.editInstrument")}
            aria-expanded={instrumentExpanded}
            aria-pressed={instrumentExpanded}
            data-testid={`track-instrument-${track.id}`}
          >
            <TuneOutlinedIcon />
          </button>
        </Tooltip>
      </>
    ) : null;

    const visibilityToggle =
      !isSoundTrack && track.type !== "midi" ? (
        <Tooltip title={track.visible ? t("i18n-next6.trackHeader.hideTrack") : t("i18n-next6.trackHeader.showTrack")}>
          <button
            type="button"
            className="nt-timeline-track-icon-btn"
            data-tone={track.visible ? undefined : "warning"}
            onClick={() => setTrackVisible(track.id, !track.visible)}
            aria-label={track.visible ? t("i18n-next6.trackHeader.hideTrack") : t("i18n-next6.trackHeader.showTrack")}
            aria-pressed={!track.visible}
          >
            {track.visible ? (
              <VisibilityOutlinedIcon />
            ) : (
              <VisibilityOffOutlinedIcon />
            )}
          </button>
        </Tooltip>
      ) : null;
    const muteToggle =
      isSoundTrack ? (
        <Tooltip title={track.muted ? t("i18n-next6.trackHeader.unmute") : t("i18n-next6.trackHeader.mute")}>
          <button
            type="button"
            className="nt-timeline-track-icon-btn"
            data-tone={track.muted ? "warning" : undefined}
            onClick={() => setTrackMuted(track.id, !track.muted)}
            aria-label={track.muted ? t("i18n-next6.trackHeader.unmute") : t("i18n-next6.trackHeader.mute")}
            aria-pressed={!!track.muted}
          >
            {track.muted ? (
              <VolumeOffOutlinedIcon />
            ) : (
              <VolumeUpOutlinedIcon />
            )}
          </button>
        </Tooltip>
      ) : null;

    const soloToggle = (
                <Tooltip title={track.solo ? t("i18n-next6.trackHeader.unsolo") : t("i18n-next6.trackHeader.solo")}>
                  <button
                    type="button"
                    className="nt-timeline-track-icon-btn"
                    data-tone={track.solo ? "success" : undefined}
                    onClick={() => setTrackSolo(track.id, !track.solo)}
                    aria-label={track.solo ? t("i18n-next6.trackHeader.unsolo") : t("i18n-next6.trackHeader.solo")}
                    aria-pressed={!!track.solo}
                  >
                    <span className="nt-timeline-track-solo-glyph">S</span>
                  </button>
                </Tooltip>
    );
    // Logic layout: in DAW mode Mute and Solo sit on the name row, so a
    // sound track reads in two lines (name, then instrument and tools).
    const msOnTopRow = dawMode && isSoundTrack && !simple && !compact;
    const lockControl = !hideLock ? (
      <Tooltip title={track.locked ? t("i18n-next6.trackHeader.unlockTrack") : t("i18n-next6.trackHeader.lockTrack")}>
        <button
          type="button"
          className="nt-timeline-track-icon-btn"
          data-tone={track.locked ? "warning" : undefined}
          onClick={() => setTrackLocked(track.id, !track.locked)}
          aria-label={track.locked ? t("i18n-next6.trackHeader.unlockTrack") : t("i18n-next6.trackHeader.lockTrack")}
          aria-pressed={track.locked}
        >
          {track.locked ? <LockOutlinedIcon /> : <LockOpenOutlinedIcon />}
        </button>
      </Tooltip>
    ) : null;

    const syncOffIndicator =
      track.type !== "chord" && !syncLocked ? (
        <Tooltip title={t("i18n-next6.trackHeader.syncLockOffDescription")}>
          <button
            type="button"
            className="nt-timeline-track-icon-btn"
            data-tone="warning"
            onClick={() => setTrackSyncLocked(track.id, true)}
            aria-label={t("i18n-next6.trackHeader.turnSyncLockOn")}
            aria-pressed
            data-testid={`track-sync-lock-${track.id}`}
          >
            <SyncDisabledOutlinedIcon />
          </button>
        </Tooltip>
      ) : null;

    const chipLabel = `${meta.prefix}${typedIndex}`;
    const chipDuplicatesName =
      track.name.trim().toLowerCase() === chipLabel.toLowerCase();
    const showIndexChip = !chipDuplicatesName || (track.type !== "chord" && !simple && !targeted);
    const trackMenuOpen = contextMenuPos !== null || moreAnchor !== null;
    const closeTrackMenu = () => {
      closeContextMenu();
      setMoreAnchor(null);
    };

    return (
      <>
        <div
          ref={headerRef}
          className="nt-timeline-track-header"
          data-compact={compact ? "true" : undefined}
          style={{ width: trackHeaderWidthCss, height: heightPx }}
          data-testid={`track-header-${track.id}`}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          onContextMenu={handleHeaderContextMenu}
          onPointerDown={headerLongPress.start}
          onPointerMove={headerLongPress.move}
          onPointerUp={headerLongPress.cancel}
          onPointerCancel={headerLongPress.cancel}
        >
          {dropEdge && (
            <div
              className="nt-timeline-track-drop-indicator"
              data-edge={dropEdge}
              data-testid={`track-drop-indicator-${track.id}-${dropEdge}`}
              aria-hidden
            />
          )}
          {/* Top row: drag handle · type glyph · name · index chip */}
          <div className="nt-timeline-track-header-top">
            {!compact && (
              <>
                {!simple && (
                <Tooltip title={t("i18n-next6.trackHeader.dragToReorder")}>
                  <div
                    className="nt-timeline-track-drag-handle track-header__hover-reveal"
                    draggable
                    onDragStart={handleDragStart}
                    onDragEnd={handleDragEnd}
                    onPointerDown={stopPointerPropagation}
                    onContextMenu={stopPointerPropagation}
                    aria-label={t("i18n-next6.trackHeader.reorderTrack", { name: track.name })}
                    role="button"
                    tabIndex={-1}
                    data-testid={`track-drag-handle-${track.id}`}
                  >
                    <DragIndicatorIcon />
                  </div>
                </Tooltip>
                )}
                <div
                  className="nt-timeline-track-type-glyph"
                  style={{ "--nt-timeline-track-accent": accent } as React.CSSProperties}
                  aria-hidden
                  title={meta.label}
                >
                  <TypeIcon />
                </div>
              </>
            )}
            <div className="nt-timeline-track-name-wrap">
              <InlineEditableText
                className="nt-timeline-track-name-input"
                unstyled
                displayAsInput
                value={track.name}
                editing={editingName}
                onEditingChange={setEditingName}
                onCommit={commitName}
                ariaLabel={t("i18n-next6.trackHeader.trackName", { name: track.name })}
                title={t("i18n-next6.trackHeader.clickToRename")}
              />
              {showIndexChip && (
                track.type === "chord" || simple ? (
                  <span
                    className="nt-timeline-track-index-chip"
                    aria-label={t("i18n-next6.trackHeader.trackTypeIndex", { type: meta.label, index: typedIndex })}
                    title={t("i18n-next6.trackHeader.typeIndex", { type: meta.label, index: typedIndex })}
                  >
                    {chipLabel}
                  </span>
                ) : (
                  <Tooltip
                    title={
                      targeted
                        ? t("i18n-next6.trackHeader.targetedDescription")
                        : t("i18n-next6.trackHeader.notTargetedDescription")
                    }
                  >
                    <button
                      type="button"
                      className="nt-timeline-track-index-chip nt-timeline-track-target-chip"
                      data-targeted={targeted ? "true" : undefined}
                      onClick={() => setTrackTargeted(track.id, !targeted)}
                      onPointerDown={stopPointerPropagation}
                      aria-label={t("i18n-next6.trackHeader.targetTrack", { type: meta.label.toLowerCase(), index: typedIndex })}
                      aria-pressed={targeted}
                      data-testid={`track-target-${track.id}`}
                    >
                      {chipLabel}
                    </button>
                  </Tooltip>
                )
              )}
            </div>
            {simple && (muteToggle ?? visibilityToggle)}
            {msOnTopRow && (
              <div className="nt-timeline-track-top-toggles">
                {lockControl}
                {muteToggle}
                {soloToggle}
              </div>
            )}
          </div>

          {instrumentOnOwnRow && !simple && (
            <div className="nt-timeline-track-instrument-row">{instrumentControls}</div>
          )}

          {/* Controls row (T7: Hide/Mute, Solo, Lock; FX/Sync/Actions on hover or active) */}
          {!simple && (
          <div
            className={
              compact
                ? "nt-timeline-track-controls-row timeline-track-controls"
                : "nt-timeline-track-controls-row"
            }
            data-compact={compact ? "true" : undefined}
            data-scrollable={compact || isMidi ? "true" : undefined}
          >
            {isMidi && !instrumentOnOwnRow && instrumentControls}
            {visibilityToggle}

            {isSoundTrack && !msOnTopRow && (
              <>
                {muteToggle}
                {soloToggle}
              </>
            )}

            {!msOnTopRow && lockControl}
            {!msOnTopRow && syncOffIndicator}

            {supportsEffects && !narrowHeader && (
              <Tooltip
                title={
                  effectsCount === 0
                    ? t("i18n-next6.trackHeader.effectsChainEmpty")
                    : t("i18n-next6.trackHeader.effectsChain", { count: effectsCount })
                }
              >
                <button
                  type="button"
                  className={
                    hasActiveEffects || fxExpanded
                      ? "nt-timeline-track-icon-btn"
                      : "nt-timeline-track-icon-btn track-header__hover-reveal"
                  }
                  data-tone={hasActiveEffects || fxExpanded ? undefined : "dim"}
                  onClick={handleFxToggle}
                  aria-label={
                    fxExpanded ? t("i18n-next6.trackHeader.hideEffectsChain") : t("i18n-next6.trackHeader.showEffectsChain")
                  }
                  aria-pressed={fxExpanded}
                  data-testid={`track-fx-${track.id}`}
                >
                  <GraphicEqOutlinedIcon />
                </button>
              </Tooltip>
            )}

            {!compact && (
              <Tooltip
                title={t("timelineRedesign.trackHeader.moreActions", {
                  defaultValue: "Track actions"
                })}
              >
                <button
                  type="button"
                  className="nt-timeline-track-icon-btn track-header__hover-reveal"
                  data-tone="dim"
                  style={{ marginLeft: "auto" }}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMoreAnchor(event.currentTarget);
                  }}
                  aria-label={t("timelineRedesign.trackHeader.moreActions", {
                    defaultValue: "Track actions"
                  })}
                  aria-haspopup="menu"
                  aria-expanded={trackMenuOpen}
                  data-testid={`track-actions-${track.id}`}
                >
                  <MoreVertIcon />
                </button>
              </Tooltip>
            )}
          </div>
          )}

          {/* Height resize handle */}
          <div
            className="nt-timeline-track-resize-handle"
            onPointerDown={handleResizePointerDown}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerEnd}
            onPointerCancel={handleResizePointerEnd}
            onKeyDown={handleResizeKeyDown}
            onContextMenu={stopPointerPropagation}
            aria-label={t("i18n-next6.trackHeader.resizeTrackHeight")}
            role="separator"
            aria-orientation="horizontal"
            aria-valuenow={Math.round(authoredHeightPx)}
            aria-valuemin={MIN_TRACK_HEIGHT_PX}
            aria-valuemax={MAX_TRACK_HEIGHT_PX}
            tabIndex={0}
            data-testid={`track-resize-${track.id}`}
          />
        </div>
        <ContextMenu
          open={trackMenuOpen}
          anchorEl={moreAnchor}
          position={moreAnchor ? null : contextMenuPos}
          onClose={closeTrackMenu}
          disableRestoreFocus
          data-testid={`track-context-menu-${track.id}`}
        >
          <MenuItemPrimitive
            label={t("i18n-next6.trackHeader.rename")}
            icon={<DriveFileRenameOutlineIcon fontSize="small" />}
            onClick={() => {
              setMoreAnchor(null);
              handleMenuRename();
            }}
          />
          <MenuItemPrimitive
            label={t("i18n-next6.trackHeader.duplicateTrack")}
            icon={<ContentCopyIcon fontSize="small" />}
            onClick={() => {
              setMoreAnchor(null);
              handleMenuDuplicate();
            }}
          />
          <MenuItemPrimitive
            label={t("i18n-next6.trackHeader.newFolderWithTrack")}
            icon={<CreateNewFolderOutlinedIcon fontSize="small" />}
            onClick={() => {
              createTrackFolderForTrack(track.id);
              closeTrackMenu();
            }}
          />
          {track.folderId && (
            <MenuItemPrimitive
              label={t("i18n-next6.trackHeader.removeFromFolder")}
              icon={<FolderOutlinedIcon fontSize="small" />}
              onClick={() => {
                setTrackFolder(track.id, null);
                closeTrackMenu();
              }}
            />
          )}
          {trackFolders.filter((folder) => folder.id !== track.folderId).map((folder) => (
            <MenuItemPrimitive
              key={folder.id}
              label={t("i18n-next6.trackHeader.moveToFolder", { name: folder.name })}
              icon={<FolderOutlinedIcon fontSize="small" />}
              onClick={() => {
                setTrackFolder(track.id, folder.id);
                closeTrackMenu();
              }}
            />
          ))}
          <MenuItemPrimitive
            label={t("i18n-next6.trackHeader.insertTrackAbove", { type: menuTypeLabel })}
            icon={<VerticalAlignTopIcon fontSize="small" />}
            onClick={() => {
              setMoreAnchor(null);
              handleMenuInsertAbove();
            }}
          />
          <MenuItemPrimitive
            label={t("i18n-next6.trackHeader.insertTrackBelow", { type: menuTypeLabel })}
            icon={<VerticalAlignBottomIcon fontSize="small" />}
            onClick={() => {
              setMoreAnchor(null);
              handleMenuInsertBelow();
            }}
          />
          {track.type !== "chord" && (
            <MenuItemPrimitive
              dividerBefore
              label={t("timelineRedesign.trackHeader.targetTrack", {
                defaultValue: "Target track"
              })}
              icon={<RadioButtonCheckedOutlinedIcon fontSize="small" />}
              checkable="checkbox"
              checked={targeted}
              onClick={() => {
                setTrackTargeted(track.id, !targeted);
                closeTrackMenu();
              }}
            />
          )}
          {track.type !== "chord" && (
            <MenuItemPrimitive
              label={t("timelineRedesign.trackHeader.syncLock", {
                defaultValue: "Sync lock"
              })}
              icon={
                syncLocked ? (
                  <SyncOutlinedIcon fontSize="small" />
                ) : (
                  <SyncDisabledOutlinedIcon fontSize="small" />
                )
              }
              checkable="checkbox"
              checked={syncLocked}
              onClick={() => {
                setTrackSyncLocked(track.id, !syncLocked);
                closeTrackMenu();
              }}
            />
          )}
          {supportsEffects && (
            <MenuItemPrimitive
              label={t("timelineRedesign.trackHeader.effectsChain", {
                defaultValue: "Effects chain"
              })}
              icon={<GraphicEqOutlinedIcon fontSize="small" />}
              checkable="checkbox"
              checked={fxExpanded}
              onClick={() => {
                handleFxToggle();
                closeTrackMenu();
              }}
            />
          )}
          {supportsAutomation && (
            <MenuItemPrimitive
              label={t("timelineRedesign.trackHeader.automation", {
                defaultValue: "Automation"
              })}
              icon={<TuneOutlinedIcon fontSize="small" />}
              checkable="checkbox"
              checked={showAutomation && automationOpen}
              onClick={handleToggleAutomation}
            />
          )}
          <MenuItemPrimitive
            label={t("i18n-next6.trackHeader.deleteTrack")}
            icon={<DeleteOutlineOutlinedIcon fontSize="small" />}
            onClick={() => {
              setMoreAnchor(null);
              handleMenuRemove();
            }}
            color="error"
            dividerBefore
          />
        </ContextMenu>
        <ConfirmDialog
          open={confirmRemoveOpen}
          onClose={() => setConfirmRemoveOpen(false)}
          onConfirm={() => {
            if (!removeTrack(track.id)) {
              notify.notify({
                severity: "warning",
                message: t("i18n-next6.trackHeader.unlockToDelete", { name: track.name })
              });
            }
          }}
          title={t("i18n-next6.trackHeader.deleteTrackQuestion")}
          content={t("i18n-next6.trackHeader.trackAndClipsDeleted", { name: track.name })}
          confirmText={t("i18n-next6.common.delete")}
          cancelText={t("i18n-next6.common.cancel")}
          destructive
        />
      </>
    );
  }
);

TrackHeader.displayName = "TrackHeader";
