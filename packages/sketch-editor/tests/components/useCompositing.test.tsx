/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "../render.js";
import { createDefaultDocument } from "../../src/components/types/index.js";
import { useCompositing } from "../../src/components/sketchCanvasHooks/useCompositing.js";

const requestRedrawMock = vi.fn();
const compositeToDisplayMock = vi.fn();

vi.mock("../../src/components/sketchCanvasHooks/useRuntimeBootstrap.js", () => ({
  useRuntimeBootstrap: vi.fn(() => ({
    runtimeRef: { current: { dispose: vi.fn() } },
    runtime: { dispose: vi.fn() },
    backend: "canvas2d",
    bootstrapPhaseActive: false
  }))
}));

vi.mock("../../src/components/sketchCanvasHooks/useTransformPreviewComposite.js", () => ({
  useTransformPreviewComposite: vi.fn(() => ({
    compositeToDisplay: compositeToDisplayMock,
    transformPreviewSignature: ""
  }))
}));

vi.mock("../../src/components/sketchCanvasHooks/useRedrawScheduler.js", () => ({
  useRedrawScheduler: vi.fn(() => ({
    redrawRequestRef: { current: null },
    redraw: vi.fn(),
    redrawDirty: vi.fn(),
    requestRedraw: requestRedrawMock,
    requestDirtyRedraw: vi.fn(),
    drainPendingStrokeCommit: vi.fn()
  }))
}));

vi.mock("../../src/components/sketchCanvasHooks/useLayerHydration.js", () => ({
  useLayerHydration: vi.fn(() => ({
    layerHydrationSignature: "",
    layerDisplayStackSignature: "",
    hydratedLayerStateRef: { current: new Map() },
    layerStableRasterSizeRef: { current: new Map() }
  }))
}));

describe("useCompositing", () => {
  beforeEach(() => {
    requestRedrawMock.mockClear();
    compositeToDisplayMock.mockClear();
    compositeToDisplayMock.mockReturnValue(true);
  });

  it("requests redraw immediately when zoom changes", () => {
    vi.useFakeTimers();

    const doc = createDefaultDocument(64, 64);
    const activeStrokeRef = { current: null };
    const { rerender } = renderHook(
      ({ zoom }) =>
        useCompositing({
          doc,
          zoom,
          isolatedLayerId: null,
          activeStrokeRef
        }),
      {
        initialProps: { zoom: 1 }
      }
    );

    requestRedrawMock.mockClear();

    rerender({ zoom: 2 });

    expect(requestRedrawMock).toHaveBeenCalledTimes(1);

    act(() => {
      vi.runOnlyPendingTimers();
    });
    vi.useRealTimers();
  });

  it("only marks initial first-frame readiness when initial composite succeeds", () => {
    const doc = createDefaultDocument(64, 64);
    const activeStrokeRef = { current: null };
    compositeToDisplayMock.mockReturnValueOnce(false);

    const { result } = renderHook(() =>
      useCompositing({
        doc,
        zoom: 1,
        isolatedLayerId: null,
        activeStrokeRef
      })
    );

    expect(
      result.current.coordinatorRef.current?.getReadiness().firstFrameComposited
    ).toBe(false);
  });

  it("marks initial first-frame readiness after a successful initial composite", () => {
    const doc = createDefaultDocument(64, 64);
    const activeStrokeRef = { current: null };

    const { result } = renderHook(() =>
      useCompositing({
        doc,
        zoom: 1,
        isolatedLayerId: null,
        activeStrokeRef
      })
    );

    expect(
      result.current.coordinatorRef.current?.getReadiness().firstFrameComposited
    ).toBe(true);
  });
});
