import "@testing-library/jest-dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { Popover } from "../Popover";
import { BORDER_RADIUS } from "../tokens";

const overlaysPopCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/overlaysPop.css"),
  "utf8"
);
const uiTokensCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/tokens.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

const paper = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    ".nt-popover-popup, .nt-popover-popup-sx"
  );
  if (!found) {
    throw new Error("Popover popup not rendered");
  }
  return found;
};

describe("Popover surface", () => {
  afterEach(async () => {
    cleanup();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  });

  it("draws the menu surface by default", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <Popover open anchorEl={document.body}>
          content
        </Popover>
      </ThemeProvider>
    );
    const popup = paper();
    expect(popup).toHaveClass("nt-popover-popup");
    const popupRules = cssRuleBody(overlaysPopCss, ".nt-popover-popup");
    expect(popupRules).toContain("border-radius: var(--nt-radius-lg)");
    expect(popupRules).toContain("border: 1px solid var(--nt-color-divider)");
    expect(BORDER_RADIUS.lg).toBe("var(--rounded-lg)");
    expect(uiTokensCss).toContain(`--rounded-lg: ${mockTheme.rounded.lg};`);
    expect(uiTokensCss).toContain(`--nt-radius-lg: ${mockTheme.rounded.lg};`);
  });

  it("lets a caller's paperSx override the default surface", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <Popover open anchorEl={document.body} paperSx={{ borderRadius: 0 }}>
          content
        </Popover>
      </ThemeProvider>
    );
    const popup = paper();
    expect(popup).toHaveClass("nt-popover-popup");
    expect(popup.className).toMatch(/\bnt-sx-/);
    expect(getComputedStyle(popup).borderRadius).toBe("0");
  });
});
