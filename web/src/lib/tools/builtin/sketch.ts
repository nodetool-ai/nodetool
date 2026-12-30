import { z } from "zod";
import { FrontendToolRegistry } from "../frontendTools";
import {
  getSketchAgentHandler,
  type SketchRenderedAssetResult
} from "../../../editor_host/sketch/components/sketchAgentBridge";
import { docUrl } from "./resourceLinks";

/**
 * Frontend tools that let the agent drive a live image / sketch editor —
 * adding and arranging layers, generating imagery, recoloring, and reshaping the
 * canvas like a real editor.
 *
 * They delegate to the handler each open {@link SketchEditor} registers on the
 * {@link sketchAgentBridge} under its document id. When the requested id is not
 * open, `getSketchAgentHandler` throws an error naming the ids that are, and
 * the tool layer surfaces it back to the agent.
 *
 * Conventions:
 *   - Every tool takes a required `sketch_id` naming the target document; there
 *     is no implicit "focused editor".
 *   - Layers are addressed by id, by (case-insensitive) name, or the literal
 *     `"active"` for the active layer.
 *   - Call `ui_sketch_get_state` first to discover the ids/names other tools
 *     need.
 */

const sketchIdParam = z
  .string()
  .describe(
    "Id of the target image document. The ui_context block in the system prompt lists the open image document ids; `ui_sketch_get_state` returns the id of the document it read."
  );

const targetParam = z
  .string()
  .describe(
    'Layer id, layer name (case-insensitive), or the literal "active" for the active layer.'
  );

const blendModeEnum = z.enum([
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "add"
]);

const toolEnum = z.enum([
  "move",
  "transform",
  "select",
  "brush",
  "pencil",
  "eraser",
  "eyedropper",
  "fill",
  "shape",
  "blur",
  "gradient",
  "crop",
  "clone_stamp",
  "adjust",
  "segment"
]);

const withAssetLink = (asset: SketchRenderedAssetResult) => ({
  ...asset,
  url: docUrl("asset", asset.assetId),
  asset_url: asset.url
});

FrontendToolRegistry.register({
  name: "ui_sketch_get_state",
  description:
    "Read the specified image document: name, canvas size, the active layer, foreground/background color, the active tool, whether a pixel selection is active, and every layer (id, name, type, visibility, opacity, blend mode, lock state, and any generation binding prompt/provider/model/status). Call this first to discover what's on the canvas and to get the ids/names other image-editor tools need.",
  parameters: z.object({ sketch_id: sketchIdParam }),
  async execute({ sketch_id }) {
    const snapshot = getSketchAgentHandler(sketch_id).getSnapshot();
    return { ok: true, ...snapshot };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_add_layer",
  description:
    "Add a new layer above the active one. `type` is raster (default) or mask. Optionally give it a `name` and a `fillColor` (hex) to fill it with a solid color.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    name: z.string().optional(),
    type: z.enum(["raster", "mask"]).optional(),
    fillColor: z
      .string()
      .optional()
      .describe("Hex color to fill the new layer with, e.g. #ff0000.")
  }),
  async execute({ sketch_id, name, type, fillColor }) {
    const layer = getSketchAgentHandler(sketch_id).addLayer({
      name,
      type,
      fillColor
    });
    return {
      ok: true,
      layer,
      url: docUrl("sketch", sketch_id, { key: "layer", value: layer.id })
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_remove_layer",
  description: "Delete a layer from the specified image document.",
  parameters: z.object({ sketch_id: sketchIdParam, target: targetParam }),
  async execute({ sketch_id, target }) {
    const layer = getSketchAgentHandler(sketch_id).removeLayer(target);
    return { ok: true, deleted: layer, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_duplicate_layer",
  description:
    "Duplicate a layer. The copy is inserted directly above the source.",
  parameters: z.object({ sketch_id: sketchIdParam, target: targetParam }),
  async execute({ sketch_id, target }) {
    const layer = getSketchAgentHandler(sketch_id).duplicateLayer(target);
    return {
      ok: true,
      layer,
      url: docUrl("sketch", sketch_id, { key: "layer", value: layer.id })
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_select_layer",
  description: "Make a layer the active layer (subsequent edits target it).",
  parameters: z.object({ sketch_id: sketchIdParam, target: targetParam }),
  async execute({ sketch_id, target }) {
    const layer = getSketchAgentHandler(sketch_id).selectLayer(target);
    return { ok: true, active: layer };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_set_layer_props",
  description:
    "Change a layer's properties: `name`, `visible`, `opacity` (0..1), `blendMode`, `locked`, or `alphaLock` (lock transparency). Omit a field to leave it unchanged.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam,
    name: z.string().optional(),
    visible: z.boolean().optional(),
    opacity: z.number().min(0).max(1).optional(),
    blendMode: blendModeEnum.optional(),
    locked: z.boolean().optional(),
    alphaLock: z.boolean().optional()
  }),
  async execute({ sketch_id, target, ...patch }) {
    const layer = getSketchAgentHandler(sketch_id).setLayerProps(target, patch);
    return {
      ok: true,
      layer,
      url: docUrl("sketch", sketch_id, { key: "layer", value: layer.id })
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_reorder_layer",
  description:
    "Move a layer up or down in the stack. `up` moves it toward the top (composited above its neighbors); `down` moves it toward the bottom.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam,
    direction: z.enum(["up", "down"])
  }),
  async execute({ sketch_id, target, direction }) {
    const layer = getSketchAgentHandler(sketch_id).reorderLayer(
      target,
      direction
    );
    return {
      ok: true,
      layer,
      url: docUrl("sketch", sketch_id, { key: "layer", value: layer.id })
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_merge_down",
  description:
    "Merge a layer into the layer directly below it, replacing the two with a single flattened raster layer.",
  parameters: z.object({ sketch_id: sketchIdParam, target: targetParam }),
  async execute({ sketch_id, target }) {
    const layer = getSketchAgentHandler(sketch_id).mergeLayerDown(target);
    return {
      ok: true,
      layer,
      url: layer
        ? docUrl("sketch", sketch_id, { key: "layer", value: layer.id })
        : docUrl("sketch", sketch_id)
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_flatten_visible",
  description:
    "Flatten all visible layers into a single raster layer. Returns the resulting layer.",
  parameters: z.object({ sketch_id: sketchIdParam }),
  async execute({ sketch_id }) {
    const layer = getSketchAgentHandler(sketch_id).flattenVisible();
    return {
      ok: true,
      layer,
      url: docUrl("sketch", sketch_id, { key: "layer", value: layer.id })
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_generate",
  description:
    'Generate imagery onto a new layer. `kind` is text-to-image (from a prompt) or image-to-image (transform an existing layer — pass `sourceLayer`). Provide `provider` and `model` (discover valid ones with the model-search tool); when omitted the last-used image model is reused. Optional `width`/`height` (default the canvas size), `aspectRatio` (e.g. "16:9"), and `resolution` (e.g. "1K") shape the output for models that use size enums. Generation starts immediately unless `autoGenerate` is false. Poll ui_sketch_get_state for the layer\'s binding status.',
  parameters: z.object({
    sketch_id: sketchIdParam,
    kind: z.enum(["text-to-image", "image-to-image"]),
    prompt: z.string(),
    name: z.string().optional(),
    sourceLayer: targetParam
      .optional()
      .describe("For image-to-image: the layer to transform."),
    provider: z.string().optional(),
    model: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    aspectRatio: z.string().optional(),
    resolution: z.string().optional(),
    seed: z
      .number()
      .int()
      .optional()
      .describe(
        "Sampling seed. Call once per variation with the same prompt, size and model and a different seed to get a set to choose from."
      ),
    autoGenerate: z.boolean().optional()
  }),
  async execute({ sketch_id, ...args }) {
    const result = await getSketchAgentHandler(sketch_id).generate(args);
    return {
      ok: true,
      ...result,
      url: docUrl("sketch", sketch_id, { key: "layer", value: result.layer.id })
    };
  }
});

const setupStageEnum = z.enum(["idea", "useCase", "review", "look", "done"]);

FrontendToolRegistry.register({
  name: "ui_sketch_set_setup",
  description:
    "Write the guided image flow's state onto an image document: the `brief` (what the picture should be), the `use_case` (product, portrait, key-art, social, logo, concept, texture), how many `variations` to render, and the `stage` the flow resumes at. Nothing is rendered here — this is the step-by-step state the Image flow reads, and a document whose stage is `done` opens straight in the editor. Omit a field to leave it unchanged.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    brief: z.string().optional(),
    use_case: z
      .string()
      .optional()
      .describe(
        "One of: product, portrait, key-art, social, logo, concept, texture."
      ),
    variations: z.number().int().min(1).max(8).optional(),
    stage: setupStageEnum
      .optional()
      .describe(
        "Where the flow resumes: idea, useCase, review, look, or done (the editor)."
      )
  }),
  async execute({ sketch_id, ...patch }) {
    const setup = getSketchAgentHandler(sketch_id).setSetup(patch);
    return { ok: true, setup, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_refine_brief",
  description:
    "Expand the image document's brief into the five fields an image model needs — subject, composition, lighting, style words, and what to leave out — and leave the flow at its review step. This creates no layer and starts no generation: it is the cheap text pass the creator edits before anything is rendered. Write the brief with ui_sketch_set_setup first.",
  parameters: z.object({ sketch_id: sketchIdParam }),
  async execute({ sketch_id }) {
    const setup = await getSketchAgentHandler(sketch_id).refineBrief();
    return { ok: true, setup, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_place_image",
  description:
    "Put an existing image onto a layer — an asset from the library, or a URL. `image` is an asset id (find one with the asset tools), an asset:// locator, a data: URL, or an http(s) URL. Omit `target` to place it on a new layer, or name a layer to replace what it shows. The image is drawn at its own size from (`x`, `y`) unless `width`/`height` say otherwise. This is how a picture gets onto a canvas; ui_sketch_generate makes a new one from a prompt instead.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    image: z
      .string()
      .describe(
        "An asset id, an asset:// locator, a data: URL, or an http(s) URL."
      ),
    target: targetParam
      .optional()
      .describe("Layer to place it on. Omit to create a new one."),
    name: z
      .string()
      .optional()
      .describe("Name for the layer created when `target` is omitted."),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().optional(),
    height: z.number().optional()
  }),
  async execute({ sketch_id, ...args }) {
    const result = await getSketchAgentHandler(sketch_id).placeImage(args);
    return {
      ok: true,
      ...result,
      url: docUrl("sketch", sketch_id, { key: "layer", value: result.layerId })
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_set_color",
  description:
    "Set the specified image document's foreground and/or background color (hex). The foreground color is used by the brush, fill, and shape tools.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    foreground: z.string().optional(),
    background: z.string().optional()
  }),
  async execute({ sketch_id, foreground, background }) {
    const handler = getSketchAgentHandler(sketch_id);
    const result: { foreground?: string; background?: string } = {};
    if (foreground !== undefined) {
      result.foreground = handler.setForegroundColor(foreground);
    }
    if (background !== undefined) {
      result.background = handler.setBackgroundColor(background);
    }
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_set_tool",
  description:
    "Select the active tool in the specified image document (e.g. brush, eraser, fill, select, move, transform, crop). Drives which tool the editor's pointer uses.",
  parameters: z.object({ sketch_id: sketchIdParam, tool: toolEnum }),
  async execute({ sketch_id, tool }) {
    const active = getSketchAgentHandler(sketch_id).setActiveTool(tool);
    return { ok: true, activeTool: active };
  }
});

const strokePointSchema = z.object({
  x: z.number(),
  y: z.number(),
  pressure: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Pen pressure in [0,1]; omit for an even, mouse-like stroke.")
});

const strokeSchema = z.object({
  target: targetParam
    .optional()
    .describe("Layer to paint on; defaults to the active layer."),
  tool: z
    .enum(["brush", "pencil", "eraser"])
    .optional()
    .describe(
      "Paint engine (default `brush`). `pencil` is aliased hard-edged, `eraser` removes pixels."
    ),
  points: z
    .array(strokePointSchema)
    .min(1)
    .describe(
      "Polyline the stroke follows, in canvas pixels (x right, y down, origin top-left). Dabs are interpolated along each segment, so a smooth curve just needs enough points — roughly one every few pixels of arc."
    ),
  color: z
    .string()
    .optional()
    .describe("Hex color; defaults to the foreground. Ignored by the eraser."),
  size: z.number().min(0.1).optional().describe("Brush diameter in pixels."),
  opacity: z.number().min(0).max(1).optional(),
  hardness: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Edge hardness — 1 is crisp, 0 is a soft airbrushed falloff."),
  closed: z
    .boolean()
    .optional()
    .describe("Connect the last point back to the first, closing the shape.")
});

FrontendToolRegistry.register({
  name: "ui_sketch_stroke",
  description:
    "Paint one or more brush/pencil/eraser strokes onto raster layers — the actual drawing tool. Each stroke is a polyline of canvas-pixel points that the paint engine interpolates into a smooth line, with its own color, size, opacity and hardness. Pass several strokes in one call to draw a whole figure at once; the batch commits as a single undo step. Build curves by sampling points along them (a circle is ~24 points), and put separate parts of a drawing on separate layers so they can be edited independently. Call ui_sketch_get_layer_image afterwards to see what you drew.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    strokes: z.array(strokeSchema).min(1)
  }),
  async execute({ sketch_id, strokes }) {
    const results = getSketchAgentHandler(sketch_id).paintStrokes(strokes);
    return {
      ok: true,
      strokes: results,
      url: docUrl("sketch", sketch_id)
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_resize_canvas",
  description:
    "Resize the canvas (artboard) to `width` x `height` pixels. Existing layers keep their pixels; content outside the new bounds is clipped.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    width: z.number().min(1),
    height: z.number().min(1)
  }),
  async execute({ sketch_id, width, height }) {
    const size = getSketchAgentHandler(sketch_id).resizeCanvas(width, height);
    return { ok: true, ...size, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_selection",
  description:
    "Shape the pixel selection: `all` selects the whole canvas, `invert` inverts the current selection, `clear` deselects. Inpainting and selection-scoped edits act within this selection.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    op: z.enum(["all", "clear", "invert"])
  }),
  async execute({ sketch_id, op }) {
    const result = getSketchAgentHandler(sketch_id).setSelection(op);
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_fill",
  description:
    "Flood fill a connected region on a raster layer starting from canvas pixel coordinates (x, y) with color and tolerance.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .optional()
      .describe("Layer to fill; defaults to the active layer."),
    x: z.number().describe("Start X coordinate in canvas pixels."),
    y: z.number().describe("Start Y coordinate in canvas pixels."),
    color: z
      .string()
      .optional()
      .describe("Fill color (hex/rgba); defaults to the foreground color."),
    tolerance: z
      .number()
      .min(0)
      .max(255)
      .optional()
      .describe("Color matching tolerance (0-255, default 16)."),
    contiguous: z
      .boolean()
      .optional()
      .describe("True to fill connected pixels only (default true).")
  }),
  async execute({ sketch_id, target, x, y, color, tolerance, contiguous }) {
    const result = await getSketchAgentHandler(sketch_id).fill({
      target,
      x,
      y,
      color,
      tolerance,
      contiguous
    });
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_gradient",
  description:
    "Draw a linear or radial gradient across a raster layer from start to end points.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .optional()
      .describe("Layer to paint gradient on; defaults to active layer."),
    type: z.enum(["linear", "radial"]).describe("Gradient style."),
    start: z
      .object({ x: z.number(), y: z.number() })
      .describe("Start point in canvas pixels."),
    end: z
      .object({ x: z.number(), y: z.number() })
      .describe("End point in canvas pixels."),
    stops: z
      .array(
        z.object({
          offset: z.number().min(0).max(1),
          color: z.string()
        })
      )
      .optional()
      .describe(
        "Color stops (offset 0..1, color hex/rgba). Defaults to foreground -> background."
      )
  }),
  async execute({ sketch_id, target, type, start, end, stops }) {
    const result = await getSketchAgentHandler(sketch_id).gradient({
      target,
      type,
      start,
      end,
      stops
    });
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_draw_shape",
  description:
    "Draw geometric shapes (rect, ellipse, line, arrow, polygon, star) with optional fill, stroke, and corner radius.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .optional()
      .describe("Layer to draw shape on; defaults to active layer."),
    shape: z
      .enum(["rect", "ellipse", "line", "arrow", "polygon", "star"])
      .describe("Type of shape."),
    x: z.number().describe("Origin / start X coordinate in canvas pixels."),
    y: z.number().describe("Origin / start Y coordinate in canvas pixels."),
    width: z
      .number()
      .positive()
      .optional()
      .describe("Width in canvas pixels (for rect, ellipse, polygon, star)."),
    height: z
      .number()
      .positive()
      .optional()
      .describe("Height in canvas pixels (for rect, ellipse, polygon, star)."),
    fill: z
      .string()
      .optional()
      .describe("Fill color (hex/rgba); omit for transparent fill."),
    stroke: z.string().optional().describe("Stroke color (hex/rgba)."),
    strokeWidth: z
      .number()
      .min(0)
      .optional()
      .describe("Stroke width in pixels (default 1)."),
    cornerRadius: z
      .number()
      .min(0)
      .optional()
      .describe("Corner radius for rounded rectangles."),
    points: z
      .number()
      .int()
      .min(3)
      .optional()
      .describe("Number of vertices for polygons and stars (e.g. 5)."),
    innerRadius: z
      .number()
      .optional()
      .describe("Inner radius for star shapes.")
  }),
  async execute({
    sketch_id,
    target,
    shape,
    x,
    y,
    width,
    height,
    fill,
    stroke,
    strokeWidth,
    cornerRadius,
    points,
    innerRadius
  }) {
    const result = await getSketchAgentHandler(sketch_id).drawShape({
      target,
      shape,
      x,
      y,
      width,
      height,
      fill,
      stroke,
      strokeWidth,
      cornerRadius,
      points,
      innerRadius
    });
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_set_selection_shape",
  description:
    "Define or modify a pixel selection mask using geometric shapes (rect, ellipse) or polylines (lasso, polygon).",
  parameters: z.object({
    sketch_id: sketchIdParam,
    mode: z
      .enum(["replace", "add", "subtract", "intersect"])
      .optional()
      .describe("Selection combination mode (default replace)."),
    shape: z.enum(["rect", "ellipse", "lasso", "polygon"]),
    bounds: z
      .object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number()
      })
      .optional()
      .describe("Bounding box for rect/ellipse shapes."),
    points: z
      .array(z.object({ x: z.number(), y: z.number() }))
      .optional()
      .describe("Polyline vertices for lasso/polygon shapes."),
    feather: z
      .number()
      .min(0)
      .optional()
      .describe("Feather radius in pixels (default 0).")
  }),
  async execute({ sketch_id, mode, shape, bounds, points, feather }) {
    const result = getSketchAgentHandler(sketch_id).setSelectionShape({
      mode,
      shape,
      bounds,
      points,
      feather
    });
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_transform",
  description:
    "Translate, scale, rotate, or flip a layer's raster pixels or active selection.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .optional()
      .describe("Layer to transform; defaults to active layer."),
    dx: z
      .number()
      .optional()
      .describe("Horizontal translation in pixels (default 0)."),
    dy: z
      .number()
      .optional()
      .describe("Vertical translation in pixels (default 0)."),
    scaleX: z
      .number()
      .optional()
      .describe("Horizontal scale factor (default 1)."),
    scaleY: z
      .number()
      .optional()
      .describe("Vertical scale factor (default 1)."),
    rotation: z
      .number()
      .optional()
      .describe("Rotation in degrees (clockwise, default 0)."),
    flipH: z
      .boolean()
      .optional()
      .describe("Flip horizontally (default false)."),
    flipV: z
      .boolean()
      .optional()
      .describe("Flip vertically (default false).")
  }),
  async execute({
    sketch_id,
    target,
    dx,
    dy,
    scaleX,
    scaleY,
    rotation,
    flipH,
    flipV
  }) {
    const result = await getSketchAgentHandler(sketch_id).transform({
      target,
      dx,
      dy,
      scaleX,
      scaleY,
      rotation,
      flipH,
      flipV
    });
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_adjust_layer",
  description:
    "Apply tone and color adjustments (brightness, contrast, exposure, saturation, hue, blur) to a layer.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .optional()
      .describe("Layer to adjust; defaults to active layer."),
    brightness: z
      .number()
      .min(-1)
      .max(1)
      .optional()
      .describe("Brightness delta in [-1, 1]."),
    contrast: z
      .number()
      .min(-1)
      .max(1)
      .optional()
      .describe("Contrast delta in [-1, 1]."),
    exposure: z
      .number()
      .min(-2)
      .max(2)
      .optional()
      .describe("Exposure EV adjustment in [-2, 2]."),
    saturation: z
      .number()
      .min(-1)
      .max(1)
      .optional()
      .describe("Saturation delta in [-1, 1]."),
    hue: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe("Hue rotation in degrees [-180, 180]."),
    blur: z
      .number()
      .min(0)
      .max(100)
      .optional()
      .describe("Gaussian blur radius in pixels (>= 0).")
  }),
  async execute({
    sketch_id,
    target,
    brightness,
    contrast,
    exposure,
    saturation,
    hue,
    blur
  }) {
    const result = await getSketchAgentHandler(sketch_id).adjustLayer({
      target,
      brightness,
      contrast,
      exposure,
      saturation,
      hue,
      blur
    });
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_crop",
  description:
    "Crop the document canvas or a specific layer to a defined bounding box (x, y, width, height).",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .nullable()
      .optional()
      .describe(
        "Layer to crop; omit or pass null to crop the entire document canvas."
      ),
    x: z.number().describe("Crop origin X in canvas pixels."),
    y: z.number().describe("Crop origin Y in canvas pixels."),
    width: z.number().positive().describe("Crop width in pixels."),
    height: z.number().positive().describe("Crop height in pixels.")
  }),
  async execute({ sketch_id, target, x, y, width, height }) {
    const result = await getSketchAgentHandler(sketch_id).crop({
      target,
      x,
      y,
      width,
      height
    });
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_pick_color",
  description:
    "Sample the pixel color at (x, y) on the composite canvas or on a specific layer (eyedropper).",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .nullable()
      .optional()
      .describe(
        "Layer to sample; omit or pass null for the flattened composite."
      ),
    x: z.number().describe("Sample X in canvas pixels."),
    y: z.number().describe("Sample Y in canvas pixels.")
  }),
  async execute({ sketch_id, target, x, y }) {
    const result = await getSketchAgentHandler(sketch_id).pickColor({
      target,
      x,
      y
    });
    return { ok: true, ...result, url: docUrl("sketch", sketch_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_get_layer_image",
  description:
    "Inspect the canvas as an image. Omit `target` (or pass null) for the flattened composite of all visible layers; pass a layer id/name to read that single layer's pixels. Returns the dimensions plus an image you can visually inspect, so you can see the current artwork before editing it.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .nullable()
      .optional()
      .describe("Layer to read; omit or null for the flattened composite.")
  }),
  async execute({ sketch_id, target }) {
    const { dataUrl, ...meta } = await getSketchAgentHandler(
      sketch_id
    ).getLayerImage(target ?? null);
    return {
      ok: true,
      ...meta,
      note:
        meta.layerId === null
          ? "Flattened composite of all visible layers (PNG)."
          : `Pixels of layer "${meta.layerName ?? meta.layerId}" (PNG).`,
      // The server persists this as a temp image asset and hands the model a
      // handle; the model calls view_image to actually see it. Keeping the
      // base64 out of the result is what stops a full-canvas PNG (~1MB) from
      // blowing the context window.
      image_content: { uri: dataUrl, mimeType: "image/png" }
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_sketch_render_to_asset",
  description:
    "Render the canvas to a PNG (or PNGs) and save it as a temporary asset, returning asset ids and URLs. Provide one of: nothing (or `target` null) → the flattened composite of all visible layers as one asset; a single `target` (id/name) → that one layer; or `targets` (a list of ids/names) → each layer as its own asset, unless `merge` is true, in which case the listed layers are composited (bottom-to-top, honoring opacity/blend) into a single asset. Use this to hand the artwork to another tool or workflow that needs an asset id rather than raw pixels. Assets are throwaway uploads — delete them when done. Returns `assets` (an array of {assetId, url, asset_url, width, height, layerId, layerName}), where `url` is the linkable asset:// resource URI and `asset_url` the storage URL.",
  parameters: z.object({
    sketch_id: sketchIdParam,
    target: targetParam
      .nullable()
      .optional()
      .describe(
        "Single layer to render; omit (with no `targets`) for the flattened composite."
      ),
    targets: z
      .array(targetParam)
      .optional()
      .describe("Multiple layers to render (ids/names)."),
    merge: z
      .boolean()
      .optional()
      .describe(
        "When `targets` is given: composite them into one asset instead of one asset per layer."
      ),
    name: z
      .string()
      .optional()
      .describe("Optional base name for the uploaded asset file(s).")
  }),
  async execute({ sketch_id, target, targets, merge, name }) {
    const handler = getSketchAgentHandler(sketch_id);
    if (targets && targets.length > 0) {
      const assets = await handler.renderLayersToAssets(targets, {
        merge,
        name
      });
      return { ok: true, assets: assets.map(withAssetLink) };
    }
    const result = await handler.renderLayerToAsset(target ?? null, name);
    return { ok: true, assets: [withAssetLink(result)] };
  }
});
