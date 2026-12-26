/**
 * @jest-environment jsdom
 *
 * Layer edits checked on the mounted editor, reading pixels and undo history:
 * - an agent layer edit after an agent stroke keeps its own undo step,
 * - Alt+Backspace keeps a transparency-locked layer's transparent pixels,
 * - a dropped image file lands at the document origin on its own layer,
 *   even when the active layer was moved,
 * - a new image reference replaces the layer's painted pixels.
 */

import { act, fireEvent, render } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import SketchEditor from "../SketchEditor";
import { SketchProvider } from "../../../stores/sketch/SketchInstance";
import { useSketchSessionStore } from "../../../stores/sketch/SketchSessionStore";
import { useSketchStore } from "../state/useSketchStore";
import { getSketchAgentHandler } from "../sketchAgentBridge";
import { Canvas2DRuntime } from "../rendering/Canvas2DRuntime";

jest.mock("../../../hooks/useResolvedMediaUri");

jest.mock("../SketchAgentPanel", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

type Rgba = [number, number, number, number];

function mountEditor(documentId: string) {
  render(
    <ThemeProvider theme={mockTheme}>
      <SketchProvider>
        <SketchEditor documentId={documentId} />
      </SketchProvider>
    </ThemeProvider>
  );
  act(() => {
    useSketchSessionStore.setState({ documentId });
  });
  return getSketchAgentHandler(documentId);
}

function displayCanvas(): HTMLCanvasElement {
  const canvas = document.querySelector<HTMLCanvasElement>(
    "canvas.sketch-canvas__display"
  );
  if (!canvas) throw new Error("display canvas not mounted");
  return canvas;
}

function countPixels(match: (pixel: Rgba) => boolean): number {
  const canvas = displayCanvas();
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (match([data[i], data[i + 1], data[i + 2], data[i + 3]])) count++;
  }
  return count;
}

const isRed = ([r, g]: Rgba) => r > 200 && g < 60;
const isGreen = ([r, g]: Rgba) => g > 200 && r < 60;

function paintRedStroke(
  handler: ReturnType<typeof getSketchAgentHandler>,
  layerId: string
): void {
  act(() => {
    handler.paintStrokes([
      {
        target: layerId,
        points: [
          { x: 140, y: 140 },
          { x: 200, y: 200 }
        ],
        color: "#ff0000",
        size: 24,
        hardness: 1
      }
    ]);
  });
}

function firstLayerId(): string {
  return useSketchStore.getState().document.layers[0].id;
}

describe("agent layer edits", () => {
  it("records a layer property change after a stroke as its own undo step", () => {
    const handler = mountEditor("regression-agent-props");
    const layerId = firstLayerId();
    paintRedStroke(handler, layerId);
    const painted = useSketchStore.getState().document.layers[0].data;
    expect(painted).toBeTruthy();

    act(() => {
      handler.setLayerProps(layerId, { opacity: 0.5 });
    });
    act(() => {
      useSketchStore.getState().undo();
    });

    // Undo takes back the opacity only. The stroke used to share the step.
    const layer = useSketchStore.getState().document.layers[0];
    expect(layer.opacity).toBe(1);
    expect(layer.data).toBe(painted);
  });
});

describe("fill layer with color", () => {
  it("keeps transparent pixels transparent on a transparency-locked layer", () => {
    const handler = mountEditor("regression-fill-alpha-lock");
    const layerId = firstLayerId();
    paintRedStroke(handler, layerId);
    const strokePixels = countPixels(isRed);
    expect(strokePixels).toBeGreaterThan(0);
    act(() => {
      useSketchStore.getState().toggleAlphaLock(layerId);
      useSketchStore.getState().setForegroundColor("#00ff00");
    });

    act(() => {
      fireEvent.keyDown(document.body, {
        key: "Backspace",
        code: "Backspace",
        altKey: true
      });
    });

    // Only the stroke turns green. Without the lock the whole layer fills.
    expect(countPixels(isRed)).toBe(0);
    const green = countPixels(isGreen);
    expect(green).toBeGreaterThan(strokePixels * 0.9);
    expect(green).toBeLessThan(strokePixels * 1.2);
  });
});

describe("drop image file", () => {
  const original = globalThis.createImageBitmap;

  beforeEach(() => {
    // jsdom has no createImageBitmap. A green canvas stands in for the decoded file.
    globalThis.createImageBitmap = (async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 100;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(0, 0, 200, 100);
      return Object.assign(canvas, { close: () => undefined });
    }) as unknown as typeof createImageBitmap;
  });

  afterEach(() => {
    globalThis.createImageBitmap = original;
  });

  it("adds the image as a new layer at the document origin, whole, as one undo step", async () => {
    mountEditor("regression-drop-image");
    const movedId = firstLayerId();
    act(() => {
      useSketchStore.getState().translateLayer(movedId, 300, 0);
    });
    const file = new File([new Uint8Array([1])], "photo.png", {
      type: "image/png"
    });

    await act(async () => {
      fireEvent.drop(displayCanvas(), {
        dataTransfer: { files: [file], types: ["Files"], getData: () => "" }
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const { layers, activeLayerId } = useSketchStore.getState().document;
    expect(layers).toHaveLength(2);
    expect(layers[1].name).toBe("photo");
    expect(activeLayerId).toBe(layers[1].id);
    // All 200 × 100 pixels show. Drawn into the moved layer, the image sat
    // 300 px to the right and lost what fell past the canvas edge.
    expect(countPixels(isGreen)).toBe(200 * 100);

    act(() => {
      useSketchStore.getState().undo();
    });
    expect(useSketchStore.getState().document.layers.map((l) => l.id)).toEqual([
      movedId
    ]);
  });
});

describe("generated image on a painted layer", () => {
  it("loads the new image instead of the layer's earlier paint", () => {
    const handler = mountEditor("regression-image-reference");
    const layerId = firstLayerId();
    paintRedStroke(handler, layerId);
    const loads = jest.spyOn(Canvas2DRuntime.prototype, "setLayerData");
    loads.mockClear();
    const uri = "data:image/png;base64,generated";

    act(() => {
      useSketchStore.getState().setLayerImageReference(layerId, {
        uri,
        naturalWidth: 512,
        naturalHeight: 512,
        objectFit: "contain"
      });
    });

    expect(useSketchStore.getState().document.layers[0].data).toBeNull();
    // The layer's own pixels win at hydration, so they used to load again.
    const sources = loads.mock.calls
      .filter(([id]) => id === layerId)
      .map(([, source]) => source);
    expect(sources).toEqual([uri]);
    loads.mockRestore();
  });
});
