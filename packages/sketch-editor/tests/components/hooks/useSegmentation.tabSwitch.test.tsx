// @vitest-environment jsdom
/**
 * "Split selected layer" applies its masks after a model call that takes
 * seconds. An inactive workspace tab stays mounted but leaves the activation
 * stack, so reading the document through `getState()` once the model answers
 * put the split into whichever document was focused by then.
 */
import React from "react";
import { act, render, renderHook, waitFor } from "../../render.js";

import type { SegmentationRequest } from "../../../src/components/sam/index.js";

const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let answer: (value: unknown) => void = () => {};
const runSegmentation = vi.fn(
  (_request: SegmentationRequest) =>
    new Promise((resolve) => {
      answer = resolve;
    })
);

vi.mock("../../../src/components/sam/index.js", async () => {
  const actual = await vi.importActual("../../../src/components/sam/index.js");
  return {
    ...actual,
    rasterizeSegmentationToDocumentSpace: async () => ({
      data: PIXEL, bounds: { x: 0, y: 0, width: 1, height: 1 }
    }),
    generateCutoutDataUrl: async () => PIXEL,
    toAlphaMaskDataUrl: async () => PIXEL
  };
});
vi.mock("../../../src/slots.js", () => ({
  useSketchSlots: () => ({ segmentation: { runSegmentation, checkModelAvailability: async () => ({ status: "available", modelId: "fal-ai/sam-3-1/image", modelName: "SAM 3.1" }) } })
}));

import { useSegmentation } from "../../../src/components/hooks/useSegmentation.js";
import {
  SketchProvider,
  createSketchInstance,
  type SketchInstance
} from "../../instance.js";
import { createDefaultDocument, createDefaultLayer } from "../../../src/components/types/index.js";

const tabWrapper = (instance: SketchInstance) => {
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <SketchProvider instance={instance}>
      {children}
    </SketchProvider>
  );
  return Wrapper;
};

const seedTab = (): { tab: SketchInstance; layerId: string } => {
  const tab = createSketchInstance();
  const layer = { ...createDefaultLayer("Photo"), data: PIXEL };
  tab.editor.setState({
    document: {
      ...createDefaultDocument(),
      layers: [layer],
      activeLayerId: layer.id
    },
    selectedLayerIds: [layer.id]
  });
  return { tab, layerId: layer.id };
};

describe("a layer split that lands after a tab switch", () => {
  it("adds the objects to the document it was started from", async () => {
    const { tab, layerId } = seedTab();
    const pushHistory = vi.fn();
    const { result } = renderHook(
      () => useSegmentation({ canvasRef: { current: null }, pushHistory }),
      { wrapper: tabWrapper(tab) }
    );

    let split: Promise<void> = Promise.resolve();
    act(() => {
      split = result.current.splitSelectedLayer();
    });
    await waitFor(() => expect(runSegmentation).toHaveBeenCalledOnce());
    const other = seedTab();
    render(<SketchProvider instance={other.tab}><div /></SketchProvider>);
    await act(async () => {
      answer({
        masks: [
          {
            maskDataUrl: PIXEL,
            bounds: { x: 0, y: 0, width: 1, height: 1 },
            confidence: 0.9,
            label: "Boat"
          }
        ]
      });
      await split;
    });

    const layers = tab.editor.getState().document.layers;
    expect(layers.map((layer) => layer.name)).toEqual([
      "Photo",
      "Segmented Objects",
      "Boat"
    ]);
    expect(layers[0].id).toBe(layerId);
    expect(other.tab.editor.getState().document.layers.map((item) => item.id)).toEqual([other.layerId]);
    expect(pushHistory).toHaveBeenCalledWith("Split selected layer", undefined, {
      timing: "before"
    });
  });
});
