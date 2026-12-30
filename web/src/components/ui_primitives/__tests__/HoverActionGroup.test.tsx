import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { HoverActionGroup } from "../HoverActionGroup";
import mockTheme from "../../../__mocks__/themeMock";
import { firstElement } from "../../../test-utils/doubles";

const actionButtonsCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/actionButtons.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

/**
 * The group's own props, plus the `data-*` the pass-through test sets.
 * TypeScript special-cases `data-*` on a JSX attribute, not on an object type.
 */
type RenderGroupProps = Partial<
  React.ComponentProps<typeof HoverActionGroup>
> & {
  "data-testid"?: string;
};

const renderGroup = (props: RenderGroupProps = {}) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <HoverActionGroup {...props}>
        <button type="button" data-testid="action">
          Action
        </button>
      </HoverActionGroup>
    </ThemeProvider>
  );

describe("HoverActionGroup", () => {
  it("renders children", () => {
    renderGroup();
    expect(screen.getByTestId("action")).toBeInTheDocument();
  });

  it("starts hidden by default", () => {
    const { container } = renderGroup();
    const box = firstElement(container);
    expect(box).toHaveClass("nt-hover-action-group");
    expect(box).not.toHaveClass("nt-hover-action-group--always-visible");
    expect(cssRuleBody(actionButtonsCss, ".nt-hover-action-group")).toContain(
      "opacity: 0"
    );
  });

  it("is always visible when alwaysVisible is set", () => {
    const { container } = renderGroup({ alwaysVisible: true });
    const box = firstElement(container);
    expect(box).toHaveClass(
      "nt-hover-action-group",
      "nt-hover-action-group--always-visible"
    );
    expect(
      cssRuleBody(actionButtonsCss, ".nt-hover-action-group--always-visible")
    ).toContain("opacity: 1");
  });

  // A pointer without hover can never trigger the reveal, so the group must
  // opt out of hiding entirely there.
  it("reveals the actions where hover is unavailable", () => {
    renderGroup();
    expect(actionButtonsCss).toMatch(
      /@media \(hover: none\)\s*\{\s*\.nt-hover-action-group\s*\{[^}]*opacity:\s*1/
    );
  });

  it("applies configured transition duration", () => {
    const { container } = renderGroup({ transitionMs: 300 });
    const box = firstElement(container);
    expect(box.style.getPropertyValue("--nt-hag-duration")).toBe("300ms");
    expect(cssRuleBody(actionButtonsCss, ".nt-hover-action-group")).toContain(
      "transition: opacity var(--nt-hag-duration, var(--nt-motion-medium)) ease"
    );
  });

  it("passes through extra props", () => {
    const { container } = renderGroup({
      "data-testid": "hag",
      "aria-label": "Row actions"
    });
    expect(container.firstChild).toHaveAttribute("data-testid", "hag");
    expect(container.firstChild).toHaveAttribute("aria-label", "Row actions");
  });
});
