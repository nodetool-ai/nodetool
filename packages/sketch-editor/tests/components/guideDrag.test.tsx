// @vitest-environment jsdom
/**
 * Dragging a guide with the Move tool: a click leaves it in place, and a drag
 * keeps the offset between the pointer and the guide.
 */

import { render, screen, fireEvent } from "../render.js";
import { ThemeProvider } from "@mui/material/styles";
import { ThemeNodetool as mockTheme } from "@nodetool-ai/ui/themes";

import { SketchRulersAndGuides } from "../../src/components/guides/SketchRulersAndGuides.js";
import { useSketchStore } from "../instance.js";
import { createDefaultDocument } from "../../src/components/types/index.js";

const VIEWPORT = { width: 400, height: 400 };

beforeAll(() => {
  // jsdom has no PointerEvent, so fireEvent would drop clientX/clientY.
  if (typeof window.PointerEvent === "undefined") {
    class PointerEventPolyfill extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    }
    window.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
  }
  // Doc 400×400 at zoom 1 and no pan fills the viewport, so doc = viewport.
  vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: VIEWPORT.width,
      bottom: VIEWPORT.height,
      ...VIEWPORT,
      toJSON: () => ({})
    } as DOMRect);
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
});

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  const store = useSketchStore.getState();
  store.setDocument(createDefaultDocument(400, 400));
  useSketchStore.setState({
    zoom: 1,
    pan: { x: 0, y: 0 },
    activeTool: "move",
    rulersVisible: false,
    guidesVisible: true,
    snapEnabled: false
  });
  useSketchStore.getState().addGuide("vertical", 200);
});

function renderGuides(): HTMLElement {
  render(
    <ThemeProvider theme={mockTheme}>
      <SketchRulersAndGuides />
    </ThemeProvider>
  );
  return screen.getByTestId("sketch-guide");
}

function guidePosition(): number | undefined {
  return useSketchStore.getState().document.guides?.[0]?.position;
}

describe("guide drag", () => {
  it("leaves the guide in place when it is clicked off-center", () => {
    const guide = renderGuides();
    fireEvent.pointerDown(guide, { button: 0, pointerId: 1, clientX: 203, clientY: 50 });
    fireEvent.pointerUp(guide, { button: 0, pointerId: 1, clientX: 203, clientY: 50 });
    expect(guidePosition()).toBe(200);
  });

  it("moves the guide by the pointer travel, not to the pointer", () => {
    const guide = renderGuides();
    fireEvent.pointerDown(guide, { button: 0, pointerId: 1, clientX: 203, clientY: 50 });
    fireEvent.pointerMove(guide, { pointerId: 1, clientX: 253, clientY: 50 });
    fireEvent.pointerUp(guide, { button: 0, pointerId: 1, clientX: 253, clientY: 50 });
    expect(guidePosition()).toBe(250);
  });
});
