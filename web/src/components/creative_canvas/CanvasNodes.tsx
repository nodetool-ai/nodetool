/**
 * Canvas items as React Flow nodes. Items carry no ports, headers or run
 * buttons: an image is just the image, text is just text. Hidden handles exist
 * only so annotation arrows can attach; the arrow path is computed from the
 * item bounds.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import { useTheme, type Theme } from "@mui/material/styles";
import CloseIcon from "@mui/icons-material/CloseOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { retryImageUpload } from "./commands";
import { cancelSlotGeneration, retrySlot } from "./generation";
import { isImageUploadActive } from "./imageUploadState";
import { WORDS_GAP, WORDS_HEIGHT, pinLine, strokeWordsBox, type WordsSide } from "./layout";
import { isImageUnsynced, useMediaUrl } from "./mediaStore";
import { useCanvasBoard } from "./useCanvasBoard";
import { LinkedNodeView } from "./LinkedNodeView";
import { SvgNodeView } from "./SvgNodeView";
import { StoryboardShotNode } from "./StoryboardShotNode";
import { TakeNode } from "./TakeNode";
import { StoryboardStripNode } from "./StoryboardStripNode";
import type {
  CanvasItem,
  FrameItem,
  ImageItem,
  InkColor,
  InkItem,
  NoteItem,
  SlotItem,
  TextItem
} from "./types";
import ErrorBanner from "../support/ErrorBanner";
import {
  BORDER_RADIUS,
  Box,
  FlexColumn,
  FlexRow,
  MagicGenerationFill,
  MOTION,
  ResponsiveImage,
  SPACING,
  StatusPill,
  Text,
  ToolbarIconButton,
  reducedMotion
} from "../ui_primitives";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { assetLocator } from "../../utils/mediaRef";

export type CanvasNodeData = { item: CanvasItem };
export type CanvasNode = Node<CanvasNodeData>;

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

const RESIZE_HANDLE_STYLE = { width: 8, height: 8, borderRadius: BORDER_RADIUS.xs };

const HiddenHandles = (): React.ReactElement => (
  <>
    <Handle type="source" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />
    <Handle type="target" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />
  </>
);

const useResizeCommands = (): { onResizeStart: () => void } => {
  const store = useCreativeCanvasStoreApi();
  const onResizeStart = useCallback(() => store.getState().checkpoint(), [store]);
  return { onResizeStart };
};

/* ---------------------------------------------------------------- image */

/** Whether the image is the still of the shot it was chosen for. */
const ShotChoiceBadge = ({
  choice,
  assetId
}: {
  choice: NonNullable<ImageItem["usedInShot"]>;
  assetId: string | undefined;
}): React.ReactElement | null => {
  const theme = useTheme();
  const { board } = useCanvasBoard(choice.storyboardId);
  const shot = board?.shots.find((candidate) => candidate.id === choice.shotId);
  if (!shot) {
    return null;
  }
  const current = Boolean(assetId) && shot.keyframe?.asset_id === assetId;
  return (
    <Box
      sx={{
        position: "absolute",
        top: SPACING.md,
        right: SPACING.md,
        px: SPACING.sm,
        py: SPACING.micro,
        borderRadius: BORDER_RADIUS.pill,
        bgcolor: current
          ? theme.vars.palette.success.main
          : theme.vars.palette.background.paper,
        color: current
          ? theme.vars.palette.success.contrastText
          : theme.vars.palette.text.primary
      }}
    >
      <Text size="smaller" weight={600} color="inherit">
        {`${current ? "In" : "Was in"} shot ${shot.index + 1}`}
      </Text>
    </Box>
  );
};

const ImageNodeView = ({ data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as ImageItem;
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const url = useMediaUrl(item.mediaKey);
  const { onResizeStart } = useResizeCommands();
  const setAside = item.status === "set_aside";
  const picked = item.status === "picked";
  // An image chosen for a shot says so in its own badge.
  const approved = item.status === "approved" && !item.usedInShot;
  const unsynced = isImageUnsynced(item);
  const rawUploadStatus = item.assetId ? undefined : item.uploadStatus;
  const isActivelyUploading =
    rawUploadStatus === "pending" && isImageUploadActive(item.id, item.mediaKey);
  const uploadStatus =
    rawUploadStatus === "pending" && !isActivelyUploading
      ? "failed"
      : rawUploadStatus;
  const showRetry = unsynced && !isActivelyUploading;

  return (
    <Box sx={{ position: "relative", width: "100%", height: "100%" }}>
      <NodeResizer
        isVisible={selected}
        keepAspectRatio
        minWidth={48}
        minHeight={48}
        onResizeStart={onResizeStart}
        lineStyle={{ borderColor: theme.vars.palette.primary.main }}
        handleStyle={RESIZE_HANDLE_STYLE}
      />
      <HiddenHandles />
      <Box
        sx={{
          width: "100%",
          height: "100%",
          overflow: "hidden",
          borderRadius: BORDER_RADIUS.sm,
          outline:
            picked || approved
              ? `3px solid ${theme.vars.palette.success.main}`
              : "none",
          outlineOffset: 3,
          opacity: setAside ? 0.32 : 1,
          filter: setAside ? "grayscale(0.9)" : "none",
          transition: `opacity ${MOTION.fast}, filter ${MOTION.fast}, outline-color ${MOTION.fast}`,
          ...reducedMotion({ transition: MOTION.none })
        }}
      >
        {url ? (
          <ResponsiveImage
            src={asResolvedMediaUrl(url) ?? ""}
            alt={item.caption ?? "Canvas image"}
            fit="cover"
            sx={{ width: "100%", height: "100%", pointerEvents: "none" }}
          />
        ) : item.assetId ? (
          <ResponsiveImage
            locator={assetLocator(item.assetId)}
            alt={item.caption ?? "Canvas image"}
            fit="cover"
            sx={{ width: "100%", height: "100%", pointerEvents: "none" }}
          />
        ) : (
          <FlexColumn
            sx={{
              width: "100%",
              height: "100%",
              alignItems: "center",
              justifyContent: "center",
              p: SPACING.md,
              bgcolor: theme.vars.palette.background.paper
            }}
          >
            <Text size="small" color="secondary" sx={{ textAlign: "center" }}>
              Local image unavailable
            </Text>
          </FlexColumn>
        )}
      </Box>
      {unsynced && (
        <FlexRow
          className="nodrag nopan"
          sx={{
            position: "absolute",
            bottom: SPACING.md,
            left: SPACING.md,
            alignItems: "center",
            gap: SPACING.xs
          }}
        >
          <StatusPill
            tone={
              uploadStatus === "failed"
                ? "failed"
                : uploadStatus === "pending"
                  ? "rendering"
                  : "warning"
            }
          >
            {uploadStatus === "failed"
              ? "Upload failed"
              : uploadStatus === "pending"
                ? "Uploading…"
                : "Local only"}
          </StatusPill>
          {showRetry && (
            <ToolbarIconButton
              icon={<RefreshIcon />}
              tooltip={
                item.uploadError
                  ? `Retry image upload (${item.uploadError})`
                  : "Retry image upload"
              }
              ariaLabel="Retry image upload"
              size="small"
              nodrag
              onClick={(event) => {
                event.stopPropagation();
                void retryImageUpload(store, item.id);
              }}
            />
          )}
        </FlexRow>
      )}
      {(picked || approved || setAside) && (
        <Box
          sx={{
            position: "absolute",
            top: SPACING.md,
            left: SPACING.md,
            px: SPACING.sm,
            py: SPACING.micro,
            borderRadius: BORDER_RADIUS.pill,
            bgcolor:
              picked || approved
                ? theme.vars.palette.success.main
                : theme.vars.palette.background.paper,
            color:
              picked || approved
                ? theme.vars.palette.success.contrastText
                : theme.vars.palette.text.primary
          }}
        >
          <Text size="smaller" weight={600} color="inherit">
            {approved ? "Approved" : picked ? "Picked" : "Set aside"}
          </Text>
        </Box>
      )}
      {item.usedInShot && (
        <ShotChoiceBadge choice={item.usedInShot} assetId={item.assetId} />
      )}
      {(item.caption || item.reason) && (
        <FlexColumn
          sx={{
            position: "absolute",
            top: "100%",
            left: 0,
            right: 0,
            pt: SPACING.sm,
            gap: SPACING.micro,
            opacity: setAside ? 0.5 : 1
          }}
        >
          {item.caption && (
            <Text size="small" color="secondary" lineClamp={2}>
              {item.caption}
            </Text>
          )}
          {item.reason && (
            <Text size="small" color={theme.vars.palette.success.main} lineClamp={3}>
              {`Why: ${item.reason}`}
            </Text>
          )}
        </FlexColumn>
      )}
    </Box>
  );
};

/* ----------------------------------------------------------- text, note */

interface EditableBodyProps {
  id: string;
  content: string;
  placeholder: string;
  fontSize: string;
}

const EditableBody = ({ id, content, placeholder, fontSize }: EditableBodyProps): React.ReactElement => {
  const store = useCreativeCanvasStoreApi();
  const editing = useCreativeCanvas((state) => state.editingId === id);
  const [draft, setDraft] = useState(content);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) {
      return;
    }
    setDraft(content);
    ref.current?.focus();
    ref.current?.select();
  }, [editing, content]);

  const finish = useCallback(() => {
    const state = store.getState();
    if (draft.trim() === "" && content === "") {
      state.setEditing(null);
      state.removeItems([id]);
      return;
    }
    if (draft !== content) {
      state.updateItem(id, { content: draft } as Partial<CanvasItem>);
    }
    state.setEditing(null);
  }, [draft, content, id, store]);

  const textSx = {
    fontSize,
    lineHeight: 1.45,
    fontFamily: "inherit",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word"
  } as const;

  if (editing) {
    return (
      <Box
        component="textarea"
        ref={ref}
        className="nodrag nowheel"
        value={draft}
        placeholder={placeholder}
        onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value)}
        onBlur={finish}
        onKeyDown={(event: React.KeyboardEvent) => {
          event.stopPropagation();
          if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
            finish();
          }
        }}
        rows={Math.max(1, draft.split("\n").length)}
        sx={{
          ...textSx,
          width: "100%",
          resize: "none",
          border: "none",
          outline: "none",
          background: "transparent",
          color: "inherit",
          p: 0,
          m: 0,
          overflow: "hidden",
          fieldSizing: "content"
        }}
      />
    );
  }
  return (
    <Box sx={{ ...textSx, minHeight: "1.45em", opacity: content ? 1 : 0.5 }}>
      {content || placeholder}
    </Box>
  );
};

const TextNodeView = ({ id, data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as TextItem;
  const theme = useTheme();
  const { onResizeStart } = useResizeCommands();
  return (
    <Box sx={{ width: "100%", color: theme.vars.palette.text.primary }}>
      <NodeResizer
        isVisible={selected}
        minWidth={80}
        onResizeStart={onResizeStart}
        lineStyle={{ borderColor: theme.vars.palette.primary.main }}
        handleStyle={RESIZE_HANDLE_STYLE}
      />
      <HiddenHandles />
      <EditableBody id={id} content={item.content} placeholder="Type something" fontSize="var(--fontSizeBig)" />
    </Box>
  );
};

const NoteNodeView = ({ id, data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as NoteItem;
  const theme = useTheme();
  const { onResizeStart } = useResizeCommands();
  const byAgent = item.createdBy === "agent";
  const parent = useCreativeCanvas((state) =>
    item.pin && item.parentId ? state.itemsById[item.parentId] : undefined
  );
  const line = pinLine(item, parent);
  return (
    <Box
      sx={{
        position: "relative",
        width: "100%",
        minHeight: "100%",
        p: SPACING.lg,
        borderRadius: BORDER_RADIUS.sm,
        bgcolor: byAgent ? theme.vars.palette.background.paper : theme.vars.palette.warning.light,
        // Black on amber in both themes: white would be too faint to read.
        color: byAgent ? theme.vars.palette.text.primary : theme.vars.palette.common.black,
        border: byAgent ? `1px solid ${theme.vars.palette.primary.main}` : "none",
        boxShadow: theme.shadows[4],
        boxSizing: "border-box"
      }}
    >
      {line && (
        <svg
          aria-hidden
          width={1}
          height={1}
          style={{ position: "absolute", top: 0, left: 0, overflow: "visible", pointerEvents: "none" }}
        >
          <line
            x1={line.from.x}
            y1={line.from.y}
            x2={line.to.x}
            y2={line.to.y}
            stroke={theme.vars.palette.warning.light}
            strokeWidth={2}
          />
          <circle
            data-testid="note-pin"
            cx={line.to.x}
            cy={line.to.y}
            r={6}
            fill={theme.vars.palette.warning.light}
            stroke={theme.vars.palette.common.black}
            strokeWidth={2}
          />
        </svg>
      )}
      {byAgent && (
        <Text size="smaller" weight={600} color={theme.vars.palette.primary.main} sx={{ mb: SPACING.xs }}>
          Agent
        </Text>
      )}
      <NodeResizer
        isVisible={selected}
        minWidth={120}
        minHeight={60}
        onResizeStart={onResizeStart}
        lineStyle={{ borderColor: theme.vars.palette.primary.main }}
        handleStyle={RESIZE_HANDLE_STYLE}
      />
      <HiddenHandles />
      <EditableBody id={id} content={item.content} placeholder={item.pin ? "What should change here?" : "Note"} fontSize="var(--fontSizeNormal)" />
    </Box>
  );
};

/* ---------------------------------------------------------------- frame */

const FrameNodeView = ({ id, data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as FrameItem;
  const theme = useTheme();
  const { onResizeStart } = useResizeCommands();
  const requests = useCreativeCanvas((state) => state.requests);
  const thread = useMemo(
    () => requests.filter((request) => request.frameId === id),
    [requests, id]
  );
  const followUps = thread.slice(1);

  return (
    <Box
      sx={{
        width: "100%",
        height: "100%",
        borderRadius: BORDER_RADIUS.lg,
        bgcolor: `rgb(${theme.vars.palette.common.onBackgroundChannel} / 0.035)`,
        border: `1px solid rgb(${theme.vars.palette.common.onBackgroundChannel} / ${selected ? 0.3 : 0.08})`,
        boxSizing: "border-box"
      }}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={160}
        minHeight={120}
        onResizeStart={onResizeStart}
        lineStyle={{ borderColor: "transparent" }}
        handleStyle={RESIZE_HANDLE_STYLE}
      />
      <HiddenHandles />
      <FlexColumn sx={{ px: SPACING.xl, pt: SPACING.lg, gap: SPACING.micro }}>
        <Text size="normal" weight={500} lineClamp={1} title={item.title}>
          {item.title || "Untitled group"}
        </Text>
        {followUps.length > 0 && (
          <Text size="smaller" color="secondary" lineClamp={1}>
            {`${followUps.length} follow-up${followUps.length > 1 ? "s" : ""} · latest: ${followUps[followUps.length - 1].prompt}`}
          </Text>
        )}
      </FlexColumn>
    </Box>
  );
};

/* ------------------------------------------------------------------ ink */

export const inkPath = (points: [number, number][]): string => {
  if (points.length === 0) {
    return "";
  }
  if (points.length < 3) {
    return `M ${points.map((p) => p.join(" ")).join(" L ")}`;
  }
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    d += ` Q ${x} ${y} ${(x + nx) / 2} ${(y + ny) / 2}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last[0]} ${last[1]}`;
  return d;
};

export const INK_WIDTH = 4;

const resolveInkStroke = (theme: Theme, color?: InkColor): string => {
  switch (color) {
    case "amber":
      return theme.vars.palette.warning.main;
    case "blue":
      return theme.vars.palette.primary.main;
    case "white":
      return theme.vars.palette.common.white;
    case "black":
      return theme.vars.palette.common.black;
    case "red":
    default:
      return theme.vars.palette.error.main;
  }
};

const WORDS_HINT = "What should change?";

const WORDS_POSITION: Record<WordsSide, React.CSSProperties> = {
  right: { left: `calc(100% + ${WORDS_GAP}px)`, top: "50%", transform: "translateY(-50%)" },
  left: { right: `calc(100% + ${WORDS_GAP}px)`, top: "50%", transform: "translateY(-50%)" },
  below: { top: `calc(100% + ${WORDS_GAP}px)`, left: "50%", transform: "translateX(-50%)" },
  above: { bottom: `calc(100% + ${WORDS_GAP}px)`, left: "50%", transform: "translateX(-50%)" }
};

const InkWordsActive = ({
  item,
  color,
  editing
}: {
  item: InkItem;
  color: string;
  editing: boolean;
}): React.ReactElement => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  // strokeWordsBox only depends on parent dimensions and sibling strokes on the
  // same parent, not on unrelated item drag positions.
  const structureVersion = useCreativeCanvas((state) => state.structureVersion);
  const parentWidth = useCreativeCanvas((state) =>
    item.parentId ? state.itemsById[item.parentId]?.width : undefined
  );
  const parentHeight = useCreativeCanvas((state) =>
    item.parentId ? state.itemsById[item.parentId]?.height : undefined
  );
  const side = useMemo(() => {
    void structureVersion;
    void parentWidth;
    void parentHeight;
    return strokeWordsBox(item, store.getState().items).side;
  }, [item, structureVersion, parentWidth, parentHeight, store]);
  const [draft, setDraft] = useState(item.text ?? "");
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) {
      return;
    }
    setDraft(item.text ?? "");
    ref.current?.focus();
    ref.current?.select();
  }, [editing, item.text]);

  const commit = (): void => {
    const text = draft.trim();
    if (text !== (item.text ?? "")) {
      store.getState().updateItem(item.id, { text: text || undefined } as Partial<CanvasItem>);
    }
    // The next stroke may already have opened its own words.
    if (store.getState().editingId === item.id) {
      store.getState().setEditing(null);
    }
  };
  return (
    <FlexRow
      className="nodrag nopan"
      onDoubleClick={(event: React.MouseEvent) => {
        event.stopPropagation();
        store.getState().setEditing(item.id);
      }}
      sx={{
        position: "absolute",
        ...WORDS_POSITION[side],
        height: WORDS_HEIGHT,
        alignItems: "center",
        boxSizing: "border-box",
        px: SPACING.sm,
        borderRadius: BORDER_RADIUS.sm,
        pointerEvents: "all",
        whiteSpace: "nowrap",
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${color}`,
        color: theme.vars.palette.text.primary
      }}
    >
      {editing ? (
        <Box
          component="input"
          ref={ref}
          aria-label="Words for this stroke"
          value={draft}
          size={Math.max(draft.length, draft ? 1 : WORDS_HINT.length)}
          placeholder={WORDS_HINT}
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event: React.KeyboardEvent) => {
            event.stopPropagation();
            if (event.key === "Enter" || event.key === "Escape") {
              commit();
              if (event.key === "Escape") {
                store.getState().setTool("select");
              }
            }
          }}
          sx={{
            border: "none",
            outline: "none",
            background: "transparent",
            color: "inherit",
            font: "inherit",
            p: SPACING.none,
            fontSize: "var(--fontSizeSmall)",
            fontWeight: 500,
            fieldSizing: "content",
            "&::placeholder": { color: theme.vars.palette.text.secondary, opacity: 1, fontWeight: 400 }
          }}
        />
      ) : (
        <Text size="small" weight={500} color="inherit">
          {item.text}
        </Text>
      )}
    </FlexRow>
  );
};

/** The words of a stroke, beside it. Open right after the stroke is drawn. */
const InkWords = ({ item, color }: { item: InkItem; color: string }): React.ReactElement | null => {
  const editing = useCreativeCanvas((state) => state.editingId === item.id);
  if (!editing && !item.text) {
    return null;
  }
  return <InkWordsActive item={item} color={color} editing={editing} />;
};

const InkNodeView = ({ data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as InkItem;
  const theme = useTheme();
  const d = useMemo(() => inkPath(item.points), [item.points]);
  const strokeColor = resolveInkStroke(theme, item.color);
  return (
    <Box sx={{ position: "relative", width: item.width, height: item.height }}>
    <svg
      width={item.width}
      height={item.height}
      style={{ overflow: "visible", display: "block" }}
    >
      {selected && (
        <path
          d={d}
          fill="none"
          stroke={theme.vars.palette.primary.main}
          strokeWidth={INK_WIDTH + 6}
          strokeOpacity={0.35}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      <path
        d={d}
        pathLength={1}
        fill="none"
        stroke={strokeColor}
        strokeWidth={INK_WIDTH}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ pointerEvents: "visibleStroke", cursor: "pointer" }}
      />
    </svg>
    <InkWords item={item} color={strokeColor} />
    </Box>
  );
};

/* ----------------------------------------------------------------- slot */

const SlotNodeView = ({ id, data }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as SlotItem;
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  return (
    <Box
      sx={{
        position: "relative",
        width: "100%",
        height: "100%",
        borderRadius: BORDER_RADIUS.sm,
        overflow: "hidden",
        bgcolor: theme.vars.palette.background.paper
      }}
    >
      <HiddenHandles />
      {item.error ? (
        <FlexColumn
          sx={{
            width: "100%",
            height: "100%",
            alignItems: "center",
            justifyContent: "center",
            p: SPACING.sm,
            boxSizing: "border-box"
          }}
        >
          <ErrorBanner
            compact
            className="nodrag nopan"
            report={{
              source: "provider-call",
              summary: "Canvas image generation failed",
              errorText: item.error
            }}
            onRetry={(event) => {
              event.stopPropagation();
              retrySlot(store, id);
            }}
            retryLabel="Retry"
            onDismiss={() => store.getState().removeItems([id])}
            sx={{ width: "100%" }}
          >
            {item.error}
          </ErrorBanner>
        </FlexColumn>
      ) : (
        <>
          <MagicGenerationFill borderRadius={BORDER_RADIUS.sm} />
          <Box
            className="nodrag nopan"
            sx={{ position: "absolute", top: SPACING.xs, right: SPACING.xs }}
          >
            <ToolbarIconButton
              icon={<CloseIcon />}
              tooltip="Cancel generation"
              size="small"
              nodrag
              onClick={(event) => {
                event.stopPropagation();
                cancelSlotGeneration(id);
                store.getState().removeItems([id]);
              }}
            />
          </Box>
          <Text
            size="smaller"
            color="secondary"
            sx={{ position: "absolute", bottom: SPACING.md, left: SPACING.md }}
          >
            {`Take ${String.fromCharCode(65 + item.index)}`}
          </Text>
        </>
      )}
    </Box>
  );
};

export const canvasNodeTypes = {
  image: memo(ImageNodeView),
  svg: SvgNodeView,
  text: memo(TextNodeView),
  note: memo(NoteNodeView),
  frame: memo(FrameNodeView),
  ink: memo(InkNodeView),
  slot: memo(SlotNodeView),
  linked: LinkedNodeView,
  "storyboard-strip": StoryboardStripNode,
  "storyboard-shot": StoryboardShotNode,
  take: TakeNode
};
