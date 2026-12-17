/**
 * SVG detection and rasterization.
 *
 * A vector reaches every raster path — a vision provider's image block, a crop,
 * a downscale — only through `rasterizeSvg`, and it is the one decode in this
 * package whose input is markup written by a model. The refusals are the point:
 * an SVG that references anything outside itself is rendered by librsvg against
 * this host's own filesystem and network.
 */
import { describe, it, expect } from "vitest";
import {
  rasterizeSvg,
  rasterizeSvgInput,
  SVG_GENERATION_SIDE
} from "../src/image-codec.js";
import { isSvgBytes, SVG_MIME } from "../src/providers/image-mime.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const svg = (body = '<rect width="10" height="10" fill="red"/>', attrs = ''): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"${attrs}>${body}</svg>`;

describe("isSvgBytes", () => {
  it("recognizes an svg root however it is preceded", () => {
    expect(isSvgBytes(bytes(svg()))).toBe(true);
    expect(isSvgBytes(bytes(`<?xml version="1.0"?>\n${svg()}`))).toBe(true);
    expect(isSvgBytes(bytes(`<!-- a comment -->\n<SVG></SVG>`))).toBe(true);
  });

  it("rejects raster containers and unrelated text", () => {
    expect(isSvgBytes(new Uint8Array(PNG_SIGNATURE))).toBe(false);
    expect(isSvgBytes(bytes("plain text"))).toBe(false);
    expect(isSvgBytes(new Uint8Array())).toBe(false);
    // A tag whose name merely starts with "svg".
    expect(isSvgBytes(bytes("<svgish/>"))).toBe(false);
  });

  it("does not decode the whole file to answer", () => {
    // The root sits past the window, so this reads false — the point is that
    // the answer comes from a bounded read, not from megabytes of markup.
    const padded = `<!--${"x".repeat(4000)}-->${svg()}`;
    expect(isSvgBytes(bytes(padded))).toBe(false);
  });

  it("names the MIME the rest of the stack stores SVG under", () => {
    expect(SVG_MIME).toBe("image/svg+xml");
  });
});

describe("rasterizeSvg", () => {
  it("renders to PNG bytes", async () => {
    const out = await rasterizeSvg(bytes(svg()));
    expect([...out.data.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(out.width).toBeGreaterThan(0);
    expect(out.height).toBeGreaterThan(0);
  });

  it("scales a small vector up to something readable", async () => {
    // 10 user units at 1:1 is a 10px PNG. minSide is what makes the render
    // worth showing a model.
    const out = await rasterizeSvg(bytes(svg()), { minSide: 512 });
    expect(Math.max(out.width, out.height)).toBeGreaterThanOrEqual(512);
  });

  it("honors maxSide", async () => {
    const out = await rasterizeSvg(bytes(svg()), { minSide: 1024, maxSide: 128 });
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(128);
  });

  it("renders a document with no intrinsic size", async () => {
    const out = await rasterizeSvg(
      bytes('<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/></svg>')
    );
    expect([...out.data.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  });

  it.each([
    ['<image href="/etc/passwd"/>', "/etc/passwd"],
    ['<image xlink:href="http://169.254.169.254/latest"/>', "169.254.169.254"],
    ['<use href="file:///etc/hosts"/>', "file:///etc/hosts"],
    ['<rect width="1" height="1" fill="url(https://example.com/x.svg#g)"/>', "example.com"]
  ])("refuses markup that reaches outside itself (%s)", async (body, needle) => {
    await expect(rasterizeSvg(bytes(svg(body)))).rejects.toThrow(needle);
  });

  it("allows the references that stay inside the document", async () => {
    const inline =
      '<defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs>' +
      '<rect width="10" height="10" fill="url(#g)"/>' +
      '<image href="data:image/png;base64,iVBORw0KGgo=" width="1" height="1"/>';
    const out = await rasterizeSvg(bytes(svg(inline)));
    expect([...out.data.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  });

  it.each([
    ["url( followed by spaces and never closed", `url(${" ".repeat(20000)}`],
    ["an href quote opened and never closed", `<svg href="${" ".repeat(20000)}`],
    ["doubled spaces throughout", `<svg ${"  ".repeat(20000)}/>`],
    ["nothing but url( openers", "url(".repeat(500000)],
    ["nothing but href= openers", "href=".repeat(500000)],
    ["an href with a long run of spaces before its =", `href${" ".repeat(200000)}`]
  ])("scans %s in linear time", async (_label, markup) => {
    // Two shapes of the same bug, both found by CodeQL and both reproduced
    // before fixing. A regex that screened the value inline put `\s*` beside a
    // class matching whitespace, and `"url(" + 2000 spaces` did not finish in
    // five minutes. Matching the value at all then restarted the scan at every
    // candidate: `"url(".repeat(400_000)` took 15 seconds. Either one made
    // `view_image` on an agent-written SVG a way to hang the process.
    const started = Date.now();
    await rasterizeSvg(bytes(markup)).catch(() => undefined);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("refuses a document over the size cap", async () => {
    const huge = bytes(svg(`<!--${"x".repeat(9 * 1024 * 1024)}-->`));
    await expect(rasterizeSvg(huge)).rejects.toThrow(/limit for rasterization/);
  });

  it("honors explicit width, height, and density options", async () => {
    const rectSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" viewBox="0 0 100 50">' +
      '<rect width="100" height="50" fill="#ff0000"/></svg>';
    const out = await rasterizeSvg(bytes(rectSvg), {
      width: 200,
      height: 100,
      density: 144
    });
    expect([...out.data.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(out.width).toBe(200);
    expect(out.height).toBe(100);
  });
});

describe("rasterizeSvgInput", () => {
  it("renders an SVG at the generation size, longest side first", async () => {
    const wide = bytes(
      '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="18"><rect width="32" height="18" fill="red"/></svg>'
    );
    const out = await rasterizeSvgInput(wide);
    expect(Array.from(out.subarray(0, 8))).toEqual(PNG_SIGNATURE);
    const sharp = (await import("sharp")).default;
    const meta = await sharp(Buffer.from(out)).metadata();
    expect(meta.width).toBe(SVG_GENERATION_SIDE);
    expect(meta.height).toBe(Math.round((SVG_GENERATION_SIDE * 18) / 32));
  });

  it("scales a large SVG down to the generation size", async () => {
    const large = bytes(
      '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="3000"><rect width="3000" height="3000"/></svg>'
    );
    const sharp = (await import("sharp")).default;
    const meta = await sharp(Buffer.from(await rasterizeSvgInput(large))).metadata();
    expect(meta.width).toBe(SVG_GENERATION_SIDE);
    expect(meta.height).toBe(SVG_GENERATION_SIDE);
  });

  it("passes raster bytes and non-images through untouched", async () => {
    const png = new Uint8Array([...PNG_SIGNATURE, 0, 0, 0, 0]);
    expect(await rasterizeSvgInput(png)).toBe(png);
    const text = bytes("plain text");
    expect(await rasterizeSvgInput(text)).toBe(text);
  });
});
