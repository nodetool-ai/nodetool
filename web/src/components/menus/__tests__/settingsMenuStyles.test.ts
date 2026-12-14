import type { CSSObject } from "@emotion/react";
import mockTheme from "../../../__mocks__/themeMock";
import { getSharedSettingsStyles, settingsStyles } from "../settingsMenuStyles";
import { EYEBROW } from "../../ui_primitives";

describe("settingsStyles", () => {
  it("emits valid sidebar padding values and unified scrollport rules", () => {
    const styles = settingsStyles(mockTheme) as Record<string, CSSObject>;

    expect(styles[".settings-sidebar-item"].padding).toBe("6px 16px 6px 16px");
    expect(styles[".settings-sidebar-category"].padding).toBe("0 16px");
    expect(
      (styles[".settings-item"] as Record<string, CSSObject>)["ul"].padding
    ).toBe("0 0 0 24px");
    expect(styles[".settings-rail"].width).toBe("240px");
    expect(styles[".settings-sidebar"].width).toBe("100%");
    expect(styles[".settings-content"].margin).toBe(0);
    expect(styles[".settings-content"].overflowX).toBe("hidden");
    expect(styles[".tab-panel-content"].maxWidth).toBe("780px");
    expect(styles[".tab-panel-content--wide"].maxWidth).toBe("900px");
  });

  it("keeps the sidebar readable and removes unit-as-px/blanket MUI override bugs", () => {
    const shared = getSharedSettingsStyles(mockTheme) as Record<
      string,
      CSSObject
    >;
    const styles = settingsStyles(mockTheme) as Record<string, CSSObject>;

    expect(shared.height).toBeUndefined();
    expect(shared.paddingTop).toBeUndefined();
    expect(shared[".save-button-container"].padding).toBe("8px 0");
    expect(shared[".save-button"].padding).toBe("6px 16px");
    expect(
      (shared["a"] as Record<string, CSSObject>)[
        mockTheme.getColorSchemeSelector("dark")
      ].color
    ).toBe(mockTheme.vars.palette.primary.light);
    expect(styles[".MuiButton-root"]).toBeUndefined();
    expect(styles[".MuiMenuItem-root"]).toBeUndefined();
    expect(styles[".settings-sidebar-item"].fontSize).toBe(
      mockTheme.fontSizeSmall
    );
    expect(styles[".settings-sidebar-category"].fontSize).toBe(
      EYEBROW.fontSize
    );
  });
});
