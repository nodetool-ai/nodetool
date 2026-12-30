import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";

import MagicGenerationFill from "../MagicGenerationFill";

const specializedMediaCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/specializedMedia.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

describe("MagicGenerationFill", () => {
  it("covers and clips to its positioned host, hidden from assistive tech", () => {
    render(<MagicGenerationFill data-testid="fill" />);
    const fill = screen.getByTestId("fill");
    expect(fill).toHaveClass("nt-magic-fill");
    const rules = cssRuleBody(specializedMediaCss, ".nt-magic-fill");
    expect(rules).toContain("position: absolute");
    expect(rules).toContain("overflow: hidden");
    expect(rules).toContain("pointer-events: none");
    expect(fill).toHaveAttribute("aria-hidden", "true");
  });

  it("applies the host's radius and stacking order", () => {
    render(
      <MagicGenerationFill data-testid="fill" borderRadius={6} zIndex={4} />
    );
    const fill = screen.getByTestId("fill");
    expect(fill.style.borderRadius).toBe("6px");
    expect(fill.style.zIndex).toBe("4");
  });

  it("adds a border only when framed", () => {
    const { rerender } = render(<MagicGenerationFill data-testid="fill" />);
    expect(screen.getByTestId("fill")).not.toHaveClass("nt-magic-fill--framed");

    rerender(<MagicGenerationFill data-testid="fill" framed />);
    expect(screen.getByTestId("fill")).toHaveClass("nt-magic-fill--framed");
    expect(
      cssRuleBody(specializedMediaCss, ".nt-magic-fill--framed")
    ).toContain("border: 2px solid");
  });
});
