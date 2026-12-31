/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "../render.js";
import { createDefaultLayer } from "../../src/components/types/index.js";
import { useSketchStore } from "../instance.js";
import { useLayerActions } from "../../src/components/hooks/useLayerActions.js";

function makeBaseParams(overrides?: Record<string, unknown>) {
  return {
    canvasRef: { current: null },
    document: useSketchStore.getState().document,
    pushHistory: vi.fn(),
    addLayer: vi.fn(() => "new-layer"),
    removeLayer: vi.fn(),
    duplicateLayer: vi.fn(),
    reorderLayers: vi.fn(),
    toggleLayerVisibility: vi.fn(),
    setLayerOpacity: vi.fn(),
    setLayerBlendMode: vi.fn(),
    renameLayer: vi.fn(),
    updateLayerData: vi.fn(),
    setMaskLayer: vi.fn(),
    toggleAlphaLock: vi.fn(),
    toggleLayerExposedInput: vi.fn(),
    toggleLayerExposedOutput: vi.fn(),
    mergeLayerDown: vi.fn(),
    flattenVisible: vi.fn(),
    addGroup: vi.fn(() => "group"),
    toggleGroupCollapsed: vi.fn(),
    moveLayerToGroup: vi.fn(),
    ungroupLayer: vi.fn(),
    groupLayers: vi.fn(),
    ...overrides
  };
}

describe("useLayerActions merge selected layers", () => {
  it("merges selected contiguous layers from top to bottom through merge-down", () => {
    const lower = createDefaultLayer("Lower", "raster", 64, 64);
    const middle = createDefaultLayer("Middle", "raster", 64, 64);
    const upper = createDefaultLayer("Upper", "raster", 64, 64);
    const document = {
      ...useSketchStore.getState().document,
      layers: [lower, middle, upper],
      activeLayerId: upper.id
    };

    useSketchStore.setState((state) => ({
      ...state,
      document,
      selectedLayerIds: [lower.id, middle.id, upper.id],
      layerShiftRangeAnchorId: upper.id
    }));

    const mergeLayerDown = vi.fn();
    const updateLayerData = vi.fn();
    const canvasRef = {
      current: {
        mergeLayerDown: vi
          .fn()
          .mockReturnValueOnce("merged-upper-middle")
          .mockReturnValueOnce("merged-middle-lower")
      }
    };

    const { result } = renderHook(() =>
      useLayerActions({
        canvasRef: canvasRef as never,
        document,
        pushHistory: vi.fn(),
        addLayer: vi.fn(() => "new-layer"),
        removeLayer: vi.fn(),
        duplicateLayer: vi.fn(),
        reorderLayers: vi.fn(),
        toggleLayerVisibility: vi.fn(),
        setLayerOpacity: vi.fn(),
        setLayerBlendMode: vi.fn(),
        renameLayer: vi.fn(),
        updateLayerData,
        setMaskLayer: vi.fn(),
        toggleAlphaLock: vi.fn(),
        toggleLayerExposedInput: vi.fn(),
        toggleLayerExposedOutput: vi.fn(),
        mergeLayerDown,
        flattenVisible: vi.fn(),
        addGroup: vi.fn(() => "group"),
        toggleGroupCollapsed: vi.fn(),
        moveLayerToGroup: vi.fn(),
        ungroupLayer: vi.fn(),
        groupLayers: vi.fn()
      })
    );

    act(() => {
      result.current.handleMergeSelectedLayers();
    });

    expect(canvasRef.current.mergeLayerDown).toHaveBeenNthCalledWith(
      1,
      upper.id,
      middle.id
    );
    expect(canvasRef.current.mergeLayerDown).toHaveBeenNthCalledWith(
      2,
      middle.id,
      lower.id
    );
    expect(mergeLayerDown).toHaveBeenNthCalledWith(1, upper.id);
    expect(mergeLayerDown).toHaveBeenNthCalledWith(2, middle.id);
    expect(updateLayerData).toHaveBeenNthCalledWith(
      1,
      middle.id,
      "merged-upper-middle"
    );
    expect(updateLayerData).toHaveBeenNthCalledWith(
      2,
      lower.id,
      "merged-middle-lower"
    );
  });
});

describe("useLayerActions history ordering", () => {
  it("captures add-layer history after the layer exists", () => {
    const historyLayerCounts: number[] = [];
    let layerCount = 1;
    const params = makeBaseParams({
      pushHistory: vi.fn(() => {
        historyLayerCounts.push(layerCount);
      }),
      addLayer: vi.fn(() => {
        layerCount += 1;
        return "new-layer";
      })
    });

    const { result } = renderHook(() => useLayerActions(params as never));

    act(() => {
      result.current.handleAddLayer();
    });

    expect(historyLayerCounts).toEqual([2]);
  });

  it("captures remove-layer history after the layer is removed", () => {
    const historyLayerCounts: number[] = [];
    let layerCount = 2;
    const params = makeBaseParams({
      pushHistory: vi.fn(() => {
        historyLayerCounts.push(layerCount);
      }),
      removeLayer: vi.fn(() => {
        layerCount -= 1;
      })
    });

    const { result } = renderHook(() => useLayerActions(params as never));

    act(() => {
      result.current.handleRemoveLayer("layer-2");
    });

    expect(historyLayerCounts).toEqual([1]);
  });

  it("records group collapse state changes in history", () => {
    const collapseStates: boolean[] = [];
    let collapsed = false;
    const params = makeBaseParams({
      pushHistory: vi.fn(() => {
        collapseStates.push(collapsed);
      }),
      toggleGroupCollapsed: vi.fn(() => {
        collapsed = !collapsed;
      })
    });

    const { result } = renderHook(() => useLayerActions(params as never));

    act(() => {
      result.current.handleToggleGroupCollapsed("group-1");
    });

    expect(collapseStates).toEqual([true]);
  });
});

describe("useLayerActions opacity history", () => {
  beforeEach(() => {
    useSketchStore.getState().setDocument(useSketchStore.getState().document);
  });

  it("records one history entry for a slider drag and keeps earlier history", () => {
    const store = useSketchStore.getState();
    const layerId = store.document.activeLayerId;
    store.pushHistory("earlier edit");
    const params = makeBaseParams({
      pushHistory: useSketchStore.getState().pushHistory,
      setLayerOpacity: useSketchStore.getState().setLayerOpacity
    });
    const { result } = renderHook(() => useLayerActions(params as never));

    act(() => {
      for (let step = 99; step >= 50; step -= 1) {
        result.current.handleSetLayerOpacity(layerId, step / 100, false);
      }
      result.current.handleSetLayerOpacity(layerId, 0.5, true);
    });

    const actions = useSketchStore.getState().history.map((entry) => entry.action);
    expect(actions).toEqual(["open", "earlier edit", "change opacity"]);
    const layer = useSketchStore
      .getState()
      .document.layers.find((l) => l.id === layerId);
    expect(layer?.opacity).toBe(0.5);
  });
});

describe("useLayerActions after a stroke", () => {
  it("undoes a rename without undoing the stroke before it", () => {
    useSketchStore.getState().resetDocument();
    const store = useSketchStore.getState();
    const layerId = store.document.activeLayerId;
    const blank = store.document.layers[0].data;
    store.pushHistory("brush stroke", undefined, { timing: "before" });
    useSketchStore.getState().updateLayerData(layerId, "data:image/png;base64,S");
    const params = makeBaseParams({
      pushHistory: useSketchStore.getState().pushHistory,
      renameLayer: useSketchStore.getState().renameLayer
    });
    const { result } = renderHook(() => useLayerActions(params as never));

    act(() => {
      result.current.handleRenameLayer(layerId, "Renamed");
    });
    act(() => {
      useSketchStore.getState().undo();
    });
    let layer = useSketchStore.getState().document.layers[0];
    expect(layer.name).not.toBe("Renamed");
    expect(layer.data).toBe("data:image/png;base64,S");

    act(() => {
      useSketchStore.getState().undo();
    });
    layer = useSketchStore.getState().document.layers[0];
    expect(layer.data).toBe(blank);
  });
});
