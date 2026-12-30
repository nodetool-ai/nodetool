// @vitest-environment jsdom
import React, { createRef, useRef, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import ThemeNodetool from "../../themes/ThemeNodetool.js";
import { ThemeRoot } from "../ThemeRoot.js";
import { SelectField } from "../SelectField.js";
import { FormField } from "../FormField.js";
import { FieldDensityContext } from "../fieldDensity.js";
import { Dialog } from "../Dialog.js";
import { NodeSelect, NodeMenuItem } from "../../editor_ui/NodeSelect.js";
import { EditorUiProvider } from "../../editor_ui/EditorUiContext.js";
import {
  OVERLAY_STACK_BASE_Z_INDEX,
  OverlayStackProvider,
  useOverlayRegistration,
  useOverlayStack
} from "../../OverlayStack.js";
import { PortalContainerProvider } from "../../PortalContainerContext.js";

function HigherOverlayProbe({ onDismiss }: { onDismiss: () => void }) {
  useOverlayRegistration({
    open: true,
    kind: "popover",
    dismissOnEscape: true,
    onDismiss
  });
  return <div data-testid="higher-overlay" />;
}

afterEach(() => {
  cleanup();
});

function renderThemed(ui: React.ReactElement, portalContainer?: HTMLElement) {
  return render(
    <ThemeRoot theme={ThemeNodetool} portalContainer={portalContainer}>
      {ui}
    </ThemeRoot>
  );
}

const COLOR_OPTIONS = [
  { value: "red", label: "Red" },
  { value: "blue", label: "Blue" },
  { value: "green", label: "Green", disabled: true }
] as const;

describe("Base UI SelectField", () => {
  it("renders a combobox trigger with label, selects an option, and calls onChange", async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();

    renderThemed(
      <SelectField
        label="Color"
        value="red"
        onChange={handleChange}
        options={COLOR_OPTIONS}
      />
    );

    const combobox = screen.getByRole("combobox", { name: "Color" });
    expect(combobox.textContent).toContain("Red");
    expect(combobox.getAttribute("aria-labelledby")).toContain(
      screen.getByText("Color").id
    );

    await user.click(combobox);
    const blueOption = await screen.findByRole("option", { name: "Blue" });
    const greenOption = screen.getByRole("option", { name: "Green" });
    expect(greenOption.getAttribute("aria-disabled")).toBe("true");

    await user.click(blueOption);
    expect(handleChange).toHaveBeenCalledWith("blue");
  });

  it("displays empty-string option labels, placeholders, custom renderValue, groups, and emptyText", async () => {
    const user = userEvent.setup();

    const { rerender } = renderThemed(
      <SelectField
        label="Purpose"
        value=""
        onChange={vi.fn()}
        options={[
          { value: "", label: "Unspecified" },
          { value: "hook", label: "Hook" }
        ]}
      />
    );
    expect(screen.getByRole("combobox").textContent).toContain("Unspecified");

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <SelectField
          label="Purpose"
          value=""
          placeholder="Choose one"
          onChange={vi.fn()}
          options={[{ value: "hook", label: "Hook" }]}
        />
      </ThemeRoot>
    );
    expect(screen.getByRole("combobox").textContent).toContain("Choose one");

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <SelectField
          label="Purpose"
          value="hook"
          renderValue={(v) => `Custom: ${v}`}
          onChange={vi.fn()}
          options={[{ value: "hook", label: "Hook" }]}
        />
      </ThemeRoot>
    );
    expect(screen.getByRole("combobox").textContent).toContain("Custom: hook");

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <SelectField
          label="Grouped"
          value="a"
          onChange={vi.fn()}
          groups={[
            { label: "First", options: [{ value: "a", label: "Alpha" }] },
            { label: "Second", options: [{ value: "b", label: "Beta" }] }
          ]}
        />
      </ThemeRoot>
    );
    await user.click(screen.getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Beta" })).toBeDefined();
    expect(screen.getByText("First")).toBeDefined();
    expect(screen.getByText("Second")).toBeDefined();

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <SelectField
          open
          label="Empty"
          value=""
          emptyText="No choices"
          onChange={vi.fn()}
          options={[]}
        />
      </ThemeRoot>
    );
    expect(await screen.findByText("No choices")).toBeDefined();
  });

  it("supports hideLabel, FormField suppression, disabled, error, helperText, variant, size, appearance, fullWidth, ref, and sx", () => {
    const rootRef = createRef<HTMLDivElement>();

    const { rerender, container } = renderThemed(
      <FormField label="Theme">
        <SelectField
          ref={rootRef}
          label="Theme"
          value="red"
          onChange={vi.fn()}
          options={COLOR_OPTIONS}
          size="small"
          variant="standard"
          appearance="inspector"
          fullWidth={false}
          error="Required"
          disabled
          sx={{ minWidth: 120 }}
        />
      </FormField>
    );

    expect(document.querySelectorAll("label")).toHaveLength(1);
    expect(rootRef.current).toBeInstanceOf(HTMLDivElement);

    const trigger = screen.getByRole("combobox", { name: "Theme" });
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    expect(trigger.classList.contains("nt-select-trigger--size-small")).toBe(true);
    expect(trigger.classList.contains("nt-select-trigger--standard")).toBe(true);
    expect(trigger.classList.contains("nt-select-trigger--compact")).toBe(true);
    expect(trigger.classList.contains("nt-select-trigger--error")).toBe(true);
    expect(screen.getByText("Required").classList.contains("nt-select-description--error")).toBe(true);
    expect(container.querySelector(".nt-select-field--full-width")).toBeNull();

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <FieldDensityContext.Provider value="compact">
          <SelectField
            label="Hidden Label"
            hideLabel
            value="red"
            onChange={vi.fn()}
            options={COLOR_OPTIONS}
            helperText="Helpful note"
          />
        </FieldDensityContext.Provider>
      </ThemeRoot>
    );
    expect(screen.queryByText("Hidden Label")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Hidden Label" })).toBeDefined();
    expect(
      screen.getByRole("combobox").classList.contains("nt-select-trigger--compact")
    ).toBe(true);
    expect(screen.getByText("Helpful note")).toBeDefined();
  });

  it("mounts popup in PortalContainerProvider and coordinates z-index & single-layer Escape with OverlayStackProvider", async () => {
    const customHost = document.createElement("div");
    document.body.appendChild(customHost);
    const dialogClose = vi.fn();
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function SelectInDialogHarness() {
      observedStack = useOverlayStack();
      const [selectOpen, setSelectOpen] = useState(true);
      return (
        <Dialog open title="Parent Dialog" onClose={dialogClose}>
          <SelectField
            open={selectOpen}
            onOpen={() => setSelectOpen(true)}
            onClose={() => setSelectOpen(false)}
            label="Mode"
            value="red"
            onChange={vi.fn()}
            options={COLOR_OPTIONS}
          />
        </Dialog>
      );
    }

    try {
      renderThemed(<SelectInDialogHarness />, customHost);

      const entries = observedStack!.getEntries();
      const dialogEntry = entries.find((e) => e.kind === "dialog");
      const selectEntry = entries.find((e) => e.kind === "menu");
      expect(dialogEntry).toBeDefined();
      expect(selectEntry).toBeDefined();
      expect(selectEntry!.zIndex).toBeGreaterThan(dialogEntry!.zIndex);
      expect(selectEntry!.zIndex).toBeGreaterThanOrEqual(OVERLAY_STACK_BASE_Z_INDEX);

      const blueOption = screen.getByRole("option", { name: "Blue" });
      expect(customHost.contains(blueOption)).toBe(true);

      // 1st Escape dismisses ONLY the SelectField popup; Dialog stays open.
      fireEvent.keyDown(blueOption, { key: "Escape" });
      expect(dialogClose).not.toHaveBeenCalled();
      expect(observedStack!.getEntries().map((e) => e.kind)).toEqual(["dialog"]);

      // 2nd Escape dismisses the parent Dialog.
      fireEvent.keyDown(document, { key: "Escape" });
      expect(dialogClose).toHaveBeenCalledTimes(1);
    } finally {
      customHost.remove();
    }
  });

  it("restores focus to the trigger when closed via Escape", async () => {
    const user = userEvent.setup();
    renderThemed(
      <SelectField
        label="Focus Test"
        value="red"
        onChange={vi.fn()}
        options={COLOR_OPTIONS}
      />
    );

    const trigger = screen.getByRole("combobox", { name: "Focus Test" });
    await user.click(trigger);
    await screen.findByRole("option", { name: "Blue" });

    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(trigger);
  });

  it("dismisses on outside press via backdrop and does not close when a higher overlay owns Escape", async () => {
    const user = userEvent.setup();
    const higherDismiss = vi.fn();
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function SelectWithHigherOverlay() {
      observedStack = useOverlayStack();
      const [selectOpen, setSelectOpen] = useState(true);
      const [higherOpen, setHigherOpen] = useState(true);
      return (
        <>
          <SelectField
            open={selectOpen}
            onOpen={() => setSelectOpen(true)}
            onClose={() => setSelectOpen(false)}
            label="Underneath"
            value="red"
            onChange={vi.fn()}
            options={COLOR_OPTIONS}
          />
          {higherOpen ? (
            <HigherOverlayProbe
              onDismiss={() => {
                higherDismiss();
                setHigherOpen(false);
              }}
            />
          ) : null}
        </>
      );
    }

    renderThemed(<SelectWithHigherOverlay />);
    const blueOption = screen.getByRole("option", { name: "Blue" });

    // Escape pressed while a higher overlay is registered must dismiss ONLY the higher overlay.
    fireEvent.keyDown(blueOption, { key: "Escape" });
    expect(higherDismiss).toHaveBeenCalledTimes(1);
    expect(observedStack!.getEntries().map((e) => e.kind)).toEqual(["menu"]);

    // Outside press on the backdrop dismisses the SelectField.
    const backdrop = document.querySelector(".nt-select-backdrop") as HTMLElement;
    expect(backdrop).not.toBeNull();
    await user.click(backdrop);
    expect(observedStack!.getEntries()).toHaveLength(0);
  });

  it("supports lazy ref PortalContainerProvider resolvers", async () => {
    function LazyContainerHarness() {
      const hostRef = useRef<HTMLDivElement | null>(null);
      const [open, setOpen] = useState(false);
      return (
        <OverlayStackProvider>
          <PortalContainerProvider container={() => hostRef.current}>
            <div ref={hostRef} data-testid="lazy-host">
              <SelectField
                open={open}
                onOpen={() => setOpen(true)}
                onClose={() => setOpen(false)}
                label="Lazy"
                value="red"
                onChange={vi.fn()}
                options={COLOR_OPTIONS}
              />
            </div>
          </PortalContainerProvider>
        </OverlayStackProvider>
      );
    }

    const user = userEvent.setup();
    render(<LazyContainerHarness />);
    await user.click(screen.getByRole("combobox", { name: "Lazy" }));
    const opt = await screen.findByRole("option", { name: "Blue" });
    expect(screen.getByTestId("lazy-host").contains(opt)).toBe(true);
  });
});

describe("Base UI NodeSelect and NodeMenuItem", () => {
  it("renders selected item label before opening, preserves nodrag/scope/state classes, and fires MUI-shaped onChange", async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();

    renderThemed(
      <EditorUiProvider scope="inspector">
        <NodeSelect
          aria-label="Blur Type"
          value="gaussian"
          name="blur_type"
          changed
          invalid
          density="normal"
          onChange={handleChange}
        >
          <NodeMenuItem value="gaussian">Gaussian Blur</NodeMenuItem>
          <NodeMenuItem value="box">Box Blur</NodeMenuItem>
          <NodeMenuItem disabled>Loading...</NodeMenuItem>
        </NodeSelect>
      </EditorUiProvider>
    );

    const trigger = screen.getByRole("combobox", { name: "Blur Type" });
    expect(trigger.textContent).toContain("Gaussian Blur");
    expect(trigger.classList.contains("nodrag")).toBe(true);
    expect(trigger.classList.contains("nt-editor-control")).toBe(true);
    expect(trigger.classList.contains("nt-editor-scope-inspector")).toBe(true);
    expect(trigger.classList.contains("nt-node-select-trigger--normal")).toBe(true);
    expect(trigger.classList.contains("nt-node-select-trigger--changed")).toBe(true);
    expect(trigger.classList.contains("nt-node-select-trigger--invalid")).toBe(true);
    expect(trigger.getAttribute("aria-invalid")).toBe("true");

    await user.click(trigger);
    const boxOpt = await screen.findByRole("option", { name: "Box Blur" });
    const loadingOpt = screen.getByRole("option", { name: "Loading..." });
    expect(loadingOpt.getAttribute("aria-disabled")).toBe("true");

    await user.click(boxOpt);
    expect(handleChange).toHaveBeenCalledTimes(1);
    const [event] = handleChange.mock.calls[0];
    expect(event.target.value).toBe("box");
    expect(event.target.name).toBe("blur_type");
  });

  it("supports multiple selection, renderValue, displayEmpty, and OverlayStack/PortalContainer wiring", async () => {
    const user = userEvent.setup();
    const customHost = document.createElement("div");
    document.body.appendChild(customHost);
    const handleChange = vi.fn();
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function MultiNodeSelectHarness() {
      observedStack = useOverlayStack();
      return (
        <NodeSelect
          aria-label="Workflows"
          multiple
          value={["w1"]}
          renderValue={(selected) => `Selected: ${(selected as string[]).join(",")}`}
          onChange={handleChange}
        >
          <NodeMenuItem value="w1">Workflow One</NodeMenuItem>
          <NodeMenuItem value="w2">Workflow Two</NodeMenuItem>
        </NodeSelect>
      );
    }

    try {
      renderThemed(<MultiNodeSelectHarness />, customHost);

      const trigger = screen.getByRole("combobox", { name: "Workflows" });
      expect(trigger.textContent).toContain("Selected: w1");

      await user.click(trigger);
      const w2Option = await screen.findByRole("option", { name: "Workflow Two" });
      expect(customHost.contains(w2Option)).toBe(true);
      expect(observedStack!.getEntries().some((e) => e.kind === "menu")).toBe(true);

      await user.click(w2Option);
      expect(handleChange).toHaveBeenCalledTimes(1);
      expect(handleChange.mock.calls[0][0].target.value).toEqual(["w1", "w2"]);

      // Escape closes the open NodeSelect cleanly.
      fireEvent.keyDown(document, { key: "Escape" });
      expect(observedStack!.getEntries()).toHaveLength(0);
    } finally {
      customHost.remove();
    }
  });
});
