import ThemeNodetool from "../ThemeNodetool";
import { scaleShadowsByScheme } from "../scaleShadowsByScheme";

describe("scaleShadowsByScheme", () => {
  it("scales each black shade by the palette's shadow strength", () => {
    const [, one] = scaleShadowsByScheme([
      "none",
      "0px 2px 1px -1px rgba(0,0,0,0.2),0px 1px 1px 0px rgba(0,0,0,0.14)",
      ...Array(23).fill("none")
    ] as Parameters<typeof scaleShadowsByScheme>[0]);
    expect(one).toBe(
      "0px 2px 1px -1px rgba(var(--palette-common-blackChannel) / calc(0.2 * var(--palette-c_shadow_alpha, 1)))," +
        "0px 1px 1px 0px rgba(var(--palette-common-blackChannel) / calc(0.14 * var(--palette-c_shadow_alpha, 1)))"
    );
  });

  it("leaves no fixed black shade in the app theme's elevations", () => {
    expect(ThemeNodetool.shadows).toHaveLength(25);
    expect(ThemeNodetool.shadows[0]).toBe("none");
    for (const shadow of ThemeNodetool.shadows.slice(1)) {
      expect(shadow).not.toMatch(/rgba\(0,\s*0,\s*0,/);
      expect(shadow).toContain("var(--palette-c_shadow_alpha, 1)");
    }
  });
});
