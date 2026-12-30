import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { FormField } from "../FormField";
import { TextInput } from "../TextInput";
import { SelectField } from "../SelectField";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const compositeSurfacesCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/compositeSurfaces.css"),
  "utf8"
);
const layoutTextCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/layoutText.css"),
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

describe("FormField", () => {
  const renderWithTheme = (component: React.ReactElement) => {
    return render(
      <ThemeProvider theme={mockTheme}>{component}</ThemeProvider>
    );
  };

  const options = [
    { value: "red", label: "Red" },
    { value: "blue", label: "Blue" }
  ] as const;

  it("renders exactly one label for a TextInput child, even when both pass one", () => {
    renderWithTheme(
      <FormField label="Name">
        <TextInput label="Name" />
      </FormField>
    );
    expect(document.querySelectorAll("label")).toHaveLength(1);
  });

  it("keeps the child's own label when FormField has none", () => {
    renderWithTheme(
      <FormField helperText="Pick a name">
        <TextInput label="Name" />
      </FormField>
    );
    // Suppressing here would leave the input with no accessible name.
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
    expect(document.querySelectorAll("label")).toHaveLength(1);
  });

  it("keeps a SelectField's own label when FormField has none", () => {
    renderWithTheme(
      <FormField helperText="Pick a color">
        <SelectField
          label="Color"
          value="red"
          onChange={jest.fn()}
          options={options}
        />
      </FormField>
    );
    expect(
      screen.getByRole("combobox", { name: "Color" })
    ).toBeInTheDocument();
    expect(screen.getByText("Color")).toBeInTheDocument();
  });

  it("links its label to the child input via htmlFor", () => {
    renderWithTheme(
      <FormField label="Name">
        <TextInput />
      </FormField>
    );
    const input = screen.getByLabelText("Name");
    expect(document.querySelector("label")).toHaveAttribute("for", input.id);
  });

  it("renders helper text with the fixed on-grid top margin", () => {
    renderWithTheme(
      <FormField label="Name" helperText="Your full name">
        <TextInput />
      </FormField>
    );
    const helper = screen.getByText("Your full name");
    expect(helper).toHaveClass("nt-form-field__helper");
    expect(
      cssRuleBody(compositeSurfacesCss, ".nt-form-field__helper")
    ).toContain("margin-top: var(--nt-space-xs)");
  });

  it("shows the error message instead of helper text", () => {
    renderWithTheme(
      <FormField label="Email" helperText="We never share it" error="Invalid email">
        <TextInput />
      </FormField>
    );
    expect(screen.getByText("Invalid email")).toBeInTheDocument();
    expect(screen.queryByText("We never share it")).not.toBeInTheDocument();
  });

  it("shows a single required asterisk", () => {
    renderWithTheme(
      <FormField label="Name" required>
        <TextInput label="Name" required />
      </FormField>
    );
    expect(screen.getAllByText("*")).toHaveLength(1);
    expect(screen.getByLabelText(/Name/)).toBeRequired();
  });

  it("keeps the label-control association in row layout", () => {
    renderWithTheme(
      <FormField label="Theme" direction="row" labelWidth={120}>
        <TextInput />
      </FormField>
    );
    const input = screen.getByLabelText("Theme");
    expect(document.querySelector("label")).toHaveAttribute("for", input.id);
  });

  it("keeps the standard label size in compact layout", () => {
    renderWithTheme(
      <FormField label="Name" compact>
        <TextInput />
      </FormField>
    );
    const label = screen.getByText("Name");
    expect(label).toHaveClass("nt-label");
    expect(label).not.toHaveClass("nt-label--small");
    expect(cssRuleBody(layoutTextCss, ".nt-label")).toContain(
      "font-size: var(--nt-font-size-label)"
    );
    expect(uiTokensCss).toContain("--nt-font-size-label: var(--fontSizeSmall, 13px);");
  });

  it("still renders a child's own helperText", () => {
    renderWithTheme(
      <FormField label="Name">
        <TextInput helperText="from child" />
      </FormField>
    );
    expect(screen.getByText("from child")).toBeInTheDocument();
  });

  it("renders one visible label and still names a SelectField combobox", () => {
    renderWithTheme(
      <FormField label="Color">
        <SelectField
          label="Color"
          value="red"
          onChange={jest.fn()}
          options={options}
        />
      </FormField>
    );
    expect(document.querySelectorAll("label")).toHaveLength(1);
    expect(
      screen.getByRole("combobox", { name: "Color" })
    ).toBeInTheDocument();
  });
});
