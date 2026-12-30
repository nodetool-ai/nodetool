import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SelectField } from "../SelectField";
import { FormField } from "../FormField";
import { FieldDensityContext } from "../fieldDensity";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import userEvent from "@testing-library/user-event";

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
  return match?.[1] ?? "";
};

describe("SelectField", () => {
  afterEach(async () => {
    cleanup();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  });
  const renderWithTheme = (component: React.ReactElement) => {
    return render(<ThemeProvider theme={mockTheme}>{component}</ThemeProvider>);
  };

  const options = [
    { value: "red", label: "Red" },
    { value: "blue", label: "Blue" }
  ] as const;

  it("renders a combobox with the label above the control", () => {
    renderWithTheme(
      <SelectField
        label="Color"
        value="red"
        onChange={jest.fn()}
        options={options}
      />
    );
    expect(screen.getByText("Color")).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  // MUI hides the display for an empty value unless it is told not to, so an
  // "Unspecified" option left the field reading as a blank box with an arrow.
  it("shows the label of an option whose value is empty", () => {
    renderWithTheme(
      <SelectField
        label="Editorial purpose"
        value=""
        onChange={jest.fn()}
        options={[
          { value: "", label: "Unspecified" },
          { value: "hook", label: "Hook" }
        ]}
      />
    );
    expect(screen.getByRole("combobox")).toHaveTextContent("Unspecified");
  });

  it("shows no option for a value none of its options carry", () => {
    renderWithTheme(
      <SelectField
        label="Color"
        value=""
        onChange={jest.fn()}
        options={options}
      />
    );
    expect(screen.getByRole("combobox")).not.toHaveTextContent(/Red|Blue/);
  });

  it("renders the outlined variant by default", () => {
    renderWithTheme(
      <SelectField
        label="Color"
        value="red"
        onChange={jest.fn()}
        options={options}
      />
    );
    const combobox = screen.getByRole("combobox");
    expect(combobox).toHaveAttribute("data-nt-variant", "outlined");
    expect(combobox).toHaveClass("nt-select-trigger");
    expect(combobox).not.toHaveClass("nt-select-trigger--standard");
  });

  it("still supports the standard variant as an explicit opt-in", () => {
    renderWithTheme(
      <SelectField
        label="Color"
        value="red"
        onChange={jest.fn()}
        options={options}
        variant="standard"
      />
    );
    const combobox = screen.getByRole("combobox");
    expect(combobox).toHaveAttribute("data-nt-variant", "standard");
    expect(combobox).toHaveClass("nt-select-trigger", "nt-select-trigger--standard");
  });

  it("associates the label with the combobox", () => {
    renderWithTheme(
      <SelectField
        label="Color"
        value="red"
        onChange={jest.fn()}
        options={options}
      />
    );
    const combobox = screen.getByRole("combobox", { name: "Color" });
    expect(screen.getByLabelText("Color")).toBe(combobox);
    // MUI appends the value node's id ("<labelId> <valueId>") — assert the
    // label id is referenced, not the exact attribute value.
    expect(combobox.getAttribute("aria-labelledby")).toContain(
      screen.getByText("Color").id
    );
  });

  it("keeps an accessible name when the label is hidden", () => {
    renderWithTheme(
      <SelectField
        label="Color"
        value="red"
        onChange={jest.fn()}
        options={options}
        hideLabel
      />
    );
    expect(screen.queryByText("Color")).not.toBeInTheDocument();
    const combobox = screen.getByRole("combobox", { name: "Color" });
    expect(screen.getByLabelText("Color")).toBe(combobox);
  });

  it("calls onChange with the selected value", async () => {
    const user = userEvent.setup();
    const handleChange = jest.fn();
    renderWithTheme(
      <SelectField
        label="Color"
        value="red"
        onChange={handleChange}
        options={options}
      />
    );

    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Blue" }));
    expect(handleChange).toHaveBeenCalledWith("blue");
  });

  it("keeps unavailable options visible but unselectable", async () => {
    const user = userEvent.setup();
    const handleChange = jest.fn();
    renderWithTheme(
      <SelectField
        label="Speech mode"
        value="none"
        onChange={handleChange}
        options={[
          { value: "none", label: "None" },
          {
            value: "on_camera",
            label: "On-camera (unavailable in guided flow)",
            disabled: true
          }
        ]}
      />
    );

    await user.click(screen.getByRole("combobox"));
    expect(
      await screen.findByRole("option", {
        name: "On-camera (unavailable in guided flow)"
      })
    ).toHaveAttribute("aria-disabled", "true");
    expect(handleChange).not.toHaveBeenCalled();
  });

  it("shows the description below the control", () => {
    renderWithTheme(
      <SelectField
        label="Color"
        value="red"
        onChange={jest.fn()}
        options={options}
        description="Pick a color."
      />
    );
    expect(screen.getByText("Pick a color.")).toBeInTheDocument();
  });

  it("disables the combobox", () => {
    renderWithTheme(
      <SelectField
        label="Color"
        value="red"
        onChange={jest.fn()}
        options={options}
        disabled
      />
    );
    expect(screen.getByRole("combobox")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });

  it("suppresses its own label inside FormField", () => {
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
    // Only FormField's label renders; the combobox is named by it through
    // the `${controlId}-label` aria-labelledby convention.
    expect(document.querySelectorAll("label")).toHaveLength(1);
    expect(screen.getByRole("combobox", { name: "Color" })).toBeInTheDocument();
  });

  it("forwards ref to the root element", () => {
    const ref = React.createRef<HTMLDivElement>();
    renderWithTheme(
      <SelectField
        ref={ref}
        label="Color"
        value="red"
        onChange={jest.fn()}
        options={options}
      />
    );
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
  });

  it("matches TextInput on a compact surface: sans control text, not mono", () => {
    renderWithTheme(
      <FieldDensityContext.Provider value="compact">
        <SelectField label="Fit" value="red" onChange={jest.fn()} options={options} />
      </FieldDensityContext.Provider>
    );
    const combobox = screen.getByRole("combobox");
    expect(combobox).toHaveAttribute("data-nt-density", "compact");
    expect(combobox).toHaveClass("nt-select-trigger", "nt-select-trigger--compact");
    expect(cssRuleBody(selectControlsCss, ".nt-select-trigger")).toContain(
      "font-family: var(--nt-font-sans)"
    );
    expect(cssRuleBody(selectControlsCss, ".nt-select-trigger--compact")).toContain(
      "font-size: var(--nt-font-size-label)"
    );
    expect(uiTokensCss).toContain("--nt-font-size-label: var(--fontSizeSmall, 13px)");
  });

  it("uses sans control text for the inspector appearance", () => {
    renderWithTheme(
      <SelectField label="Fit" value="red" onChange={jest.fn()} options={options} appearance="inspector" />
    );
    const combobox = screen.getByRole("combobox");
    expect(combobox).toHaveAttribute("data-nt-density", "compact");
    expect(combobox).toHaveClass("nt-select-trigger", "nt-select-trigger--compact");
    expect(cssRuleBody(selectControlsCss, ".nt-select-trigger")).toContain(
      "font-family: var(--nt-font-sans)"
    );
    expect(cssRuleBody(selectControlsCss, ".nt-select-trigger--compact")).toContain(
      "font-size: var(--nt-font-size-label)"
    );
  });
});
