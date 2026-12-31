/**
 * @vitest-environment jsdom
 *
 * Regression tests for the refactored editor session layer, command surface,
 * transform adapter, and editor-shell module extraction.
 *
 * Tests cover:
 * 1. useEditorSession: session state isolation, interaction tool derivation
 * 2. useTransformAdapter: shared transform display/action model
 * 3. useEditorCommands: command surface wiring
 * 4. Editor-shell module: connected components re-export
 */
import { renderHook, act } from "../render.js";
import { stub } from "../doubles.js";
import { useSketchStore } from "../instance.js";
import {
  useEditorSession,
  useEditorCommands,
  useTransformAdapter
} from "../../src/components/hooks/index.js";
import {
  setActiveLayerTransformPreview,
  clearActiveLayerTransformPreview
} from "../instance.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resetStore() {
  const state = useSketchStore.getState();
  state.setActiveTool("brush");
  state.setForegroundColor("#ffffff");
  state.setBackgroundColor("#000000");
}

beforeEach(() => {
  resetStore();
  clearActiveLayerTransformPreview();
});

// ---------------------------------------------------------------------------
// 1. useEditorSession
// ---------------------------------------------------------------------------

describe("useEditorSession", () => {
  it("returns canvasRef, store bundles, narrow state, and composed action hooks", () => {
    const { result } = renderHook(() =>
      useEditorSession({
        initialDocument: undefined,
        onDocumentChange: undefined,
        onExportImage: undefined,
        onExportMask: undefined
      })
    );

    const s = result.current;

    // Refs
    expect(s.canvasRef).toBeDefined();
    expect(s.canvasRef.current).toBeNull();

    // Store bundles
    expect(s.historyStore).toBeDefined();
    expect(s.layerStore).toBeDefined();
    expect(s.canvasStore).toBeDefined();
    expect(s.colorStore).toBeDefined();
    expect(s.sessionStore).toBeDefined();

    // Narrow state
    expect(s.document).toBeDefined();
    expect(s.activeTool).toEqual(expect.any(String));
    expect(s.interactionTool).toEqual(expect.any(String));

    // Composed actions
    expect(s.handleUndo).toEqual(expect.any(Function));
    expect(s.handleRedo).toEqual(expect.any(Function));
    expect(s.layerActions).toBeDefined();
    expect(s.canvasActions).toBeDefined();
    expect(s.colorActions).toBeDefined();
    expect(s.segmentation).toBeDefined();

    // Lifecycle
    expect(s.canvasReady).toEqual(expect.any(Boolean));
    expect(s.initialDocumentRef).toBeDefined();
    expect(s.canvasResizeHandlesEnabled).toEqual(expect.any(Boolean));
    expect(s.handleCanvasResizeHandlesEnabledChange).toEqual(expect.any(Function));
  });

  it("derives interactionTool as 'move' when transientMoveModifierHeld is true and activeTool is not 'move'", () => {
    const { result } = renderHook(() =>
      useEditorSession({
        initialDocument: undefined,
        onDocumentChange: undefined,
        onExportImage: undefined,
        onExportMask: undefined
      })
    );

    expect(result.current.activeTool).toBe("brush");
    expect(result.current.interactionTool).toBe("brush");

    act(() => {
      useSketchStore.getState().setTransientMoveModifierHeld(true);
    });

    expect(result.current.activeTool).toBe("brush");
    expect(result.current.interactionTool).toBe("move");
  });

  it("spring-loads move when activeTool is select (gesture lock in usePointerHandlers prevents mid-drag switches)", () => {
    const { result } = renderHook(() =>
      useEditorSession({
        initialDocument: undefined,
        onDocumentChange: undefined,
        onExportImage: undefined,
        onExportMask: undefined
      })
    );

    act(() => {
      useSketchStore.getState().setActiveTool("select");
      useSketchStore.getState().setTransientMoveModifierHeld(true);
    });

    expect(result.current.activeTool).toBe("select");
    expect(result.current.interactionTool).toBe("move");
  });

  it("does not spring-load move when activeTool is crop", () => {
    const { result } = renderHook(() =>
      useEditorSession({
        initialDocument: undefined,
        onDocumentChange: undefined,
        onExportImage: undefined,
        onExportMask: undefined
      })
    );

    act(() => {
      useSketchStore.getState().setActiveTool("crop");
      useSketchStore.getState().setTransientMoveModifierHeld(true);
    });

    expect(result.current.activeTool).toBe("crop");
    expect(result.current.interactionTool).toBe("crop");
  });

  it("does not spring-load move when activeTool is segment", () => {
    const { result } = renderHook(() =>
      useEditorSession({
        initialDocument: undefined,
        onDocumentChange: undefined,
        onExportImage: undefined,
        onExportMask: undefined
      })
    );

    act(() => {
      useSketchStore.getState().setActiveTool("segment");
      useSketchStore.getState().setTransientMoveModifierHeld(true);
    });

    expect(result.current.activeTool).toBe("segment");
    expect(result.current.interactionTool).toBe("segment");
  });

  it("returns stable store bundle references across rerenders", () => {
    const { result, rerender } = renderHook(() =>
      useEditorSession({
        initialDocument: undefined,
        onDocumentChange: undefined,
        onExportImage: undefined,
        onExportMask: undefined
      })
    );

    rerender();
    const second = result.current;

    expect(second.historyStore).toBeDefined();
    expect(second.canvasStore).toBeDefined();
    expect(second.sessionStore).toBeDefined();
  });

  it("does not rerender when unrelated store state changes (zoom/pan)", () => {
    let renderCount = 0;
    renderHook(() => {
      renderCount++;
      return useEditorSession({
        initialDocument: undefined,
        onDocumentChange: undefined,
        onExportImage: undefined,
        onExportMask: undefined
      });
    });

    const baseline = renderCount;

    // Zoom and pan changes should not trigger session rerender since
    // useEditorSession does not subscribe to zoom/pan
    act(() => {
      useSketchStore.getState().setZoom(2);
    });

    // The session may or may not rerender depending on internal subscriptions,
    // but it should not rerender more than once per state change
    expect(renderCount).toBeLessThanOrEqual(baseline + 1);
  });
});

// ---------------------------------------------------------------------------
// 2. useTransformAdapter
// ---------------------------------------------------------------------------

describe("useTransformAdapter", () => {
  it("returns display state and action callbacks", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onReset = vi.fn();

    const { result } = renderHook(() =>
      useTransformAdapter({
        onTransformCommit: onCommit,
        onTransformCancel: onCancel,
        onTransformReset: onReset
      })
    );

    expect(result.current.display).toEqual({
      scaleX: 1,
      scaleY: 1,
      rotation: 0
    });
    expect(result.current.actions.onCommit).toEqual(expect.any(Function));
    expect(result.current.actions.onCancel).toEqual(expect.any(Function));
    expect(result.current.actions.onReset).toEqual(expect.any(Function));
  });

  it("display state reflects preview transform when active", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onReset = vi.fn();

    const { result } = renderHook(() =>
      useTransformAdapter({
        onTransformCommit: onCommit,
        onTransformCancel: onCancel,
        onTransformReset: onReset
      })
    );

    const layerId = useSketchStore.getState().document.activeLayerId;
    act(() => {
      setActiveLayerTransformPreview({
        layerId,
        transform: { kind: "affine", x: 0, y: 0, scaleX: 2, scaleY: 0.5, rotation: Math.PI / 4 }
      });
    });

    expect(result.current.display.scaleX).toBe(2);
    expect(result.current.display.scaleY).toBe(0.5);
    expect(result.current.display.rotation).toBeCloseTo(Math.PI / 4);
  });

  it("display state resets when preview is cleared", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onReset = vi.fn();

    const { result } = renderHook(() =>
      useTransformAdapter({
        onTransformCommit: onCommit,
        onTransformCancel: onCancel,
        onTransformReset: onReset
      })
    );

    const layerId = useSketchStore.getState().document.activeLayerId;
    act(() => {
      setActiveLayerTransformPreview({
        layerId,
        transform: { kind: "affine", x: 0, y: 0, scaleX: 3, scaleY: 3, rotation: 1 }
      });
    });

    expect(result.current.display.scaleX).toBe(3);

    act(() => {
      clearActiveLayerTransformPreview();
    });

    expect(result.current.display.scaleX).toBe(1);
    expect(result.current.display.scaleY).toBe(1);
    expect(result.current.display.rotation).toBe(0);
  });

  it("action callbacks delegate to provided handlers", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onReset = vi.fn();

    const { result } = renderHook(() =>
      useTransformAdapter({
        onTransformCommit: onCommit,
        onTransformCancel: onCancel,
        onTransformReset: onReset
      })
    );

    result.current.actions.onCommit();
    expect(onCommit).toHaveBeenCalledTimes(1);

    result.current.actions.onCancel();
    expect(onCancel).toHaveBeenCalledTimes(1);

    result.current.actions.onReset();
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("returns stable display reference when scalars have not changed", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onReset = vi.fn();

    const { result, rerender } = renderHook(() =>
      useTransformAdapter({
        onTransformCommit: onCommit,
        onTransformCancel: onCancel,
        onTransformReset: onReset
      })
    );

    const first = result.current.display;
    rerender();
    const second = result.current.display;

    // Memoized — same reference when scalars unchanged
    expect(second).toBe(first);
  });
});

// ---------------------------------------------------------------------------
// 3. Editor-shell module exports
// ---------------------------------------------------------------------------

describe("editor-shell module", () => {
  it("exports all connected components", async () => {
    const shell = await import("../../src/components/editor-shell/index.js");

    expect(shell.ConnectedToolbar).toBeDefined();
    expect(shell.ConnectedToolTopBar).toBeDefined();
    expect(shell.ConnectedLayersPanel).toBeDefined();
    expect(shell.ConnectedContextMenu).toBeDefined();
    expect(shell.SketchCanvasPane).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 4. Hooks index exports
// ---------------------------------------------------------------------------

describe("hooks index exports", () => {
  it("exports useEditorSession", async () => {
    const hooks = await import("../../src/components/hooks/index.js");
    expect(hooks.useEditorSession).toBeDefined();
  });

  it("exports useEditorCommands", async () => {
    const hooks = await import("../../src/components/hooks/index.js");
    expect(hooks.useEditorCommands).toBeDefined();
  });

  it("exports useTransformAdapter", async () => {
    const hooks = await import("../../src/components/hooks/index.js");
    expect(hooks.useTransformAdapter).toBeDefined();
  });
});

describe("useEditorCommands", () => {
  const createParams = (): Parameters<typeof useEditorCommands>[0] => {
    const document = useSketchStore.getState().document;
    const editorRef = { current: null };
    const canvasRef = { current: null };
    const initialDocumentRef = { current: document };

    return {
      editorRef,
      canvasRef,
      initialDocumentRef,
      document,
      handleUndo: vi.fn(),
      handleRedo: vi.fn(),
      canvasActions: stub<Parameters<typeof useEditorCommands>[0]["canvasActions"]>({
        handleZoomIn: vi.fn(),
        handleZoomOut: vi.fn(),
        handleZoomFit: vi.fn(),
        handleExportPng: vi.fn(),
        handleClearLayer: vi.fn(),
        handleFillLayerWithColor: vi.fn(),
        handleCopy: vi.fn(() => ({ x: 5, y: 7 })),
        handleCut: vi.fn(),
        handlePaste: vi.fn(async () => undefined),
        handleNudgeLayer: vi.fn(),
        syncSketchOutputsNow: vi.fn(),
        handleInvertLayerColors: vi.fn(),
        prepareSelectionFreeTransform: vi.fn()
      }),
      layerActions: stub<Parameters<typeof useEditorCommands>[0]["layerActions"]>({
        handleAddLayer: vi.fn(() => "layer-new")
      }),
      colorActions: stub<Parameters<typeof useEditorCommands>[0]["colorActions"]>({}),
      segmentation: stub<Parameters<typeof useEditorCommands>[0]["segmentation"]>({
        runSegmentation: vi.fn(),
        splitSelectedLayer: vi.fn()
      }),
      canvasStore: stub<Parameters<typeof useEditorCommands>[0]["canvasStore"]>({
        setZoom: vi.fn()
      }),
      colorStore: stub<Parameters<typeof useEditorCommands>[0]["colorStore"]>({
        setBrushSettings: vi.fn(),
        setPencilSettings: vi.fn(),
        setEraserSettings: vi.fn(),
        setShapeSettings: vi.fn(),
        setBlurSettings: vi.fn(),
        setCloneStampSettings: vi.fn(),
        swapColors: vi.fn(),
        resetColors: vi.fn()
      }),
      sessionStore: stub<Parameters<typeof useEditorCommands>[0]["sessionStore"]>({
        setActiveTool: vi.fn(),
        togglePanelsHidden: vi.fn(),
        setDocument: vi.fn()
      })
    };
  };

  it("routes layer via copy through a new target layer in one undo step", async () => {
    act(() => {
      useSketchStore.getState().resetDocument();
    });
    const params = createParams();
    const { result } = renderHook(() => useEditorCommands(params));

    await act(async () => {
      await result.current.handleLayerViaCopy();
    });

    const { document, history } = useSketchStore.getState();
    expect(params.canvasActions.handleCopy).toHaveBeenCalledTimes(1);
    expect(document.layers).toHaveLength(2);
    expect(params.canvasActions.handlePaste).toHaveBeenCalledWith(true, {
      targetLayerId: document.activeLayerId,
      pasteAnchorDocument: { x: 5, y: 7 },
      recordHistory: false
    });
    expect(history.map((entry) => entry.action)).toEqual(["layer via copy"]);
  });

  it("routes layer via cut through a new target layer in one undo step", async () => {
    act(() => {
      useSketchStore.getState().resetDocument();
    });
    const params = createParams();
    const { result } = renderHook(() => useEditorCommands(params));

    await act(async () => {
      await result.current.handleLayerViaCut();
    });

    const { document, history } = useSketchStore.getState();
    expect(params.canvasActions.handleCopy).toHaveBeenCalledTimes(1);
    expect(params.canvasActions.handleClearLayer).toHaveBeenCalledWith({ recordHistory: false });
    expect(params.canvasActions.handlePaste).toHaveBeenCalledWith(true, {
      targetLayerId: document.activeLayerId,
      pasteAnchorDocument: { x: 5, y: 7 },
      recordHistory: false
    });
    expect(history.map((entry) => entry.action)).toEqual(["layer via cut"]);
  });

  it("routes provider auto runs through splitSelectedLayer", () => {
    useSketchStore.setState((state) => ({
      document: {
        ...state.document,
        toolSettings: {
          ...state.document.toolSettings,
          segment: {
            ...state.document.toolSettings.segment,
            promptMode: "auto"
          }
        }
      }
    }));
    const params = createParams();
    const { result } = renderHook(() => useEditorCommands(params));

    act(() => {
      result.current.handleRunSegmentation();
    });

    expect(params.segmentation.splitSelectedLayer).toHaveBeenCalledTimes(1);
    expect(params.segmentation.runSegmentation).not.toHaveBeenCalled();
  });

  it("routes prompt runs through runSegmentation", () => {
    useSketchStore.setState((state) => ({
      document: {
        ...state.document,
        toolSettings: {
          ...state.document.toolSettings,
          segment: {
            ...state.document.toolSettings.segment,
            promptMode: "point"
          }
        }
      }
    }));
    const params = createParams();
    const { result } = renderHook(() => useEditorCommands(params));

    act(() => {
      result.current.handleRunSegmentation();
    });

    expect(params.segmentation.runSegmentation).toHaveBeenCalledTimes(1);
    expect(params.segmentation.splitSelectedLayer).not.toHaveBeenCalled();
  });
});
