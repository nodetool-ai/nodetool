/**
 * Guards the CONTROL height mechanism on TextInput and SelectField: the root
 * carries the token minHeight and the value box's vertical padding is small
 * enough that the content always fits under that floor (a floor alone does
 * not cap MUI's own line-height + padding — measured 30.6-38.6px before the
 * fix). True rendered-height measurement lives in the browser visual suite;
 * jsdom does not cascade descendant-selector rules into getComputedStyle, so
 * the descendant rules are asserted against the emotion CSS scoped to the
 * component's generated class.
 */

import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { TextInput } from "../TextInput";
import { SelectField } from "../SelectField";
import { CONTROL } from "../tokens";

const formInputsCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/formInputs.css"),
  "utf8"
);
const selectControlsCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/selectControls.css"),
  "utf8"
);
const uiTokensCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/tokens.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return (match?.[1] ?? "").replace(/\s+/g, "");
};

const renderWithTheme = (component: React.ReactElement) => {
  return render(<ThemeProvider theme={mockTheme}>{component}</ThemeProvider>);
};

const options = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" }
];

describe("control token heights", () => {
  it("TextInput medium: root floor 36px, input padding 7px", () => {
    renderWithTheme(<TextInput label="Name" />);
    const input = screen.getByLabelText("Name");
    const root = input.closest('[data-nt-part="root"]');
    const field = input.closest('[data-nt-part="field"]');

    expect(root).toHaveClass("nt-text-input");
    expect(root).toHaveAttribute("data-nt-ui", "base");
    expect(field).toHaveClass("nt-text-field");
    expect(field).not.toHaveClass("nt-text-field--small");
    expect(input).toHaveClass("nt-text-field-input");

    expect(uiTokensCss).toContain(`--nt-control-height-lg: ${CONTROL.height.lg}px;`);
    expect(uiTokensCss).toContain("--nt-space-md: 8px;");
    expect(uiTokensCss).toContain("--nt-space-micro: 2px;");
    expect(
      cssRuleBody(formInputsCss, '.nt-text-input[data-nt-ui="base"] .nt-text-field')
    ).toContain("min-height:var(--nt-control-height-lg)");
    expect(cssRuleBody(formInputsCss, ".nt-text-field-input")).toContain(
      "padding:calc(var(--nt-space-md)-var(--nt-space-micro)/2)"
    );
  });

  it("TextInput compact: root floor 28px, input padding 3px", () => {
    renderWithTheme(<TextInput label="Name" compact />);
    const input = screen.getByLabelText("Name");
    const root = input.closest('[data-nt-part="root"]');
    const field = input.closest('[data-nt-part="field"]');

    expect(root).toHaveClass("nt-text-input");
    expect(root).toHaveAttribute("data-nt-ui", "base");
    expect(field).toHaveClass("nt-text-field", "nt-text-field--small");
    expect(input).toHaveClass("nt-text-field-input");

    expect(uiTokensCss).toContain(`--nt-control-height-sm: ${CONTROL.height.sm}px;`);
    expect(uiTokensCss).toContain("--nt-space-sm: 6px;");
    expect(
      cssRuleBody(
        formInputsCss,
        '.nt-text-input[data-nt-ui="base"] .nt-text-field--small'
      )
    ).toContain("min-height:var(--nt-control-height-sm)");
    const smallInputRules = cssRuleBody(
      formInputsCss,
      ".nt-text-field--small .nt-text-field-input"
    );
    expect(smallInputRules).toContain("padding-top:calc(var(--nt-space-sm)/2)");
    expect(smallInputRules).toContain("padding-bottom:calc(var(--nt-space-sm)/2)");
  });

  it.each(["standard", "outlined"] as const)(
    "SelectField %s medium: root floor 36px, display fits under it",
    (variant) => {
      renderWithTheme(
        <SelectField
          label="Kind"
          value="a"
          onChange={jest.fn()}
          options={options}
          variant={variant}
        />
      );
      const trigger = screen.getByRole("combobox");
      expect(trigger).toHaveClass("nt-select-trigger");
      expect(trigger).toHaveAttribute("data-nt-variant", variant);
      expect(trigger).toHaveAttribute("data-nt-size", "medium");
      expect(trigger).not.toHaveClass("nt-select-trigger--size-small");
      if (variant === "standard") {
        expect(trigger).toHaveClass("nt-select-trigger--standard");
      } else {
        expect(trigger).not.toHaveClass("nt-select-trigger--standard");
      }
      const value = trigger.querySelector('[data-nt-part="value"]');
      expect(value).toHaveClass("nt-select-value");

      expect(uiTokensCss).toContain(`--nt-control-height-lg: ${CONTROL.height.lg}px;`);
      const triggerRules = cssRuleBody(selectControlsCss, ".nt-select-trigger");
      expect(triggerRules).toContain("min-height:var(--nt-control-height-lg)");
      expect(triggerRules).toContain("align-items:center");
      // Zero vertical padding keeps the display content under the minHeight
      // floor in every variant; the flex trigger centers it.
      expect(triggerRules).toMatch(/padding:0[^\s;]*0/);
      // A block display, so a value longer than the control ellipsizes
      // instead of running under the dropdown arrow.
      const valueRules = cssRuleBody(selectControlsCss, ".nt-select-value");
      expect(valueRules).toContain("display:block");
      expect(valueRules).toContain("overflow:hidden");
      expect(valueRules).toContain("text-overflow:ellipsis");
      expect(valueRules).toContain("white-space:nowrap");
    }
  );

  it.each(["standard", "outlined"] as const)(
    "SelectField %s small: root floor 28px",
    (variant) => {
      renderWithTheme(
        <SelectField
          label="Kind"
          value="a"
          onChange={jest.fn()}
          options={options}
          variant={variant}
          size="small"
        />
      );
      const trigger = screen.getByRole("combobox");
      expect(trigger).toHaveClass("nt-select-trigger", "nt-select-trigger--size-small");
      expect(trigger).toHaveAttribute("data-nt-variant", variant);
      expect(trigger).toHaveAttribute("data-nt-size", "small");

      expect(uiTokensCss).toContain(`--nt-control-height-sm: ${CONTROL.height.sm}px;`);
      const smallRules = cssRuleBody(selectControlsCss, ".nt-select-trigger--size-small");
      expect(smallRules).toContain("min-height:var(--nt-control-height-sm)");
      const triggerRules = cssRuleBody(selectControlsCss, ".nt-select-trigger");
      expect(triggerRules).toMatch(/padding:0[^\s;]*0/);
    }
  );
});
