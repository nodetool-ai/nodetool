import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { AutoGrid } from "../AutoGrid";
import { SPACING } from "../spacing";
import mockTheme from "../../../__mocks__/themeMock";
import { firstElement } from "../../../test-utils/doubles";

const compositeSurfacesCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/compositeSurfaces.css"),
  "utf8"
);
const layoutTextCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/layoutText.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return (match?.[1] ?? "").replace(/\s+/g, " ");
};

describe("AutoGrid", () => {
  const renderWithTheme = (component: React.ReactElement) =>
    render(<ThemeProvider theme={mockTheme}>{component}</ThemeProvider>);

  it("renders children correctly", () => {
    renderWithTheme(
      <AutoGrid>
        <div>Item 1</div>
        <div>Item 2</div>
      </AutoGrid>
    );

    expect(screen.getByText("Item 1")).toBeInTheDocument();
    expect(screen.getByText("Item 2")).toBeInTheDocument();
  });

  it("uses auto-fill and a 200px minimum by default", () => {
    const { container } = renderWithTheme(
      <AutoGrid>
        <div>Item</div>
      </AutoGrid>
    );

    const grid = firstElement(container);
    expect(grid).toHaveClass("nt-auto-grid", "nt-auto-grid--fill", "nt-gap-md");
    expect(grid.style.getPropertyValue("--nt-auto-grid-min")).toBe("");
    expect(cssRuleBody(compositeSurfacesCss, ".nt-auto-grid")).toContain(
      "display: grid"
    );
    expect(cssRuleBody(compositeSurfacesCss, ".nt-auto-grid--fill")).toContain(
      "repeat( auto-fill, minmax(min(100%, var(--nt-auto-grid-min, 200px)), 1fr) )"
    );
  });

  it("applies minItemWidth and fit mode", () => {
    const { container } = renderWithTheme(
      <AutoGrid minItemWidth={140} fill="fit">
        <div>Item</div>
      </AutoGrid>
    );

    const grid = firstElement(container);
    expect(grid).toHaveClass("nt-auto-grid", "nt-auto-grid--fit");
    expect(grid.style.getPropertyValue("--nt-auto-grid-min")).toBe("140px");
    expect(cssRuleBody(compositeSurfacesCss, ".nt-auto-grid--fit")).toContain(
      "repeat( auto-fit, minmax(min(100%, var(--nt-auto-grid-min, 200px)), 1fr) )"
    );
  });

  it("applies gap from a spacing step", () => {
    const { container } = renderWithTheme(
      <AutoGrid gap={SPACING.lg}>
        <div>Item</div>
      </AutoGrid>
    );

    const grid = firstElement(container);
    expect(grid).toHaveClass("nt-auto-grid", "nt-gap-lg");
    expect(cssRuleBody(layoutTextCss, ".nt-gap-lg")).toContain(
      "gap: var(--nt-space-lg)"
    );
  });

  it("forwards role and aria-label", () => {
    renderWithTheme(
      <AutoGrid role="list" aria-label="Assets">
        <div>Item</div>
      </AutoGrid>
    );

    expect(screen.getByRole("list", { name: "Assets" })).toBeInTheDocument();
  });
});
