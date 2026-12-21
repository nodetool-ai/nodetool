/**
 * First-class SVG vector node for the Creative Canvas.
 *
 * Renders sanitized `<svg>` diagrams, wireframes, plots, and schematics inside
 * a dark/light-aware card with optional title, caption, decision styling,
 * resize handles, and hidden connection handles.
 */

import { memo, useCallback, useMemo } from "react";
import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";

import { useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import type { CanvasNode } from "./CanvasNodes";
import type { SvgItem } from "./types";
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

const BLOCKED_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base"
]);

const URL_ATTRS = new Set(["href", "xlink:href", "src", "action", "formaction"]);

const stripControlAndSpace = (value: string): string => {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 32) {
      out += value[i];
    }
  }
  return out.toLowerCase();
};

const isUnsafeUrl = (value: string): boolean => {
  const normalized = stripControlAndSpace(value);
  return (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:text/html")
  );
};

const isUnsafeStyle = (value: string): boolean => {
  const normalized = stripControlAndSpace(value);
  return (
    normalized.includes("javascript:") ||
    normalized.includes("vbscript:") ||
    normalized.includes("expression(") ||
    normalized.includes("data:text/html")
  );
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
 * Strictly sanitize SVG markup on the client using DOMParser (`image/svg+xml`).
 * Strips active/embedded elements, `on*` event attributes, and dangerous URLs,
 * and normalizes the root `<svg>` to responsive `width="100%"` / `height="100%"`
 * while preserving or inferring `viewBox`.
 */
export const sanitizeSvg = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(trimmed, "image/svg+xml");
  if (doc.querySelector("parsererror")) {
    return "";
  }
  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== "svg") {
    return "";
  }

  // Remove blocked elements first (collect into a static list before mutating).
  const toRemove: Element[] = [];
  const allElements = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const el of allElements) {
    if (el !== root && BLOCKED_TAGS.has(el.localName.toLowerCase())) {
      toRemove.push(el);
    }
  }
  for (const el of toRemove) {
    el.parentNode?.removeChild(el);
  }

  // Strip event handler attributes and unsafe URLs/styles from remaining nodes.
  const remaining = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const el of remaining) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (URL_ATTRS.has(name) && isUnsafeUrl(attr.value)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === "style" && isUnsafeStyle(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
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
