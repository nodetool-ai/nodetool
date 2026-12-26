import { z } from "zod";

import { FrontendToolRegistry } from "../frontendTools";
import { docUrl } from "./resourceLinks";
import {
  getCanvasAgentHandler,
  isReferenceRole
} from "../../../components/creative_canvas/canvasAgentBridge";
import { REFERENCE_ROLES } from "../../../components/creative_canvas/types";

/**
 * Frontend tools for the creative canvas prototype: a free board of images,
 * text, notes, groups, ink and arrows that the user and the agent share.
 *
 * Every tool takes `canvas_id`. Items are addressed by the number the user and
 * the agent both see on them, or by the id `ui_canvas_get_state` returns. Placement is semantic: pass `beside` item ids
 * and the board lays items out without overlapping what is there.
 */

const canvasIdParam = z
  .string()
  .describe("Id of the open creative canvas. The ui_context block names it.");

const itemIdsParam = z.array(z.string()).min(1).describe("Item numbers as shown on the canvas picture, such as \"7\", or ids from ui_canvas_get_state.");

const placementParam = z
  .object({
    beside: z
      .array(z.string())
      .optional()
      .describe("Item numbers or ids to place next to. Default: the user's selection, else the visible area."),
    direction: z.enum(["right", "below"]).optional().describe("Default right.")
  })
  .optional();

FrontendToolRegistry.register({
  name: "ui_canvas_get_state",
  description:
    "Read the creative canvas: every item (image, svg, text, note, frame, ink, pending slot) with its number (`tag`), id, title, caption or text, decision status and reason, the frame it sits in, the user's arrows with labels, which images were derived from which (with the role each input played), earlier requests, and the current selection. `scope` selection (default) returns the selected items, their ink, pinned notes and frames, and the notes their arrows lead to; `all` returns the whole board.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    scope: z.enum(["selection", "all"]).optional()
  }),
  async execute({ canvas_id, scope }) {
    return { ok: true, ...getCanvasAgentHandler(canvas_id).getState(scope ?? "selection") };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_view_items",
  description:
    "Look at the canvas. Each message from the user already carries a picture of what they see; call this to look closer, to look elsewhere, or to check your own work after you place something. Pass `item_ids` for a close view of up to six items with the marks on them, or `area` for the visible canvas (default) or the whole board. Yellow numbers name the items.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    item_ids: itemIdsParam.optional(),
    area: z.enum(["visible", "board"]).optional().describe("Used when item_ids is not given. Default visible.")
  }),
  async execute({ canvas_id, item_ids, area }) {
    if (!item_ids) {
      const { dataUrl } = await getCanvasAgentHandler(canvas_id).viewArea(area ?? "visible");
      return {
        ok: true,
        note: "The canvas with its item numbers.",
        image_content: { uri: dataUrl, mimeType: "image/jpeg" }
      };
    }
    const { dataUrl, order } = await getCanvasAgentHandler(canvas_id).viewItems(item_ids);
    return {
      ok: true,
      order,
      note: "Views from left to right, then down, in the order of `order`. Red strokes are the user's.",
      image_content: { uri: dataUrl, mimeType: "image/jpeg" }
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_export_items",
  description:
    "Upload image items to the asset library and return their asset ids, so image generation and editing tools can use them as inputs. Images the user dropped stay in the browser until exported. An item exported before returns its existing asset id.",
  parameters: z.object({ canvas_id: canvasIdParam, item_ids: itemIdsParam }),
  async execute({ canvas_id, item_ids }) {
    const assets = await getCanvasAgentHandler(canvas_id).exportItems(item_ids);
    return { ok: true, assets };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_add_images",
  description:
    "Place images on the canvas: generated results, edits, or references. `image` is an asset id, an asset:// locator, or an http(s) URL. Several images, or any with a `title`, go into one titled group laid out side by side at the same size. Give each a short `caption` saying how it differs from its siblings. List the inputs in `derived_from` with the role each played (subject, style, lighting, composition, reference) so the board records where each result came from.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    images: z
      .array(z.object({ image: z.string(), caption: z.string().optional() }))
      .min(1)
      .max(12),
    title: z.string().optional().describe("Group title, usually the request in a few words."),
    derived_from: z
      .array(z.object({ item_id: z.string(), role: z.string().optional() }))
      .optional(),
    placement: placementParam
  }),
  async execute({ canvas_id, images, title, derived_from, placement }) {
    const result = await getCanvasAgentHandler(canvas_id).addImages({
      images,
      title,
      derivedFrom: derived_from,
      placement: placement ?? (derived_from?.length ? { beside: derived_from.map((d) => d.item_id) } : undefined)
    });
    return { ok: true, ...result, url: docUrl("asset", canvas_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_add_svg",
  description:
    "Place a sanitized SVG graphic on the canvas: diagrams, flowcharts, lighting/camera plots, wireframes, scene blocking, story arcs, icons, or visual schematics. Pass a complete `<svg viewBox=\"...\">...</svg>` string, an optional `title` and `caption`, and optional `width`/`height` (default 420x300).",
  parameters: z.object({
    canvas_id: canvasIdParam,
    svg: z.string().min(1).describe("Complete `<svg ...>...</svg>` markup with a `viewBox`."),
    title: z.string().optional().describe("Short header title shown at the top of the card."),
    caption: z.string().optional().describe("Short caption shown below the card."),
    width: z.number().min(120).max(1600).optional().describe("Card width in board units. Default 420."),
    height: z.number().min(90).max(1200).optional().describe("Card height in board units. Default 300."),
    placement: placementParam
  }),
  async execute({ canvas_id, svg, title, caption, width, height, placement }) {
    const id = getCanvasAgentHandler(canvas_id).addSvg({
      svg,
      title,
      caption,
      width,
      height,
      placement
    });
    return { ok: true, item_id: id, url: docUrl("asset", canvas_id) };
  }
});

const drawShapeParam = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("circle"),
    cx: z.number().describe("Center X (0..1 normalized when target_id is set, or pixels)."),
    cy: z.number().describe("Center Y (0..1 normalized when target_id is set, or pixels)."),
    rx: z.number().positive().describe("Horizontal radius (0..1 normalized or pixels)."),
    ry: z.number().positive().optional().describe("Vertical radius; defaults to rx for a circle.")
  }),
  z.object({
    type: z.literal("rect"),
    x: z.number().describe("Top-left X (0..1 normalized when target_id is set, or pixels)."),
    y: z.number().describe("Top-left Y (0..1 normalized when target_id is set, or pixels)."),
    width: z.number().positive().describe("Rectangle width (0..1 normalized or pixels)."),
    height: z.number().positive().describe("Rectangle height (0..1 normalized or pixels).")
  }),
  z.object({
    type: z.literal("arrow"),
    x1: z.number().describe("Start X (0..1 normalized when target_id is set, or pixels)."),
    y1: z.number().describe("Start Y (0..1 normalized when target_id is set, or pixels)."),
    x2: z.number().describe("Tip X (0..1 normalized when target_id is set, or pixels)."),
    y2: z.number().describe("Tip Y (0..1 normalized when target_id is set, or pixels).")
  }),
  z.object({
    type: z.literal("path"),
    points: z
      .array(z.tuple([z.number(), z.number()]))
      .min(2)
      .describe("Polyline points `[x, y][]` (0..1 normalized when target_id is set, or pixels).")
  })
]);

FrontendToolRegistry.register({
  name: "ui_canvas_draw",
  description:
    "Draw a vector ink annotation on the canvas or attached to a specific item (`target_id`): circle, rect, arrow, or freehand path. When `target_id` is provided, values in 0..1 are treated as normalized fractions of the target item's size. Optionally attach a `label` note explaining the mark.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    target_id: z
      .string()
      .optional()
      .describe("Optional item number or id to draw onto so the stroke moves with that item."),
    shape: drawShapeParam,
    color: z.enum(["blue", "amber", "white", "black"]).optional().describe("Stroke color. Default blue. Red is the user's pen."),
    label: z.string().optional().describe("Optional short note placed beside the mark.")
  }),
  async execute({ canvas_id, target_id, shape, color, label }) {
    const result = getCanvasAgentHandler(canvas_id).draw({
      targetId: target_id,
      shape,
      color,
      label
    });
    return { ok: true, ...result, url: docUrl("asset", canvas_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_add_cards",
  description:
    "Place 2 to 6 concept/option cards side-by-side in a clean aligned row or grid (optionally inside a titled frame) in one atomic step with zero overlap. Prefer this over multiple separate ui_canvas_add_text calls when presenting options, comparisons, beats, or structured steps.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    cards: z
      .array(
        z.object({
          title: z.string().optional().describe("Optional short card heading."),
          content: z.string().min(1).describe("Card body text."),
          kind: z.enum(["note", "text"]).optional().describe("Default note.")
        })
      )
      .min(2)
      .max(6),
    title: z.string().optional().describe("Optional frame title wrapping all cards."),
    columns: z.number().int().min(1).max(6).optional().describe("Optional columns per row."),
    card_width: z.number().min(180).max(480).optional().describe("Width of each card. Default 260."),
    placement: placementParam
  }),
  async execute({ canvas_id, cards, title, columns, card_width, placement }) {
    const result = getCanvasAgentHandler(canvas_id).addCards({
      cards,
      title,
      columns,
      cardWidth: card_width,
      placement
    });
    return { ok: true, ...result, url: docUrl("asset", canvas_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_add_text",
  description:
    "Add text to the canvas. `kind` text is a plain heading or paragraph; note is a sticky note for a remark, a plan, or a question to the user.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    content: z.string().min(1),
    kind: z.enum(["text", "note"]).optional(),
    placement: placementParam
  }),
  async execute({ canvas_id, content, kind, placement }) {
    const id = getCanvasAgentHandler(canvas_id).addText({ content, kind: kind ?? "note", placement });
    return { ok: true, item_id: id, url: docUrl("asset", canvas_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_annotate",
  description:
    "Put a short note next to one item with an arrow pointing at it: an explanation of a result, or a question about the user's mark. Keep it to one or two sentences.",
  parameters: z.object({ canvas_id: canvasIdParam, target: z.string(), text: z.string().min(1) }),
  async execute({ canvas_id, target, text }) {
    return {
      ok: true,
      ...getCanvasAgentHandler(canvas_id).annotate({ target, text }),
      url: docUrl("asset", canvas_id)
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_connect",
  description: "Draw a labelled arrow from one item to another. Arrows are annotations and run nothing.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    source: z.string(),
    target: z.string(),
    label: z.string().optional()
  }),
  async execute({ canvas_id, source, target, label }) {
    return {
      ok: true,
      arrow_id: getCanvasAgentHandler(canvas_id).connect({ source, target, label }),
      url: docUrl("asset", canvas_id)
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_set_decision",
  description:
    "Record the user's choice on image, svg, or storyboard-shot items: picked, set_aside, or candidate (undecided). Use it only for a choice the user stated, and pass their reason when they gave one.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    item_ids: itemIdsParam,
    status: z.enum(["picked", "set_aside", "candidate"]),
    reason: z.string().optional()
  }),
  async execute({ canvas_id, item_ids, status, reason }) {
    const ids = getCanvasAgentHandler(canvas_id).setDecision({ itemIds: item_ids, status, reason });
    return { ok: true, item_ids: ids, status, url: docUrl("asset", canvas_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_group",
  description: "Wrap items in a titled frame.",
  parameters: z.object({ canvas_id: canvasIdParam, item_ids: itemIdsParam, title: z.string().optional() }),
  async execute({ canvas_id, item_ids, title }) {
    return {
      ok: true,
      frame_id: getCanvasAgentHandler(canvas_id).group({ itemIds: item_ids, title }),
      url: docUrl("asset", canvas_id)
    };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_simulate",
  description:
    "Lay out a request with the canvas's free simulated generator: it re-tints the inputs to stand in for real results. Use it only when the user asks for a quick layout mock or a free preview; for real images use the image tools and ui_canvas_add_images.",
  parameters: z.object({
    canvas_id: canvasIdParam,
    prompt: z.string().min(1),
    inputs: z
      .array(z.object({ item_id: z.string(), role: z.enum(REFERENCE_ROLES).optional() }))
      .optional(),
    count: z.number().int().min(1).max(4).optional()
  }),
  async execute({ canvas_id, prompt, inputs, count }) {
    const result = getCanvasAgentHandler(canvas_id).simulate({
      prompt,
      inputs: (inputs ?? []).map((input, index) => ({
        itemId: input.item_id,
        role: input.role && isReferenceRole(input.role) ? input.role : index === 0 ? "subject" : "style"
      })),
      count: count ?? 3
    });
    return { ok: true, ...result, url: docUrl("asset", canvas_id) };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_focus",
  description: "Point your cursor at items and highlight them, so the user sees what you are talking about. The view moves there unless the user has taken over the camera. The user's selection does not change.",
  parameters: z.object({ canvas_id: canvasIdParam, item_ids: itemIdsParam }),
  async execute({ canvas_id, item_ids }) {
    getCanvasAgentHandler(canvas_id).focus(item_ids);
    return { ok: true };
  }
});

FrontendToolRegistry.register({
  name: "ui_canvas_remove_items",
  description:
    "Delete items or arrows from the canvas. An item takes its ink, pinned notes and arrows with it. Only when the user asked for removal; prefer ui_canvas_set_decision set_aside to keep alternatives.",
  parameters: z.object({ canvas_id: canvasIdParam, item_ids: itemIdsParam }),
  async execute({ canvas_id, item_ids }) {
    return {
      ok: true,
      removed: getCanvasAgentHandler(canvas_id).removeItems(item_ids),
      url: docUrl("asset", canvas_id)
    };
  }
});
