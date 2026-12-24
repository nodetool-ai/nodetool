/**
 * First-class SVG vector node for the Creative Canvas.
 *
 * Renders sanitized `<svg>` diagrams, wireframes, plots, and schematics inside
 * a dark/light-aware card with optional title, caption, decision styling,
 * resize handles, and hidden connection handles.
 */

import { memo, useCallback, useMemo } from "react";
import DOMPurify from "dompurify";
import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";

import { useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import type { CanvasNode } from "./CanvasNodes";
import type { SvgItem } from "./types";
import { looksLikeSvg } from "../../utils/sanitizeSvg";
import {
  BORDER_RADIUS,
  Box,
  FlexColumn,
  FlexRow,
  MOTION,
  SPACING,
  Text,
  reducedMotion
} from "../ui_primitives";

const SVG_PURIFY_CONFIG = {
  USE_PROFILES: { svg: true, svgFilters: true },
  FORBID_TAGS: [
    "style",
    "script",
    "foreignObject",
    "iframe",
    "object",
    "embed",
    "link",
    "meta",
    "base",
    "animate",
    "animateMotion",
    "animateTransform",
    "set"
  ],
  FORBID_ATTR: [
    "onload",
    "onerror",
    "onclick",
    "onmouseover",
    "onfocus",
    "onbegin",
    "onend",
    "onrepeat"
  ]
};

const parseSvgLength = (value: string | null): number | null => {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.endsWith("%")) {
    return null;
  }
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

/**
 * Sanitize SVG markup using DOMPurify with an SVG-only profile that strips
 * `<style>`, `<foreignObject>`, scripts, SMIL animation injectors, and event
 * handlers, then normalizes the root `<svg>` to responsive dimensions while
 * preserving or inferring `viewBox`.
 */
export const sanitizeSvg = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed || !looksLikeSvg(trimmed)) {
    return "";
  }
  const parser = new DOMParser();
  const initialDoc = parser.parseFromString(trimmed, "image/svg+xml");
  if (initialDoc.querySelector("parsererror")) {
    return "";
  }
  const initialRoot = initialDoc.documentElement;
  if (!initialRoot || initialRoot.localName.toLowerCase() !== "svg") {
    return "";
  }

  const purified = DOMPurify.sanitize(trimmed, SVG_PURIFY_CONFIG).trim();
  if (!purified) {
    return "";
  }

  const parsedDoc = parser.parseFromString(purified, "image/svg+xml");
  let root: Element | null = parsedDoc.querySelector("parsererror")
    ? null
    : parsedDoc.documentElement;
  if (!root || root.localName.toLowerCase() !== "svg") {
    const htmlDoc = parser.parseFromString(purified, "text/html");
    const svgEl = htmlDoc.body.querySelector("svg");
    if (!svgEl) {
      return "";
    }
    root = svgEl;
  }

  if (!root.hasAttribute("xmlns")) {
    root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }

  const hasViewBox =
    root.hasAttribute("viewBox") || root.hasAttribute("viewbox");
  if (!hasViewBox) {
    const w = parseSvgLength(root.getAttribute("width"));
    const h = parseSvgLength(root.getAttribute("height"));
    if (w !== null && h !== null) {
      root.setAttribute("viewBox", `0 0 ${w} ${h}`);
    }
  }

  root.setAttribute("width", "100%");
  root.setAttribute("height", "100%");

  return new XMLSerializer().serializeToString(root);
};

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

const SvgNodeViewComponent = ({ data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as SvgItem;
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const onResizeStart = useCallback(() => store.getState().checkpoint(), [store]);
  const sanitized = useMemo(() => sanitizeSvg(item.svg), [item.svg]);

  const setAside = item.status === "set_aside";
  const picked = item.status === "picked";
  const approved = item.status === "approved";

  return (
    <Box sx={{ position: "relative", width: "100%", height: "100%" }}>
      <NodeResizer
        isVisible={selected}
        minWidth={120}
        minHeight={90}
        onResizeStart={onResizeStart}
        lineStyle={{ borderColor: theme.vars.palette.primary.main }}
        handleStyle={RESIZE_HANDLE_STYLE}
      />
      <Handle type="source" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />
      <Handle type="target" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />

      <FlexColumn
        sx={{
          width: "100%",
          height: "100%",
          overflow: "hidden",
          borderRadius: BORDER_RADIUS.md,
          bgcolor: theme.vars.palette.background.paper,
          border: `1px solid ${theme.vars.palette.divider}`,
          boxSizing: "border-box",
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
        {item.title && (
          <FlexRow
            sx={{
              px: SPACING.md,
              py: SPACING.sm,
              borderBottom: `1px solid ${theme.vars.palette.divider}`,
              alignItems: "center",
              flexShrink: 0
            }}
          >
            <Text size="small" weight={600} lineClamp={1} title={item.title}>
              {item.title}
            </Text>
          </FlexRow>
        )}
        <Box
          sx={{
            flex: 1,
            minHeight: 0,
            width: "100%",
            p: SPACING.md,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            boxSizing: "border-box",
            pointerEvents: "none"
          }}
          dangerouslySetInnerHTML={{ __html: sanitized }}
        />
      </FlexColumn>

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
            {approved ? "Approved" : picked ? "Picked" : "Set aside"}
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

export const SvgNodeView = memo(SvgNodeViewComponent);
