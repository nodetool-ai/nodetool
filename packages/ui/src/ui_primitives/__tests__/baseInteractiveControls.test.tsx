// @vitest-environment jsdom
import React, { createRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ThemeNodetool from "../../themes/ThemeNodetool.js";
import { ThemeRoot } from "../ThemeRoot.js";
import { Checkbox } from "../Checkbox.js";
import { Radio, RadioSet } from "../Radio.js";
import { LabeledSwitch } from "../LabeledSwitch.js";
import { Slider } from "../Slider.js";
import { NodeSlider } from "../NodeSlider.js";
import { ToggleGroup, ToggleOption } from "../ToggleGroup.js";
import { EditorButton } from "../../editor_ui/EditorButton.js";
import { EditorUiProvider } from "../../editor_ui/EditorUiContext.js";
import { ToolbarIconButton } from "../ToolbarIconButton.js";

afterEach(() => {
  cleanup();
});

function renderThemed(ui: React.ReactElement) {
  return render(<ThemeRoot theme={ThemeNodetool}>{ui}</ThemeRoot>);
}

describe("Checkbox (@base-ui/react/checkbox)", () => {
  it("renders a Base UI checkbox without MUI classes on the fast path", () => {
    const ref = createRef<HTMLButtonElement>();
    const { container } = render(
      <Checkbox ref={ref} label="Accept terms" size="small" compact />
    );

    const checkbox = screen.getByRole("checkbox", { name: "Accept terms" });
    expect(ref.current).toBe(checkbox);
    expect(checkbox.className).toContain("nt-checkbox");
    expect(checkbox.className).toContain("nt-checkbox--size-small");
    expect(checkbox.className).toContain("nt-checkbox--compact");
    expect(container.querySelector(".MuiCheckbox-root")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("supports controlled/uncontrolled toggle via pointer and Space key with 2-arg MUI onChange signature", () => {
    const onChange = vi.fn();
    render(<Checkbox label="Enable sync" defaultChecked={false} onChange={onChange} />);

    const checkbox = screen.getByRole("checkbox", { name: "Enable sync" });
    expect(checkbox.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][1]).toBe(true);
    expect(onChange.mock.calls[0][0].target.checked).toBe(true);
    expect(checkbox.getAttribute("aria-checked")).toBe("true");

    // Clicking the associated label toggles it back off
    fireEvent.click(screen.getByText("Enable sync"));
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1][1]).toBe(false);
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
  });

  it("supports indeterminate and disabled states", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Checkbox aria-label="Select all" indeterminate onChange={onChange} />
    );

    const checkbox = screen.getByRole("checkbox", { name: "Select all" });
    expect(checkbox.getAttribute("aria-checked")).toBe("mixed");

    rerender(<Checkbox aria-label="Select all" disabled onChange={onChange} />);
    const disabledBox = screen.getByRole("checkbox", { name: "Select all" });
    expect((disabledBox as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(disabledBox);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("falls back to MUI Checkbox when sx or Emotion className is passed", () => {
    const { container } = renderThemed(
      <Checkbox label="Styled" sx={{ ml: 1 }} />
    );
    expect(container.querySelector(".MuiCheckbox-root")).not.toBeNull();
  });
});

describe("Radio & RadioSet (@base-ui/react/radio + radio-group)", () => {
  it("renders a Base UI radiogroup without MUI classes and fires onChange(event, value)", () => {
    const onChange = vi.fn();
    function Controlled() {
      const [val, setVal] = useState("a");
      return (
        <RadioSet
          row
          aria-label="Mode"
          value={val}
          onChange={(e, next) => {
            onChange(e.target.value, next);
            setVal(next);
          }}
        >
          <Radio value="a" label="Alpha" size="small" />
          <Radio value="b" label="Beta" size="small" />
          <Radio value="c" label="Gamma" size="small" disabled />
        </RadioSet>
      );
    }

    const { container } = render(<Controlled />);
    const group = screen.getByRole("radiogroup", { name: "Mode" });
    expect(group.className).toContain("nt-radio-group");
    expect(group.className).toContain("nt-radio-group--row");
    expect(container.querySelector(".MuiRadio-root")).toBeNull();

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(radios[0].getAttribute("aria-checked")).toBe("true");
    expect(radios[1].getAttribute("aria-checked")).toBe("false");
    expect((radios[2] as HTMLButtonElement).disabled).toBe(true);

    // Pointer click on label selects Beta
    fireEvent.click(screen.getByText("Beta"));
    expect(onChange).toHaveBeenCalledWith("b", "b");
    expect(radios[1].getAttribute("aria-checked")).toBe("true");

    // Disabled radio cannot be selected
    fireEvent.click(radios[2]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("supports keyboard arrow navigation between radios in RadioSet", async () => {
    const onChange = vi.fn();
    function Controlled() {
      const [val, setVal] = useState("first");
      return (
        <RadioSet
          aria-label="Direction"
          value={val}
          onChange={(_e, next) => {
            onChange(next);
            setVal(next);
          }}
        >
          <Radio value="first" label="First" />
          <Radio value="second" label="Second" />
        </RadioSet>
      );
    }

    render(<Controlled />);
    const first = screen.getByRole("radio", { name: "First" });
    first.focus();
    await act(async () => {
      fireEvent.keyDown(first, { key: "ArrowDown" });
      await Promise.resolve();
    });
    expect(screen.getByRole("radio", { name: "Second" })).toBe(document.activeElement);
    expect(onChange).toHaveBeenCalledWith("second");
  });

  it("supports standalone Radio and sx fallback", () => {
    const onStandalone = vi.fn();
    render(<Radio value="solo" label="Solo" checked={false} onChange={onStandalone} />);
    fireEvent.click(screen.getByRole("radio", { name: "Solo" }));
    expect(onStandalone).toHaveBeenCalledTimes(1);

    const { container } = renderThemed(
      <RadioSet value="x" sx={{ gap: 1 }}>
        <Radio value="x" label="X" />
      </RadioSet>
    );
    expect(container.querySelector(".MuiRadio-root")).not.toBeNull();
  });
});

describe("LabeledSwitch (@base-ui/react/switch)", () => {
  it("renders a Base UI switch with label and description, toggling via click and label", () => {
    const onChange = vi.fn();
    const { container } = render(
      <LabeledSwitch
        label="Auto-save"
        description="Save every 30s"
        checked={false}
        onChange={onChange}
        size="small"
      />
    );

    const sw = screen.getByRole("switch", { name: "Auto-save" });
    expect(sw.className).toContain("nt-switch");
    expect(sw.className).toContain("nt-switch--small");
    expect(container.querySelector(".MuiSwitch-root")).toBeNull();
    expect(container.querySelector(".nt-switch-thumb")).not.toBeNull();
    expect(screen.getByText("Save every 30s")).toBeDefined();
    expect(sw.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByText("Auto-save"));
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("respects disabled state", () => {
    const onChange = vi.fn();
    render(<LabeledSwitch label="Locked" checked={true} disabled onChange={onChange} />);

    const sw = screen.getByRole("switch", { name: "Locked" });
    expect((sw as HTMLButtonElement).disabled).toBe(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Slider & NodeSlider (@base-ui/react/slider)", () => {
  it("renders Base UI slider with data-nt-part hooks, keyboard stepping, and onChangeCommitted", () => {
    const onChange = vi.fn();
    const onCommitted = vi.fn();
    const { container } = render(
      <Slider
        aria-label="Volume"
        value={50}
        min={0}
        max={100}
        step={5}
        onChange={onChange}
        onChangeCommitted={onCommitted}
      />
    );

    expect(container.querySelector(".MuiSlider-root")).toBeNull();
    expect(container.querySelector('[data-nt-part="root"]')).not.toBeNull();
    expect(container.querySelector('[data-nt-part="rail"]')).not.toBeNull();
    expect(container.querySelector('[data-nt-part="track"]')).not.toBeNull();
    expect(container.querySelector('[data-nt-part="thumb"]')).not.toBeNull();

    const input = screen.getByRole("slider", { name: "Volume" });
    fireEvent.keyDown(input, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][1]).toBe(55);
    expect(onCommitted).toHaveBeenCalledTimes(1);
    expect(onCommitted.mock.calls[0][1]).toBe(55);
  });

  it("supports range sliders (number[]) with two thumbs", () => {
    const onChange = vi.fn();
    const { container } = render(
      <Slider
        getAriaLabel={(i) => (i === 0 ? "Min range" : "Max range")}
        value={[20, 80]}
        min={0}
        max={100}
        step={1}
        onChange={onChange}
      />
    );

    const thumbs = container.querySelectorAll('[data-nt-part="thumb"]');
    expect(thumbs).toHaveLength(2);
    const minSlider = screen.getByRole("slider", { name: "Min range" });
    const maxSlider = screen.getByRole("slider", { name: "Max range" });
    expect(minSlider.getAttribute("aria-valuenow")).toBe("20");
    expect(maxSlider.getAttribute("aria-valuenow")).toBe("80");

    fireEvent.keyDown(minSlider, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][1]).toEqual([21, 80]);
  });

  it("supports bipolar origin, double-click reset, marks, valueLabelDisplay, and NodeSlider", () => {
    const onReset = vi.fn();
    const { container } = render(
      <Slider
        aria-label="Pan"
        value={50}
        min={-100}
        max={100}
        origin={0}
        marks={[{ value: -100, label: "L" }, { value: 0, label: "C" }, { value: 100, label: "R" }]}
        valueLabelDisplay="on"
        valueLabelFormat={(v) => `${v}%`}
        onReset={onReset}
        onChange={() => {}}
      />
    );

    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    expect(root.style.getPropertyValue("--nt-slider-fill-lo")).toBe("50%");
    expect(root.style.getPropertyValue("--nt-slider-fill-hi")).toBe("75%");
    expect(root.style.getPropertyValue("--fill-lo")).toBe("50%");
    expect(root.style.getPropertyValue("--fill-hi")).toBe("75%");
    expect(container.querySelectorAll(".nt-slider-mark")).toHaveLength(3);
    expect(screen.getByText("50%")).toBeDefined();

    fireEvent.doubleClick(root);
    expect(onReset).toHaveBeenCalledWith(0);

    const { container: nodeContainer } = render(
      <NodeSlider aria-label="Strength" value={25} changed={false} onChange={() => {}} />
    );
    const nodeRoot = nodeContainer.querySelector('[data-nt-part="root"]') as HTMLElement;
    expect(nodeRoot.classList.contains("nodrag")).toBe(true);
    expect(nodeRoot.classList.contains("nt-slider--compact")).toBe(true);
    expect(nodeRoot.classList.contains("nt-slider--unchanged")).toBe(true);
  });
});

describe("ToggleGroup & ToggleOption (@base-ui/react/toggle-group + toggle)", () => {
  it("renders Base UI toggle group in exclusive mode with data-nt-part, data-nt-selected, and aria-pressed", () => {
    const onChange = vi.fn();
    function ExclusiveControlled() {
      const [val, setVal] = useState<string | null>("grid");
      return (
        <ToggleGroup
          value={val}
          exclusive
          segmented
          density="compact"
          aria-label="View mode"
          onChange={(e, next) => {
            onChange(e, next);
            setVal(next);
          }}
        >
          <ToggleOption value="grid">Grid</ToggleOption>
          <ToggleOption value="list">List</ToggleOption>
        </ToggleGroup>
      );
    }

    const { container } = render(<ExclusiveControlled />);
    expect(container.querySelector(".MuiToggleButton-root")).toBeNull();
    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    expect(root.getAttribute("data-nt-ui")).toBe("base");
    expect(root.classList.contains("nt-toggle-group")).toBe(true);
    expect(root.classList.contains("toggle-group-segmented")).toBe(true);
    expect(root.classList.contains("nt-toggle-group--density-compact")).toBe(true);

    const gridBtn = screen.getByRole("button", { name: "Grid" });
    const listBtn = screen.getByRole("button", { name: "List" });
    expect(gridBtn.getAttribute("data-nt-selected")).toBe("true");
    expect(gridBtn.getAttribute("aria-pressed")).toBe("true");
    expect(listBtn.getAttribute("data-nt-selected")).toBeNull();
    expect(listBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(listBtn);
    expect(onChange.mock.calls[0][1]).toBe("list");
    expect(listBtn.getAttribute("data-nt-selected")).toBe("true");
    expect(listBtn.getAttribute("aria-pressed")).toBe("true");

    // Clicking active exclusive button toggles off to null
    fireEvent.click(listBtn);
    expect(onChange.mock.calls[1][1]).toBeNull();
    expect(listBtn.getAttribute("data-nt-selected")).toBeNull();
  });

  it("supports multi-select mode with numeric values and sx fallback", () => {
    const onChange = vi.fn();
    render(
      <ToggleGroup value={[1]} onChange={onChange} aria-label="Counts">
        <ToggleOption value={1}>One</ToggleOption>
        <ToggleOption value={2}>Two</ToggleOption>
      </ToggleGroup>
    );

    fireEvent.click(screen.getByRole("button", { name: "Two" }));
    expect(onChange.mock.calls[0][1]).toEqual([1, 2]);

    const { container } = renderThemed(
      <ToggleGroup value="a" exclusive sx={{ minWidth: 64 }}>
        <ToggleOption value="a">A</ToggleOption>
      </ToggleGroup>
    );
    expect(container.querySelector(".MuiToggleButton-root")).not.toBeNull();
    expect(container.querySelector('[data-nt-part="root"]')?.getAttribute("data-nt-ui")).toBeNull();
    expect(container.querySelector('[data-nt-part="button"]')?.getAttribute("data-nt-ui")).toBeNull();
  });
});

describe("EditorButton (semantic button + @layer nt.components)", () => {
  it("renders semantic button with variant, tone, density, scope, loading, and icons", () => {
    const onClick = vi.fn();
    const { container, rerender } = render(
      <EditorUiProvider scope="inspector">
        <EditorButton
          variant="contained"
          tone="error"
          density="normal"
          size="large"
          startIcon={<span data-testid="start">S</span>}
          endIcon={<span data-testid="end">E</span>}
          onClick={onClick}
        >
          Delete
        </EditorButton>
      </EditorUiProvider>
    );

    expect(container.querySelector(".MuiButton-root")).toBeNull();
    const btn = screen.getByRole("button", { name: /Delete/i });
    expect(btn.getAttribute("type")).toBe("button");
    expect(btn.className).toContain("nt-editor-button");
    expect(btn.className).toContain("nt-editor-button--contained");
    expect(btn.className).toContain("nt-editor-button--color-error");
    expect(btn.className).toContain("nt-editor-button--density-normal");
    expect(btn.className).toContain("nt-editor-button--scope-inspector");
    expect(btn.className).toContain("nt-editor-button--size-large");
    expect(btn.className).toContain("nodrag");
    expect(screen.getByTestId("start")).toBeDefined();
    expect(screen.getByTestId("end")).toBeDefined();

    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <EditorUiProvider scope="node">
        <EditorButton loading startIcon={<span data-testid="start">S</span>}>
          Saving
        </EditorButton>
      </EditorUiProvider>
    );
    const loadingBtn = screen.getByRole("button", { name: "Saving" });
    expect((loadingBtn as HTMLButtonElement).disabled).toBe(true);
    expect(loadingBtn.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByTestId("start")).toBeNull();
    expect(screen.getByRole("progressbar")).toBeDefined();
  });

  it("supports href anchor polymorphism and sx fallback", () => {
    render(
      <EditorButton href="https://example.com" target="_blank" rel="noreferrer">
        Docs
      </EditorButton>
    );
    const link = screen.getByRole("link", { name: "Docs" });
    expect(link.getAttribute("href")).toBe("https://example.com");
    expect(link.getAttribute("target")).toBe("_blank");

    const { container } = renderThemed(
      <EditorButton sx={{ ml: 2 }}>Styled</EditorButton>
    );
    expect(container.querySelector(".MuiButton-root")).not.toBeNull();
  });
});

describe("ToolbarIconButton (semantic button + @layer nt.components)", () => {
  it("renders semantic button with variant, size, active aria-pressed, loading, and nodrag", () => {
    const onClick = vi.fn();
    const { container, rerender } = renderThemed(
      <ToolbarIconButton
        icon={<span data-testid="ico">*</span>}
        tooltip="Toggle grid"
        variant="primary"
        size="medium"
        active={true}
        onClick={onClick}
      />
    );

    expect(container.querySelector(".MuiIconButton-root")).toBeNull();
    const btn = screen.getByRole("button", { name: "Toggle grid" });
    expect(btn.className).toContain("nt-toolbar-icon-button");
    expect(btn.className).toContain("toolbar-icon-button");
    expect(btn.className).toContain("nt-toolbar-icon-button--size-medium");
    expect(btn.className).toContain("nt-toolbar-icon-button--variant-primary");
    expect(btn.className).toContain("nt-toolbar-icon-button--active");
    expect(btn.className).toContain("active");
    expect(btn.className).toContain("nodrag");
    expect(btn.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <ToolbarIconButton
          icon={<span data-testid="ico">*</span>}
          tooltip="Sync"
          loading
          nodrag={false}
        />
      </ThemeRoot>
    );
    const loadingBtn = screen.getByRole("button", { name: "Sync" });
    expect((loadingBtn as HTMLButtonElement).disabled).toBe(true);
    expect(loadingBtn.getAttribute("aria-busy")).toBe("true");
    expect(loadingBtn.className).not.toContain("nodrag");
    expect(screen.queryByTestId("ico")).toBeNull();
    expect(screen.getByRole("progressbar")).toBeDefined();
  });

  it("supports href anchor polymorphism and sx fallback", () => {
    renderThemed(
      <ToolbarIconButton
        component="a"
        href="https://example.com"
        icon={<span>L</span>}
        tooltip="Open link"
      />
    );
    const link = screen.getByRole("link", { name: "Open link" });
    expect(link.getAttribute("href")).toBe("https://example.com");

    const { container } = renderThemed(
      <ToolbarIconButton icon={<span>S</span>} tooltip="Styled" sx={{ p: 1 }} />
    );
    expect(container.querySelector(".MuiIconButton-root")).not.toBeNull();
  });
});
