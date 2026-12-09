import {
  decodeSketchLayerData,
  encodeSketchLayerData
} from "@nodetool-ai/protocol/api-schemas/sketch.js";
import { sanitizeSvgMarkup } from "../../utils/sanitizeSvg";
import { newDocumentId } from "../../lib/newDocumentId";
import { createDefaultLayer, type Layer } from "./types/document";

const SVG_DATA_PREFIX = "data:image/svg+xml;charset=utf-8,";
const MAX_SVG_LENGTH = 2_000_000;

const RASTER_DATA_URI = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/;
const LOCAL_URL_REFERENCE = /^url\(\s*['"]?#[\w.-]+['"]?\s*\)$/;

/**
 * Presentation properties a `style` declaration may carry over as an
 * attribute. Generated SVG often sets fills and strokes through `style`,
 * which an image layer drops, so these move onto the element instead.
 */
const STYLE_PRESENTATION_PROPERTIES = new Set([
  "clip-path",
  "clip-rule",
  "color",
  "display",
  "fill",
  "fill-opacity",
  "fill-rule",
  "filter",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "mask",
  "mix-blend-mode",
  "opacity",
  "paint-order",
  "stop-color",
  "stop-opacity",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-width",
  "text-anchor",
  "visibility"
]);

function isEmbeddedRaster(node: Element): boolean {
  const href =
    node.getAttribute("href") ??
    node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
  return href !== null && RASTER_DATA_URI.test(href);
}

/** Copy safe `style` declarations onto the element as presentation attributes. */
function applyStyleDeclarations(node: Element, style: string): void {
  for (const declaration of style.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 0) {
      continue;
    }
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const value = declaration.slice(separator + 1).replace(/!important/i, "").trim();
    if (
      !STYLE_PRESENTATION_PROPERTIES.has(property) ||
      value.length === 0 ||
      (value.includes("url(") && !LOCAL_URL_REFERENCE.test(value)) ||
      node.hasAttribute(property)
    ) {
      continue;
    }
    node.setAttribute(property, value);
  }
}

/** Parse a self-contained SVG for an image layer, without executing its markup. */
export function prepareVectorSvg(source: string): {
  source: string;
  width: number;
  height: number;
} {
  if (source.length > MAX_SVG_LENGTH) {
    throw new Error("SVG files must be smaller than 2 MB.");
  }
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  if (
    parsed.querySelector("parsererror") ||
    parsed.documentElement.localName !== "svg"
  ) {
    throw new Error("Enter a valid SVG document.");
  }
  const clean = new DOMParser().parseFromString(
    sanitizeSvgMarkup(source),
    "image/svg+xml"
  );
  const root = clean.documentElement;
  // Image layers must not depend on network resources or active SVG content.
  // An embedded raster (a `data:` PNG, JPEG, WebP or GIF) is self-contained,
  // so a layered SVG that carries one keeps it.
  for (const node of Array.from(
    root.querySelectorAll(
      "style, image, foreignObject, animate, animateTransform, set"
    )
  )) {
    if (node.localName !== "image" || !isEmbeddedRaster(node)) {
      node.remove();
    }
  }
  for (const node of [root, ...Array.from(root.querySelectorAll("*"))]) {
    const style = node.getAttribute("style");
    if (style !== null) {
      node.removeAttribute("style");
      applyStyleDeclarations(node, style);
    }
    for (const attr of Array.from(node.attributes)) {
      if (
        (attr.localName === "href" &&
          !attr.value.startsWith("#") &&
          !(node.localName === "image" && RASTER_DATA_URI.test(attr.value))) ||
        (attr.value.includes("url(") && !LOCAL_URL_REFERENCE.test(attr.value))
      ) {
        node.removeAttributeNode(attr);
      }
    }
  }
  const viewBox = root
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const validViewBox =
    viewBox?.length === 4 &&
    viewBox.every(Number.isFinite) &&
    viewBox[2] > 0 &&
    viewBox[3] > 0;
  const dimension = (name: string, fallback: number): number => {
    const value = root.getAttribute(name) ?? "";
    const number = /^(\d+(?:\.\d+)?)(?:px)?$/.test(value)
      ? Number.parseFloat(value)
      : fallback;
    if (!Number.isFinite(number) || number <= 0 || number > 16384) {
      throw new Error("SVG dimensions must be between 1 and 16384 pixels.");
    }
    return Math.max(1, Math.round(number));
  };
  const width = dimension("width", validViewBox && viewBox ? viewBox[2] : 512);
  const height = dimension(
    "height",
    validViewBox && viewBox ? viewBox[3] : 512
  );
  root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  if (!validViewBox) {
    root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  return { source: new XMLSerializer().serializeToString(root), width, height };
}

export function getVectorSource(layer: Layer): string {
  const image = decodeSketchLayerData(layer.data, 1, 1).image;
  if (!image?.startsWith(SVG_DATA_PREFIX)) {
    return "";
  }
  return decodeURIComponent(image.slice(SVG_DATA_PREFIX.length));
}

export function createVectorLayer(name: string, source: string): Layer {
  const svg = prepareVectorSvg(source);
  const layer = createDefaultLayer(name, "vector", svg.width, svg.height);
  return {
    ...layer,
    id: newDocumentId(),
    data: encodeSketchLayerData(
      SVG_DATA_PREFIX + encodeURIComponent(svg.source),
      layer.contentBounds
    )
  };
}

const SVG_NAMESPACE_ATTRIBUTE = ' xmlns="http://www.w3.org/2000/svg"';

/**
 * Indent an SVG document one element per line for reading and editing.
 * Elements holding text (`<text>`, `<title>`) stay on one line so their
 * whitespace is unchanged. Returns the input when it does not parse.
 */
export function formatSvgSource(source: string): string {
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  if (
    parsed.querySelector("parsererror") ||
    parsed.documentElement.localName !== "svg"
  ) {
    return source;
  }
  const serializer = new XMLSerializer();
  const serialize = (node: Node, isRoot: boolean): string => {
    const markup = serializer.serializeToString(node);
    // A detached child restates its namespace; the root already declares it.
    return isRoot ? markup : markup.replace(SVG_NAMESPACE_ATTRIBUTE, "");
  };
  const lines: string[] = [];
  const visit = (element: Element, depth: number): void => {
    const indent = "  ".repeat(depth);
    const children = Array.from(element.childNodes).filter(
      (child) =>
        child.nodeType !== Node.TEXT_NODE || child.textContent?.trim() !== ""
    );
    if (
      children.length === 0 ||
      !children.every((child) => child.nodeType === Node.ELEMENT_NODE)
    ) {
      lines.push(indent + serialize(element, depth === 0));
      return;
    }
    const open = serialize(element.cloneNode(false), depth === 0);
    lines.push(indent + open.replace(/\s*\/>$/, ">"));
    for (const child of children) {
      visit(child as Element, depth + 1);
    }
    lines.push(`${indent}</${element.tagName}>`);
  };
  visit(parsed.documentElement, 0);
  return lines.join("\n");
}

/** Elements every split layer keeps: definitions and document metadata. */
const SHARED_SVG_ELEMENTS = new Set(["defs", "title", "desc", "metadata"]);

export interface VectorLayerEntry {
  name: string;
  source: string;
}

function groupName(group: Element, index: number): string {
  const label =
    group.getAttribute("data-name") ??
    group.getAttribute("inkscape:label") ??
    group.getAttribute("aria-label") ??
    group.getAttribute("id");
  const trimmed = label?.replace(/[_-]+/g, " ").trim();
  return trimmed ? trimmed : `Layer ${index}`;
}

/**
 * Split a layered SVG into one SVG per top-level group, bottom to top, the
 * shape SVG layering models return. Each part keeps the root's attributes
 * and the shared `<defs>`, so gradients and masks still resolve. Drawing
 * elements between groups form a layer of their own. A document with fewer
 * than two groups comes back whole as one entry.
 */
export function splitLayeredSvg(source: string, fallbackName: string): VectorLayerEntry[] {
  const whole = [{ name: fallbackName, source }];
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = parsed.documentElement;
  if (parsed.querySelector("parsererror") || root.localName !== "svg") {
    return whole;
  }
  const children = Array.from(root.children);
  const groups = children.filter((child) => child.localName === "g");
  if (groups.length < 2) {
    return whole;
  }
  const shared = children.filter((child) => SHARED_SVG_ELEMENTS.has(child.localName));
  const parts: { name: string | null; nodes: Element[] }[] = [];
  for (const child of children) {
    if (SHARED_SVG_ELEMENTS.has(child.localName)) {
      continue;
    }
    if (child.localName === "g") {
      parts.push({ name: null, nodes: [child] });
      continue;
    }
    const last = parts[parts.length - 1];
    if (last && last.nodes[0].localName !== "g") {
      last.nodes.push(child);
    } else {
      parts.push({ name: null, nodes: [child] });
    }
  }
  const serializer = new XMLSerializer();
  return parts.map((part, index) => {
    const shell = root.cloneNode(false) as Element;
    for (const node of [...shared, ...part.nodes]) {
      shell.appendChild(node.cloneNode(true));
    }
    const first = part.nodes[0];
    return {
      name: first.localName === "g" ? groupName(first, index + 1) : `Layer ${index + 1}`,
      source: serializer.serializeToString(shell)
    };
  });
}
