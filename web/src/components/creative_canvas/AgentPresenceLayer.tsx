/** @jsxImportSource @emotion/react */
/**
 * The agent on the board. A labelled cursor glides to the items it reads or
 * makes, the items it works from pulse, and media still generating holds its
 * place beside them. When the agent works outside the view, a chip at the edge
 * leads there; the view itself only follows until the person moves it.
 */

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { css, keyframes } from "@emotion/react";
import type { StageSlotContext } from "@nodetool-ai/canvas-stage";
import { useTheme } from "@mui/material/styles";
import NearMeIcon from "@mui/icons-material/NearMe";

import { useCanvasStageHandleRef } from "./CanvasStageContext";
import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { FRAME_HEADER, absoluteRect, boundsOf, placeGroupBeside, type Rect } from "./layout";
import { isThreadBusy, useAgentActivity } from "./useAgentActivity";
import { useThreadRuntime } from "../../stores/GlobalChatStore";
import {
  BORDER_RADIUS,
  Box,
  FlexRow,
  MOTION,
  MagicGenerationFill,
  SPACING,
  ShimmerText,
  Text,
  Z_INDEX,
  getSpacingPx,
  reducedMotion
} from "../ui_primitives";

const GHOST_SIZE = { width: 300, height: 200 };
/** Screen space the composer dock covers, so "in view" means visible. */
const DOCK_INSET = 160;
const EDGE_INSET = 72;
const FOLLOW_MS = 450;
const MIN_FOLLOW_ZOOM = 0.1;
/** Clears the toolbar on the left and the cursor label on the right. */
const VIEW_MARGIN = 80;
const LABEL_MAX_WIDTH = 260;
const ICON_SIZE = 20;

const pulse = keyframes`
  0%, 100% { opacity: 0.35; }
  50%      { opacity: 1; }
`;

const ringCss = css({
  position: "absolute",
  pointerEvents: "none",
  borderRadius: BORDER_RADIUS.md,
  animation: `${pulse} ${MOTION.pulse} infinite`,
  ...reducedMotion({ animation: "none" })
});

const cursorCss = css({
  position: "absolute",
  top: 0,
  left: 0,
  pointerEvents: "none",
  transition: `transform ${MOTION.slow}`,
  ...reducedMotion({ transition: MOTION.none })
});

const isVisualPrediction = (capability: string): boolean =>
  capability.includes("image") || capability.includes("video");

/**
 * Generations started and not yet on the board. The provider finishes before
 * the agent places the result, so a slot stays until agent media arrives.
 */
const usePendingMedia = (isWorking: boolean, startedIds: string[]): number => {
  const mediaCount = useCreativeCanvas(
    (state) => state.items.filter((item) => item.type === "image" && item.createdBy === "agent").length
  );
  const [slots, setSlots] = useState<{ ids: string[]; mediaCount: number }>({ ids: [], mediaCount });
  const key = startedIds.join(",");

  useEffect(() => {
    setSlots((current) => {
      const placed = Math.max(0, mediaCount - current.mediaCount);
      const kept = isWorking ? current.ids.slice(placed) : [];
      const added = key ? key.split(",").filter((id) => !current.ids.includes(id)) : [];
      if (placed === 0 && added.length === 0 && kept.length === current.ids.length && mediaCount === current.mediaCount) {
        return current;
      }
      return { ids: [...kept, ...added], mediaCount };
    });
  }, [isWorking, key, mediaCount]);

  return isWorking ? slots.ids.length : 0;
};

interface AgentPresenceComputed {
  readonly isWorking: boolean;
  readonly needsInput: boolean;
  readonly headline: string;
  readonly targets: ReadonlyArray<{ id: string; rect: Rect }>;
  readonly freshItems: Readonly<Record<string, number>>;
  readonly ghosts: readonly Rect[];
  readonly predictionCount: number;
  readonly rect: Rect | null;
  readonly tip: { x: number; y: number } | null;
  readonly screen: { left: number; top: number; right: number; bottom: number } | null;
  readonly width: number;
  readonly usableHeight: number;
  readonly outside: boolean;
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly goTo: (target: Rect) => void;
}

const useAgentPresenceData = (
  slot: StageSlotContext | undefined,
  enableAutoFollow: boolean
): AgentPresenceComputed => {
  const store = useCreativeCanvasStoreApi();
  const stageRef = useCanvasStageHandleRef();
  const { isWorking, needsInput, headline, activity, runtime } = useAgentActivity();
  const items = useCreativeCanvas((state) => state.items);
  const targetIds = useCreativeCanvas((state) => state.agentTargetIds);
  const freshItems = useCreativeCanvas((state) => state.freshItems);
  const follow = useCreativeCanvas((state) => state.followAgent);
  const storeViewport = useCreativeCanvas((state) => state.viewport);
  const frame = useCreativeCanvas((state) => state.frame);
  const lastRect = useRef<Rect | null>(null);

  const camera = slot?.camera ?? storeViewport;
  const { x, y, zoom } = camera;
  const width = slot && slot.size.width > 0 ? slot.size.width : frame.width;
  const height = slot && slot.size.height > 0 ? slot.size.height : frame.height;

  // Server tools never pass the canvas bridge; their arguments still name the
  // storyboard, document or asset whose card is on the board.
  const runningStep = [...activity.steps].reverse().find((step) => step.status === "running");
  const runningKey = runningStep?.itemIds.join(",") ?? "";
  useEffect(() => {
    if (enableAutoFollow && runningKey) {
      store.getState().setAgentTarget(runningKey.split(","));
    }
  }, [enableAutoFollow, store, runningKey]);

  const targets = useMemo(() => {
    const ids = new Set(targetIds);
    return items
      .filter((item) => ids.has(item.id) && item.type !== "ink")
      .map((item) => ({
        id: item.id,
        rect: slot?.absoluteRects.get(item.id) ?? absoluteRect(item, items)
      }));
  }, [items, slot?.absoluteRects, targetIds]);
  const targetRect = useMemo(() => boundsOf(targets.map((target) => target.rect)), [targets]);

  const predictionIds = (runtime.activePredictions ?? [])
    .filter((prediction) => isVisualPrediction(prediction.capability))
    .map((prediction) => prediction.id);
  const pendingCount = usePendingMedia(isWorking, predictionIds);
  const ghosts = useMemo(() => {
    if (pendingCount === 0 || !targetRect) {
      return [];
    }
    const { cells } = placeGroupBeside(targetRect, pendingCount, GHOST_SIZE, items);
    return cells.map((cell) => ({ ...cell, y: cell.y - FRAME_HEADER }));
  }, [pendingCount, targetRect, items]);

  const live = boundsOf(ghosts) ?? targetRect;
  if (live) {
    lastRect.current = live;
  } else if (!isWorking) {
    lastRect.current = null;
  }
  const rect = live ?? lastRect.current;

  const tip = rect ? { x: rect.x + rect.width, y: rect.y } : null;
  const rectKey = rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(",") : "";

  const screen = rect
    ? {
        left: rect.x * zoom + x,
        top: rect.y * zoom + y,
        right: (rect.x + rect.width) * zoom + x,
        bottom: (rect.y + rect.height) * zoom + y
      }
    : null;
  const usableHeight = Math.max(0, height - DOCK_INSET);
  const outside =
    screen !== null &&
    (screen.right < 0 || screen.left > width || screen.bottom < 0 || screen.top > usableHeight);
  const clipped =
    screen !== null &&
    (screen.left < 0 || screen.right > width || screen.top < 0 || screen.bottom > usableHeight);

  const goTo = (target: Rect): void => {
    const roomX = Math.max(1, width - VIEW_MARGIN * 2);
    const roomY = Math.max(1, usableHeight - VIEW_MARGIN * 2);
    const nextZoom = Math.max(
      MIN_FOLLOW_ZOOM,
      Math.min(zoom, roomX / Math.max(target.width, 1), roomY / Math.max(target.height, 1))
    );
    const shift = (start: number, size: number, offset: number, room: number): number => {
      const from = start * nextZoom + offset;
      const to = from + size * nextZoom;
      if (from < VIEW_MARGIN) {
        return VIEW_MARGIN - from;
      }
      return Math.min(0, VIEW_MARGIN + room - to);
    };
    stageRef?.current?.setCamera(
      {
        x: x + shift(target.x, target.width, x, roomX),
        y: y + shift(target.y, target.height, y, roomY),
        zoom: nextZoom
      },
      { duration: FOLLOW_MS }
    );
  };

  const followed = useRef("");
  useEffect(() => {
    if (!enableAutoFollow || !isWorking || !rect || followed.current === rectKey) {
      return;
    }
    followed.current = rectKey;
    const state = store.getState();
    if (follow && clipped && !state.editingId && !state.composerOpen) {
      goTo(rect);
    }
  });

  return {
    isWorking,
    needsInput,
    headline,
    targets,
    freshItems,
    ghosts,
    predictionCount: predictionIds.length,
    rect,
    tip,
    screen,
    width,
    usableHeight,
    outside,
    x,
    y,
    zoom,
    goTo
  };
};

const AgentPresenceLabel = ({
  needsInput,
  headline
}: {
  needsInput: boolean;
  headline: string;
}): React.ReactElement => {
  const theme = useTheme();
  return (
    <FlexRow
      sx={{
        alignItems: "center",
        maxWidth: LABEL_MAX_WIDTH,
        px: SPACING.md,
        py: SPACING.xs,
        borderRadius: BORDER_RADIUS.pill,
        bgcolor: needsInput ? theme.vars.palette.warning.main : theme.vars.palette.primary.main,
        color: needsInput
          ? theme.vars.palette.warning.contrastText
          : theme.vars.palette.primary.contrastText,
        boxShadow: theme.shadows[4],
        whiteSpace: "nowrap"
      }}
    >
      <Text size="smaller" weight={600} color="inherit" lineClamp={1}>
        {headline}
      </Text>
    </FlexRow>
  );
};

const AgentPresenceCanvasActive = ({
  slot
}: {
  slot?: StageSlotContext;
}): React.ReactElement | null => {
  const theme = useTheme();
  const data = useAgentPresenceData(slot, true);
  if (!data.isWorking || !data.rect || !data.tip) {
    return null;
  }

  const agentColor = theme.vars.palette.primary.main;
  const inverse = 1 / data.zoom;
  const labelFlips = data.tip.x * data.zoom + data.x > data.width - LABEL_MAX_WIDTH;

  return (
    <>
      {data.targets
        .filter((target) => data.freshItems[target.id] === undefined)
        .map((target) => (
          <span
            key={target.id}
            aria-hidden
            css={ringCss}
            style={{
              left: target.rect.x - 6,
              top: target.rect.y - 6,
              width: target.rect.width + 12,
              height: target.rect.height + 12,
              border: `${2 * inverse}px solid ${agentColor}`,
              zIndex: Z_INDEX.dropdown
            }}
          />
        ))}
      {data.ghosts.map((ghost, index) => (
        <Box
          key={index}
          aria-hidden
          sx={{
            position: "absolute",
            left: ghost.x,
            top: ghost.y,
            width: ghost.width,
            height: ghost.height,
            overflow: "hidden",
            pointerEvents: "none",
            borderRadius: BORDER_RADIUS.sm,
            border: `1px dashed ${agentColor}`,
            bgcolor: theme.vars.palette.background.paper
          }}
        >
          <MagicGenerationFill borderRadius={BORDER_RADIUS.sm} />
          <Box sx={{ position: "absolute", left: getSpacingPx(SPACING.lg), bottom: getSpacingPx(SPACING.md) }}>
            <Text size="smaller" color="secondary">
              <ShimmerText>{index < data.predictionCount ? "Generating…" : "Placing…"}</ShimmerText>
            </Text>
          </Box>
        </Box>
      ))}
      {!data.outside && (
        <div
          aria-hidden
          css={cursorCss}
          style={{ transform: `translate(${data.tip.x}px, ${data.tip.y}px)`, zIndex: Z_INDEX.sticky }}
        >
          {/* Counter-scaled, so the cursor stays readable at any zoom. */}
          <div style={{ transform: `scale(${inverse})`, transformOrigin: "0 0" }}>
            <NearMeIcon
              sx={{ display: "block", fontSize: ICON_SIZE, color: agentColor, transform: "scaleX(-1)" }}
            />
            <Box
              sx={{
                width: "max-content",
                ml: SPACING.lg,
                // Near the right edge the label hangs to the left instead.
                transform: labelFlips ? "translateX(-100%)" : "none"
              }}
            >
              <AgentPresenceLabel needsInput={data.needsInput} headline={data.headline} />
            </Box>
          </div>
        </div>
      )}
    </>
  );
};

const AgentPresenceChipActive = ({
  slot
}: {
  slot?: StageSlotContext;
}): React.ReactElement | null => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const data = useAgentPresenceData(slot, false);
  if (!data.isWorking || !data.rect || !data.outside || !data.screen) {
    return null;
  }

  const agentColor = theme.vars.palette.primary.main;
  const centerX = (data.screen.left + data.screen.right) / 2;
  const chipSide =
    centerX > data.width
      ? { right: EDGE_INSET / 4 }
      : centerX < 0
        ? { left: EDGE_INSET }
        : { left: centerX };

  return (
    <Box
      component="button"
      type="button"
      data-stage-interactive="drag select wheel keys"
      aria-label={`Go to the agent: ${data.headline}`}
      onClick={() => {
        store.getState().setFollowAgent(true);
        data.goTo(data.rect!);
      }}
      sx={{
        position: "absolute",
        ...chipSide,
        top: Math.min(
          Math.max((data.screen.top + data.screen.bottom) / 2, EDGE_INSET),
          data.usableHeight - EDGE_INSET / 2
        ),
        transform: "translateY(-50%)",
        zIndex: Z_INDEX.sticky,
        pointerEvents: "auto",
        display: "inline-flex",
        alignItems: "center",
        gap: getSpacingPx(SPACING.sm),
        p: 0,
        border: "none",
        background: "transparent",
        font: "inherit",
        cursor: "pointer"
      }}
    >
      <NearMeIcon
        aria-hidden
        sx={{
          fontSize: ICON_SIZE,
          color: agentColor,
          transform: `rotate(${
            Math.atan2(
              (data.screen.top + data.screen.bottom) / 2 - data.usableHeight / 2,
              (data.screen.left + data.screen.right) / 2 - data.width / 2
            ) + Math.PI / 4
          }rad)`
        }}
      />
      <AgentPresenceLabel needsInput={data.needsInput} headline={data.headline} />
    </Box>
  );
};

/** Canvas-space presence markers (pulse rings, generation ghosts, counter-scaled cursor). */
export const AgentPresenceOverlay = memo(
  ({ slot }: { slot?: StageSlotContext }): React.ReactElement | null => {
    const threadId = useCreativeCanvas((state) => state.agentThreadId);
    const hasTurn = useCreativeCanvas((state) => state.agentTurn !== null);
    const runtime = useThreadRuntime(threadId);
    if (!hasTurn && !isThreadBusy(runtime.status)) {
      return null;
    }
    return <AgentPresenceCanvasActive slot={slot} />;
  }
);
AgentPresenceOverlay.displayName = "AgentPresenceOverlay";

/** Unscaled screen-space off-screen edge chip mounted in `<CanvasStage screenOverlay={...}>`. */
export const AgentPresenceScreenChip = memo(
  ({ slot }: { slot?: StageSlotContext }): React.ReactElement | null => {
    const threadId = useCreativeCanvas((state) => state.agentThreadId);
    const hasTurn = useCreativeCanvas((state) => state.agentTurn !== null);
    const runtime = useThreadRuntime(threadId);
    if (!hasTurn && !isThreadBusy(runtime.status)) {
      return null;
    }
    return <AgentPresenceChipActive slot={slot} />;
  }
);
AgentPresenceScreenChip.displayName = "AgentPresenceScreenChip";

/** Combined presence layer kept for tests/callers mounting outside stage slots. */
export const AgentPresenceLayer = memo(
  ({ slot }: { slot?: StageSlotContext } = {}): React.ReactElement | null => (
    <>
      <AgentPresenceOverlay slot={slot} />
      <AgentPresenceScreenChip slot={slot} />
    </>
  )
);
AgentPresenceLayer.displayName = "AgentPresenceLayer";
