// @vitest-environment jsdom
import { render, within } from "../render.js";
import "@testing-library/jest-dom/vitest";
import { EditorThemeScope } from "@nodetool-ai/ui";
import SketchToolbar from "../../src/components/SketchToolbar.js";

function renderToolbar() {
  return render(
    <EditorThemeScope>
      <SketchToolbar
        activeTool="move"
        selectMode="rectangle"
        onToolChange={vi.fn()}
        foregroundColor="#000000"
        backgroundColor="#ffffff"
        onForegroundColorChange={vi.fn()}
        onBackgroundColorChange={vi.fn()}
        onSwapColors={vi.fn()}
        onResetColors={vi.fn()}
      />
    </EditorThemeScope>
  );
}

describe("SketchToolbar", () => {
  it("renders the requested top tool group order and multiple grouped sections", () => {
    const { container } = renderToolbar();

    const toolGroups = Array.from(container.querySelectorAll(".tool-group"));
    expect(toolGroups).toHaveLength(4);

    const topGroupButtons = within(toolGroups[0] as HTMLElement).getAllByRole("button");
    expect(topGroupButtons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Move",
      "Transform",
      "Select",
      "Crop"
    ]);
  });
});
