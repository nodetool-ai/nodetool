// @vitest-environment jsdom
import React, { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import ThemeNodetool from "../../themes/ThemeNodetool.js";
import { ThemeRoot } from "../ThemeRoot.js";
import { Slider } from "../Slider.js";
import { TextInput } from "../TextInput.js";
import { ToggleGroup, ToggleOption } from "../ToggleGroup.js";
import { FieldDensityContext } from "../fieldDensity.js";

afterEach(() => {
  cleanup();
});

function renderThemed(ui: React.ReactElement) {
  return render(<ThemeRoot theme={ThemeNodetool}>{ui}</ThemeRoot>);
}

describe("Slider semantic props and data-nt-part hooks", () => {
  it("attaches data-nt-part hooks for root, rail, track, and thumb without changing default modifiers", () => {
    const { container } = renderThemed(
      <Slider aria-label="Opacity" value={50} onChange={() => {}} />
    );

    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement | null;
    const rail = container.querySelector('[data-nt-part="rail"]') as HTMLElement | null;
    const track = container.querySelector('[data-nt-part="track"]') as HTMLElement | null;
    const thumb = container.querySelector('[data-nt-part="thumb"]') as HTMLElement | null;

    expect(root).not.toBeNull();
    expect(rail).not.toBeNull();
    expect(track).not.toBeNull();
    expect(thumb).not.toBeNull();

    expect(root!.classList.contains("nt-slider")).toBe(true);
    expect(root!.classList.contains("nt-slider--custom-track")).toBe(false);
    expect(root!.classList.contains("nt-slider--custom-thumb")).toBe(false);
    expect(root!.classList.contains("nt-slider--hide-fill")).toBe(false);
    expect(root!.classList.contains("nt-slider--density-micro")).toBe(false);
    expect(root!.getAttribute("data-nt-hide-fill")).toBeNull();
    expect(root!.style.getPropertyValue("--nt-slider-track-bg")).toBe("");
    expect(root!.style.getPropertyValue("--nt-slider-thumb-color")).toBe("");
  });

  it("supports trackBackground, thumbColor, hideFill, and density='micro'", () => {
    const gradient =
      "linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)";
    const thumbCss = "rgb(255, 0, 0)";

    const { container } = renderThemed(
      <Slider
        aria-label="Hue"
        value={120}
        min={0}
        max={360}
        density="micro"
        trackBackground={gradient}
        thumbColor={thumbCss}
        hideFill
        onChange={() => {}}
      />
    );

    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    const track = container.querySelector('[data-nt-part="track"]') as HTMLElement;

    expect(root.classList.contains("nt-slider--density-micro")).toBe(true);
    expect(root.classList.contains("nt-slider--custom-track")).toBe(true);
    expect(root.classList.contains("nt-slider--custom-thumb")).toBe(true);
    expect(root.classList.contains("nt-slider--hide-fill")).toBe(true);
    expect(root.getAttribute("data-nt-hide-fill")).toBe("true");
    expect(root.style.getPropertyValue("--nt-slider-track-bg")).toBe(gradient);
    expect(root.style.getPropertyValue("--nt-slider-thumb-color")).toBe(thumbCss);
    expect(root.classList.contains("MuiSlider-trackFalse")).toBe(true);
    expect(track).not.toBeNull();
  });

  it("preserves caller slotProps (object and function), className, style, and sx", () => {
    const { container } = renderThemed(
      <Slider
        aria-label="Alpha"
        value={75}
        className="custom-slider-cls"
        style={{ opacity: 0.9 }}
        sx={{ minWidth: 120 }}
        trackBackground="linear-gradient(to right, transparent, currentColor)"
        slotProps={{
          root: { "data-testid": "slider-root-slot" } as Record<string, unknown>,
          rail: { "data-testid": "slider-rail-slot", className: "caller-rail" } as Record<string, unknown>,
          track: () => ({ "data-testid": "slider-track-slot" } as Record<string, unknown>),
          thumb: { "data-testid": "slider-thumb-slot", className: "caller-thumb" } as Record<string, unknown>
        }}
        onChange={() => {}}
      />
    );

    const root = screen.getByTestId("slider-root-slot");
    const rail = screen.getByTestId("slider-rail-slot");
    const track = screen.getByTestId("slider-track-slot");
    const thumb = screen.getByTestId("slider-thumb-slot");

    expect(root.getAttribute("data-nt-part")).toBe("root");
    expect(root.classList.contains("custom-slider-cls")).toBe(true);
    expect(root.style.opacity).toBe("0.9");
    expect(root.style.getPropertyValue("--nt-slider-track-bg")).toBe(
      "linear-gradient(to right, transparent, currentColor)"
    );
    expect(rail.getAttribute("data-nt-part")).toBe("rail");
    expect(rail.classList.contains("caller-rail")).toBe(true);
    expect(track.getAttribute("data-nt-part")).toBe("track");
    expect(thumb.getAttribute("data-nt-part")).toBe("thumb");
    expect(thumb.classList.contains("caller-thumb")).toBe(true);
    expect(container.querySelector('[data-nt-part="root"]')).toBe(root);
  });

  it("attaches row, label, and value data-nt-part hooks in row layout", () => {
    const { container } = renderThemed(
      <Slider
        layout="row"
        label="Gain"
        display="0.50"
        value={50}
        onChange={() => {}}
      />
    );

    expect(container.querySelector('[data-nt-part="row"]')).not.toBeNull();
    expect(container.querySelector('[data-nt-part="label"]')?.textContent).toBe("Gain");
    expect(container.querySelector('[data-nt-part="value"]')?.textContent).toBe("0.50");
    expect(container.querySelector('[data-nt-part="root"]')).not.toBeNull();
  });
});

describe("TextInput semantic props and data-nt-part hooks", () => {
  it("attaches data-nt-part hooks on root, field, input, and helper without adding semantic modifiers by default", () => {
    const { container } = renderThemed(
      <TextInput
        label="Title"
        value="Hello"
        helperText="Short title"
        onChange={() => {}}
      />
    );

    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    const field = container.querySelector('[data-nt-part="field"]') as HTMLElement;
    const input = container.querySelector('[data-nt-part="input"]') as HTMLInputElement;
    const helper = container.querySelector('[data-nt-part="helper"]') as HTMLElement;

    expect(root).not.toBeNull();
    expect(field).not.toBeNull();
    expect(input).not.toBeNull();
    expect(helper).not.toBeNull();
    expect(input.tagName.toLowerCase()).toBe("input");
    expect(root.classList.contains("nt-text-input")).toBe(true);
    expect(root.classList.contains("nt-text-input--density-compact")).toBe(false);
    expect(root.classList.contains("nt-text-input--density-micro")).toBe(false);
    expect(root.classList.contains("nt-text-input--quiet")).toBe(false);
    expect(root.classList.contains("nt-text-input--borderless")).toBe(false);
    expect(root.classList.contains("nt-text-input--subtle")).toBe(false);
    expect(root.getAttribute("data-nt-density")).toBeNull();
    expect(root.getAttribute("data-nt-appearance")).toBeNull();
  });

  it("supports density, align, and appearance semantic props", () => {
    const { container, rerender } = renderThemed(
      <TextInput
        label="Hex"
        hideLabel
        value="#FF00AA"
        density="micro"
        align="center"
        appearance="quiet"
        onChange={() => {}}
      />
    );

    let root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    const input = container.querySelector('[data-nt-part="input"]') as HTMLInputElement;
    expect(root.classList.contains("nt-text-input--density-micro")).toBe(true);
    expect(root.classList.contains("nt-text-input--align-center")).toBe(true);
    expect(root.classList.contains("nt-text-input--quiet")).toBe(true);
    expect(root.getAttribute("data-nt-density")).toBe("micro");
    expect(root.getAttribute("data-nt-appearance")).toBe("quiet");
    expect(input.getAttribute("aria-label")).toBe("Hex");

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <TextInput
          label="Transition"
          hideLabel
          value="Cut"
          density="compact"
          align="right"
          appearance="borderless"
          onChange={() => {}}
        />
      </ThemeRoot>
    );

    root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    expect(root.classList.contains("nt-text-input--density-compact")).toBe(true);
    expect(root.classList.contains("nt-text-input--align-right")).toBe(true);
    expect(root.classList.contains("nt-text-input--borderless")).toBe(true);

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <FieldDensityContext.Provider value="compact">
          <TextInput
            label="Width"
            value="1024"
            density="default"
            align="left"
            appearance="subtle"
            onChange={() => {}}
          />
        </FieldDensityContext.Provider>
      </ThemeRoot>
    );

    root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    expect(root.getAttribute("data-nt-density")).toBe("default");
    expect(root.classList.contains("nt-text-input--density-compact")).toBe(false);
    expect(root.classList.contains("nt-text-input--align-left")).toBe(true);
    expect(root.classList.contains("nt-text-input--subtle")).toBe(true);
  });

  it("merges caller slotProps, inputProps, InputProps, className, style, and sx cleanly", () => {
    const { container } = renderThemed(
      <TextInput
        label="Channel"
        hideLabel
        value="255"
        className="caller-input-root"
        style={{ maxWidth: 80 }}
        sx={{ mb: 1 }}
        inputProps={{ maxLength: 7, "data-script-line": "line-42" } as React.InputHTMLAttributes<HTMLInputElement>}
        InputProps={{
          endAdornment: <span data-testid="unit-suffix">px</span>
        }}
        slotProps={{
          input: { "data-testid": "field-slot" } as Record<string, unknown>,
          htmlInput: { "data-testid": "html-input-slot", "data-extra": "yes" } as Record<string, unknown>,
          formHelperText: { "data-testid": "helper-slot" } as Record<string, unknown>
        }}
        helperText="Range 0-255"
        onChange={() => {}}
      />
    );

    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    const field = screen.getByTestId("field-slot");
    const input = screen.getByTestId("html-input-slot") as HTMLInputElement;
    const helper = screen.getByTestId("helper-slot");

    expect(root.classList.contains("caller-input-root")).toBe(true);
    expect(root.style.maxWidth).toBe("80px");
    expect(field.getAttribute("data-nt-part")).toBe("field");
    expect(screen.getByTestId("unit-suffix").textContent).toBe("px");
    expect(input.getAttribute("data-nt-part")).toBe("input");
    expect(input.getAttribute("aria-label")).toBe("Channel");
    expect(input.getAttribute("maxlength")).toBe("7");
    expect(input.getAttribute("data-script-line")).toBe("line-42");
    expect(input.getAttribute("data-extra")).toBe("yes");
    expect(helper.getAttribute("data-nt-part")).toBe("helper");
  });

  it("supports function-form slotProps.htmlInput and slotProps.input without dropping data-nt-part", () => {
    renderThemed(
      <TextInput
        label="Code"
        hideLabel
        value="abc"
        slotProps={{
          input: () => ({ "data-testid": "fn-field" } as Record<string, unknown>),
          htmlInput: () => ({ "data-testid": "fn-input" } as Record<string, unknown>)
        }}
        onChange={() => {}}
      />
    );

    expect(screen.getByTestId("fn-field").getAttribute("data-nt-part")).toBe("field");
    expect(screen.getByTestId("fn-input").getAttribute("data-nt-part")).toBe("input");
    expect(screen.getByTestId("fn-input").getAttribute("aria-label")).toBe("Code");
  });

  it("forwards semantic readOnly, min, max, step, inputAriaLabel, and inputDataAttributes props to the underlying input", () => {
    const { container } = renderThemed(
      <TextInput
        type="number"
        label="Duration"
        value="5"
        readOnly
        min={1}
        max={60}
        step={0.5}
        inputAriaLabel="Shot duration in seconds"
        inputDataAttributes={{ "data-script-line": "line-7" }}
        onChange={() => {}}
      />
    );

    const input = container.querySelector('[data-nt-part="input"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute("min")).toBe("1");
    expect(input.getAttribute("max")).toBe("60");
    expect(input.getAttribute("step")).toBe("0.5");
    expect(input.getAttribute("aria-label")).toBe("Shot duration in seconds");
    expect(input.getAttribute("data-script-line")).toBe("line-7");
  });
});

describe("ToggleGroup and ToggleOption semantic props and data-nt-part hooks", () => {
  it("attaches data-nt-part='root', data-nt-part='button', and data-nt-selected in exclusive mode", () => {
    const groupRef = createRef<HTMLDivElement>();
    const optionRef = createRef<HTMLButtonElement>();

    const { container } = renderThemed(
      <ToggleGroup
        ref={groupRef}
        value="rgb"
        exclusive
        aria-label="Color mode"
        onChange={() => {}}
      >
        <ToggleOption ref={optionRef} value="hex">
          HEX
        </ToggleOption>
        <ToggleOption value="rgb">RGB</ToggleOption>
        <ToggleOption value="hsl">HSL</ToggleOption>
      </ToggleGroup>
    );

    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    const buttons = Array.from(
      container.querySelectorAll('[data-nt-part="button"]')
    ) as HTMLButtonElement[];

    expect(root).not.toBeNull();
    expect(groupRef.current).toBe(root);
    expect(root.classList.contains("nt-toggle-group")).toBe(true);
    expect(root.classList.contains("nt-toggle-group--density-compact")).toBe(false);
    expect(root.classList.contains("nt-toggle-group--density-micro")).toBe(false);
    expect(root.getAttribute("data-nt-density")).toBeNull();

    expect(buttons).toHaveLength(3);
    expect(optionRef.current).toBe(buttons[0]);
    expect(buttons[0].getAttribute("data-nt-selected")).toBeNull();
    expect(buttons[0].getAttribute("aria-pressed")).toBe("false");
    expect(buttons[1].getAttribute("data-nt-selected")).toBe("true");
    expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[2].getAttribute("data-nt-selected")).toBeNull();
    expect(buttons[2].getAttribute("aria-pressed")).toBe("false");
  });

  it("sets data-nt-selected accurately for multi-select values and density variants", () => {
    const { container, rerender } = renderThemed(
      <ToggleGroup
        value={["mute", "solo"]}
        density="micro"
        segmented
        fullWidth
        className="ms-toggle"
        sx={{ minWidth: 48 }}
        aria-label="Mute and solo"
        onChange={() => {}}
      >
        <ToggleOption value="mute" className="mute-btn">
          M
        </ToggleOption>
        <ToggleOption value="solo">S</ToggleOption>
        <ToggleOption value="arm">R</ToggleOption>
      </ToggleGroup>
    );

    let root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    const buttons = Array.from(
      container.querySelectorAll('[data-nt-part="button"]')
    ) as HTMLButtonElement[];

    expect(root.classList.contains("nt-toggle-group")).toBe(true);
    expect(root.classList.contains("toggle-group-segmented")).toBe(true);
    expect(root.classList.contains("nt-toggle-group--density-micro")).toBe(true);
    expect(root.classList.contains("ms-toggle")).toBe(true);
    expect(root.getAttribute("data-nt-density")).toBe("micro");

    expect(buttons[0].classList.contains("nt-toggle-option")).toBe(true);
    expect(buttons[0].classList.contains("mute-btn")).toBe(true);
    expect(buttons[0].getAttribute("data-nt-selected")).toBe("true");
    expect(buttons[1].getAttribute("data-nt-selected")).toBe("true");
    expect(buttons[2].getAttribute("data-nt-selected")).toBeNull();

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <ToggleGroup value="brush" exclusive density="compact" onChange={() => {}}>
          <ToggleOption value="brush">Brush</ToggleOption>
          <ToggleOption value="eraser">Eraser</ToggleOption>
        </ToggleGroup>
      </ThemeRoot>
    );

    root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    expect(root.classList.contains("nt-toggle-group--density-compact")).toBe(true);
    expect(root.getAttribute("data-nt-density")).toBe("compact");
  });

  it("supports standalone ToggleOption selected state and TextInput error helper part", () => {
    const { container } = renderThemed(
      <div>
        <ToggleOption value="solo" selected>
          Solo
        </ToggleOption>
        <TextInput
          label="Width"
          value="0"
          appearance="quiet"
          errorMessage="Must be positive"
          onChange={() => {}}
        />
      </div>
    );

    const button = container.querySelector('[data-nt-part="button"]') as HTMLButtonElement;
    const input = container.querySelector('[data-nt-part="input"]') as HTMLInputElement;
    const helper = container.querySelector('[data-nt-part="helper"]') as HTMLElement;

    expect(button.getAttribute("data-nt-selected")).toBe("true");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(helper.textContent).toBe("Must be positive");
  });
});
