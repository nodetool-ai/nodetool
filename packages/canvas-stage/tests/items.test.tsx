// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createCoreItemSpecs,
  type CoreArrowData,
  type CoreFrameData,
  type CoreImageData,
  type CoreInkData,
  type CoreNoteData,
  type CoreTextData
} from "../src/items.js";
import type { ItemCullState, ItemSpec, StageItem, StageLabels } from "../src/types.js";

afterEach(cleanup);

const CUSTOM_LABELS: StageLabels = {
  viewport: "Custom Viewport",
  selected: "Custom Selected",
  resize: "Custom Resize",
  loadImageError: "Custom Load Error",
  retry: "Custom Retry",
  itemKinds: {
    note: "KindNote",
    text: "KindText",
    frame: "KindFrame",
    image: "KindImage",
    ink: "KindInk",
    arrow: "KindArrow"
  }
};

function makeSpecs(resize?: Parameters<typeof createCoreItemSpecs>[0]["resize"]) {
  return createCoreItemSpecs({
    labels: CUSTOM_LABELS,
    resize,
    renderImage: (ctx, labels) => (
      <div data-testid="host-img" data-media={ctx.item.data.mediaId} data-retry={labels.retry}>
        {ctx.item.data.alt}
      </div>
    )
  });
}

describe("createCoreItemSpecs", () => {
  it("creates all six core specs with zero hardcoded labels and frame carriesContained", () => {
    const specs = makeSpecs();
    expect(Array.from(specs.keys()).sort()).toEqual([
      "arrow",
      "frame",
      "image",
      "ink",
      "note",
      "text"
    ]);
    expect(specs.get("frame")?.carriesContained).toBe(true);
    expect(specs.get("note")?.carriesContained).toBeUndefined();

    const emptyNote: StageItem<CoreNoteData> = {
      id: "n1",
      type: "note",
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      data: { text: "" }
    };
    const noteSpec = specs.get("note") as ItemSpec<CoreNoteData>;
    expect(noteSpec.getAccessibleLabel?.(emptyNote, CUSTOM_LABELS)).toBe("KindNote");

    const imgItem: StageItem<CoreImageData> = {
      id: "i1",
      type: "image",
      x: 0,
      y: 0,
      width: 120,
      height: 90,
      data: { mediaId: "m-1", alt: "Sunset" }
    };
    const imageSpec = specs.get("image") as ItemSpec<CoreImageData>;
    const { getByTestId } = render(
      <>
        {imageSpec.render({
          item: imgItem,
          absoluteRect: { x: 0, y: 0, width: 120, height: 90 },
          selected: false,
          focused: false,
          editable: true,
          isPreviewing: false,
          zoom: 1
        })}
      </>
    );
    expect(getByTestId("host-img").getAttribute("data-retry")).toBe("Custom Retry");
    expect(getByTestId("host-img").textContent).toBe("Sunset");
  });

  it("canCull opts in only when completely idle", () => {
    const specs = makeSpecs();
    const noteItem: StageItem<CoreNoteData> = {
      id: "n1",
      type: "note",
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      data: { text: "Hello" }
    };
    const idle: ItemCullState = {
      selected: false,
      focused: false,
      editing: false,
      isPreviewing: false,
      isTabStop: false
    };
    for (const spec of specs.values()) {
      const candidate = spec as ItemSpec<unknown>;
      expect(candidate.canCull?.(noteItem, idle)).toBe(true);
      expect(candidate.canCull?.(noteItem, { ...idle, selected: true })).toBe(false);
      expect(candidate.canCull?.(noteItem, { ...idle, focused: true })).toBe(false);
      expect(candidate.canCull?.(noteItem, { ...idle, editing: true })).toBe(false);
      expect(candidate.canCull?.(noteItem, { ...idle, isPreviewing: true })).toBe(false);
      expect(candidate.canCull?.(noteItem, { ...idle, isTabStop: true })).toBe(false);
    }
  });

  it("supports both normalized and local coordinate spaces for ink and arrow", () => {
    const specs = makeSpecs();
    const inkSpec = specs.get("ink") as ItemSpec<CoreInkData>;
    const arrowSpec = specs.get("arrow") as ItemSpec<CoreArrowData>;

    const normInk: StageItem<CoreInkData> = {
      id: "ink-norm",
      type: "ink",
      x: 100,
      y: 100,
      width: 200,
      height: 200,
      data: {
        coordinateSpace: "normalized",
        strokeWidth: 4,
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 1 }
        ]
      }
    };
    const normRect = { x: 100, y: 100, width: 200, height: 200 };
    // On diagonal line (200, 200) -> hit; empty interior corner (100, 300) -> miss.
    expect(inkSpec.hitTest?.(normInk, { x: 200, y: 200 }, normRect, 1)).toBe(true);
    expect(inkSpec.hitTest?.(normInk, { x: 100, y: 300 }, normRect, 1)).toBe(false);

    // Local coordinate space with thick stroke at zoom: 2 -> tolerance = max(6/2, 16/2) = 8 canvas units.
    const localInk: StageItem<CoreInkData> = {
      id: "ink-local",
      type: "ink",
      x: 50,
      y: 50,
      width: 100,
      height: 100,
      data: {
        coordinateSpace: "local",
        strokeWidth: 16,
        points: [
          { x: 0, y: 50 },
          { x: 100, y: 50 }
        ]
      }
    };
    const localRect = { x: 50, y: 50, width: 100, height: 100 };
    // 7 canvas units away from y=100: exceeds 6/2=3 but inside 16/2=8 -> hit!
    expect(inkSpec.hitTest?.(localInk, { x: 100, y: 107 }, localRect, 2)).toBe(true);
    // 9 canvas units away -> miss.
    expect(inkSpec.hitTest?.(localInk, { x: 100, y: 109 }, localRect, 2)).toBe(false);

    const localArrow: StageItem<CoreArrowData> = {
      id: "arrow-local",
      type: "arrow",
      x: 10,
      y: 20,
      width: 100,
      height: 100,
      data: {
        coordinateSpace: "local",
        strokeWidth: 2,
        from: { x: 0, y: 0 },
        to: { x: 100, y: 100 }
      }
    };
    const arrowRect = { x: 10, y: 20, width: 100, height: 100 };
    // On diagonal midpoint (60, 70) -> hit; far corner (10, 120) -> miss.
    expect(arrowSpec.hitTest?.(localArrow, { x: 60, y: 70 }, arrowRect, 1)).toBe(true);
    expect(arrowSpec.hitTest?.(localArrow, { x: 10, y: 120 }, arrowRect, 1)).toBe(false);

    const rendered = render(
      <>
        {inkSpec.render({
          item: localInk,
          absoluteRect: localRect,
          selected: false,
          focused: false,
          editable: true,
          isPreviewing: false,
          zoom: 1
        })}
        {arrowSpec.render({
          item: localArrow,
          absoluteRect: arrowRect,
          selected: false,
          focused: false,
          editable: true,
          isPreviewing: false,
          zoom: 1
        })}
      </>
    );
    expect(rendered.container.querySelector("path.nt-stage-stroke-path")?.getAttribute("d")).toBe(
      "M 0 50 L 100 50"
    );
    const line = rendered.container.querySelector("line.nt-stage-stroke-path");
    expect(line?.getAttribute("x1")).toBe("0");
    expect(line?.getAttribute("x2")).toBe("100");
  });

  it("allows disabling or customizing resize per core kind", () => {
    const specs = makeSpecs({
      note: { handles: ["se"], min: { width: 40, height: 40 } },
      ink: null
    });
    expect(specs.get("note")?.resize).toEqual({ handles: ["se"], min: { width: 40, height: 40 } });
    expect(specs.get("ink")?.resize).toBeUndefined();
    expect(specs.get("text")?.resize).toBeDefined();

    const textItem: StageItem<CoreTextData> = {
      id: "t1",
      type: "text",
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      data: { text: "Heading" }
    };
    const frameItem: StageItem<CoreFrameData> = {
      id: "f1",
      type: "frame",
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      data: { title: "Group" }
    };
    const textSpec = specs.get("text") as ItemSpec<CoreTextData>;
    const frameSpec = specs.get("frame") as ItemSpec<CoreFrameData>;
    expect(textSpec.getAccessibleLabel?.(textItem, CUSTOM_LABELS)).toBe("Heading");
    expect(frameSpec.getAccessibleLabel?.(frameItem, CUSTOM_LABELS)).toBe("Group");
  });
});
