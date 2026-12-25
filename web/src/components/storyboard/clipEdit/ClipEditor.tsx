/**
 * The range editor of one rendered clip. Play it, pause where something is
 * wrong, circle it or write on it, and only that range is edited. The range
 * starts as the window of the current shot. Nothing replaces the original:
 * kept edits compose a new version of the clip.
 *
 * Opened with the shot that owns the clip. Mounting it opens the dialog.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import {
  clipEditOverlapConflict,
  clipShotWindowAt,
  clipShotWindows,
  type ClipEdit,
  type ClipEditMark
} from "@nodetool-ai/protocol";

import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import DrawOutlinedIcon from "@mui/icons-material/DrawOutlined";
import StickyNote2OutlinedIcon from "@mui/icons-material/StickyNote2Outlined";
import UndoIcon from "@mui/icons-material/Undo";

import {
  AlertBanner,
  Box,
  Caption,
  Dialog,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  Text,
  ToggleGroup,
  ToggleOption,
  ToolbarIconButton,
  SPACING
} from "../../ui_primitives";
import { useResolvedMediaUri } from "../../../hooks/useResolvedMediaUri";
import { useAssetStore } from "../../../stores/AssetStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { useStoryboardStore } from "../../../stores/storyboard/StoryboardStore";
import { getErrorMessage } from "../../../utils/errorHandling";
import { captureFrameAt } from "../lastFrame";
import { ClipEditList } from "./ClipEditList";
import { ClipEditPanel, type CompareSide } from "./ClipEditPanel";
import { ClipStage, type MarkTool } from "./ClipStage";
import { ClipTimeline } from "./ClipTimeline";
import {
  formatSeconds,
  markedFrameDataUrl,
  type TimeRange
} from "./clipEditView";
import { useClipEditModels } from "./useClipEditModels";
import { clipEditActions, useClipEdits } from "./useClipEdits";

export interface ClipEditorProps {
  boardId: string;
  /** The shot that owns the clip. */
  ownerShotId: string;
  /** Where to park the player when the editor opens. */
  atSeconds?: number;
  onClose: () => void;
}

/** How far before and after the range a comparison plays. */
const COMPARE_LEAD_SECONDS = 1;
/** A paused time this close to an edit's frame shows its marks. */
const SAME_FRAME_SECONDS = 0.08;
/** Playback drift past which the compared video is re-aligned. */
const DRIFT_SECONDS = 0.12;

const ASPECTS: Record<string, number> = {
  "16:9": 16 / 9,
  "9:16": 9 / 16,
  "1:1": 1,
  "4:3": 4 / 3,
  "3:4": 3 / 4
};

const bodySx = {
  containerType: "inline-size",
  width: "100%",
  height: "100%",
  overflow: "auto"
} as const;

const columnsSx = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) minmax(16rem, 24rem)",
  alignItems: "start",
  gap: SPACING.xl,
  p: SPACING.lg,
  "@container (max-width: 52rem)": {
    gridTemplateColumns: "minmax(0, 1fr)"
  }
} as const;

const report = (error: unknown, fallback: string): void => {
  useNotificationStore.getState().addNotification({
    type: "error",
    alert: true,
    dismissable: true,
    content: getErrorMessage(error, fallback)
  });
};

const ClipEditorInner: React.FC<ClipEditorProps> = ({
  boardId,
  ownerShotId,
  atSeconds,
  onClose
}) => {
  const { t, i18n } = useTranslation();
  const {
    shot,
    shots,
    edits,
    earlierCount,
    keptApplied,
    proposals,
    frameErrors,
    fixingFrame,
    target
  } = useClipEdits(boardId, ownerShotId);
  const board = useStoryboardStore((state) => state.boards[boardId]);
  const clip = shot?.clip ?? null;
  const clipUrl = useResolvedMediaUri(clip ?? "");

  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [overlay, setOverlay] = useState<HTMLVideoElement | null>(null);
  const [measured, setMeasured] = useState<{
    seconds: number;
    aspect: number;
  } | null>(null);
  const [time, setTime] = useState(atSeconds ?? 0);
  const [playing, setPlaying] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tool, setTool] = useState<MarkTool | null>("pen");
  const [compare, setCompare] = useState<CompareSide | null>(null);
  const [preparing, setPreparing] = useState<{
    editId: string;
    step: "frame" | "range";
  } | null>(null);
  const opened = useRef(false);

  const clipSeconds = measured?.seconds ?? clip?.duration ?? 0;
  const aspect =
    measured?.aspect ?? ASPECTS[board?.aspectRatio ?? "16:9"] ?? 16 / 9;
  const selected = edits.find((edit) => edit.id === selectedId) ?? null;

  const windows = useMemo(() => {
    const order = new Map(
      [...shots]
        .sort((a, b) => a.index - b.index)
        .map((s, index) => [s.id, index + 1])
    );
    return clipShotWindows(shots, ownerShotId, clipSeconds).map((window) => ({
      ...window,
      number: order.get(window.shot_id) ?? 0
    }));
  }, [shots, ownerShotId, clipSeconds]);

  const models = useClipEditModels(
    [selected?.model, shot?.clip_model, board?.videoModel],
    [shot?.still_model, board?.imageModel]
  );

  // ── playback ───────────────────────────────────────────────────────────

  const seek = useCallback(
    (seconds: number) => {
      const next = Math.max(0, Math.min(seconds, clipSeconds || seconds));
      if (video) {
        video.currentTime = next;
      }
      setTime(next);
    },
    [video, clipSeconds]
  );

  useEffect(() => {
    if (!video) {
      return;
    }
    const measure = (): void => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setMeasured({
          seconds: video.duration,
          aspect:
            video.videoWidth > 0 && video.videoHeight > 0
              ? video.videoWidth / video.videoHeight
              : 16 / 9
        });
      }
      if (!opened.current) {
        opened.current = true;
        video.currentTime = atSeconds ?? 0;
      }
    };
    const onPlay = (): void => setPlaying(true);
    const onPause = (): void => setPlaying(false);
    const onTime = (): void => setTime(video.currentTime);
    video.addEventListener("loadedmetadata", measure);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("seeked", onTime);
    if (video.readyState >= 1) {
      measure();
    }
    return () => {
      video.removeEventListener("loadedmetadata", measure);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("seeked", onTime);
    };
  }, [video, atSeconds]);

  // Before and after loop around the range. `after` lays the result of a
  // waiting edit over its range; `before` lays the clip it was cut from over a
  // kept one. The sound keeps coming from the clip.
  const comparing =
    selected && (selected.status === "ready" || selected.status === "kept")
      ? compare
      : null;
  const overlayAssetId =
    selected?.status === "ready" && comparing === "after"
      ? selected.result_asset_id
      : selected?.status === "kept" && comparing === "before"
        ? selected.source_asset_id
        : undefined;
  // A result starts at its range. A source is the whole clip.
  const overlayStartsAt =
    selected?.status === "ready" ? selected.start_seconds : 0;
  const overlayEdit = useMemo(
    () =>
      overlayAssetId
        ? { assetId: overlayAssetId, startsAt: overlayStartsAt }
        : null,
    [overlayAssetId, overlayStartsAt]
  );
  const overlayShown =
    overlayEdit !== null &&
    selected !== null &&
    time >= selected.start_seconds &&
    time < selected.end_seconds;

  useEffect(() => {
    if (!video || !playing) {
      return;
    }
    let frame = 0;
    const tick = (): void => {
      if (comparing && selected) {
        const from = Math.max(0, selected.start_seconds - COMPARE_LEAD_SECONDS);
        const to = Math.min(
          clipSeconds,
          selected.end_seconds + COMPARE_LEAD_SECONDS
        );
        if (video.currentTime >= to - 0.03 || video.currentTime < from - 0.3) {
          video.currentTime = from;
        }
      }
      setTime(video.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [video, playing, comparing, selected, clipSeconds]);

  useEffect(() => {
    if (!overlay || !overlayEdit) {
      return;
    }
    const wanted = Math.max(0, time - overlayEdit.startsAt);
    if (Math.abs(overlay.currentTime - wanted) > DRIFT_SECONDS || !playing) {
      overlay.currentTime = wanted;
    }
    if (playing && overlayShown) {
      void overlay.play()?.catch(() => undefined);
    } else {
      overlay.pause();
    }
  }, [overlay, overlayEdit, overlayShown, playing, time]);

  const togglePlay = useCallback(() => {
    if (!video) {
      return;
    }
    if (video.paused) {
      void video.play()?.catch(() => undefined);
    } else {
      video.pause();
    }
  }, [video]);

  const changeCompare = useCallback(
    (side: CompareSide | null) => {
      setCompare(side);
      if (side && selected && video) {
        seek(Math.max(0, selected.start_seconds - COMPARE_LEAD_SECONDS));
        void video.play()?.catch(() => undefined);
      }
    },
    [selected, video, seek]
  );

  const proposal = selected ? (proposals[selected.id] ?? null) : null;
  const proposalFrameSeconds = proposal ? selected?.frame_seconds : undefined;
  // A fixed frame that arrives is shown where it belongs.
  useEffect(() => {
    if (proposal && proposalFrameSeconds !== undefined) {
      video?.pause();
      seek(proposalFrameSeconds);
    }
  }, [proposal, proposalFrameSeconds, video, seek]);

  // ── edits ──────────────────────────────────────────────────────────────

  const select = useCallback(
    (editId: string) => {
      const edit = edits.find((candidate) => candidate.id === editId);
      setSelectedId(editId);
      setCompare(null);
      video?.pause();
      if (edit) {
        seek(edit.frame_seconds);
      }
    },
    [edits, video, seek]
  );

  /** A new edit at the paused time, over the current shot's window. */
  const createEdit = useCallback(
    (input: { comment?: string; marks?: ClipEditMark[] }): string | null => {
      const window = clipShotWindowAt(windows, time);
      if (!window || clipSeconds <= 0) {
        return null;
      }
      const id = clipEditActions.add(target, {
        startSeconds: window.start_seconds,
        endSeconds: window.end_seconds,
        frameSeconds: time,
        ...input
      });
      setSelectedId(id);
      setCompare(null);
      return id;
    },
    [windows, time, clipSeconds, target]
  );

  const atFrame =
    selected !== null &&
    Math.abs(time - selected.frame_seconds) <= SAME_FRAME_SECONDS;

  /** Marks join the open edit of this frame, or start one. */
  const addMark = useCallback(
    (mark: ClipEditMark) => {
      const open =
        selected &&
        (selected.status === "open" || selected.status === "failed");
      if (open && atFrame) {
        clipEditActions.change(target, selected.id, {
          marks: [...selected.marks, mark]
        });
      } else if (open && selected.marks.length === 0) {
        // A comment written first: the frame follows the first mark.
        const window = clipShotWindowAt(windows, time);
        const outside =
          time < selected.start_seconds || time > selected.end_seconds;
        clipEditActions.change(target, selected.id, {
          marks: [mark],
          frame_seconds: time,
          ...(outside &&
            window && {
              start_seconds: window.start_seconds,
              end_seconds: window.end_seconds
            })
        });
      } else {
        createEdit({ marks: [mark] });
      }
    },
    [selected, atFrame, windows, time, target, createEdit]
  );

  const comment = useCallback(
    (text: string) => {
      if (selected) {
        clipEditActions.change(target, selected.id, { comment: text });
      } else if (text) {
        createEdit({ comment: text });
      }
    },
    [selected, target, createEdit]
  );

  const range: TimeRange | null = selected
    ? { start: selected.start_seconds, end: selected.end_seconds }
    : null;

  const changeRange = useCallback(
    (next: TimeRange) => {
      if (!selected) {
        return;
      }
      clipEditActions.change(target, selected.id, {
        start_seconds: next.start,
        end_seconds: next.end,
        frame_seconds: Math.max(
          next.start,
          Math.min(selected.frame_seconds, next.end)
        )
      });
    },
    [selected, target]
  );

  // ── paid steps ─────────────────────────────────────────────────────────

  /** Capture the clean frame and write the instruction from a marked copy. */
  const prepare = useCallback(
    async (edit: ClipEdit): Promise<File> => {
      if (!clipUrl) {
        throw new Error(t("storyboardClipEdit.notLoaded"));
      }
      const frame = await captureFrameAt(
        clipUrl,
        edit.frame_seconds,
        `clip-edit-${edit.id}.png`
      );
      if (!edit.instruction) {
        const marked = await markedFrameDataUrl(
          frame,
          edit.marks,
          // A canvas takes a colour, not a CSS variable reference.
          getComputedStyle(document.documentElement)
            .getPropertyValue("--palette-warning-main")
            .trim()
        );
        await clipEditActions.writeInstruction(target, edit.id, marked);
      }
      return frame;
    },
    [clipUrl, target, t]
  );

  const paidStep = useCallback(
    async (
      editId: string,
      run: () => Promise<void>,
      step: "frame" | "range" = "range"
    ) => {
      setPreparing({ editId, step });
      video?.pause();
      try {
        await run();
      } catch (error) {
        report(error, t("storyboardClipEdit.failed"));
      } finally {
        setPreparing(null);
      }
    },
    [video, t]
  );

  const fixFrame = useCallback(() => {
    const model = models.imageModel;
    if (!selected || !model) {
      return;
    }
    void paidStep(selected.id, async () => {
      const frame = await prepare(selected);
      const asset = await useAssetStore.getState().createAsset(frame);
      await clipEditActions.proposeFrame(target, selected.id, {
        cleanFrameAssetId: asset.id,
        model
      });
    }, "frame");
  }, [selected, models.imageModel, paidStep, prepare, target]);

  const run = useCallback(() => {
    const model = models.videoModel;
    if (!selected || !model) {
      return;
    }
    setCompare(null);
    void paidStep(selected.id, async () => {
      if (!selected.instruction) {
        await prepare(selected);
      }
      await clipEditActions.run(target, selected.id, { clipSeconds, model });
    });
  }, [selected, models.videoModel, paidStep, prepare, target, clipSeconds]);

  const keep = useCallback(() => {
    if (!selected) {
      return;
    }
    setCompare(null);
    void paidStep(selected.id, () =>
      clipEditActions.keep(target, selected.id, clipSeconds)
    );
  }, [selected, paidStep, target, clipSeconds]);

  const discard = useCallback(() => {
    if (!selected) {
      return;
    }
    setCompare(null);
    void paidStep(selected.id, async () => {
      await clipEditActions.discard(target, selected.id, clipSeconds);
      setSelectedId(null);
    });
  }, [selected, paidStep, target, clipSeconds]);

  const finish = useCallback(() => {
    if (!selected) {
      return;
    }
    setCompare(null);
    void paidStep(selected.id, () =>
      clipEditActions.finish(target, selected.id)
    );
  }, [selected, paidStep, target]);

  const stop = useCallback(() => {
    if (selected) {
      clipEditActions.stop(target, selected.id);
    }
  }, [selected, target]);

  const still = atFrame && !playing && !comparing ? proposal : null;
  const undoable =
    selected !== null &&
    selected.marks.length > 0 &&
    (selected.status === "open" || selected.status === "failed");

  return (
    <Dialog
      open
      onClose={onClose}
      variant="fullscreen"
      title={t("storyboardClipEdit.title")}
      className="clip-editor"
    >
      {!shot || !clip ? (
        <EmptyState title={t("storyboardClipEdit.noClip")} />
      ) : (
        <Box sx={bodySx} data-testid="clip-editor">
          <Box sx={columnsSx}>
            <FlexColumn gap={SPACING.md} sx={{ minWidth: 0 }}>
              {!keptApplied && (
                <AlertBanner
                  severity="warning"
                  action={
                    <EditorButton
                      size="small"
                      variant="outlined"
                      onClick={() =>
                        void paidStep("", () =>
                          clipEditActions.applyKept(target, clipSeconds)
                        )
                      }
                    >
                      {t("storyboardClipEdit.applyKept")}
                    </EditorButton>
                  }
                >
                  {t("storyboardClipEdit.notApplied")}
                </AlertBanner>
              )}
              <ClipStage
                clip={clip}
                aspect={aspect}
                onElement={setVideo}
                overlayAssetId={
                  overlayShown ? overlayEdit?.assetId : undefined
                }
                onOverlayElement={setOverlay}
                stillAssetId={still}
                marks={
                  selected && atFrame && !playing && !comparing && !still
                    ? selected.marks
                    : []
                }
                tool={playing || comparing || still ? null : tool}
                onStroke={(points) => addMark({ kind: "stroke", points })}
                onNote={(x, y, text) =>
                  addMark({ kind: "note", x, y, text })
                }
              />
              <FlexRow gap={SPACING.sm} align="center" wrap>
                <ToolbarIconButton
                  icon={playing ? <PauseIcon /> : <PlayArrowIcon />}
                  tooltip={t(
                    playing
                      ? "storyboardClipEdit.pause"
                      : "storyboardClipEdit.play"
                  )}
                  ariaLabel={t(
                    playing
                      ? "storyboardClipEdit.pause"
                      : "storyboardClipEdit.play"
                  )}
                  onClick={togglePlay}
                />
                <Text size="small">
                  {t("storyboardClipEdit.time", {
                    at: formatSeconds(time, i18n.language),
                    total: formatSeconds(clipSeconds, i18n.language)
                  })}
                </Text>
                <Box sx={{ flex: 1 }} />
                <ToggleGroup
                  exclusive
                  compact
                  value={tool}
                  onChange={(_, value) => {
                    setTool(value as MarkTool | null);
                    video?.pause();
                  }}
                  aria-label={t("storyboardClipEdit.tools")}
                >
                  <ToggleOption
                    value="pen"
                    aria-label={t("storyboardClipEdit.pen")}
                  >
                    <DrawOutlinedIcon fontSize="small" />
                  </ToggleOption>
                  <ToggleOption
                    value="note"
                    aria-label={t("storyboardClipEdit.note")}
                  >
                    <StickyNote2OutlinedIcon fontSize="small" />
                  </ToggleOption>
                </ToggleGroup>
                <ToolbarIconButton
                  icon={<UndoIcon />}
                  tooltip={t("storyboardClipEdit.undoMark")}
                  ariaLabel={t("storyboardClipEdit.undoMark")}
                  disabled={!undoable}
                  onClick={() => {
                    if (selected) {
                      clipEditActions.change(target, selected.id, {
                        marks: selected.marks.slice(0, -1)
                      });
                    }
                  }}
                />
              </FlexRow>
              <ClipTimeline
                clipSeconds={clipSeconds}
                windows={windows}
                range={range}
                playheadSeconds={time}
                rangeLocked={
                  selected?.status === "rendering" ||
                  selected?.status === "kept"
                }
                onSeek={seek}
                onRangeChange={changeRange}
              />
            </FlexColumn>

            <FlexColumn gap={SPACING.lg} sx={{ minWidth: 0 }}>
              <FlexRow justify="space-between" align="center" gap={SPACING.sm}>
                <Text>{t("storyboardClipEdit.edits")}</Text>
                <EditorButton
                  size="small"
                  variant="text"
                  disabled={!selected}
                  onClick={() => {
                    setSelectedId(null);
                    setCompare(null);
                  }}
                >
                  {t("storyboardClipEdit.newEdit")}
                </EditorButton>
              </FlexRow>
              <ClipEditList
                edits={edits}
                selectedId={selected?.id ?? null}
                onSelect={select}
              />
              {earlierCount > 0 && (
                <Caption color="secondary">
                  {t("storyboardClipEdit.earlierClip", {
                    number: earlierCount
                  })}
                </Caption>
              )}
              <ClipEditPanel
                edit={selected}
                onComment={comment}
                onCommentFocus={() => video?.pause()}
                clipSeconds={clipSeconds}
                models={models}
                preparing={
                  preparing?.step === "range" &&
                  preparing.editId === selected?.id
                }
                fixingFrame={
                  selected !== null &&
                  (fixingFrame.has(selected.id) ||
                    (preparing?.step === "frame" &&
                      preparing.editId === selected.id))
                }
                proposal={proposal}
                frameError={
                  selected ? (frameErrors[selected.id] ?? null) : null
                }
                compare={comparing}
                onCompare={changeCompare}
                onFixFrame={fixFrame}
                onUseFrame={() => {
                  if (selected) {
                    clipEditActions.approveFrame(target, selected.id);
                  }
                }}
                onSkipFrame={() => {
                  if (selected) {
                    clipEditActions.skipFrame(target, selected.id);
                  }
                }}
                onSendFrame={(send) => {
                  if (selected) {
                    clipEditActions.change(target, selected.id, {
                      send_frame: send
                    });
                  }
                }}
                onRun={run}
                onFinish={finish}
                onStop={stop}
                conflict={
                  selected ? clipEditOverlapConflict(edits, selected) : null
                }
                onKeep={keep}
                onDiscard={discard}
              />
            </FlexColumn>
          </Box>
        </Box>
      )}
    </Dialog>
  );
};

export const ClipEditor = memo(ClipEditorInner);
export default ClipEditor;
