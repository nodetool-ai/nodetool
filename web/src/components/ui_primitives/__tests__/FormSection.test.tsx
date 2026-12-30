import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { FormSection } from "../FormSection";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { asElement, firstElement } from "../../../test-utils/doubles";

const compositeSurfacesCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/compositeSurfaces.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

describe("FormSection", () => {
  const renderWithTheme = (component: React.ReactElement) => {
    return render(
      <ThemeProvider theme={mockTheme}>{component}</ThemeProvider>
    );
  };

  it("renders children correctly", () => {
    renderWithTheme(
      <FormSection>
        <div>Field 1</div>
        <div>Field 2</div>
      </FormSection>
    );

    expect(screen.getByText("Field 1")).toBeInTheDocument();
    expect(screen.getByText("Field 2")).toBeInTheDocument();
  });

  it("forwards ref to the root element", () => {
    const ref = React.createRef<HTMLDivElement>();
    renderWithTheme(
      <FormSection ref={ref}>
        <div>Field</div>
      </FormSection>
    );

    expect(ref.current).toBeInstanceOf(HTMLDivElement);
  });

  it("renders the group label in the eyebrow style", () => {
    renderWithTheme(
      <FormSection label="Run settings">
        <div>Field</div>
      </FormSection>
    );

    const label = screen.getByText("Run settings");
    expect(label).toHaveClass("nt-form-section__label");
    const labelRules = cssRuleBody(compositeSurfacesCss, ".nt-form-section__label");
    expect(labelRules).toContain("text-transform: uppercase");
    expect(labelRules).toContain("letter-spacing: 0.06em");
  });

  it("renders the group label as a non-label element", () => {
    renderWithTheme(
      <FormSection label="Run settings">
        <div>Field</div>
      </FormSection>
    );

    // A group heading has no single control to reference, so it must not be
    // a <label> element.
    expect(screen.getByText("Run settings").tagName).not.toBe("LABEL");
  });

  it("renders no label element when label is omitted", () => {
    const { container } = renderWithTheme(
      <FormSection>
        <div>Field</div>
      </FormSection>
    );

    expect(container.querySelector("label")).toBeNull();
    // Only the field column remains under the root.
    const root = firstElement(container);
    expect(root.childNodes).toHaveLength(1);
  });

  it("lays the body out as a vertical flex column", () => {
    renderWithTheme(
      <FormSection>
        <div>Field</div>
      </FormSection>
    );

    const body = asElement(screen.getByText("Field").parentElement);
    expect(body).toHaveClass("nt-form-section__body");
    const bodyRules = cssRuleBody(compositeSurfacesCss, ".nt-form-section__body");
    expect(bodyRules).toContain("display: flex");
    expect(bodyRules).toContain("flex-direction: column");
  });

  it("applies custom className to the root element", () => {
    const { container } = renderWithTheme(
      <FormSection className="custom-section">
        <div>Field</div>
      </FormSection>
    );

    expect(container.firstChild).toHaveClass("custom-section");
  });
});
