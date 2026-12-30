// @vitest-environment jsdom
import { act, renderHook } from "../render.js";
import { stub } from "../doubles.js";
import { useHistoryActions } from "../../src/components/hooks/useHistoryActions.js";
import { useStrokeLifecycleActions } from "../../src/components/hooks/useStrokeLifecycleActions.js";
import { useTransformActions } from "../../src/components/hooks/useTransformActions.js";
import { useSketchStore } from "../instance.js";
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
    layerSnapshots: { layer1: "before-runtime" },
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
        contentBounds: { x: 0, y: 0, width: 32, height: 24 },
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

beforeEach(() => {
  act(() => {
    useSketchStore.getState().resetDocument();
  });
});

describe("structure-only history runtime snapshots", () => {
  it("captures active-layer snapshots for transform history pushes", () => {
    const documentState = useSketchStore.getState().document;
    const activeLayerId = documentState.activeLayerId;
    const snapshot = window.document.createElement("canvas");
    const pushHistory = vi.fn();
    const canvasRef = {
      current: {
        snapshotLayerCanvas: vi.fn(() => snapshot)
      }
    } as any;

    const { result } = renderHook(() =>
      useTransformActions({
        canvasRef,
        document: documentState,
        pushHistory,
        updateLayerData: vi.fn(),
        offsetLayerTransform: vi.fn(),
        commitLayerTransform: vi.fn(),
        setLayerTransform: vi.fn(),
        setLayerContentBounds: vi.fn(),
        syncSketchOutputsNow: vi.fn()
      })
    );

    act(() => {
      result.current.pushTransformHistory("nudge layer");
    });

    expect(pushHistory).toHaveBeenCalledWith(
      "nudge layer",
      { [activeLayerId]: snapshot },
      { restoreMode: "structure-only", timing: "before" }
    );
  });

  it("captures active-layer snapshots for transform-only stroke history entries", () => {
    const documentState = useSketchStore.getState().document;
    const activeLayerId = documentState.activeLayerId;
    const snapshot = window.document.createElement("canvas");
    const pushHistory = vi.fn();
    const canvasRef = {
      current: {
        drainPendingStrokeCommit: vi.fn(),
        snapshotLayerCanvas: vi.fn(() => snapshot)
      }
    } as any;

    const { result } = renderHook(() =>
      useStrokeLifecycleActions({
        canvasRef,
        document: documentState,
        activeTool: "brush",
        interactionTool: "move",
        pushHistory,
        updateLayerData: vi.fn(),
        setLayerContentBounds: vi.fn(),
        pendingExportSyncRef: {
          current: { image: false, mask: false }
        } as any
      })
    );

    act(() => {
      result.current.handleStrokeStart();
    });

    expect(pushHistory).toHaveBeenCalledWith(
      "move layer",
      { [activeLayerId]: snapshot },
      { restoreMode: "structure-only", timing: "before" }
    );
  });

  it("uses captured tip snapshots so structure-only redo updates runtime immediately", () => {
    const beforeSnapshot = stub<TaggedCanvas>({
      snapshotData: "before-runtime"
    });
    const afterSnapshot = stub<TaggedCanvas>({
      snapshotData: "after-runtime"
    });
    let runtimeData = "after-runtime";
    let tipSnapshots: Record<string, HTMLCanvasElement | null> | undefined;

    const undo = vi.fn((layerCanvasSnapshots?: Record<string, HTMLCanvasElement | null>) => {
      tipSnapshots = layerCanvasSnapshots;
      return makeHistoryEntry("structure-only", {
        layerCanvasSnapshots: { layer1: beforeSnapshot }
      });
    });
    const redo = vi.fn(() =>
      makeHistoryEntry("structure-only", {
        layerSnapshots: { layer1: "after-runtime" },
        layerCanvasSnapshots: tipSnapshots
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

    act(() => {
      result.current.handleUndo();
    });
    expect(runtimeData).toBe("before-runtime");

    act(() => {
      result.current.handleRedo();
    });
    expect(runtimeData).toBe("after-runtime");
    expect(canvasRef.current.restoreLayerCanvas).toHaveBeenLastCalledWith(
      "layer1",
      afterSnapshot
    );
  });
});
