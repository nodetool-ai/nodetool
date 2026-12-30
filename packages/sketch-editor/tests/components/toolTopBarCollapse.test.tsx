/**
 * @vitest-environment jsdom
 */
/**
 * Tool-settings collapse in the top bar: the caret hides/shows the settings
 * row, and narrow viewports start collapsed so the settings don't eat the
 * canvas on a phone.
 */

import { stub } from "../doubles.js";
import { render, screen } from "../render.js";
import { userEvent } from "@testing-library/user-event";
import { ThemeProvider, createTheme } from "@mui/material/styles";

import { ConnectedToolTopBar } from "../../src/components/editor-shell/ConnectedToolTopBar.js";
import type { ConnectedToolTopBarProps } from "../../src/components/editor-shell/ConnectedToolTopBar.js";
import { useSketchStore } from "../instance.js";
import type { useSegmentation } from "../../src/components/hooks/useSegmentation.js";

const mockIsMobile = vi.fn(() => false);
vi.mock("../../src/components/hooks/useSketchIsMobile.js", () => ({
  useSketchIsMobile: () => mockIsMobile()
}));

const segmentation = stub<ReturnType<typeof useSegmentation>>({
  status: "idle",
  modelInfo: null,
  applyResult: vi.fn(),
  discardResult: vi.fn(),
  cancelSegmentation: vi.fn(),
  checkModel: vi.fn()
});

const props: ConnectedToolTopBarProps = {
  adjBrightness: 0,
  adjContrast: 0,
  adjSaturation: 0,
  onAdjustBrightnessChange: vi.fn(),
  onAdjustContrastChange: vi.fn(),
  onAdjustSaturationChange: vi.fn(),
  onAdjustApply: vi.fn(),
  onAdjustCancel: vi.fn(),
  onTransformCommit: vi.fn(),
  onTransformCancel: vi.fn(),
  onTransformReset: vi.fn(),
  segmentation,
  onRunSegmentation: vi.fn(),
  onClearSegmentPrompts: vi.fn(),
  onCropCanvasToSelection: vi.fn(),
  onCropCommit: vi.fn(),
  onCropCancelPreview: vi.fn()
};

function renderBar() {
  return render(
    <ThemeProvider theme={createTheme({ cssVariables: true })}>
      <ConnectedToolTopBar {...props} />
    </ThemeProvider>
  );
}

beforeEach(() => {
  mockIsMobile.mockReturnValue(false);
  useSketchStore.setState((s) => ({
    ...s,
    panelsHidden: false,
    toolSettingsCollapsed: false
  }));
  useSketchStore.getState().setActiveTool("brush");
});

describe("tool-settings collapse", () => {
  it("shows the settings expanded on desktop", () => {
    renderBar();
    expect(screen.getByText("Brush")).toBeTruthy();
    expect(screen.getByLabelText("Hide tool settings")).toBeTruthy();
    expect(screen.getByText("Size")).toBeTruthy();
  });

  it("hides the settings when the caret is tapped, keeping the header", async () => {
    const user = userEvent.setup();
    renderBar();

    await user.click(screen.getByTestId("sketch-toggle-tool-settings"));

    expect(useSketchStore.getState().toolSettingsCollapsed).toBe(true);
    expect(screen.queryByText("Size")).toBeNull();
    expect(screen.getByText("Brush")).toBeTruthy();
    expect(screen.getByLabelText("Show tool settings")).toBeTruthy();
  });

  it("starts collapsed on a narrow viewport", () => {
    mockIsMobile.mockReturnValue(true);
    renderBar();

    expect(useSketchStore.getState().toolSettingsCollapsed).toBe(true);
    expect(screen.queryByText("Size")).toBeNull();
    expect(screen.getByTestId("sketch-toggle-tool-settings")).toBeTruthy();
  });
});
