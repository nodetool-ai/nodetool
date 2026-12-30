import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render } from "@testing-library/react";
import { Divider } from "../Divider";

const renderWithTheme = (ui: React.ReactElement) =>
  render(<ThemeRoot>{ui}</ThemeRoot>);

describe("Divider", () => {
  describe("rendering", () => {
    it("renders a horizontal separator by default", () => {
      const { container } = renderWithTheme(<Divider />);
      const hr = container.querySelector("hr");
      expect(hr).toBeInTheDocument();
      expect(hr).toHaveClass("nt-divider");
      expect(hr).not.toHaveClass("nt-divider--vertical");
    });

    it("renders as a vertical divider", () => {
      const { container } = renderWithTheme(
        <Divider orientation="vertical" flexItem />
      );
      const divider = container.querySelector('[role="separator"]');
      expect(divider).toBeInTheDocument();
      expect(divider).toHaveAttribute("aria-orientation", "vertical");
      expect(divider).toHaveClass(
        "nt-divider",
        "nt-divider--vertical",
        "nt-divider--flex-item"
      );
    });
  });

  describe("variant prop", () => {
    it("renders fullWidth variant by default", () => {
      const { container } = renderWithTheme(<Divider />);
      const hr = container.querySelector("hr");
      expect(hr).toHaveClass("nt-divider");
      expect(hr).not.toHaveClass("nt-divider--inset");
      expect(hr).not.toHaveClass("nt-divider--middle-horizontal");
    });

    it("renders inset variant", () => {
      const { container } = renderWithTheme(<Divider variant="inset" />);
      const hr = container.querySelector("hr");
      expect(hr).toHaveClass("nt-divider--inset");
    });

    it("renders middle variant", () => {
      const { container } = renderWithTheme(<Divider variant="middle" />);
      const hr = container.querySelector("hr");
      expect(hr).toHaveClass("nt-divider--middle-horizontal");
    });
  });

  describe("spacing prop", () => {
    it("applies different styles for different spacing values", () => {
      const { container: noneContainer } = renderWithTheme(
        <Divider spacing="none" />
      );
      const { container: spaciousContainer } = renderWithTheme(
        <Divider spacing="spacious" />
      );
      const noneHr = noneContainer.querySelector("hr");
      const spaciousHr = spaciousContainer.querySelector("hr");
      expect(noneHr?.className).not.toEqual(spaciousHr?.className);
    });

    it("applies vertical margins for horizontal divider", () => {
      const { container: compactContainer } = renderWithTheme(
        <Divider spacing="compact" />
      );
      const { container: comfortableContainer } = renderWithTheme(
        <Divider spacing="comfortable" />
      );
      const compactHr = compactContainer.querySelector("hr");
      const comfortableHr = comfortableContainer.querySelector("hr");
      expect(compactHr?.className).not.toEqual(comfortableHr?.className);
    });
  });

  describe("color prop", () => {
    it("applies different border colors for each color variant", () => {
      const { container: defaultContainer } = renderWithTheme(
        <Divider color="default" />
      );
      const { container: strongContainer } = renderWithTheme(
        <Divider color="strong" />
      );
      const defaultHr = defaultContainer.querySelector("hr");
      const strongHr = strongContainer.querySelector("hr");
      expect(defaultHr?.className).not.toEqual(strongHr?.className);
    });
  });

  describe("className and style forwarding", () => {
    it("forwards custom className and inline style", () => {
      const { container } = renderWithTheme(
        <Divider className="custom-divider" style={{ opacity: 0.5 }} />
      );
      const hr = container.querySelector("hr");
      expect(hr).toHaveClass("custom-divider");
      expect(hr).toHaveStyle({ opacity: "0.5" });
    });
  });

  describe("displayName", () => {
    it("has displayName set", () => {
      expect(Divider.displayName).toBe("Divider");
    });
  });

  describe("props forwarding", () => {
    it("forwards data-testid", () => {
      const { container } = renderWithTheme(
        <Divider data-testid="my-divider" />
      );
      const hr = container.querySelector('[data-testid="my-divider"]');
      expect(hr).toBeInTheDocument();
    });

    it("forwards className", () => {
      const { container } = renderWithTheme(
        <Divider className="custom-class" />
      );
      const hr = container.querySelector("hr");
      expect(hr).toHaveClass("custom-class");
    });
  });
});
