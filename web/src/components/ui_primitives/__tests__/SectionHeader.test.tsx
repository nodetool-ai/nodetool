import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { SectionHeader } from "../SectionHeader";
import { InspectorSectionTitle } from "../InspectorSection";
import { EYEBROW } from "../tokens";

const compositeSurfacesCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/compositeSurfaces.css"),
  "utf8"
);
const specializedMediaCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/specializedMedia.css"),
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

const cssDeclaration = (body: string, prop: string): string => {
  const match = body.match(new RegExp(`${prop}:\\s*([^;]+);`));
  return match?.[1]?.trim() ?? "";
};

const renderWithTheme = (ui: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{ui}</ThemeProvider>);

describe("SectionHeader", () => {
  it("draws the small size in the shared EYEBROW style", () => {
    renderWithTheme(<SectionHeader title="Filters" size="small" />);
    const title = screen.getByText("Filters");
    expect(title).toHaveClass(
      "nt-section-header__title",
      "nt-section-header__title--small"
    );
    const smallRules = cssRuleBody(
      compositeSurfacesCss,
      ".nt-section-header__title--small"
    );
    expect(cssDeclaration(smallRules, "font-size")).toBe(
      "var(--nt-font-size-caption)"
    );
    expect(uiTokensCss).toContain(`--nt-font-size-caption: var(--fontSizeSmaller, 11px);`);
    expect(EYEBROW.fontSize).toBe("var(--fontSizeSmaller)");
    expect(cssDeclaration(smallRules, "font-weight")).toBe(
      "var(--nt-font-weight-normal)"
    );
    expect(uiTokensCss).toContain(
      `--nt-font-weight-normal: ${EYEBROW.fontWeight};`
    );
    expect(cssDeclaration(smallRules, "text-transform")).toBe(
      EYEBROW.textTransform
    );
    expect(cssDeclaration(smallRules, "letter-spacing")).toBe(
      EYEBROW.letterSpacing
    );
  });

  it("matches the InspectorSectionTitle eyebrow", () => {
    renderWithTheme(
      <>
        <SectionHeader title="Recent" size="small" />
        <InspectorSectionTitle title="Transform" />
      </>
    );
    expect(screen.getByText("Recent")).toHaveClass(
      "nt-section-header__title--small"
    );
    expect(screen.getByText("Transform").parentElement).toHaveClass(
      "nt-inspector-section-title"
    );

    const sectionRules = cssRuleBody(
      compositeSurfacesCss,
      ".nt-section-header__title--small"
    );
    const inspectorRules = cssRuleBody(
      specializedMediaCss,
      ".nt-inspector-section-title"
    );
    for (const prop of ["font-size", "font-weight", "text-transform", "letter-spacing"]) {
      expect(cssDeclaration(sectionRules, prop)).toBe(
        cssDeclaration(inspectorRules, prop)
      );
    }
  });

  it("renders the count beside the title and the action at the end", () => {
    renderWithTheme(
      <SectionHeader
        title="Recipes"
        size="large"
        titleComponent="h2"
        count="12"
        action={<button type="button">Browse all</button>}
      />
    );
    expect(screen.getByRole("heading", { level: 2, name: "Recipes" })).toBeInTheDocument();
    expect(screen.getByText("12")).toHaveClass("section-header-count");
    expect(screen.getByRole("button", { name: "Browse all" })).toBeInTheDocument();
  });

  it("uppercases a medium title only when asked", () => {
    const { rerender } = renderWithTheme(<SectionHeader title="Settings" />);
    expect(screen.getByText("Settings")).not.toHaveClass(
      "nt-section-header__title--uppercase"
    );
    rerender(
      <ThemeProvider theme={mockTheme}>
        <SectionHeader title="Settings" uppercase />
      </ThemeProvider>
    );
    expect(screen.getByText("Settings")).toHaveClass(
      "nt-section-header__title--uppercase"
    );
    expect(
      cssRuleBody(compositeSurfacesCss, ".nt-section-header__title--uppercase")
    ).toContain("text-transform: uppercase");
  });
});
