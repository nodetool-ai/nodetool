import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import { tagAsServer } from "@nodetool-ai/nodes-utils";
import type { Platform } from "@nodetool-ai/protocol";
import { rasterizeSvg } from "@nodetool-ai/runtime";

// SVGToImage rasterizes via the runtime's `rasterizeSvg` helper (backed by
// `sharp` on Node), so it stays Node-only (its per-class override below wins
// over the list-level tagAsServer). Document is a pure string generator and
// stays server-portable.
const NODE_ONLY: readonly Platform[] = ["node"];

type SvgElementLike = {
  name: string;
  attributes?: Record<string, string>;
  children?: SvgElementLike[];
  content?: string;
};

/**
 * What a `list[svg_element]` slot delivers: an element, a nested list of them,
 * or a scalar somebody wired straight into the slot.
 */
type SvgContent =
  | SvgElementLike
  | SvgContent[]
  | string
  | number
  | boolean
  | null
  | undefined;

function isSvgElement(content: SvgContent): content is SvgElementLike {
  return (
    content !== null &&
    typeof content === "object" &&
    !Array.isArray(content) &&
    "name" in content
  );
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeXmlAttribute(value: string): string {
  return escapeXmlText(value).replaceAll('"', "&quot;");
}

function elementToString(el: SvgElementLike): string {
  const attrs = Object.entries(el.attributes ?? {})
    .map(([k, v]) => `${k}="${escapeXmlAttribute(String(v))}"`)
    .join(" ");
  const open = attrs ? `<${el.name} ${attrs}>` : `<${el.name}>`;
  const children = (el.children ?? []).map(elementToString).join("");
  const content = escapeXmlText(String(el.content ?? ""));
  return `${open}${content}${children}</${el.name}>`;
}

function svgDocument(
  content: string,
  width: number,
  height: number,
  viewBox: string
): string {
  const escapedWidth = escapeXmlAttribute(String(width));
  const escapedHeight = escapeXmlAttribute(String(height));
  const escapedViewBox = escapeXmlAttribute(String(viewBox ?? ""));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${escapedWidth}" height="${escapedHeight}" viewBox="${escapedViewBox}">${content}</svg>`;
}

function normalizeContent(content: SvgContent): string {
  if (Array.isArray(content)) {
    return content.map((child) => normalizeContent(child)).join("\n");
  }
  if (isSvgElement(content)) {
    return elementToString(content);
  }
  return String(content ?? "");
}

/** Output handles DocumentLibNode.process() emits. */
type DocumentLibNodeOutputs = {
  output: { data: string };
};

export class DocumentLibNode extends BaseNode {
  static readonly nodeType = "lib.svg.Document";
  static readonly retrySafe = true;
  static readonly title = "SVG Document";
  static readonly description =
    "Combine SVG elements into a complete SVG document.\n    svg, document, combine\n\n    Use cases:\n    - Combine multiple SVG elements into a single document\n    - Set document-level properties like viewBox and dimensions\n    - Export complete SVG documents";
  static readonly inlineFields = [];
  static readonly inputFields = ["elements"];
  static readonly metadataOutputTypes = {
    output: "svg"
  };

  @prop({
    type: "list[svg_element]",
    default: [],
    title: "Elements",
    description: "List of SVG elements"
  })
  declare elements: SvgContent[];

  @prop({
    type: "int",
    default: 800,
    title: "Width",
    description: "Document width",
    min: 1,
    max: 4096
  })
  declare width: number;

  @prop({
    type: "int",
    default: 600,
    title: "Height",
    description: "Document height",
    min: 1,
    max: 4096
  })
  declare height: number;

  @prop({
    type: "str",
    default: "0 0 800 600",
    title: "Viewbox",
    description: "SVG viewBox attribute"
  })
  declare viewBox: string;

  async process(): Promise<DocumentLibNodeOutputs> {
    const content = normalizeContent(this.elements);
    const doc = svgDocument(content, this.width, this.height, this.viewBox);
    return { output: { data: Buffer.from(doc, "utf-8").toString("base64") } };
  }
}

/** Output handles SVGToImageLibNode.process() emits. */
type SVGToImageLibNodeOutputs = {
  output: {
    type: string;
    data: string;
    mimeType: string;
    width: number;
    height: number;
  };
};

export class SVGToImageLibNode extends BaseNode {
  static readonly nodeType = "lib.svg.SVGToImage";
  static readonly retrySafe = true;
  // Native `sharp` rasterization — Node only. Overrides the LIB_SVG_NODES
  // tagAsServer tag (per-class platforms always win over the list tagger).
  static readonly platforms = NODE_ONLY;
  static readonly title = "SVG to Image";
  static readonly description =
    "Create an SVG document and convert it to a raster image in one step.\n    svg, document, raster, convert\n\n    Use cases:\n    - Create and rasterize SVG documents in a single operation\n    - Generate image files from SVG elements\n    - Convert vector graphics to bitmap format with custom dimensions";
  static readonly inlineFields = [];
  static readonly inputFields = ["elements"];
  static readonly metadataOutputTypes = {
    output: "image"
  };

  @prop({
    type: "list[svg_element]",
    default: [],
    title: "Elements",
    description: "List of SVG elements"
  })
  declare elements: SvgContent[];

  @prop({
    type: "int",
    default: 800,
    title: "Width",
    description: "Document width",
    min: 1,
    max: 4096
  })
  declare width: number;

  @prop({
    type: "int",
    default: 600,
    title: "Height",
    description: "Document height",
    min: 1,
    max: 4096
  })
  declare height: number;

  @prop({
    type: "str",
    default: "0 0 800 600",
    title: "Viewbox",
    description: "SVG viewBox attribute"
  })
  declare viewBox: string;

  @prop({
    type: "int",
    default: 1,
    title: "Scale",
    description: "Scale factor for rasterization",
    min: 1,
    max: 10
  })
  declare scale: number;

  async process(): Promise<SVGToImageLibNodeOutputs> {
    const content = normalizeContent(this.elements);
    const { width, height, scale } = this;
    const doc = svgDocument(content, width, height, this.viewBox);
    const svgBytes = new TextEncoder().encode(doc);
    const { data, width: outWidth, height: outHeight } = await rasterizeSvg(
      svgBytes,
      {
        width: width * scale,
        height: height * scale,
        density: 72 * scale
      }
    );
    return {
      output: {
        type: "image",
        data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64"),
        mimeType: "image/png",
        width: outWidth,
        height: outHeight
      }
    };
  }
}

export const LIB_SVG_NODES = tagAsServer([DocumentLibNode, SVGToImageLibNode]);
