import ThemeNodetool from "../../../themes/ThemeNodetool";
import { createMediaComposerStyles } from "../MediaChatComposer.styles";

describe("createMediaComposerStyles colour schemes", () => {
  it("cannot branch on theme.palette.mode: it is fixed to the default scheme", () => {
    // The CSS-vars theme bakes theme.palette from one scheme, so a
    // `theme.palette.mode === "light"` check is true in dark mode too.
    expect(ThemeNodetool.palette.mode).toBe("light");
  });

  it("puts the dark card look behind the .dark class selector", () => {
    const { styles } = createMediaComposerStyles(ThemeNodetool);
    const darkBlock = styles.slice(styles.indexOf(".dark"));

    expect(styles).toContain(".dark");
    expect(darkBlock).toContain("var(--palette-background-default");
    expect(darkBlock).toContain("var(--palette-divider");
  });

  it("uses opaque text.secondary for textarea placeholders so contrast passes in both schemes", () => {
    const { styles } = createMediaComposerStyles(ThemeNodetool);
    const placeholderStart = styles.indexOf("::placeholder");
    expect(placeholderStart).toBeGreaterThan(-1);
    const placeholderBlock = styles.slice(placeholderStart, placeholderStart + 180);
    expect(placeholderBlock).toContain("var(--palette-text-secondary");
    expect(placeholderBlock).toContain("opacity:1");
  });

  it("keeps .media-chip-main non-shrinking and lets .media-primary-action flex-truncate ModelChip without overlap", () => {
    const { styles } = createMediaComposerStyles(ThemeNodetool);
    const desktopStyles = styles.slice(0, styles.indexOf("@media"));
    const chipMainStart = desktopStyles.indexOf(".media-chip-main{");
    const primaryStart = desktopStyles.lastIndexOf(".media-primary-action{");
    expect(chipMainStart).toBeGreaterThan(-1);
    expect(primaryStart).toBeGreaterThan(-1);
    expect(desktopStyles.slice(chipMainStart, chipMainStart + 120)).toContain(
      "flex:0 0 auto"
    );
    const primaryBlock = desktopStyles.slice(primaryStart, primaryStart + 180);
    expect(primaryBlock).toContain("flex:1 1 0");
    expect(primaryBlock).toContain("min-width:0");
    expect(primaryBlock).toContain("justify-content:flex-end");
  });
});
