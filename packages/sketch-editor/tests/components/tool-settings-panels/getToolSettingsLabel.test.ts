/**
 * @vitest-environment node
 */
import { getToolSettingsLabel } from "../../../src/components/tool-settings-panels/getToolSettingsLabel.js";
import type { SketchTool } from "../../../src/components/types/index.js";

describe("getToolSettingsLabel", () => {
  const expectedLabels: Array<[SketchTool, string]> = [
    ["brush", "Brush"],
    ["pencil", "Pencil"],
    ["eraser", "Eraser"],
    ["fill", "Fill"],
    ["blur", "Blur brush"],
    ["gradient", "Gradient"],
    ["crop", "Crop"],
    ["select", "Selection"],
    ["adjust", "Adjustments"],
    ["segment", "Segment"],
    ["shape", "Shape"],
    ["transform", "Transform"]
  ];

  it.each(expectedLabels)('returns "%s" → "%s"', (tool, expected) => {
    expect(getToolSettingsLabel(tool)).toBe(expected);
  });

  it("names the tools that have no settings of their own", () => {
    expect(getToolSettingsLabel("move")).toBe("Move");
    expect(getToolSettingsLabel("eyedropper")).toBe("Color picker");
    expect(getToolSettingsLabel("clone_stamp")).toBe("Clone stamp");
  });

  it('returns "Settings" for unknown tool values', () => {
    expect(getToolSettingsLabel("unknown" as SketchTool)).toBe("Settings");
  });
});
