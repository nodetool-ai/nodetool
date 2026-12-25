/**
 * What the agent will get, shown before it is sent: a small picture of the
 * view, the remarks that go with it, and a switch to leave the picture out.
 */

import { useEffect, useMemo, useState } from "react";
import { useTheme } from "@mui/material/styles";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import VisibilityOffOutlinedIcon from "@mui/icons-material/VisibilityOffOutlined";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { buildAgentView } from "./agentView";
import { captureBoard, itemRegion, toJpeg, visibleRegion } from "./canvasCapture";
import { collectRemarks, itemsInRegion, remarksSummary } from "./canvasRemarks";
import type { NoteItem } from "./types";
import {
  BORDER_RADIUS,
  Box,
  Dialog,
  FlexColumn,
  FlexRow,
  ResponsiveImage,
  SPACING,
  Text,
  ToolbarIconButton
} from "../ui_primitives";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";

const THUMBNAIL_EDGE = 320;
const REDRAW_MS = 250;

export const CanvasViewPreview = (): React.ReactElement => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const items = useCreativeCanvas((state) => state.items);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const tags = useCreativeCanvas((state) => state.tags);
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const viewport = useCreativeCanvas((state) => state.viewport);
  const frame = useCreativeCanvas((state) => state.frame);
  const sendPicture = useCreativeCanvas((state) => state.sendPicture);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [fullViews, setFullViews] = useState<string[] | null>(null);

  useEffect(() => {
    if (!sendPicture) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const state = store.getState();
      // One selected item is what the request is about, with its marks. The
      // whole view at this size would be a handful of specks.
      const single =
        state.selectedIds.length === 1
          ? state.items.find((item) => item.id === state.selectedIds[0])
          : undefined;
      const region = single ? itemRegion(state, single) : visibleRegion(state);
      if (!region) {
        return;
      }
      captureBoard(state, { region, maxEdge: THUMBNAIL_EDGE, tags: false })
        .then((picture) => {
          if (!cancelled) {
            setThumbnail(toJpeg(picture));
          }
        })
        .catch((error: unknown) => {
          console.warn("Canvas preview failed", error);
        });
    }, REDRAW_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [store, sendPicture, items, relationships, selectedIds, viewport, frame]);

  const summary = useMemo(() => {
    const board = { items, relationships, tags };
    const region = visibleRegion({ viewport, frame });
    if (selectedIds.length > 0) {
      return remarksSummary(collectRemarks(board, selectedIds));
    }
    const inView = region ? itemsInRegion(board, region) : [];
    const remarks = collectRemarks(board, inView.map((item) => item.id));
    // Without a selection a note in view is part of the scope, not a remark on
    // it. The person still counts it as something the agent gets.
    return remarksSummary({
      ...remarks,
      notes: [...remarks.notes, ...inView.filter((item): item is NoteItem => item.type === "note")]
    });
  }, [items, relationships, tags, selectedIds, viewport, frame]);

  const openFull = (): void => {
    void buildAgentView(store.getState()).then((view) => setFullViews(view.images));
  };

  return (
    <FlexRow
      sx={{ alignItems: "center", gap: SPACING.md }}
      // A click here must not take the keyboard from the request being written.
      onMouseDown={(event: React.MouseEvent) => event.preventDefault()}
    >
      {sendPicture && thumbnail && (
        <Box
          component="button"
          type="button"
          aria-label="Show what the agent gets"
          onClick={openFull}
          sx={{
            p: 0,
            width: 96,
            height: 54,
            flexShrink: 0,
            overflow: "hidden",
            cursor: "zoom-in",
            bgcolor: "transparent",
            border: `1px solid ${theme.vars.palette.divider}`,
            borderRadius: BORDER_RADIUS.sm
          }}
        >
          <ResponsiveImage
            src={asResolvedMediaUrl(thumbnail) ?? ""}
            alt="The canvas as the agent gets it"
            fit="cover"
            sx={{ width: "100%", height: "100%" }}
          />
        </Box>
      )}
      <Text size="smaller" color="secondary" sx={{ flex: 1, minWidth: 0 }}>
        {[sendPicture ? "Agent sees this view" : "Agent gets words only", summary]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <ToolbarIconButton
        icon={sendPicture ? <VisibilityOutlinedIcon /> : <VisibilityOffOutlinedIcon />}
        tooltip={sendPicture ? "Send without the picture" : "Send the picture too"}
        onClick={() => store.getState().setSendPicture(!sendPicture)}
      />
      <Dialog
        open={fullViews !== null}
        onClose={() => setFullViews(null)}
        title="What the agent gets"
        maxWidth="lg"
        fullWidth
      >
        <FlexColumn sx={{ gap: SPACING.lg }}>
          {(fullViews ?? []).map((view, index) => (
            <ResponsiveImage
              key={index}
              src={asResolvedMediaUrl(view) ?? ""}
              alt={index === 0 ? "The visible canvas" : "Close view of a selected item"}
              fit="contain"
              sx={{ width: "100%", height: "auto" }}
            />
          ))}
        </FlexColumn>
      </Dialog>
    </FlexRow>
  );
};
