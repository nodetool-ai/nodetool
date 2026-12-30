import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { ShimmerText } from "../ShimmerText";
import { queryElement } from "../../../test-utils/doubles";

const compositeSurfacesCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/compositeSurfaces.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

const renderWithTheme = (ui: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{ui}</ThemeProvider>);

describe("ShimmerText", () => {
  it("renders its children as text", () => {
    renderWithTheme(<ShimmerText>Thinking…</ShimmerText>);
    expect(screen.getByText("Thinking…")).toBeInTheDocument();
  });

  it("stays inline so a truncating parent can still ellipsize it", () => {
    const { container } = renderWithTheme(
      <ShimmerText>search_the_web</ShimmerText>
    );
    const span = queryElement(container, "span");
    expect(span).toHaveClass("nt-shimmer-text");
    expect(cssRuleBody(compositeSurfacesCss, ".nt-shimmer-text")).toContain(
      "display: inline"
    );
  });

  it("forwards span attributes", () => {
    renderWithTheme(
      <ShimmerText aria-label="working" data-testid="shimmer">
        Responding…
      </ShimmerText>
    );
    expect(screen.getByTestId("shimmer")).toHaveAttribute(
      "aria-label",
      "working"
    );
  });
});
