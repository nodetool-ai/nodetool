/**
 * @vitest-environment jsdom
 */
vi.mock("../../src/components/toolDefinitions.js", () => {
  const React = require("react");
  const StubIcon = () => React.createElement("span", { "aria-hidden": true });
  const mk = (tool: string, label: string) => ({
    tool,
    label,
    group: "painting" as const,
    Icon: StubIcon
  });
  return {
    CONTEXT_MENU_TOOL_GROUPS: [[mk("move", "Move")]],
    getToolDefinition: (tool: string) =>
      mk(tool, tool === "select" ? "Select" : tool),
    getToolShortcutActionId: () => null
  };
});

vi.mock("../../src/components/ToolSettingsPanels.js", () => ({
  __esModule: true,
  ToolSettingsPanel: function MockToolSettingsPanel() {
    return null;
  }
}));

import { render, screen, waitFor } from "../render.js";
import { userEvent } from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { ThemeProvider } from "@mui/material/styles";
import { ThemeNodetool as mockTheme } from "@nodetool-ai/ui/themes";
import SketchCanvasContextMenu from "../../src/components/SketchCanvasContextMenu.js";
import { useSketchStore } from "../instance.js";

function renderContextMenu(overrides: Record<string, unknown> = {}) {
  const theme = mockTheme;
  const onClose = vi.fn();
  const onStrokeSelectionWithForeground = vi.fn();
  const onFillSelectionWithForeground = vi.fn();
  const toolSettings = useSketchStore.getState().toolSettings;

  render(
    <ThemeProvider theme={theme}>
      <SketchCanvasContextMenu
        open
        position={{ x: 120, y: 80 }}
        activeTool="select"
        brushSettings={toolSettings.brush}
        pencilSettings={toolSettings.pencil}
        eraserSettings={toolSettings.eraser}
        shapeSettings={toolSettings.shape}
        fillSettings={toolSettings.fill}
        blurSettings={toolSettings.blur}
        gradientSettings={toolSettings.gradient}
        cloneStampSettings={toolSettings.cloneStamp}
        foregroundColor="#000000"
        backgroundColor="#ffffff"
        onClose={onClose}
        onToolChange={vi.fn()}
        onBrushSettingsChange={vi.fn()}
        onPencilSettingsChange={vi.fn()}
        onEraserSettingsChange={vi.fn()}
        onShapeSettingsChange={vi.fn()}
        onFillSettingsChange={vi.fn()}
        onBlurSettingsChange={vi.fn()}
        onGradientSettingsChange={vi.fn()}
        onCloneStampSettingsChange={vi.fn()}
        selectSettings={toolSettings.select}
        hasActiveSelection
        onSelectSettingsChange={vi.fn()}
        onInvertSelection={vi.fn()}
        onCropCanvasToSelection={vi.fn()}
        onFeatherSelection={vi.fn()}
        onSmoothSelectionBorders={vi.fn()}
        onConvertSelectionToBorder={vi.fn()}
        onDeselectSelection={vi.fn()}
        onReselectSelection={vi.fn()}
        onFillSelectionWithForeground={onFillSelectionWithForeground}
        onStrokeSelectionWithForeground={onStrokeSelectionWithForeground}
        onLayerViaCopy={vi.fn()}
        onLayerViaCut={vi.fn()}
        onSwapColors={vi.fn()}
        {...overrides}
      />
    </ThemeProvider>
  );

  return {
    onClose,
    onStrokeSelectionWithForeground,
    onFillSelectionWithForeground
  };
}

describe("SketchCanvasContextMenu", () => {
  it("forwards Stroke clicks to the stroke-with-foreground handler", async () => {
    const user = userEvent.setup();
    const { onClose, onStrokeSelectionWithForeground } = renderContextMenu();

    await user.click(screen.getByRole("button", { name: "Stroke" }));

    await waitFor(() => {
      expect(onStrokeSelectionWithForeground).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("does not render Select Inverse, Transform Selection, or New Layer entries", () => {
    renderContextMenu();
    expect(
      screen.queryByRole("button", { name: "Select Inverse" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Transform Selection" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "New Layer..." })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Free Transform" })
    ).not.toBeInTheDocument();
  });
});
