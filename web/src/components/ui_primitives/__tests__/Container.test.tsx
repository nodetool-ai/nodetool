import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { Container } from "../Container";
import mockTheme from "../../../__mocks__/themeMock";
import { firstElement } from "../../../test-utils/doubles";

const compositeSurfacesCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/compositeSurfaces.css"),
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

describe("Container", () => {
  const renderContainer = (props = {}) => {
    return render(
      <ThemeProvider theme={mockTheme}>
        <Container {...props}>
          <div data-testid="test-content">Test Content</div>
        </Container>
      </ThemeProvider>
    );
  };

  describe("Basic Rendering", () => {
    it("renders with default props", () => {
      renderContainer();
      expect(screen.getByTestId("test-content")).toBeInTheDocument();
    });

    it("renders with normal padding by default", () => {
      const { container } = renderContainer();
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container", "nt-container--pad-normal");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--pad-normal")
      ).toContain("padding: var(--nt-space-md)");
    });

    it("renders children correctly", () => {
      renderContainer();
      expect(screen.getByText("Test Content")).toBeInTheDocument();
    });
  });

  describe("Padding Variants", () => {
    it("renders with none padding", () => {
      const { container } = renderContainer({ padding: "none" });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container", "nt-container--pad-none");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--pad-none")
      ).toContain("padding: var(--nt-space-none)");
    });

    it("renders with compact padding", () => {
      const { container } = renderContainer({ padding: "compact" });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container", "nt-container--pad-compact");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--pad-compact")
      ).toContain("padding: var(--nt-space-xs)");
    });

    it("renders with normal padding", () => {
      const { container } = renderContainer({ padding: "normal" });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container", "nt-container--pad-normal");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--pad-normal")
      ).toContain("padding: var(--nt-space-md)");
    });

    it("renders with comfortable padding", () => {
      const { container } = renderContainer({ padding: "comfortable" });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container", "nt-container--pad-comfortable");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--pad-comfortable")
      ).toContain("padding: var(--nt-space-lg)");
    });

    it("renders with spacious padding", () => {
      const { container } = renderContainer({ padding: "spacious" });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container", "nt-container--pad-spacious");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--pad-spacious")
      ).toContain("padding: var(--nt-space-xl)");
    });

    it("renders with custom number padding", () => {
      const { container } = renderContainer({ padding: 3 });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container", "nt-container--pad-custom");
      expect(box.style.getPropertyValue("--nt-container-pad")).toBe("12px");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--pad-custom")
      ).toContain("padding: var(--nt-container-pad)");
    });
  });

  describe("Scrollable", () => {
    it("does not set overflow when scrollable is false", () => {
      const { container } = renderContainer({ scrollable: false });
      const box = firstElement(container);
      expect(box).not.toHaveClass("nt-container--scrollable");
    });

    it("sets overflow auto when scrollable is true", () => {
      const { container } = renderContainer({ scrollable: true });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container--scrollable");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--scrollable")
      ).toContain("overflow: auto");
    });
  });

  describe("Max Width", () => {
    it("does not set maxWidth when not provided", () => {
      const { container } = renderContainer();
      const box = firstElement(container);
      expect(box.style.maxWidth).toBe("");
    });

    it("sets maxWidth with string value", () => {
      const { container } = renderContainer({ maxWidth: "800px" });
      const box = firstElement(container);
      expect(box).toHaveStyle({ maxWidth: "800px" });
    });

    it("sets maxWidth with number value", () => {
      const { container } = renderContainer({ maxWidth: 800 });
      const box = firstElement(container);
      expect(box).toHaveStyle({ maxWidth: "800px" });
    });
  });

  describe("Centered", () => {
    it("does not center when centered is false", () => {
      const { container } = renderContainer({ centered: false });
      const box = firstElement(container);
      expect(box).not.toHaveClass("nt-container--centered");
    });

    it("centers horizontally when centered is true", () => {
      const { container } = renderContainer({ centered: true });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container--centered");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--centered")
      ).toContain("margin: 0 auto");
    });
  });

  describe("Custom Styles", () => {
    it("applies custom sx styles", () => {
      const { container } = renderContainer({
        sx: { backgroundColor: "red" }
      });
      const box = firstElement(container);
      expect(box).toBeInTheDocument();
      expect(box).toHaveClass("nt-container", "nt-container--pad-normal");
      expect(box.className).toMatch(/\bnt-sx-/);
      expect(box).toHaveStyle({ backgroundColor: "rgb(255, 0, 0)" });
    });

    it("merges custom sx with default styles", () => {
      const { container } = renderContainer({
        padding: "spacious",
        sx: { backgroundColor: "red" }
      });
      const box = firstElement(container);
      expect(box).toBeInTheDocument();
      expect(box).toHaveClass("nt-container", "nt-container--pad-spacious");
      expect(box.className).toMatch(/\bnt-sx-/);
      expect(box).toHaveStyle({ backgroundColor: "rgb(255, 0, 0)" });
    });

    it("passes through other Box props", () => {
      const { container } = renderContainer({
        "data-testid": "custom-container"
      });
      expect(container.firstChild).toHaveAttribute("data-testid", "custom-container");
    });

    it("applies custom className", () => {
      const { container } = renderContainer({
        className: "custom-class"
      });
      const box = firstElement(container);
      expect(box).toHaveClass("custom-class");
    });
  });

  describe("Complex Combinations", () => {
    it("handles scrollable with custom maxWidth", () => {
      const { container } = renderContainer({
        scrollable: true,
        maxWidth: 600
      });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container--scrollable");
      expect(box).toHaveStyle({ maxWidth: "600px" });
    });

    it("handles centered with maxWidth", () => {
      const { container } = renderContainer({
        centered: true,
        maxWidth: 800
      });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container--centered");
      expect(box).toHaveStyle({ maxWidth: "800px" });
    });

    it("handles all props combined", () => {
      const { container } = renderContainer({
        padding: "comfortable",
        scrollable: true,
        maxWidth: 1000,
        centered: true
      });
      const box = firstElement(container);
      expect(box).toHaveClass(
        "nt-container",
        "nt-container--pad-comfortable",
        "nt-container--scrollable",
        "nt-container--centered"
      );
      expect(box).toHaveStyle({ maxWidth: "1000px" });
    });
  });

  describe("Edge Cases", () => {
    it("renders with empty children", () => {
      const { container } = renderContainer({ children: undefined });
      const box = firstElement(container);
      expect(box).toBeInTheDocument();
    });

    it("renders with multiple children", () => {
      render(
        <ThemeProvider theme={mockTheme}>
          <Container>
            <div data-testid="child1">Child 1</div>
            <div data-testid="child2">Child 2</div>
            <div data-testid="child3">Child 3</div>
          </Container>
        </ThemeProvider>
      );
      expect(screen.getByTestId("child1")).toBeInTheDocument();
      expect(screen.getByTestId("child2")).toBeInTheDocument();
      expect(screen.getByTestId("child3")).toBeInTheDocument();
    });

    it("renders with nested containers", () => {
      render(
        <ThemeProvider theme={mockTheme}>
          <Container padding="compact" data-testid="outer">
            <Container padding="spacious" data-testid="inner">
              <div data-testid="nested-content">Nested Content</div>
            </Container>
          </Container>
        </ThemeProvider>
      );
      expect(screen.getByTestId("nested-content")).toBeInTheDocument();
      expect(screen.getByTestId("outer")).toBeInTheDocument();
      expect(screen.getByTestId("inner")).toBeInTheDocument();
    });
  });

  describe("Accessibility", () => {
    it("preserves accessibility props", () => {
      const { container } = renderContainer({
        role: "region",
        "aria-label": "Content region"
      });
      const box = firstElement(container);
      expect(box).toHaveAttribute("role", "region");
      expect(box).toHaveAttribute("aria-label", "Content region");
    });
  });

  describe("Theme Integration", () => {
    it("uses spacing tokens for padding calculation", () => {
      const { container } = renderContainer({ padding: "normal" });
      const box = firstElement(container);
      expect(box).toHaveClass("nt-container", "nt-container--pad-normal");
      expect(
        cssRuleBody(compositeSurfacesCss, ".nt-container--pad-normal")
      ).toContain("padding: var(--nt-space-md)");
      expect(uiTokensCss).toContain("--nt-space-md: 8px;");
    });
  });
});
