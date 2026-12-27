/**
 * One take of a clip on the canvas: watch it, write notes on its moments,
 * render the next take from them, and put the best one into the film.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";
import BrushIcon from "@mui/icons-material/BrushOutlined";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/CloseOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import TextFieldsIcon from "@mui/icons-material/TextFields";
import {
  takeNotesOf,
  type ClipEditMark,
  type Shot,
  type TakeNote
} from "@nodetool-ai/protocol";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import type { CanvasNode } from "./CanvasNodes";
import { NewTakePanel } from "./NewTakePanel";
import { persistStoryboard } from "./StoryboardStripNode";
import {
  shownTake,
  TAKE_PICTURE_ATTRIBUTE,
  type ShownTake
} from "./takes";
import type { TakeItem } from "./types";
import { useCanvasBoard } from "./useCanvasBoard";
import { useGenerateShot } from "../../hooks/storyboard/useGenerateShot";
import { useResolvedMediaUri } from "../../hooks/useResolvedMediaUri";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  cancelShotGeneration,
  useStoryboardGenerationStore,
  type ShotJobState
} from "../../stores/storyboard/StoryboardGenerationStore";
import {
  changeTakeNote,
  markTake,
  pickTake,
  removeTakeNote,
  SAME_MOMENT_SECONDS
} from "../../stores/storyboard/takeActions";
import { getErrorMessage } from "../../utils/errorHandling";
import { EditorButton } from "../editor_ui";
import { ClipStage, type MarkTool } from "../storyboard/clipEdit/ClipStage";
import { formatSeconds } from "../storyboard/clipEdit/clipEditView";
import ErrorBanner from "../support/ErrorBanner";
import {
  BORDER_RADIUS,
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  Slider,
  SPACING,
  Text,
  TextInput,
  ToolbarIconButton
} from "../ui_primitives";

const hiddenHandleSx = {
  opacity: 0,
  pointerEvents: "none",
  top: "50%",
  left: "50%",
  width: 1,
  height: 1,
  minWidth: 0,
  minHeight: 0,
  border: 0
} as const;

const NO_NOTES: TakeNote[] = [];

/** "16:9" as a number, until the video itself is measured. */
const aspectOf = (ratio: string | undefined): number => {
  const [width, height] = (ratio ?? "").split(":").map(Number);
  return width > 0 && height > 0 ? width / height : 16 / 9;
};

const reportFailure = (error: unknown, fallback: string): void => {
  useNotificationStore.getState().addNotification({
    type: "error",
    alert: true,
    dismissable: true,
    content: getErrorMessage(error, fallback)
  });
};

/* ------------------------------------------------------ a finished take */

interface TakeBodyProps {
  item: TakeItem;
  shot: Shot;
  shown: ShownTake;
  aspectRatio: string | undefined;
}

const TakeBody = ({
  item,
  shot,
  shown,
  aspectRatio
}: TakeBodyProps): React.ReactElement => {
  const { i18n } = useTranslation();
  const store = useCreativeCanvasStoreApi();
  const canvasTool = useCreativeCanvas((state) => state.tool);
  const editingId = useCreativeCanvas((state) => state.editingId);
  const { version } = shown;
  const assetId = version.asset_id ?? "";
  const videoUrl = useResolvedMediaUri(version);
  const target = useMemo(
    () => ({ boardId: item.storyboardId, shotId: item.shotId }),
    [item.storyboardId, item.shotId]
  );
  const save = useCallback(
    () => void persistStoryboard(item.storyboardId),
    [item.storyboardId]
  );

  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [measured, setMeasured] = useState<{
    seconds: number;
    aspect: number;
  } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [ownTool, setOwnTool] = useState<MarkTool | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);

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
              : aspectOf(aspectRatio)
        });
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
  }, [video, aspectRatio]);

  const clipSeconds = measured?.seconds ?? version.duration ?? 0;

  const seek = useCallback(
    (seconds: number) => {
      if (video) {
        video.pause();
        video.currentTime = seconds;
      }
      setTime(seconds);
    },
    [video]
  );

  const togglePlay = useCallback(() => {
    if (!video) {
      return;
    }
    if (video.paused) {
      setOwnTool(null);
      void video.play()?.catch(() => undefined);
    } else {
      video.pause();
    }
  }, [video]);

  const chooseTool = (tool: MarkTool): void => {
    video?.pause();
    setOwnTool((current) => (current === tool ? null : tool));
  };
  // The canvas note tool writes on the picture too. Its pen comes in through
  // the ink layer, which lies over every card.
  const tool = ownTool ?? (canvasTool === "note" ? "note" : null);

  const notes = useMemo(
    () => (shot.take_notes ? takeNotesOf(shot, assetId) : NO_NOTES),
    [shot, assetId]
  );
  const noteNow = playing
    ? undefined
    : notes.find((note) => Math.abs(note.seconds - time) < SAME_MOMENT_SECONDS);

  const addMark = useCallback(
    (mark?: ClipEditMark) => {
      video?.pause();
      const at = video?.currentTime ?? time;
      setTime(at);
      const noteId = markTake(target, assetId, at, mark);
      store.getState().setTool("select");
      if (mark?.kind !== "note") {
        // Keys typed now are the words of this note.
        store.getState().setEditing(noteId);
      }
      save();
    },
    [video, time, target, assetId, store, save]
  );
  const addStroke = useCallback(
    (points: [number, number][]) => addMark({ kind: "stroke", points }),
    [addMark]
  );
  const addWords = useCallback(
    (x: number, y: number, text: string) => addMark({ kind: "note", x, y, text }),
    [addMark]
  );

  const running = useStoryboardGenerationStore((state) => {
    const status = state.shotJobs[shot.id]?.status;
    return status === "queued" || status === "running";
  });

  return (
    <>
      <Box
        {...{ [TAKE_PICTURE_ATTRIBUTE]: item.id }}
        className={tool ? "nodrag nopan" : undefined}
        // The picture alone, so a stroke is measured on it and not on the card.
        sx={{
          width: "100%",
          maxWidth: `calc(56vh * ${measured?.aspect ?? aspectOf(aspectRatio)})`,
          marginInline: "auto",
          cursor: tool ? "crosshair" : "pointer"
        }}
        onClick={() => {
          if (!tool) {
            togglePlay();
          }
        }}
      >
        <ClipStage
          clip={version}
          aspect={measured?.aspect ?? aspectOf(aspectRatio)}
          onElement={setVideo}
          onOverlayElement={() => undefined}
          marks={noteNow?.marks ?? []}
          tool={tool}
          onStroke={addStroke}
          onNote={addWords}
        />
      </Box>
      <FlexColumn
        className="nodrag nopan"
        sx={{ gap: SPACING.md, cursor: "default" }}
        onDoubleClick={(event: React.MouseEvent) => event.stopPropagation()}
      >
        <FlexRow sx={{ alignItems: "center", gap: SPACING.sm }}>
          <ToolbarIconButton
            icon={playing ? <PauseIcon /> : <PlayArrowIcon />}
            tooltip={playing ? "Pause" : "Play"}
            onClick={togglePlay}
          />
          <Slider
            density="compact"
            aria-label="Time in the take"
            min={0}
            max={Math.max(clipSeconds, 0.1)}
            step={0.05}
            value={Math.min(time, Math.max(clipSeconds, 0.1))}
            marks={notes.map((note) => ({ value: note.seconds }))}
            onChange={(_event, value) => seek(Number(value))}
            sx={{ flex: 1 }}
          />
          <Caption color="secondary" sx={{ whiteSpace: "nowrap" }}>
            {`${formatSeconds(time, i18n.language)} / ${formatSeconds(clipSeconds, i18n.language)} s`}
          </Caption>
          <ToolbarIconButton
            icon={<BrushIcon />}
            tooltip="Draw on the picture"
            active={tool === "pen"}
            aria-pressed={tool === "pen"}
            onClick={() => chooseTool("pen")}
          />
          <ToolbarIconButton
            icon={<TextFieldsIcon />}
            tooltip="Write on the picture"
            active={tool === "note"}
            aria-pressed={tool === "note"}
            onClick={() => chooseTool("note")}
          />
        </FlexRow>

        {notes.length > 0 && (
          <FlexColumn sx={{ gap: SPACING.xs }}>
            {notes.map((note) => (
              <FlexRow key={note.id} sx={{ alignItems: "center", gap: SPACING.sm }}>
                <EditorButton
                  size="small"
                  variant={noteNow?.id === note.id ? "contained" : "text"}
                  aria-label={`Go to ${formatSeconds(note.seconds, i18n.language)} seconds`}
                  onClick={() => seek(note.seconds)}
                  sx={{ flexShrink: 0, whiteSpace: "nowrap" }}
                >
                  {`${formatSeconds(note.seconds, i18n.language)} s`}
                </EditorButton>
                <TextInput
                  // A new note takes the keyboard. The key remounts the field,
                  // because autofocus works on mount only.
                  key={editingId === note.id ? "editing" : "resting"}
                  autoFocus={editingId === note.id}
                  size="small"
                  value={note.text}
                  placeholder={
                    note.marks.length > 0
                      ? "What must change here?"
                      : "What must change at this moment?"
                  }
                  inputProps={{
                    "aria-label": `Note at ${formatSeconds(note.seconds, i18n.language)} seconds`
                  }}
                  onChange={(event) =>
                    changeTakeNote(target, note.id, { text: event.target.value })
                  }
                  onBlur={() => {
                    if (store.getState().editingId === note.id) {
                      store.getState().setEditing(null);
                    }
                    save();
                  }}
                  onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => {
                    if (event.key === "Enter" || event.key === "Escape") {
                      event.stopPropagation();
                      (event.target as HTMLElement).blur();
                    }
                  }}
                />
                <ToolbarIconButton
                  icon={<DeleteOutlineIcon />}
                  tooltip="Delete the note"
                  onClick={() => {
                    removeTakeNote(target, note.id);
                    save();
                  }}
                />
              </FlexRow>
            ))}
          </FlexColumn>
        )}

        {version.take?.direction && (
          <Caption color="secondary" sx={{ whiteSpace: "pre-line" }}>
            {`Direction: ${version.take.direction}`}
          </Caption>
        )}

        {panelOpen ? (
          <NewTakePanel
            item={item}
            shot={shot}
            take={version}
            videoUrl={videoUrl}
            clipSeconds={clipSeconds}
            onClose={() => setPanelOpen(false)}
          />
        ) : (
          <FlexRow sx={{ alignItems: "center", gap: SPACING.sm }}>
            <Caption color="secondary" sx={{ flex: 1 }}>
              {running
                ? "A take of this clip is rendering."
                : notes.length > 0
                  ? ""
                  : "Pause where something is wrong, then draw or write."}
            </Caption>
            {!noteNow && (
              <EditorButton size="small" onClick={() => addMark()}>
                {`Add note at ${formatSeconds(time, i18n.language)} s`}
              </EditorButton>
            )}
            <EditorButton
              size="small"
              variant="contained"
              disabled={running}
              onClick={() => {
                video?.pause();
                setOwnTool(null);
                setPanelOpen(true);
              }}
            >
              New take
            </EditorButton>
          </FlexRow>
        )}
      </FlexColumn>
    </>
  );
};

/* --------------------------------------------- a take that is not there */

const useTakeJob = (item: TakeItem): ShotJobState | null =>
  useStoryboardGenerationStore((state) => {
    if (!item.takeId) {
      return null;
    }
    const current = state.shotJobs[item.shotId];
    if (current?.take?.id === item.takeId) {
      return current;
    }
    return (
      Object.values(state.requestRecords)
        .filter((record) => record.take?.id === item.takeId)
        .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null
    );
  });

const MissingTake = ({
  item,
  aspectRatio
}: {
  item: TakeItem;
  aspectRatio: string | undefined;
}): React.ReactElement => {
  const theme = useTheme();
  const job = useTakeJob(item);
  const { retryFailedRequest } = useGenerateShot();
  const running = job?.status === "queued" || job?.status === "running";
  const progress = Math.round(job?.progress ?? 0);
  const failure = job?.status === "failed" ? job.errorMessage : undefined;

  if (failure) {
    return (
      <ErrorBanner
        title="This take was not rendered"
        report={{
          source: "manual",
          summary: "A take failed to render",
          errorText: failure
        }}
        onRetry={(event) => {
          event.stopPropagation();
          retryFailedRequest(job?.jobId ?? "").catch((error: unknown) =>
            reportFailure(error, "Could not start the take again.")
          );
        }}
      >
        {failure}
      </ErrorBanner>
    );
  }
  return (
    <FlexColumn
      sx={{
        width: "100%",
        aspectRatio: String(aspectOf(aspectRatio)),
        maxHeight: "56vh",
        alignItems: "center",
        justifyContent: "center",
        gap: SPACING.md,
        borderRadius: BORDER_RADIUS.md,
        bgcolor: theme.vars.palette.action.hover
      }}
    >
      {running ? (
        <>
          <LoadingSpinner />
          <Text size="small" color="secondary">
            {progress > 0 ? `Rendering the take… ${progress}%` : "Rendering the take…"}
          </Text>
          <EditorButton
            className="nodrag"
            size="small"
            onClick={() => cancelShotGeneration(item.storyboardId, item.shotId)}
          >
            Stop
          </EditorButton>
        </>
      ) : (
        <Text size="small" color="secondary">
          {item.takeId
            ? "This take was stopped before it finished."
            : "This take was deleted in the storyboard."}
        </Text>
      )}
    </FlexColumn>
  );
};

/* ------------------------------------------------------------ the card */

const TakeNodeInner = ({
  id,
  data,
  selected
}: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as TakeItem;
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const { board, loading, loadError } = useCanvasBoard(item.storyboardId);
  const picking = useRef(false);

  const index = board?.shots.findIndex((shot) => shot.id === item.shotId) ?? -1;
  const shot = board?.shots[index];
  const shown = shownTake(item, shot);
  const draft = Boolean(item.stillAssetId) && !item.takeId && !item.assetId;
  const lastShot = board
    ? index +
      board.shots.filter((other) => other.covered_by?.shot_id === item.shotId)
        .length
    : index;
  const shotLabel =
    index < 0
      ? ""
      : lastShot > index
        ? `Shots ${index + 1}–${lastShot + 1}`
        : `Shot ${index + 1}`;

  const pick = async (): Promise<void> => {
    if (!shown?.version.asset_id || picking.current) {
      return;
    }
    picking.current = true;
    try {
      const previousInFilmIds = store
        .getState()
        .items.filter(
          (candidate) =>
            candidate.type === "take" &&
            candidate.storyboardId === item.storyboardId &&
            candidate.shotId === item.shotId &&
            shownTake(candidate, shot)?.inFilm
        )
        .map((candidate) => candidate.id);
      await pickTake(
        { boardId: item.storyboardId, shotId: item.shotId },
        shown.version.asset_id
      );
      for (const previousId of previousInFilmIds) {
        store.getState().updateItem(previousId, { wasInFilm: true }, false);
      }
      await persistStoryboard(item.storyboardId);
    } catch (error) {
      reportFailure(error, "Could not use this take.");
    } finally {
      picking.current = false;
    }
  };

  return (
    <Box
      data-testid={`take-node-${id}`}
      sx={{ position: "relative", width: "100%" }}
    >
      <Handle type="source" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />
      <Handle type="target" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />
      <FlexColumn
        sx={{
          width: "100%",
          boxSizing: "border-box",
          gap: SPACING.md,
          p: SPACING.lg,
          borderRadius: BORDER_RADIUS.md,
          bgcolor: theme.vars.palette.background.paper,
          border: `1px solid ${
            selected
              ? theme.vars.palette.primary.main
              : shown?.inFilm
                ? theme.vars.palette.success.main
                : theme.vars.palette.divider
          }`,
          boxShadow: theme.shadows[4]
        }}
      >
        <FlexRow sx={{ alignItems: "center", gap: SPACING.sm }}>
          <Text size="normal" weight={600}>
            {shown ? `Take ${shown.number}` : draft ? "New clip" : "New take"}
          </Text>
          <Caption color="secondary" sx={{ flex: 1 }}>
            {shotLabel}
          </Caption>
          {shown?.inFilm ? (
            <FlexRow
              sx={{
                alignItems: "center",
                gap: SPACING.xs,
                color: theme.vars.palette.success.main
              }}
            >
              <CheckIcon fontSize="small" />
              <Text size="small" weight={500} color="inherit">
                In the film
              </Text>
            </FlexRow>
          ) : shown ? (
            <>
              {item.wasInFilm && (
                <Caption color="secondary">Was in the film</Caption>
              )}
              <EditorButton
                className="nodrag"
                size="small"
                variant="outlined"
                onClick={() => void pick()}
              >
                Use this take
              </EditorButton>
            </>
          ) : null}
          <ToolbarIconButton
            className="nodrag"
            icon={<CloseIcon />}
            tooltip="Remove from the canvas. The take stays in the storyboard."
            onClick={(event) => {
              event.stopPropagation();
              store.getState().removeItems([id]);
            }}
          />
        </FlexRow>
        {shot && shown ? (
          <TakeBody
            // Another asset is another film: start its player and tools fresh.
            key={shown.version.asset_id ?? shown.version.uri}
            item={item}
            shot={shot}
            shown={shown}
            aspectRatio={board?.aspectRatio}
          />
        ) : loading ? (
          <FlexRow sx={{ justifyContent: "center", p: SPACING.xl }}>
            <LoadingSpinner size="small" />
          </FlexRow>
        ) : loadError || !shot ? (
          <Text size="small" color="secondary">
            {loadError ?? "The shot of this take was deleted."}
          </Text>
        ) : draft ? (
          <Box className="nodrag nopan" sx={{ cursor: "default" }}>
            <NewTakePanel
              item={item}
              shot={shot}
              videoUrl={undefined}
              clipSeconds={0}
              onClose={() => store.getState().removeItems([id])}
            />
          </Box>
        ) : (
          <MissingTake item={item} aspectRatio={board?.aspectRatio} />
        )}
      </FlexColumn>
    </Box>
  );
};

export const TakeNode = memo(TakeNodeInner);
TakeNode.displayName = "TakeNode";
