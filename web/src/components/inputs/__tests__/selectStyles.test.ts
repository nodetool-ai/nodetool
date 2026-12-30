import { describe, expect, it } from "@jest/globals";
import { OVERLAY_STACK_BASE_Z_INDEX } from "@nodetool-ai/ui";
import ThemeNodetool from "../../themes/ThemeNodetool";
import {
  SELECT_DROPDOWN_Z_INDEX,
  portalOptionsStyles,
  selectStyles
} from "../selectStyles";

describe("selectStyles z-index layering (UI-OPUS-3)", () => {
  it("layers inline and portaled Select dropdowns above managed dialogs", () => {
    expect(SELECT_DROPDOWN_Z_INDEX).toBeGreaterThan(OVERLAY_STACK_BASE_Z_INDEX);

    const inlineCss = selectStyles(ThemeNodetool).styles;
    const portalCss = portalOptionsStyles(ThemeNodetool).styles;

    expect(inlineCss).toContain(`z-index:${SELECT_DROPDOWN_Z_INDEX}`);
    expect(portalCss).toContain(`z-index:${SELECT_DROPDOWN_Z_INDEX}`);
    expect(inlineCss).not.toContain("z-index:10001");
    expect(portalCss).not.toContain("z-index:10001");
  });
});
