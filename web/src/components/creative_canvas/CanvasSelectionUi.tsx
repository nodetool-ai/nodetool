/**
 * The contextual UI that follows a selection: a small action bar above it and
 * the prompt composer below it. Actions depend on what is selected. Nothing
 * runs until the person chooses an action that states its output count.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NodeToolbar, Position, useViewport } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import BlockIcon from "@mui/icons-material/Block";
import BrushIcon from "@mui/icons-material/Brush";
import CompareIcon from "@mui/icons-material/Compare";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import MergeTypeIcon from "@mui/icons-material/MergeType";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import SelectAllIcon from "@mui/icons-material/SelectAll";
import ShuffleIcon from "@mui/icons-material/Shuffle";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { CanvasAgentAlerts, CanvasAgentStatus } from "./CanvasAgentOverlay";
import { CanvasViewPreview } from "./CanvasViewPreview";
import { askAgent } from "./agentView";
import { TAG_HEIGHT } from "./canvasCapture";
import { collectRemarks, resolveShotInfo, tagOf } from "./canvasRemarks";
import {
  CAPTION_SPACE,
  absoluteRect,
  bestComposerPlace,
  boundsOf,
  composerPlaces,
  type Rect
} from "./layout";
import { canMakeStoryboardFromSelection } from "./beatsToShots";
import {
  compareSelection,
  containingFrame,
  groupSelection,
  makeStoryboardFromSelection,
  setDecision
} from "./commands";
import { openLinkedItemInTab } from "./LinkedNodeView";
import { isThreadBusy } from "./useAgentActivity";
import { isInlineEditableLinked, isVisualLinked } from "./linkedEdits";
import { useMediaUrl } from "./mediaStore";
import { UseInShotDialog } from "./UseInShotDialog";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { getErrorMessage } from "../../utils/errorHandling";
import { isModelSelected } from "@nodetool-ai/protocol";
import {
  REFERENCE_ROLES,
  type CanvasItem,
  type ImageItem,
  type LinkedItem,
  type ReferenceRole,
  type StoryboardShotItem,
  type SvgItem
} from "./types";
import {
  BORDER_RADIUS,
  Box,
  Divider,
  FlexColumn,
  FlexRow,
  FloatingToolbar,
  ResponsiveImage,
  SPACING,
  Text,
  ToolbarIconButton,
  Z_INDEX,
  getSpacingPx
} from "../ui_primitives";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { assetLocator } from "../../utils/mediaRef";
import useGlobalChatStore, { useThreadRuntime } from "../../stores/GlobalChatStore";
import useThreadModel from "../../hooks/chat/useThreadModel";
import { useInStudio } from "../../studio/StudioContext";
import ModelChip from "../chat/composer/ModelChip";

const DEFAULT_ROLES: ReferenceRole[] = ["subject", "style", "lighting", "composition"];

const openStoryboardItemInTab = (item: StoryboardShotItem): void => {
  const board = useStoryboardStore.getState().boards[item.storyboardId];
  useWorkspaceTabsStore.getState().openTab({
    type: "storyboard",
    ref: item.storyboardId,
    mode: "edit",
    title: board?.title || "Storyboard"
  });
};

const usableSelection = (items: CanvasItem[], ids: string[]): CanvasItem[] =>
  items.filter(
    (item) =>
      ids.includes(item.id) &&
      (item.type === "image" ||
        item.type === "svg" ||
        item.type === "storyboard-shot" ||
        item.type === "linked" ||
        item.type === "text" ||
        item.type === "note")
  );

/* ----------------------------------------------------------- action bar */

interface SelectionBarProps {
  onOpenComposer: (prefill?: { prompt: string; count: number }) => void;
}

export const SelectionBar = ({ onOpenComposer }: SelectionBarProps): React.ReactElement | null => {
  const store = useCreativeCanvasStoreApi();
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const items = useCreativeCanvas((state) => state.items);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const tool = useCreativeCanvas((state) => state.tool);
  const editingId = useCreativeCanvas((state) => state.editingId);
  const [useInShotImage, setUseInShotImage] = useState<ImageItem | null>(null);
  const [makingStoryboard, setMakingStoryboard] = useState(false);

  const selected = useMemo(
    () => items.filter((item) => selectedIds.includes(item.id)),
    [items, selectedIds]
  );
  const single = selected.length === 1 ? selected[0] : undefined;
  const canMakeStoryboard = useMemo(
    () =>
      (selected.length > 1 || single?.type === "frame") &&
      canMakeStoryboardFromSelection({ items, relationships }, selectedIds),
    [selected.length, single?.type, items, relationships, selectedIds]
  );
  const visibleIds = selected.filter((item) => item.type !== "ink").map((item) => item.id);
  if (visibleIds.length === 0 || tool !== "select" || editingId) {
    return useInShotImage ? (
      <UseInShotDialog
        open
        image={useInShotImage}
        onClose={() => setUseInShotImage(null)}
      />
    ) : null;
  }

  const visualItems = selected.filter(
    (item): item is ImageItem | StoryboardShotItem =>
      item.type === "image" || item.type === "storyboard-shot"
  );
  const decidable = selected.filter(
    (item): item is ImageItem | LinkedItem | SvgItem =>
      item.type === "image" || item.type === "linked" || item.type === "svg"
  );
  const texts = selected.filter((item) => item.type === "text" || item.type === "note");
  const allVisual = visualItems.length === selected.length;
  const allDecidable = decidable.length === selected.length;
  const picked =
    decidable.length > 0 && decidable.every((item) => item.status === "picked");
  const setAside =
    decidable.length > 0 && decidable.every((item) => item.status === "set_aside");

  const handleMakeStoryboard = (): void => {
    if (makingStoryboard) {
      return;
    }
    setMakingStoryboard(true);
    void makeStoryboardFromSelection(store)
      .catch((err: unknown) => {
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: getErrorMessage(err, "Could not create storyboard")
        });
      })
      .finally(() => {
        setMakingStoryboard(false);
      });
  };

  const vary = (): void => {
    if (single) {
      askAgent(
        store,
        `Create 3 variations of item ${tagOf(store.getState(), single.id)}. Keep the subject consistent and place the 3 results beside it on the canvas with short captions explaining how each differs.`
      );
    }
  };
  const illustrate = (): void => {
    askAgent(
      store,
      `Illustrate the text in item ${tagOf(store.getState(), texts[0].id)} as 3 image options and place them beside it on the canvas with short captions.`
    );
  };

  return (
    <>
      <NodeToolbar nodeId={visibleIds} isVisible position={Position.Top} offset={TAG_HEIGHT + 8}>
      <FloatingToolbar aria-label="Selection actions" className="nodrag nopan">
        <ToolbarIconButton
          icon={<AutoAwesomeIcon />}
          tooltip="Ask"
          shortcut={["Enter"]}
          variant="primary"
          onClick={() => onOpenComposer()}
        />
        {single?.type === "linked" && (
          <>
            <ToolbarIconButton
              icon={<EditOutlinedIcon />}
              tooltip={isInlineEditableLinked(single) ? "Edit inline" : "Edit with AI"}
              onClick={() => {
                if (isInlineEditableLinked(single)) {
                  store.getState().setEditing(single.id);
                } else {
                  onOpenComposer({
                    prompt: `Edit this ${single.kind} (${single.title ?? single.refId}): `,
                    count: 1
                  });
                }
              }}
            />
            {isVisualLinked(single) && (
              <ToolbarIconButton icon={<ShuffleIcon />} tooltip="Vary · 3 stills" onClick={vary} />
            )}
            <ToolbarIconButton
              icon={<BrushIcon />}
              tooltip="Mark up"
              shortcut={["P"]}
              onClick={() => store.getState().setTool("pen")}
            />
            <ToolbarIconButton
              icon={<OpenInNewIcon />}
              tooltip="Open in tab"
              onClick={() => openLinkedItemInTab(single)}
            />
          </>
        )}
        {(single?.type === "image" || single?.type === "storyboard-shot") && (
          <ToolbarIconButton icon={<ShuffleIcon />} tooltip="Vary · 3 stills" onClick={vary} />
        )}
        {single && (single.type === "text" || single.type === "note") && (
          <>
            <ToolbarIconButton
              icon={<ImageOutlinedIcon />}
              tooltip="Illustrate · 3 stills"
              onClick={illustrate}
            />
            <ToolbarIconButton
              icon={<EditOutlinedIcon />}
              tooltip="Edit text"
              onClick={() => store.getState().setEditing(single.id)}
            />
          </>
        )}
        {visualItems.length >= 2 && allVisual && (
          <>
            <ToolbarIconButton
              icon={<MergeTypeIcon />}
              tooltip="Combine · 1 still"
              onClick={() => onOpenComposer({ prompt: "Combine these", count: 1 })}
            />
            <ToolbarIconButton
              icon={<CompareIcon />}
              tooltip="Compare side by side"
              onClick={() => compareSelection(store)}
            />
          </>
        )}
        {decidable.length > 0 && allDecidable && (
          <>
            <Divider orientation="vertical" flexItem />
            <ToolbarIconButton
              icon={<CheckCircleOutlineIcon />}
              tooltip={picked ? "Unpick" : "Pick this take"}
              active={picked}
              shortcut={["K"]}
              onClick={() => setDecision(store, decidable.map((item) => item.id), "picked")}
            />
            <ToolbarIconButton
              icon={<BlockIcon />}
              tooltip={setAside ? "Bring back" : "Set aside"}
              active={setAside}
              shortcut={["X"]}
              onClick={() => setDecision(store, decidable.map((item) => item.id), "set_aside")}
            />
          </>
        )}
        {single?.type === "image" && (
          <>
            <ToolbarIconButton
              icon={<BrushIcon />}
              tooltip="Mark up"
              shortcut={["P"]}
              onClick={() => store.getState().setTool("pen")}
            />
            <ToolbarIconButton
              icon={<MovieOutlinedIcon />}
              tooltip="Use in shot"
              disabled={!single.assetId && !single.mediaKey}
              onClick={() => setUseInShotImage(single)}
            />
          </>
        )}
        {single?.type === "svg" && (
          <ToolbarIconButton
            icon={<BrushIcon />}
            tooltip="Mark up"
            shortcut={["P"]}
            onClick={() => store.getState().setTool("pen")}
          />
        )}
        {single?.type === "storyboard-shot" && (
          <>
            <ToolbarIconButton
              icon={<BrushIcon />}
              tooltip="Mark up"
              shortcut={["P"]}
              onClick={() => store.getState().setTool("pen")}
            />
            <ToolbarIconButton
              icon={<OpenInNewIcon />}
              tooltip="Open in storyboard"
              onClick={() => openStoryboardItemInTab(single)}
            />
          </>
        )}
        <Divider orientation="vertical" flexItem />
        {canMakeStoryboard && (
          <ToolbarIconButton
            icon={<MovieOutlinedIcon />}
            tooltip={makingStoryboard ? "Making storyboard…" : "Make storyboard"}
            disabled={makingStoryboard}
            onClick={handleMakeStoryboard}
          />
        )}
        {selected.length > 1 && (
          <ToolbarIconButton
            icon={<SelectAllIcon />}
            tooltip="Group"
            shortcut={["G"]}
            onClick={() => groupSelection(store)}
          />
        )}
        <ToolbarIconButton
          icon={<DeleteOutlineIcon />}
          tooltip="Delete"
          shortcut={["Delete"]}
          onClick={() => store.getState().removeItems(selectedIds)}
        />
      </FloatingToolbar>
      {(single?.type === "image" || single?.type === "svg") &&
        single.status === "picked" && <ReasonField item={single} />}
      </NodeToolbar>
      {useInShotImage && (
        <UseInShotDialog
          open
          image={useInShotImage}
          onClose={() => setUseInShotImage(null)}
        />
      )}
    </>
  );
};

const ReasonField = ({
  item
}: {
  item: ImageItem | SvgItem;
}): React.ReactElement => {
  const store = useCreativeCanvasStoreApi();
  const theme = useTheme();
  const [draft, setDraft] = useState(item.reason ?? "");
  useEffect(() => setDraft(item.reason ?? ""), [item.reason]);
  const commit = (): void => {
    if (draft !== (item.reason ?? "")) {
      store.getState().updateItem(item.id, { reason: draft || undefined } as Partial<CanvasItem>);
    }
  };
  return (
    <Box
      component="input"
      className="nodrag nopan"
      value={draft}
      placeholder="Why this one? (optional)"
      onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event: React.KeyboardEvent) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          commit();
          (event.target as HTMLInputElement).blur();
        }
      }}
      sx={{
        display: "block",
        mt: SPACING.xs,
        width: "100%",
        boxSizing: "border-box",
        px: SPACING.md,
        py: SPACING.sm,
        border: `1px solid ${theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        bgcolor: theme.vars.palette.background.paper,
        color: theme.vars.palette.text.primary,
        font: "inherit",
        fontSize: "var(--fontSizeSmall)",
        outline: "none"
      }}
    />
  );
};

/* ------------------------------------------------------------- composer */

const InputChip = ({
  item,
  role,
  onCycle
}: {
  item: CanvasItem;
  role: ReferenceRole;
  onCycle: () => void;
}): React.ReactElement => {
  const theme = useTheme();
  // The same number as on the canvas, so both name one picture one way.
  const tag = useCreativeCanvas((state) => state.tags[item.id]);
  const url = useMediaUrl(item.type === "image" ? item.mediaKey : undefined);
  const storyboardBoard = useStoryboardStore((state) =>
    item.type === "storyboard-shot" ? state.boards[item.storyboardId] : undefined
  );
  const shotInfo = useMemo(
    () => (item.type === "storyboard-shot" ? resolveShotInfo(storyboardBoard, item) : null),
    [storyboardBoard, item]
  );
  const isLinkedImage =
    item.type === "linked" &&
    item.kind === "asset" &&
    Boolean(item.contentType?.startsWith("image/"));
  const hasVisualFill = item.type === "image" || isLinkedImage || Boolean(shotInfo?.locator);
  return (
    <FlexColumn sx={{ alignItems: "center", gap: SPACING.xs, width: 64 }}>
      <Box
        title={shotInfo?.label}
        sx={{
          position: "relative",
          width: 56,
          height: 56,
          borderRadius: BORDER_RADIUS.sm,
          overflow: "hidden",
          bgcolor: theme.vars.palette.grey[800],
          p: hasVisualFill ? 0 : SPACING.xs,
          pt: hasVisualFill ? 0 : SPACING.xl,
          boxSizing: "border-box"
        }}
      >
        {url ? (
          <ResponsiveImage src={asResolvedMediaUrl(url) ?? ""} alt="" fit="cover" sx={{ width: "100%", height: "100%" }} />
        ) : item.type === "image" && item.assetId ? (
          <ResponsiveImage locator={assetLocator(item.assetId)} alt="" fit="cover" sx={{ width: "100%", height: "100%" }} />
        ) : isLinkedImage && item.type === "linked" ? (
          <ResponsiveImage locator={assetLocator(item.refId)} alt="" fit="cover" sx={{ width: "100%", height: "100%" }} />
        ) : shotInfo?.locator ? (
          <ResponsiveImage
            locator={shotInfo.locator}
            preferThumbnail
            alt={shotInfo.label}
            fit="cover"
            sx={{ width: "100%", height: "100%" }}
          />
        ) : (
          <Text size="smaller" lineClamp={3}>
            {shotInfo
              ? shotInfo.label
              : item.type === "svg"
                ? (item.title?.trim() || "Vector")
                : "content" in item
                  ? item.content
                  : item.type === "linked"
                    ? (item.title ?? item.kind)
                    : ""}
          </Text>
        )}
        <Box
          sx={{
            position: "absolute",
            top: SPACING.micro,
            left: SPACING.micro,
            minWidth: 16,
            px: SPACING.micro,
            borderRadius: BORDER_RADIUS.sm,
            bgcolor: theme.vars.palette.background.default,
            textAlign: "center"
          }}
        >
          <Text size="smaller" weight={600}>
            {tag}
          </Text>
        </Box>
      </Box>
      <Box
        component="button"
        type="button"
        onClick={onCycle}
        title="Click to change what this input contributes"
        sx={{
          border: `1px solid ${theme.vars.palette.divider}`,
          borderRadius: BORDER_RADIUS.pill,
          bgcolor: "transparent",
          color: theme.vars.palette.primary.main,
          px: SPACING.sm,
          py: SPACING.none,
          cursor: "pointer",
          font: "inherit",
          fontSize: "var(--fontSizeSmaller)"
        }}
      >
        {role}
      </Box>
    </FlexColumn>
  );
};

interface ComposerProps {
  prefill: { prompt: string; count: number } | null;
  onClose: () => void;
}

const ComposerBody = ({ prefill, onClose, selection }: ComposerProps & { selection: CanvasItem[] }): React.ReactElement => {
  const store = useCreativeCanvasStoreApi();
  const theme = useTheme();
  const [prompt, setPrompt] = useState(prefill?.prompt ?? "");
  const [count, setCount] = useState(prefill?.count ?? 3);
  const [roles, setRoles] = useState<ReferenceRole[]>(() =>
    selection.map((item, index) =>
      item.type === "image" || item.type === "storyboard-shot"
        ? DEFAULT_ROLES[index % DEFAULT_ROLES.length]
        : "reference"
    )
  );
  const ref = useRef<HTMLTextAreaElement>(null);
  const requests = useCreativeCanvas((state) => state.requests);
  const frame = useCreativeCanvas((state) =>
    selection.length > 0 ? containingFrame(state, selection[0].id) : undefined
  );
  const thread = frame ? requests.filter((request) => request.frameId === frame.id) : [];

  useEffect(() => {
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.select();
    });
  }, []);

  const submit = (): void => {
    const text = prompt.trim();
    if (!text) {
      return;
    }
    askAgent(
      store,
      `${text}\n\nGenerate ${count} still${count > 1 ? "s" : ""} and place the result${count > 1 ? "s" : ""} on the canvas beside the inputs with short captions.`,
      text,
      { roles: Object.fromEntries(selection.map((item, index) => [item.id, roles[index]])) }
    );
    onClose();
  };

  return (
    <FlexColumn
      className="nodrag nopan nowheel"
      sx={{
        width: 440,
        gap: SPACING.md,
        p: SPACING.lg,
        borderRadius: BORDER_RADIUS.lg,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${theme.vars.palette.divider}`,
        boxShadow: theme.shadows[8]
      }}
      onKeyDown={(event: React.KeyboardEvent) => event.stopPropagation()}
    >
      {thread.length > 0 && (
        <FlexColumn sx={{ gap: SPACING.xs }}>
          <Text size="smaller" color="secondary">
            Earlier in this group
          </Text>
          {thread.map((request) => (
            <Text key={request.id} size="small" color="secondary" lineClamp={2}>
              {`“${request.prompt}” · ${request.count} still${request.count > 1 ? "s" : ""}`}
            </Text>
          ))}
        </FlexColumn>
      )}
      {selection.length > 0 && (
        <FlexRow sx={{ gap: SPACING.md, flexWrap: "wrap" }}>
          {selection.map((item, index) => (
            <InputChip
              key={item.id}
              item={item}
              role={roles[index]}
              onCycle={() =>
                setRoles((current) =>
                  current.map((role, i) =>
                    i === index
                      ? REFERENCE_ROLES[(REFERENCE_ROLES.indexOf(role) + 1) % REFERENCE_ROLES.length]
                      : role
                  )
                )
              }
            />
          ))}
        </FlexRow>
      )}
      <Box
        component="textarea"
        ref={ref}
        value={prompt}
        rows={2}
        placeholder={
          selection.length > 0 ? "What should change?" : "Describe what to make"
        }
        onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setPrompt(event.target.value)}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
          if (event.key === "Escape") {
            onClose();
          }
        }}
        sx={{
          resize: "none",
          border: "none",
          outline: "none",
          background: "transparent",
          color: theme.vars.palette.text.primary,
          font: "inherit",
          fontSize: "var(--fontSizeNormal)",
          lineHeight: 1.45
        }}
      />
      <CanvasViewPreview />
      <FlexRow sx={{ alignItems: "center", gap: SPACING.md }}>
        <FlexRow sx={{ gap: SPACING.micro }}>
          {[1, 2, 3, 4].map((n) => (
            <Box
              key={n}
              component="button"
              type="button"
              aria-label={`${n} still${n > 1 ? "s" : ""}`}
              aria-pressed={n === count}
              onClick={() => setCount(n)}
              sx={{
                width: 28,
                height: 28,
                borderRadius: BORDER_RADIUS.md,
                border: `1px solid ${n === count ? theme.vars.palette.primary.main : theme.vars.palette.divider}`,
                bgcolor: n === count ? `rgb(${theme.vars.palette.primary.mainChannel} / 0.16)` : "transparent",
                color: theme.vars.palette.text.primary,
                cursor: "pointer",
                font: "inherit",
                fontSize: "var(--fontSizeSmall)",
                "&:hover": { borderColor: theme.vars.palette.primary.main }
              }}
            >
              {n}
            </Box>
          ))}
        </FlexRow>
        <Text size="smaller" color="secondary" sx={{ flex: 1 }}>
          {count > 1 ? "stills" : "still"}
        </Text>
        <ToolbarIconButton
          icon={<ArrowUpwardIcon />}
          tooltip="Send to agent"
          shortcut={["Enter"]}
          variant="primary"
          disabled={!prompt.trim()}
          onClick={submit}
        />
      </FlexRow>
    </FlexColumn>
  );
};

/**
 * Puts the composer beside the selection, where it hides none of the notes
 * that go with the request. The side is chosen once and then kept, so the
 * composer follows the canvas without a jump.
 */
const AnchoredComposer = ({
  selection,
  children
}: {
  selection: CanvasItem[];
  children: React.ReactNode;
}): React.ReactElement => {
  const items = useCreativeCanvas((state) => state.items);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const tags = useCreativeCanvas((state) => state.tags);
  const frame = useCreativeCanvas((state) => state.frame);
  const { x, y, zoom } = useViewport();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [place, setPlace] = useState<number | null>(null);

  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) {
      return;
    }
    const measure = (): void => setSize({ width: box.offsetWidth, height: box.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const toScreen = (item: CanvasItem): Rect => {
    const rect = absoluteRect(item, items);
    const caption = "caption" in item && item.caption ? CAPTION_SPACE : 0;
    return {
      x: rect.x * zoom + x,
      y: rect.y * zoom + y,
      width: rect.width * zoom,
      height: (rect.height + caption) * zoom
    };
  };
  const ids = selection.map((item) => item.id);
  const notes = collectRemarks({ items, relationships, tags }, ids).notes;
  const target = boundsOf(selection.map(toScreen));
  const space =
    size && target ? { target, remarks: notes.map(toScreen), size, frame } : null;

  // Chosen while rendering, once the size is known, so the composer is never
  // painted in a place it then leaves.
  if (place === null && space) {
    const known = new Set([...ids, ...notes.map((note) => note.id)]);
    const others = items
      .filter((item) => !known.has(item.id) && item.type !== "ink" && item.type !== "frame")
      .map(toScreen);
    setPlace(bestComposerPlace({ ...space, others }));
  }

  const at = space && place !== null ? composerPlaces(space)[place] : null;
  return (
    <Box
      ref={ref}
      sx={{
        position: "absolute",
        top: 0,
        left: 0,
        zIndex: Z_INDEX.sticky,
        opacity: at ? 1 : 0
      }}
      style={{ transform: at ? `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)` : undefined }}
    >
      {children}
    </Box>
  );
};

/** Composer beside the selection, or docked when nothing is selected. */
export const PromptComposer = ({ prefill, onClose }: ComposerProps): React.ReactElement | null => {
  const open = useCreativeCanvas((state) => state.composerOpen);
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const items = useCreativeCanvas((state) => state.items);
  const selection = useMemo(() => usableSelection(items, selectedIds), [items, selectedIds]);
  if (!open) {
    return null;
  }
  const key = `${selectedIds.join(",")}:${prefill?.prompt ?? ""}`;
  if (selection.length === 0) {
    return (
      <Box sx={{ position: "absolute", left: "50%", bottom: 32, transform: "translateX(-50%)", zIndex: Z_INDEX.sticky }}>
        <ComposerBody key={key} prefill={prefill} onClose={onClose} selection={[]} />
      </Box>
    );
  }
  return (
    <AnchoredComposer key={key} selection={selection}>
      <ComposerBody prefill={prefill} onClose={onClose} selection={selection} />
    </AnchoredComposer>
  );
};

const BOTTOM_EDGE = getSpacingPx(SPACING.xl);

/** Compact floating bottom composer bar anchored at bottom-center. */
export const CanvasBottomComposer = (): React.ReactElement | null => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const composerOpen = useCreativeCanvas((state) => state.composerOpen);
  const agentOpen = useCreativeCanvas((state) => state.agentOpen);
  const threadId = useCreativeCanvas((state) => state.agentThreadId);
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const items = useCreativeCanvas((state) => state.items);
  const hideModelPicker = useInStudio();
  const { model, setModel } = useThreadModel(threadId);
  const draft = useCreativeCanvas((state) => state.agentDraft);
  const setDraft = store.getState().setAgentDraft;
  const focused = useCreativeCanvas((state) => state.composerFocused);
  const { status } = useThreadRuntime(threadId);
  const busy = isThreadBusy(status);
  const working = useCreativeCanvas((state) => state.agentTurn !== null) || busy;
  const stopGeneration = useGlobalChatStore((state) => state.stopGeneration);

  const selection = useMemo(() => usableSelection(items, selectedIds), [items, selectedIds]);
  const modelLabel = useMemo(() => {
    if (!model || !isModelSelected(model)) {
      return "Select model";
    }
    return model.name || model.id;
  }, [model]);

  // With no selection the prompt composer docks here and takes this place.
  if (composerOpen && selection.length === 0) {
    return null;
  }

  const submit = (): void => {
    const text = draft.trim();
    if (!text) {
      return;
    }
    setDraft("");
    askAgent(store, text);
  };

  return (
    <FlexColumn
      className="nodrag nopan nowheel"
      sx={{
        position: "absolute",
        left: "50%",
        bottom: BOTTOM_EDGE,
        transform: "translateX(-50%)",
        zIndex: Z_INDEX.sticky,
        width: 620,
        maxWidth: "calc(100% - 140px)",
        gap: SPACING.sm
      }}
      onKeyDown={(event: React.KeyboardEvent) => event.stopPropagation()}
      onFocus={() => store.getState().setComposerFocused(true)}
      onBlur={(event: React.FocusEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          store.getState().setComposerFocused(false);
        }
      }}
    >
      <CanvasAgentAlerts />
      {/* One surface: the agent's status line above the input it answers to. */}
      <FlexColumn
        sx={{
          overflow: "hidden",
          borderRadius: BORDER_RADIUS.xl,
          bgcolor: theme.vars.palette.background.paper,
          border: `1px solid ${theme.vars.palette.divider}`,
          boxShadow: theme.shadows[8],
          "&:empty": { display: "none" }
        }}
      >
      <CanvasAgentStatus />
      {!composerOpen && (focused || draft.trim() !== "") && (
        <Box sx={{ pl: SPACING.lg, pr: SPACING.md, pt: SPACING.sm }}>
          <CanvasViewPreview />
        </Box>
      )}
      {!composerOpen && <FlexRow
        sx={{ alignItems: "center", gap: SPACING.sm, pl: SPACING.lg, pr: SPACING.md, py: SPACING.sm }}
      >
        {selection.length > 0 && (
          <Box
            sx={{
              px: SPACING.sm,
              py: SPACING.micro,
              borderRadius: BORDER_RADIUS.pill,
              bgcolor: `rgb(${theme.vars.palette.primary.mainChannel} / 0.16)`,
              color: theme.vars.palette.primary.main,
              flexShrink: 0
            }}
          >
            <Text size="smaller" weight={500} color="inherit">
              {`${selection.length} selected`}
            </Text>
          </Box>
        )}
        <Box
          component="input"
          type="text"
          value={draft}
          placeholder={
            selection.length > 0
              ? "Ask about the selection…"
              : "Ask the agent to work on this board…"
          }
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
          onKeyDown={(event: React.KeyboardEvent) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") {
              (event.target as HTMLInputElement).blur();
            }
          }}
          sx={{
            flex: 1,
            minWidth: 0,
            border: "none",
            outline: "none",
            background: "transparent",
            color: theme.vars.palette.text.primary,
            font: "inherit",
            fontSize: "var(--fontSizeNormal)"
          }}
        />
        {!hideModelPicker && (
          <FlexRow
            className="nodrag nopan"
            align="center"
            sx={{
              minWidth: 0,
              maxWidth: 160,
              flexShrink: 1
            }}
          >
            <ModelChip
              icon={null}
              label={modelLabel}
              title={modelLabel}
              picker={{
                kind: "language",
                selected: model,
                requireToolSupport: true,
                onPick: setModel
              }}
            />
          </FlexRow>
        )}
        <ToolbarIconButton
          icon={<ForumOutlinedIcon />}
          tooltip={agentOpen ? "Hide agent thread" : "Show agent thread"}
          shortcut={["Mod", "J"]}
          active={agentOpen}
          onClick={() => store.getState().setAgentOpen(!agentOpen)}
        />
        {working && (
          <ToolbarIconButton
            icon={<StopRoundedIcon />}
            tooltip="Stop"
            disabled={!busy || status === "stopping"}
            onClick={() => {
              store.getState().recallAgentQueue();
              stopGeneration(threadId ?? undefined);
            }}
          />
        )}
        {/* While the agent works, Send appears once there is something to queue. */}
        {(!working || draft.trim()) && <ToolbarIconButton
          icon={<ArrowUpwardIcon />}
          tooltip={working ? "Send next" : "Send to agent"}
          shortcut={["Enter"]}
          variant="primary"
          disabled={!draft.trim()}
          onClick={submit}
        />}
      </FlexRow>}
      </FlexColumn>
    </FlexColumn>
  );
};
