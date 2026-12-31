// @vitest-environment jsdom
import { act, renderHook } from "../render.js";
import { stub } from "../doubles.js";
import type { SketchCanvasRef } from "../../src/components/SketchCanvas.js";
import { useTransformActions } from "../../src/components/hooks/useTransformActions.js";
import { createSketchStore } from "../instance.js";
import {
  createVectorLayer,
  formatSvgSource,
  getVectorSource,
  prepareVectorSvg,
  splitLayeredSvg
} from "../../src/components/vectorLayer.js";
import { deserializeDocument, serializeDocument } from "../../src/components/serialization/index.js";
import { layerAllowsTransformWhilePixelLocked } from "../../src/components/types/index.js";

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><text x="5" y="20">Café 海</text><path d="M0 0L100 70" stroke="red"/></svg>';

describe("vector layers", () => {
  it("retains SVG and Unicode through document save and load", () => {
    const store = createSketchStore();
    const id = store.getState().addVectorLayer("Title", svg);
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    const loaded = deserializeDocument(
      serializeDocument(store.getState().document)
    );
    const layer = loaded?.layers.find((entry) => entry.id === id);
    expect(layer).toMatchObject({
      type: "vector",
      locked: true,
      contentBounds: { width: 120, height: 80 }
    });
    expect(getVectorSource(layer!)).toContain("Café 海");
    expect(getVectorSource(layer!)).toContain('<path d="M0 0L100 70"');
    expect(layerAllowsTransformWhilePixelLocked(layer!)).toBe(true);
  });

  it("undoes and redoes import, source editing, and explicit rasterization", () => {
    const store = createSketchStore();
    const id = store.getState().addVectorLayer("Title", svg);
    const original = store.getState().document.layers.at(-1)!;
    store.getState().undo();
    expect(
      store.getState().document.layers.some((layer) => layer.id === id)
    ).toBe(false);
    store.getState().redo();
    expect(store.getState().document.layers.at(-1)?.data).toBe(original.data);
    store
      .getState()
      .setVectorLayerSource(id, svg.replace("Café 海", "New title"));
    const edited = store.getState().document.layers.at(-1)!;
    expect(getVectorSource(edited)).toContain("New title");
    store.getState().undo();
    expect(store.getState().document.layers.at(-1)?.data).toBe(original.data);
    store.getState().redo();
    store
      .getState()
      .rasterizeVectorLayer(id, "data:image/png;base64,AA==", edited.data);
    expect(store.getState().document.layers.at(-1)).toMatchObject({
      type: "raster",
      locked: false
    });
    store.getState().undo();
    expect(store.getState().document.layers.at(-1)).toMatchObject({
      type: "vector",
      data: edited.data
    });
    store.getState().redo();
    expect(store.getState().document.layers.at(-1)?.type).toBe("raster");
  });

  it("protects source from raster readbacks and stale conversions", () => {
    const store = createSketchStore();
    const id = store.getState().addVectorLayer("Title", svg);
    const original = store.getState().document.layers.at(-1)!;
    store.getState().updateLayerData(id, "data:image/png;base64,AA==");
    expect(store.getState().document.layers.at(-1)?.data).toBe(original.data);
    store
      .getState()
      .setVectorLayerSource(id, svg.replace("Café 海", "Changed"));
    expect(() =>
      store.getState().rasterizeVectorLayer(id, "png", original.data)
    ).toThrow("changed");
    store.getState().duplicateLayer(id);
    expect(store.getState().document.layers.at(-1)).toMatchObject({
      type: "vector",
      locked: true
    });
  });

  it("removes executable markup and external resources while preserving local gradients", () => {
    const source = prepareVectorSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80" onload="alert(1)"><script>alert(1)</script><foreignObject><div>bad</div></foreignObject><image href="https://example.com/a.png"/><style>@import "https://example.com/a.css";</style><defs><linearGradient id="g"><stop stop-color="red"/></linearGradient></defs><rect width="100" height="80" fill="url(#g)"/><use href="https://example.com/a.svg#x"/></svg>'
    ).source;
    expect(source).not.toMatch(
      /script|onload|foreignObject|https:\/\/example|@import/
    );
    expect(source).toContain('fill="url(#g)"');
    expect(source).toContain("linearGradient");
  });

  it.each(["not svg", "<svg><path></svg>", '<svg width="999999"/>'])(
    "rejects invalid SVG: %s",
    (source) => {
      expect(() => createVectorLayer("Invalid", source)).toThrow();
    }
  );
});

it("renders transformed vector geometry from the SVG image, not its sampling buffer", async () => {
  const { drawWithTransform } = await import("../../src/components/rendering/canvas2d/composite.js");
  const { setVectorSource } = await import("../../src/components/rendering/vectorSource.js");
  const canvas = document.createElement("canvas");
  canvas.width = 120;
  canvas.height = 80;
  const image = new Image();
  setVectorSource(canvas, image);
  const context = document.createElement("canvas").getContext("2d")!;
  const draw = vi
    .spyOn(context, "drawImage")
    .mockImplementation(() => undefined);
  const layer = createVectorLayer("Title", svg);
  layer.transform = {
    kind: "affine",
    x: 30,
    y: 40,
    scaleX: 4,
    scaleY: 4,
    rotation: 0
  };
  drawWithTransform(context, canvas, { x: 30, y: 40 }, layer);
  expect(draw).toHaveBeenCalledWith(image, -60, -40, 120, 80);
  draw.mockClear();
  drawWithTransform(
    context,
    canvas,
    { x: 30, y: 40 },
    { ...layer, type: "raster" }
  );
  expect(draw).toHaveBeenCalledWith(canvas, -60, -40);
});


it("commits and undoes a vector transform without baking its pixels", () => {
  const store = createSketchStore();
  const id = store.getState().addVectorLayer("Title", svg);
  const original = store.getState().document.layers.at(-1)!;
  store.getState().pushHistory("before transform");
  store.getState().setLayerTransform(id, {
    kind: "affine", x: 40, y: 20, scaleX: 3, scaleY: 3, rotation: 0.2
  });
  const bake = vi.fn();
  const { result } = renderHook(() => useTransformActions({
    ...store.getState(),
    canvasRef: { current: stub<SketchCanvasRef>({ reconcileLayerToDocumentSpace: bake }) },
    syncSketchOutputsNow: vi.fn()
  }));
  act(() => { result.current.handleTransformCommit(); });
  expect(bake).not.toHaveBeenCalled();
  expect(store.getState().document.layers.at(-1)).toMatchObject({
    data: original.data, type: "vector", transform: { scaleX: 3, x: 40 }
  });
  store.getState().undo();
  expect(store.getState().document.layers.at(-1)).toMatchObject({
    data: original.data, type: "vector", transform: original.transform
  });
});

describe("formatSvgSource", () => {
  it("puts one element per line and keeps text content intact", () => {
    const formatted = formatSvgSource(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><g fill="red"><path d="M0 0L1 1"/><text x="1"> Hi <tspan>there</tspan></text></g></svg>'
    );
    expect(formatted).toBe(
      [
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">',
        '  <g fill="red">',
        '    <path d="M0 0L1 1"/>',
        '    <text x="1"> Hi <tspan>there</tspan></text>',
        "  </g>",
        "</svg>"
      ].join("\n")
    );
    expect(formatSvgSource(formatted)).toBe(formatted);
    expect(prepareVectorSvg(formatted).width).toBe(10);
  });

  it("returns markup that does not parse unchanged", () => {
    expect(formatSvgSource("<svg")).toBe("<svg");
  });
});

describe("layered SVG", () => {
  const layered = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">',
    '<defs><linearGradient id="sky"><stop offset="0" stop-color="#9cf"/></linearGradient></defs>',
    '<rect width="100" height="100" fill="url(#sky)"/>',
    '<g id="hill_back"><path d="M0 100L50 40L100 100Z" fill="#383"/></g>',
    '<g data-name="Sun"><circle cx="80" cy="20" r="10" fill="#fc0"/></g>',
    "</svg>"
  ].join("");

  it("splits top-level groups into layers, bottom to top, with shared defs", () => {
    const parts = splitLayeredSvg(layered, "Landscape");
    expect(parts.map((part) => part.name)).toEqual(["Layer 1", "hill back", "Sun"]);
    for (const part of parts) {
      expect(part.source).toContain('<linearGradient id="sky">');
      expect(part.source).toContain('viewBox="0 0 100 100"');
    }
    expect(parts[1].source).toContain("M0 100L50 40L100 100Z");
    expect(parts[1].source).not.toContain("circle");
  });

  it("keeps a document with fewer than two groups whole", () => {
    const single = '<svg xmlns="http://www.w3.org/2000/svg"><g><rect width="1" height="1"/></g></svg>';
    expect(splitLayeredSvg(single, "Icon")).toEqual([{ name: "Icon", source: single }]);
    expect(splitLayeredSvg("not svg", "Broken")).toEqual([{ name: "Broken", source: "not svg" }]);
  });

  it("adds the split layers as one undo step", () => {
    const store = createSketchStore();
    const before = store.getState().document.layers.length;
    const ids = store.getState().addVectorLayers(splitLayeredSvg(layered, "Landscape"));
    const state = store.getState();
    expect(ids).toHaveLength(3);
    expect(state.document.layers.slice(before).map((layer) => layer.name)).toEqual([
      "Layer 1",
      "hill back",
      "Sun"
    ]);
    expect(state.document.activeLayerId).toBe(ids[2]);
    state.undo();
    expect(store.getState().document.layers).toHaveLength(before);
  });

  it("moves safe style declarations onto attributes and drops unsafe ones", () => {
    const { source } = prepareVectorSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" style="fill:#f00; stroke-width: 2 !important; background:url(https://x.test/a.png); fill-opacity:0.5" fill-opacity="1"/></svg>'
    );
    expect(source).toContain('fill="#f00"');
    expect(source).toContain('stroke-width="2"');
    expect(source).toContain('fill-opacity="1"');
    expect(source).not.toContain("style=");
    expect(source).not.toContain("x.test");
  });

  it("keeps embedded raster images and drops linked ones", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const { source } = prepareVectorSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><image href="${png}" width="10" height="10"/><image href="https://x.test/a.png" width="10" height="10"/></svg>`
    );
    expect(source).toContain(png);
    expect(source).not.toContain("x.test");
    expect(source.match(/<image/g)).toHaveLength(1);
  });
});
