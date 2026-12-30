/**
 * First-class SVG vector node for the Creative Canvas.
 *
 * Renders sanitized `<svg>` diagrams, wireframes, plots, and schematics inside
 * a dark/light-aware card with optional title, caption, and decision styling.
 */

import { memo, useMemo } from "react";
import DOMPurify from "dompurify";

import type { CanvasNodeProps } from "./CanvasNodes";
import type { SvgItem } from "./types";
import { looksLikeSvg } from "../../utils/sanitizeSvg";
import { Box, FlexColumn, FlexRow, Text } from "../ui_primitives";
import "./SvgNodeView.css";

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

const SvgNodeViewComponent = ({ data }: CanvasNodeProps): React.ReactElement => {
  const item = data.item as SvgItem;
  const sanitized = useMemo(() => sanitizeSvg(item.svg), [item.svg]);

  const setAside = item.status === "set_aside";
  const picked = item.status === "picked";
  const approved = item.status === "approved";

  return (
    <Box className="nt-web-svg-node-view-ca7dd1-sx-1">

      <FlexColumn
        data-highlighted={picked || approved ? "true" : undefined}
        data-set-aside={setAside ? "true" : undefined}
        className="nt-web-svg-node-view-ca7dd1-sx-2"
      >
        {item.title && (
          <FlexRow className="nt-web-svg-node-view-ca7dd1-sx-3">
            <Text size="small" weight={600} lineClamp={1} title={item.title}>
              {item.title}
            </Text>
          </FlexRow>
        )}
        <FlexRow
          align="center"
          justify="center"
          className="nt-web-svg-node-view-ca7dd1-sx-4"
          dangerouslySetInnerHTML={{ __html: sanitized }}
        />
      </FlexColumn>

      {(picked || approved || setAside) && (
        <Box
          data-highlighted={picked || approved ? "true" : undefined}
          className="nt-web-svg-node-view-ca7dd1-sx-5"
        >
          <Text size="smaller" weight={600} color="inherit">
            {approved ? "Approved" : picked ? "Picked" : "Set aside"}
          </Text>
        </Box>
      )}

      {(item.caption || item.reason) && (
        <FlexColumn
          data-set-aside={setAside ? "true" : undefined}
          className="nt-web-svg-node-view-ca7dd1-sx-6"
        >
          {item.caption && (
            <Text size="small" color="secondary" lineClamp={2}>
              {item.caption}
            </Text>
          )}
          {item.reason && (
            <Text size="small" color="inherit" lineClamp={3} className="nt-web-svg-node-view-reason">
              {`Why: ${item.reason}`}
            </Text>
          )}
        </FlexColumn>
      )}
    </Box>
  );
};

export const SvgNodeView = memo(SvgNodeViewComponent);
