/**
 * Canvas items and `ItemSpec` registry for `@nodetool-ai/canvas-stage`.
 * Items carry no ports, headers or run buttons: an image is just the image,
 * text is just text. Annotation arrows compute their path from item bounds in
 * the raised `edges` slot.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useStageItems,
  type CanvasPoint,
  type ItemRenderContext,
  type ItemSpec,
  type Rect,
  type ResizeHandle,
  type StageItem,
  type StageItemsContextValue
} from "@nodetool-ai/canvas-stage";
import { useTheme, type Theme } from "@mui/material/styles";
import CloseIcon from "@mui/icons-material/CloseOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { retryImageUpload } from "./commands";
import { retrySlot } from "./generation";
import { isImageUploadActive } from "./imageUploadState";
import {
  INK_WIDTH,
  hitTestInkStroke as hitTestInkCurve,
  inkPath
} from "@nodetool-ai/canvas-core/inkCurve";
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

export { INK_WIDTH, inkPath };

export type CanvasNodeData = { item: CanvasItem };
export interface CanvasNodeProps {
  readonly id: string;
  readonly data: CanvasNodeData;
  readonly selected?: boolean;
  readonly focused?: boolean;
}

const useOptionalStageItems = (): StageItemsContextValue | null => {
  try {
    return useStageItems();
  } catch {
    return null;
  }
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

const ImageNodeView = ({ data }: CanvasNodeProps): React.ReactElement => {
  const item = data.item as ImageItem;
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const url = useMediaUrl(item.mediaKey);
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
          data-stage-interactive="drag select"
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
        data-stage-interactive="drag select wheel keys"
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

const TextNodeView = ({ id, data }: CanvasNodeProps): React.ReactElement => {
  const item = data.item as TextItem;
  const theme = useTheme();
  return (
    <Box sx={{ width: "100%", color: theme.vars.palette.text.primary }}>
      <EditableBody id={id} content={item.content} placeholder="Type something" fontSize="var(--fontSizeBig)" />
    </Box>
  );
};

const NoteNodeView = ({ id, data }: CanvasNodeProps): React.ReactElement => {
  const item = data.item as NoteItem;
  const theme = useTheme();
  const byAgent = item.createdBy === "agent";
  const stageItems = useOptionalStageItems();
  const storeParent = useCreativeCanvas((state) =>
    item.pin && item.parentId ? state.itemsById[item.parentId] : undefined
  );
  const stageParent =
    item.pin && item.parentId ? stageItems?.itemsById.get(item.parentId) : undefined;
  const parent =
    stageParent && storeParent
      ? {
          ...storeParent,
          x: stageParent.x,
          y: stageParent.y,
          width: stageParent.width,
          height: stageParent.height
        }
      : stageParent
        ? ({
            ...(stageParent.data as CanvasItem),
            x: stageParent.x,
            y: stageParent.y,
            width: stageParent.width,
            height: stageParent.height
          } as CanvasItem)
        : storeParent;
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
      <EditableBody id={id} content={item.content} placeholder={item.pin ? "What should change here?" : "Note"} fontSize="var(--fontSizeNormal)" />
    </Box>
  );
};

/* ---------------------------------------------------------------- frame */

const FrameNodeView = ({ id, data, selected }: CanvasNodeProps): React.ReactElement => {
  const item = data.item as FrameItem;
  const theme = useTheme();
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
      data-stage-interactive="drag"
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

const InkNodeView = ({ data, selected, focused }: CanvasNodeProps): React.ReactElement => {
  const item = data.item as InkItem;
  const theme = useTheme();
  const d = useMemo(() => inkPath(item.points), [item.points]);
  const strokeColor = resolveInkStroke(theme, item.color);
  return (
    <Box sx={{ position: "relative", width: item.width, height: item.height, pointerEvents: "none" }}>
    <svg
      width={item.width}
      height={item.height}
      style={{ overflow: "visible", display: "block", pointerEvents: "none" }}
    >
      {selected && (
        <path
          data-ink-selection-stroke="true"
          d={d}
          fill="none"
          stroke={theme.vars.palette.primary.main}
          strokeWidth={INK_WIDTH + 6}
          strokeOpacity={0.35}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {focused && !selected && (
        <path
          data-ink-focus-stroke="true"
          d={d}
          fill="none"
          stroke={theme.vars.palette.primary.main}
          strokeWidth={INK_WIDTH + 8}
          strokeOpacity={0.65}
          strokeDasharray="6 4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      <path
        className="nt-stage-stroke-path"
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

const SlotNodeView = ({ id, data }: CanvasNodeProps): React.ReactElement => {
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
          <Box data-stage-interactive="drag select" sx={{ width: "100%" }}>
            <ErrorBanner
              compact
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
          </Box>
        </FlexColumn>
      ) : (
        <>
          <MagicGenerationFill borderRadius={BORDER_RADIUS.sm} />
          <Box
            data-stage-interactive="drag select"
            sx={{ position: "absolute", top: SPACING.xs, right: SPACING.xs }}
          >
            <ToolbarIconButton
              icon={<CloseIcon />}
              tooltip="Cancel generation"
              size="small"
              nodrag
              onClick={(event) => {
                event.stopPropagation();
                store.getState().slotJobs.cancel(id);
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

/* ----------------------------------------------------- ItemSpec registry */

const ALL_HANDLES: readonly ResizeHandle[] = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];
const HORIZONTAL_HANDLES: readonly ResizeHandle[] = ["e", "w"];

/** Agent items land one after another, once the cursor has reached them. */
const FRESH_LEAD_MS = 200;
const FRESH_STAGGER_MS = 90;
const FRESH_STAGGER_MAX = 8;

const freshDelayStyle = (order: number): React.CSSProperties =>
  ({
    "--fresh-delay": `${FRESH_LEAD_MS + Math.min(order, FRESH_STAGGER_MAX) * FRESH_STAGGER_MS}ms`
  }) as React.CSSProperties;

const hitTestInkStroke = (
  item: StageItem<CanvasItem>,
  point: CanvasPoint,
  absRect: Rect,
  zoom: number
): boolean => {
  const ink = item.data as InkItem;
  return hitTestInkCurve(
    ink.points,
    { x: point.x - absRect.x, y: point.y - absRect.y },
    INK_WIDTH,
    zoom
  );
};

export interface CreativeCanvasSpecMeta {
  readonly freshItems: Readonly<Record<string, number>>;
}

/**
 * Persistent item wrapper that toggles the agent entrance-animation class and
 * delay style in place without changing the React element hierarchy, so
 * expiring freshness never remounts editors or wipes unsaved local drafts.
 */
const CanvasItemFrame = ({
  id,
  fullHeight,
  isInk,
  metaRef,
  children
}: {
  readonly id: string;
  readonly fullHeight: boolean;
  readonly isInk: boolean;
  readonly metaRef?: React.RefObject<CreativeCanvasSpecMeta>;
  readonly children: React.ReactNode;
}): React.ReactElement => {
  const storeFreshOrder = useCreativeCanvas((state) => state.freshItems[id]);
  const freshOrder = metaRef ? (storeFreshOrder ?? metaRef.current?.freshItems[id]) : storeFreshOrder;
  return (
    <Box
      className={freshOrder !== undefined ? "agent-fresh" : undefined}
      style={freshOrder !== undefined ? freshDelayStyle(freshOrder) : undefined}
      sx={{
        width: "100%",
        ...(fullHeight ? { height: "100%" } : undefined),
        ...(isInk ? { pointerEvents: "none" } : undefined)
      }}
    >
      {children}
    </Box>
  );
};

const wrapCanvasItemRender = (
  Component: React.ComponentType<CanvasNodeProps>,
  metaRef: React.RefObject<CreativeCanvasSpecMeta> | undefined,
  fullHeight: boolean
) =>
  (ctx: ItemRenderContext<CanvasItem>): React.ReactElement => {
    const { item, selected, focused } = ctx;
    const dataItem = item.data;
    const mergedItem =
      dataItem.x === item.x &&
      dataItem.y === item.y &&
      dataItem.width === item.width &&
      dataItem.height === item.height
        ? dataItem
        : { ...dataItem, x: item.x, y: item.y, width: item.width, height: item.height };

    return (
      <CanvasItemFrame
        id={item.id}
        fullHeight={fullHeight}
        isInk={mergedItem.type === "ink"}
        metaRef={metaRef}
      >
        <Component
          id={item.id}
          data={{ item: mergedItem }}
          selected={selected}
          focused={focused}
        />
      </CanvasItemFrame>
    );
  };

/**
 * Builds the 11 NodeTool `ItemSpec` registrations for `<CanvasStage>`.
 * The spec map is referentially stable while per-item freshness animation
 * state is read inside `CanvasItemFrame` without altering the DOM hierarchy.
 */
export const createCreativeCanvasSpecs = (
  metaRef?: React.RefObject<CreativeCanvasSpecMeta>
): ReadonlyMap<string, ItemSpec<CanvasItem>> =>
  new Map<string, ItemSpec<CanvasItem>>([
    [
      "image",
      {
        type: "image",
        resize: {
          handles: ALL_HANDLES,
          keepAspect: true,
          min: { width: 48, height: 48 }
        },
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes.image, metaRef, true)
      }
    ],
    [
      "svg",
      {
        type: "svg",
        resize: {
          handles: ALL_HANDLES,
          min: { width: 120, height: 90 }
        },
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes.svg, metaRef, true)
      }
    ],
    [
      "text",
      {
        type: "text",
        autoHeight: true,
        minHeight: 32,
        resize: {
          handles: HORIZONTAL_HANDLES,
          axis: "x",
          min: { width: 80 }
        },
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes.text, metaRef, false)
      }
    ],
    [
      "note",
      {
        type: "note",
        autoHeight: true,
        minHeight: 60,
        resize: {
          handles: HORIZONTAL_HANDLES,
          axis: "x",
          min: { width: 120 }
        },
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes.note, metaRef, false)
      }
    ],
    [
      "frame",
      {
        type: "frame",
        carriesContained: true,
        resize: {
          handles: ALL_HANDLES,
          min: { width: 160, height: 120 }
        },
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes.frame, metaRef, true)
      }
    ],
    [
      "ink",
      {
        type: "ink",
        canCull: () => false,
        hitTest: hitTestInkStroke,
        render: wrapCanvasItemRender(canvasNodeTypes.ink, metaRef, false)
      }
    ],
    [
      "slot",
      {
        type: "slot",
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes.slot, metaRef, true)
      }
    ],
    [
      "linked",
      {
        type: "linked",
        resize: {
          handles: ALL_HANDLES,
          min: { width: 120, height: 80 }
        },
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes.linked, metaRef, true)
      }
    ],
    [
      "storyboard-strip",
      {
        type: "storyboard-strip",
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes["storyboard-strip"], metaRef, true)
      }
    ],
    [
      "storyboard-shot",
      {
        type: "storyboard-shot",
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes["storyboard-shot"], metaRef, true)
      }
    ],
    [
      "take",
      {
        type: "take",
        autoHeight: true,
        minHeight: 200,
        canCull: () => false,
        render: wrapCanvasItemRender(canvasNodeTypes.take, metaRef, false)
      }
    ]
  ]);
