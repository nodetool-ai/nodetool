// @vitest-environment jsdom
import { renderHook } from "../render.js";
import { stub } from "../doubles.js";
import { useHistoryActions } from "../../src/components/hooks/useHistoryActions.js";
import type { HistoryEntry } from "../../src/components/types/index.js";

/**
 * A canvas double tagged with the snapshot it stands for, so an assertion can
 * tell one captured tip snapshot from another.
 */
type TaggedCanvas = HTMLCanvasElement & { snapshotData: string };

function makeHistoryEntry(
  restoreMode: HistoryEntry["restoreMode"],
  overrides?: Partial<HistoryEntry>
): HistoryEntry {
  return {
    layerSnapshots: { layer1: "data:image/png;base64,abc" },
    layerStructure: [
      {
        id: "layer1",
        name: "Layer 1",
        type: "raster",
        visible: true,
        opacity: 1,
        locked: false,
        alphaLock: false,
        blendMode: "normal",
        transform: { kind: "affine", x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
        contentBounds: { x: 4, y: 5, width: 32, height: 24 },
        effects: []
      }
    ],
    documentCanvas: { width: 512, height: 512, backgroundColor: "#000000" },
    activeLayerId: "layer1",
    maskLayerId: null,
    restoreMode,
    action: "test",
    timestamp: 1,
    ...overrides
  };
}

describe("useHistoryActions", () => {
  it("skips canvas raster replay for structure-only undo entries", () => {
    const restoreLayerCanvas = vi.fn();
    const setLayerData = vi.fn();
    const redrawDisplay = vi.fn();
    const undo = vi.fn(() => makeHistoryEntry("structure-only"));
    const redo = vi.fn(() => null);
    const canvasRef = {
      current: {
        restoreLayerCanvas,
        setLayerData,
        getLayerData: vi.fn(() => "data:image/png;base64,abc"),
        redrawDisplay
      }
    } as any;

    const { result } = renderHook(() => useHistoryActions({ canvasRef, undo, redo }));
    result.current.handleUndo();

    expect(undo).toHaveBeenCalled();
    expect(restoreLayerCanvas).not.toHaveBeenCalled();
    expect(setLayerData).not.toHaveBeenCalled();
    expect(redrawDisplay).toHaveBeenCalled();
  });

  it("replays raster data for full undo entries", () => {
    const restoreLayerCanvas = vi.fn();
    const setLayerData = vi.fn();
    const undo = vi.fn(() => makeHistoryEntry("full"));
    const redo = vi.fn(() => null);
    const canvasRef = {
      current: {
        restoreLayerCanvas,
        setLayerData,
        getLayerData: vi.fn(() => null),
        redrawDisplay: vi.fn()
      }
    } as any;

    const { result } = renderHook(() => useHistoryActions({ canvasRef, undo, redo }));
    result.current.handleUndo();

    expect(setLayerData).toHaveBeenCalledWith(
      "layer1",
      "data:image/png;base64,abc",
      { x: 4, y: 5, width: 32, height: 24 }
    );
  });

  it("skips canvas raster replay for structure-only redo entries", () => {
    const restoreLayerCanvas = vi.fn();
    const setLayerData = vi.fn();
    const redrawDisplay = vi.fn();
    const undo = vi.fn(() => null);
    const redo = vi.fn(() => makeHistoryEntry("structure-only"));
    const canvasRef = {
      current: {
        restoreLayerCanvas,
        setLayerData,
        getLayerData: vi.fn(() => "data:image/png;base64,abc"),
        redrawDisplay
      }
    } as any;

    const { result } = renderHook(() => useHistoryActions({ canvasRef, undo, redo }));
    result.current.handleRedo();

    expect(redo).toHaveBeenCalled();
    expect(restoreLayerCanvas).not.toHaveBeenCalled();
    expect(setLayerData).not.toHaveBeenCalled();
    expect(redrawDisplay).toHaveBeenCalled();
  });

  it("updates canvas data for structure-only restore when runtime state differs from snapshot", () => {
    const setLayerData = vi.fn();
    const undo = vi.fn(() => makeHistoryEntry("structure-only"));
    const redo = vi.fn(() => null);
    const canvasRef = {
      current: {
        restoreLayerCanvas: vi.fn(),
        setLayerData,
        getLayerData: vi.fn(() => "stale-runtime-data"),
        redrawDisplay: vi.fn()
      }
    } as any;

    const { result } = renderHook(() => useHistoryActions({ canvasRef, undo, redo }));
    result.current.handleUndo();

    expect(setLayerData).toHaveBeenCalledWith(
      "layer1",
      "data:image/png;base64,abc",
      { x: 4, y: 5, width: 32, height: 24 }
    );
  });

  it("captures current runtime layer snapshots before undo", () => {
    const layer1Snapshot = stub<HTMLCanvasElement>({ id: "layer-1-snapshot" });
    const undo = vi.fn(() => null);
    const redo = vi.fn(() => null);
    const canvasRef = {
      current: {
        snapshotLayerCanvas: vi
          .fn()
          .mockImplementation((layerId: string) =>
            layerId === "layer1" ? layer1Snapshot : null
          )
      }
    } as any;

    const { result } = renderHook(() =>
      useHistoryActions({
        canvasRef,
        undo,
        redo,
        currentLayerIds: ["layer1", "layer2"]
      })
    );
    result.current.handleUndo();

    expect(undo).toHaveBeenCalledWith({
      layer1: layer1Snapshot,
      layer2: null
    });
  });

  it("replays captured structure-only tip snapshots synchronously on redo", () => {
    const beforeSnapshot = stub<TaggedCanvas>({
      snapshotData: "before-runtime"
    });
    const afterSnapshot = stub<TaggedCanvas>({
      snapshotData: "after-runtime"
    });
    let runtimeData = "after-runtime";
    let tipLayerCanvasSnapshots: Record<string, HTMLCanvasElement | null> | undefined;

    const undo = vi.fn((layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>) => {
      tipLayerCanvasSnapshots = layerCanvasSnapshots;
      return makeHistoryEntry("structure-only", {
        layerSnapshots: { layer1: "before-runtime" },
        layerCanvasSnapshots: { layer1: beforeSnapshot }
      });
    });
    const redo = vi.fn(() =>
      makeHistoryEntry("structure-only", {
        layerSnapshots: { layer1: "after-runtime" },
        layerCanvasSnapshots: tipLayerCanvasSnapshots
      })
    );
    const canvasRef = {
      current: {
        snapshotLayerCanvas: vi.fn(() => afterSnapshot),
        restoreLayerCanvas: vi.fn(
          (_layerId: string, snapshot: HTMLCanvasElement & { snapshotData?: string }) => {
            runtimeData = snapshot.snapshotData ?? runtimeData;
          }
        ),
        setLayerData: vi.fn((_layerId: string, data: string | null) => {
          runtimeData = `fallback:${data ?? ""}`;
        }),
        getLayerData: vi.fn(() => runtimeData),
        redrawDisplay: vi.fn()
      }
    } as any;

    const { result } = renderHook(() =>
      useHistoryActions({
        canvasRef,
        undo,
        redo,
        currentLayerIds: ["layer1"]
      })
    );

    result.current.handleUndo();
    expect(runtimeData).toBe("before-runtime");

    result.current.handleRedo();
    expect(runtimeData).toBe("after-runtime");
    expect(canvasRef.current.restoreLayerCanvas).toHaveBeenLastCalledWith(
      "layer1",
      afterSnapshot
    );
    expect(canvasRef.current.setLayerData).not.toHaveBeenCalledWith(
      "layer1",
      "after-runtime",
      expect.anything()
    );
  });
});
