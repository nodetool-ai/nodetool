import fs from "node:fs";
import path from "node:path";
import ThemeNodetool from "../../../themes/ThemeNodetool";

const styles = fs.readFileSync(
  path.resolve(__dirname, "../MediaChatComposer.css"),
  "utf8"
);

describe("MediaChatComposer.css colour schemes", () => {
  it("cannot branch on theme.palette.mode: it is fixed to the default scheme", () => {
    // The CSS-vars theme bakes theme.palette from one scheme, so a
    // `theme.palette.mode === "light"` check is true in dark mode too.
    expect(ThemeNodetool.palette.mode).toBe("light");
  });

  it("puts the dark card look behind the .dark class selector", () => {
    const darkBlock = styles.slice(styles.indexOf(".dark"));

    expect(styles).toContain(".dark");
    expect(darkBlock).toContain("var(--nt-color-bg)");
    expect(darkBlock).toContain("var(--nt-color-divider)");
  });

  it("uses opaque text.secondary for textarea placeholders so contrast passes in both schemes", () => {
    const placeholderStart = styles.indexOf("::placeholder");
    expect(placeholderStart).toBeGreaterThan(-1);
    const placeholderBlock = styles.slice(placeholderStart, placeholderStart + 180);
    expect(placeholderBlock).toContain("var(--nt-color-text-secondary)");
    expect(placeholderBlock).toContain("opacity: 1");
  });

  it("keeps .media-chip-main non-shrinking and lets .media-primary-action flex-truncate ModelChip without overlap", () => {
    const desktopStyles = styles.slice(0, styles.indexOf("@media"));
    const chipMainStart = desktopStyles.indexOf(".media-chat-composer .media-chip-main {");
    const primaryStart = desktopStyles.indexOf(".media-chat-composer .media-primary-action {");
    expect(chipMainStart).toBeGreaterThan(-1);
    expect(primaryStart).toBeGreaterThan(-1);
    expect(desktopStyles.slice(chipMainStart, chipMainStart + 160)).toContain(
      "flex: 0 0 auto"
    );
    const primaryBlock = desktopStyles.slice(primaryStart, primaryStart + 220);
    expect(primaryBlock).toContain("flex: 1 1 0");
    expect(primaryBlock).toContain("min-width: 0");
    expect(primaryBlock).toContain("justify-content: flex-end");
  });
});
