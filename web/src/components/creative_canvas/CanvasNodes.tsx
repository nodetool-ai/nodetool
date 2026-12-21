/**
 * Canvas items as React Flow nodes. Items carry no ports, headers or run
 * buttons: an image is just the image, text is just text. Hidden handles exist
 * only so annotation arrows can attach; the arrow path is computed from the
 * item bounds.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import { useTheme, type Theme } from "@mui/material/styles";
import RefreshIcon from "@mui/icons-material/Refresh";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { retrySlot } from "./generation";
import { useMediaUrl } from "./mediaStore";
import { LinkedNodeView } from "./LinkedNodeView";
import { SvgNodeView } from "./SvgNodeView";
import { StoryboardShotNode } from "./StoryboardShotNode";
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
import {
  BORDER_RADIUS,
  Box,
  FlexColumn,
  MagicGenerationFill,
  MOTION,
  ResponsiveImage,
  SPACING,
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

const ImageNodeView = ({ id, data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as ImageItem;
  const theme = useTheme();
  const url = useMediaUrl(item.mediaKey);
  const { onResizeStart } = useResizeCommands();
  const setAside = item.status === "set_aside";
  const picked = item.status === "picked";
  const approved = item.status === "approved";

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
          transition: MOTION.all,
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
          <Box sx={{ width: "100%", height: "100%", bgcolor: theme.vars.palette.grey[800] }} />
        )}
      </Box>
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
                : theme.vars.palette.grey[700],
            color:
              picked || approved
                ? theme.vars.palette.success.contrastText
                : theme.vars.palette.text.primary
          }}
        >
          <Text size="smaller" weight={600} color="inherit">
            {approved ? (item.usedInShot ? "In shot" : "Approved") : picked ? "Picked" : "Set aside"}
          </Text>
        </Box>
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
    if (editing) {
      setDraft(content);
      requestAnimationFrame(() => {
        ref.current?.focus();
        ref.current?.select();
      });
    }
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
  return (
    <Box
      sx={{
        width: "100%",
        minHeight: "100%",
        p: SPACING.lg,
        borderRadius: BORDER_RADIUS.sm,
        bgcolor: byAgent ? theme.vars.palette.background.paper : theme.vars.palette.warning.light,
        color: byAgent ? theme.vars.palette.text.primary : theme.vars.palette.warning.contrastText,
        border: byAgent ? `1px solid ${theme.vars.palette.primary.main}` : "none",
        boxShadow: theme.shadows[4],
        boxSizing: "border-box"
      }}
    >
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
      <EditableBody id={id} content={item.content} placeholder="Note" fontSize="var(--fontSizeNormal)" />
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

const InkNodeView = ({ data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as InkItem;
  const theme = useTheme();
  const d = inkPath(item.points);
  const strokeColor = resolveInkStroke(theme, item.color);
  return (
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
        bgcolor: theme.vars.palette.grey[900]
      }}
    >
      <HiddenHandles />
      {item.error ? (
        <FlexColumn
          sx={{ width: "100%", height: "100%", alignItems: "center", justifyContent: "center", gap: SPACING.md, p: SPACING.lg }}
        >
          <Text size="small" color="error" sx={{ textAlign: "center" }}>
            {item.error}
          </Text>
          <ToolbarIconButton
            icon={<RefreshIcon />}
            tooltip="Retry this one"
            nodrag
            onClick={() => retrySlot(store, id)}
          />
        </FlexColumn>
      ) : (
        <>
          <MagicGenerationFill borderRadius={BORDER_RADIUS.sm} />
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
  "storyboard-shot": StoryboardShotNode
};
