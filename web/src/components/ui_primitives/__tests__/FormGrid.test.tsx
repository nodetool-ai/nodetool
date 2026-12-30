import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { FormGrid } from "../FormGrid";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { firstElement } from "../../../test-utils/doubles";

const compositeSurfacesCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/compositeSurfaces.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

describe("FormGrid", () => {
  const renderWithTheme = (component: React.ReactElement) => {
    return render(
      <ThemeProvider theme={mockTheme}>{component}</ThemeProvider>
    );
  };

  it("renders children correctly", () => {
    renderWithTheme(
      <FormGrid>
        <div>Left</div>
        <div>Right</div>
      </FormGrid>
    );

    expect(screen.getByText("Left")).toBeInTheDocument();
    expect(screen.getByText("Right")).toBeInTheDocument();
  });

  it("forwards ref to the root element", () => {
    const ref = React.createRef<HTMLDivElement>();
    renderWithTheme(
      <FormGrid ref={ref}>
        <div>Child</div>
      </FormGrid>
    );

    expect(ref.current).toBeInstanceOf(HTMLDivElement);
  });

  it("applies the default grid template columns", () => {
    const { container } = renderWithTheme(
      <FormGrid>
        <div>Left</div>
        <div>Right</div>
      </FormGrid>
    );

    const grid = firstElement(container);
    expect(grid).toHaveClass("nt-form-grid", "nt-form-grid--stack-860");
    expect(grid.style.getPropertyValue("--nt-form-grid-cols")).toBe("");
    const rules = cssRuleBody(compositeSurfacesCss, ".nt-form-grid");
    expect(rules).toContain("display: grid");
    expect(rules).toContain(
      "grid-template-columns: var(--nt-form-grid-cols, minmax(0, 1fr) 260px)"
    );
  });

  it("applies custom columns", () => {
    const { container } = renderWithTheme(
      <FormGrid columns="1fr 1fr 1fr">
        <div>A</div>
        <div>B</div>
        <div>C</div>
      </FormGrid>
    );

    const grid = firstElement(container);
    expect(grid).toHaveClass("nt-form-grid");
    expect(grid.style.getPropertyValue("--nt-form-grid-cols")).toBe(
      "1fr 1fr 1fr"
    );
  });

  it("aligns items to the start", () => {
    const { container } = renderWithTheme(
      <FormGrid>
        <div>Child</div>
      </FormGrid>
    );

    expect(firstElement(container)).toHaveClass("nt-form-grid");
    expect(cssRuleBody(compositeSurfacesCss, ".nt-form-grid")).toContain(
      "align-items: start"
    );
  });

  it("renders without stacking styles when stackBelow is 0", () => {
    const { container } = renderWithTheme(
      <FormGrid stackBelow={0}>
        <div>Child</div>
      </FormGrid>
    );

    const grid = firstElement(container);
    expect(grid).toHaveClass("nt-form-grid");
    expect(grid.className).not.toMatch(/nt-form-grid--stack-/);
  });

  it("applies custom className to the root element", () => {
    const { container } = renderWithTheme(
      <FormGrid className="custom-grid">
        <div>Child</div>
      </FormGrid>
    );

    expect(container.firstChild).toHaveClass("custom-grid");
  });
});
