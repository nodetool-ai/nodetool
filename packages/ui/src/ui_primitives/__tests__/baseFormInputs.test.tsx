// @vitest-environment jsdom
import React, { createRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import ThemeNodetool from "../../themes/ThemeNodetool.js";
import { ThemeRoot } from "../ThemeRoot.js";
import { TextInput } from "../TextInput.js";
import { TextArea } from "../TextArea.js";
import { NumberField } from "../NumberField.js";
import { NumericField } from "../NumericField.js";
import { SearchInput } from "../SearchInput.js";
import { Autocomplete } from "../Autocomplete.js";
import { AutocompleteTagInput } from "../AutocompleteTagInput.js";
import { TagInput } from "../TagInput.js";
import { TemplateTextArea } from "../TemplateTextArea.js";
import { InlineEditableText } from "../InlineEditableText.js";
import { InspectorValueInput } from "../InspectorValueInput.js";
import { InspectorToggleRow } from "../InspectorToggleRow.js";
import { NodeTextField } from "../../editor_ui/NodeTextField.js";
import { NodeTextPreview } from "../../editor_ui/NodeTextPreview.js";
import { NodeSwitch } from "../../editor_ui/NodeSwitch.js";
import { EditorUiProvider } from "../../editor_ui/EditorUiContext.js";
import { FieldDensityContext } from "../fieldDensity.js";
import { FormField } from "../FormField.js";
import { Dialog } from "../Dialog.js";
import { useOverlayStack } from "../../OverlayStack.js";

if (typeof window !== "undefined" && !window.PointerEvent) {
  Object.defineProperty(window, "PointerEvent", {
    configurable: true,
    value: class PointerEvent extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, params: PointerEventInit = {}) {
        super(type, params);
        this.pointerId = params.pointerId ?? 0;
      }
    }
  });
}

beforeAll(() => {
  if (typeof HTMLElement !== "undefined" && !HTMLElement.prototype.setPointerCapture) {
    HTMLElement.prototype.setPointerCapture = vi.fn();
  }
});

afterEach(() => {
  cleanup();
});

function renderThemed(ui: React.ReactElement) {
  return render(<ThemeRoot theme={ThemeNodetool}>{ui}</ThemeRoot>);
}

describe("TextInput (semantic fast path + MUI sx fallback)", () => {
  it("renders native input with data-nt-ui='base' and semantic parts without MUI classes", () => {
    const ref = createRef<HTMLDivElement>();
    const onChange = vi.fn();
    const { container } = render(
      <TextInput
        ref={ref}
        label="Name"
        value="Alice"
        helperText="Display name"
        density="compact"
        align="right"
        appearance="quiet"
        required
        onChange={onChange}
      />
    );

    expect(container.querySelector(".MuiTextField-root")).toBeNull();
    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    const field = container.querySelector('[data-nt-part="field"]') as HTMLElement;
    const input = screen.getByLabelText(/Name/) as HTMLInputElement;
    const helper = container.querySelector('[data-nt-part="helper"]') as HTMLElement;

    expect(ref.current).toBe(root);
    expect(root.getAttribute("data-nt-ui")).toBe("base");
    expect(root.classList.contains("nt-text-input")).toBe(true);
    expect(root.classList.contains("nt-text-input--density-compact")).toBe(true);
    expect(root.classList.contains("nt-text-input--align-right")).toBe(true);
    expect(root.classList.contains("nt-text-input--quiet")).toBe(true);
    expect(field.classList.contains("nt-text-field--dense")).toBe(true);
    expect(input.value).toBe("Alice");
    expect(input.style.outline).toBe("none");
    expect(input.required).toBe(true);
    expect(input.getAttribute("aria-describedby")).toBe(helper.id);
    expect(helper.textContent).toBe("Display name");

    fireEvent.change(input, { target: { value: "Bob" } });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("supports multiline, FormField suppression, hideLabel, and error state", () => {
    const { container } = render(
      <div>
        <FormField label="Outer">
          <TextInput label="Inner" value="abc" onChange={() => {}} />
        </FormField>
        <TextInput
          label="Notes"
          hideLabel
          multiline
          rows={3}
          monospace
          errorMessage="Required"
          value="line 1"
          onChange={() => {}}
        />
      </div>
    );

    expect(container.querySelectorAll("label")).toHaveLength(1);
    expect(screen.getByLabelText("Outer")).toBeDefined();
    const textarea = screen.getByLabelText("Notes") as HTMLTextAreaElement;
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(textarea.rows).toBe(3);
    expect(textarea.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Required")).toBeDefined();
  });

  it("falls back to MUI TextField without data-nt-ui='base' when sx is passed", () => {
    const { container } = renderThemed(
      <TextInput label="Styled" value="x" sx={{ mb: 1 }} onChange={() => {}} />
    );
    expect(container.querySelector(".MuiTextField-root")).not.toBeNull();
    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    expect(root.getAttribute("data-nt-ui")).toBeNull();
  });
});

describe("TextArea & TemplateTextArea", () => {
  it("renders TextArea on semantic fast path and toggles writing assistant visibility", () => {
    const onChange = vi.fn();
    const FakeAssist = () => (
      <button type="button" aria-label="Open assistant" />
    );
    const { container, rerender } = render(
      <TextArea
        label="Descriptor"
        value="hero"
        onChange={onChange}
        assistButton={FakeAssist}
      />
    );

    expect(container.querySelector(".MuiTextField-root")).toBeNull();
    expect(screen.getByRole("button", { name: "Open assistant" })).toBeDefined();
    fireEvent.change(screen.getByLabelText("Descriptor"), {
      target: { value: "heroine" }
    });
    expect(onChange).toHaveBeenCalledWith("heroine");

    rerender(
      <TextArea
        label="Descriptor"
        value="hero"
        onChange={onChange}
        assistButton={FakeAssist}
        readOnly
      />
    );
    expect(screen.queryByRole("button", { name: "Open assistant" })).toBeNull();
  });

  it("highlights {{tokens}} in TemplateTextArea without MUI classes", () => {
    const { container } = render(
      <TemplateTextArea
        label="Prompt"
        value="Render {{subject}} in {{style}}."
        onChange={() => {}}
      />
    );
    expect(container.querySelector(".MuiTextField-root")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Prompt" })).toBeDefined();
    const marks = Array.from(container.querySelectorAll("mark")).map(
      (el) => el.textContent
    );
    expect(marks).toEqual(["{{subject}}", "{{style}}"]);
    expect(
      container.querySelector(".nt-template-highlights")?.getAttribute("aria-hidden")
    ).toBe("true");
  });
});

describe("NumberField & NumericField", () => {
  it("renders NumberField with unit and horizontal pointer scrubbing without MUI classes", () => {
    const onValueChange = vi.fn();
    const { container } = render(
      <NumberField
        label="Opacity"
        value="10"
        min={0}
        max={12}
        step={1}
        unit="%"
        scrub
        onValueChange={onValueChange}
      />
    );

    expect(container.querySelector(".MuiTextField-root")).toBeNull();
    expect(screen.getByText("%").className).toContain("nt-number-field-unit");

    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    fireEvent.pointerDown(root, { clientX: 0, button: 0, pointerId: 1 });
    fireEvent.pointerMove(root, { clientX: 5, pointerId: 1 });
    expect(onValueChange).toHaveBeenLastCalledWith("12");
    fireEvent.pointerUp(root, { pointerId: 1 });
  });

  it("commits NumericField edits and clamps on blur without MUI classes", () => {
    const onCommit = vi.fn();
    const { container } = render(
      <NumericField label="Segments" value={3} min={3} max={20} integer onCommit={onCommit} />
    );

    expect(container.querySelector(".MuiTextField-root")).toBeNull();
    const input = screen.getByRole("spinbutton", { name: "Segments" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "1" } });
    expect(onCommit).toHaveBeenLastCalledWith(1);
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith(3);
    expect(input.value).toBe("3");
  });
});

describe("SearchInput", () => {
  it("renders semantic SearchInput with clear, Escape handling, debounce, and submit", () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn();
      const onSubmit = vi.fn();
      const onAncestorEscape = vi.fn();
      const { container } = renderThemed(
        <div onKeyDown={(e) => e.key === "Escape" && onAncestorEscape()}>
          <SearchInput
            value=""
            onChange={onChange}
            onSubmit={onSubmit}
            placeholder="Search nodes"
            debounceMs={150}
            clearTestId="search-clear"
          />
        </div>
      );

      expect(container.querySelector(".MuiTextField-root")).toBeNull();
      const input = screen.getByRole("textbox", { name: "Search nodes" });
      fireEvent.change(input, { target: { value: "blur" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onSubmit).toHaveBeenCalledWith("blur");

      // Escape clears non-empty query without notifying ancestor
      fireEvent.keyDown(input, { key: "Escape" });
      expect(onChange).toHaveBeenCalledWith("");
      expect(onAncestorEscape).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(300);
      });
      // Pending debounced "blur" must not resurrect after clear
      expect(onChange).toHaveBeenCalledTimes(1);

      // Escape on empty query propagates to ancestor
      fireEvent.keyDown(input, { key: "Escape" });
      expect(onAncestorEscape).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back cleanly without data-nt-ui='base' when sx is passed", () => {
    const { container } = renderThemed(
      <SearchInput value="" onChange={() => {}} sx={{ maxWidth: 200 }} />
    );
    expect(container.querySelector(".MuiTextField-root")).not.toBeNull();
    expect(container.querySelector('[data-nt-ui="base"]')).toBeNull();
  });
});

describe("Autocomplete & AutocompleteTagInput (@base-ui/react/popover + OverlayStack)", () => {
  const options = [
    { label: "Alpha", value: "alpha" },
    { label: "Beta", value: "beta" },
    { label: "Gamma", value: "gamma" }
  ];

  it("filters, navigates by keyboard, selects options, and integrates with OverlayStack + PortalContainer", () => {
    const customHost = document.createElement("div");
    document.body.appendChild(customHost);
    const onSelect = vi.fn();
    const onDialogClose = vi.fn();
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function Harness() {
      observedStack = useOverlayStack();
      return (
        <Dialog open title="Overlay Dialog" onClose={onDialogClose}>
          <Autocomplete
            label="Pick letter"
            options={options}
            onChange={(_e, val) => onSelect(val)}
            placeholder="Filter..."
          />
        </Dialog>
      );
    }

    try {
      const { container } = render(
        <ThemeRoot theme={ThemeNodetool} portalContainer={customHost}>
          <Harness />
        </ThemeRoot>
      );

      expect(container.querySelector(".MuiAutocomplete-root")).toBeNull();
      const input = screen.getByRole("combobox", { name: "Pick letter" });
      fireEvent.click(input);

      const entries = observedStack!.getEntries();
      const dialogEntry = entries.find((e) => e.kind === "dialog");
      const popoverEntry = entries.find((e) => e.kind === "popover");
      expect(dialogEntry).toBeDefined();
      expect(popoverEntry).toBeDefined();
      expect(popoverEntry!.zIndex).toBeGreaterThan(dialogEntry!.zIndex);
      expect(popoverEntry!.zIndex).toBeGreaterThanOrEqual(20100);

      // Popup renders in custom portal host
      const betaOption = screen.getByText("Beta");
      expect(customHost.contains(betaOption)).toBe(true);

      // Filter by typing
      fireEvent.change(input, { target: { value: "gam" } });
      expect(screen.queryByText("Beta")).toBeNull();
      expect(screen.getByText("Gamma")).toBeDefined();

      // Keyboard ArrowDown + Enter selects Gamma
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onSelect).toHaveBeenCalledWith({ label: "Gamma", value: "gamma" });

      // Reopen and press Escape: closes autocomplete, NOT the dialog behind it
      fireEvent.click(input);
      expect(screen.getByRole("listbox")).toBeDefined();
      fireEvent.keyDown(input, { key: "Escape" });
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(onDialogClose).not.toHaveBeenCalled();
    } finally {
      customHost.remove();
    }
  });

  it("supports multiple + freeSolo + custom renderOption in AutocompleteTagInput without MUI classes", () => {
    const onChange = vi.fn();
    const { container } = renderThemed(
      <AutocompleteTagInput
        label="Tags"
        value={["audio"]}
        onChange={onChange}
        suggestions={["audio", "video", "image"]}
        description="Choose or type tags"
      />
    );

    expect(container.querySelector(".MuiAutocomplete-root")).toBeNull();
    expect(screen.getByText("audio")).toBeDefined();
    expect(screen.getByText("Choose or type tags")).toBeDefined();

    const input = screen.getByRole("combobox", { name: "Tags" });
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: "custom" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(["audio", "custom"]);
  });
});

describe("TagInput (semantic HTML + Wave 6A Chip)", () => {
  it("adds, validates, and removes tags without MUI Chip classes", () => {
    const onTagsChange = vi.fn();
    const { container } = renderThemed(
      <TagInput
        label="Keywords"
        tags={["existing"]}
        onTagsChange={onTagsChange}
        maxTags={3}
        helperText="Press Enter to add"
      />
    );

    expect(container.querySelector(".MuiChip-root")).toBeNull();
    expect(container.querySelector(".nt-chip")).not.toBeNull();

    const input = container.querySelector("input") as HTMLInputElement;
    // Duplicate rejected
    fireEvent.change(input, { target: { value: "existing" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTagsChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBeTruthy();

    // Escape clears input & error
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");

    // Valid tag added
    fireEvent.change(input, { target: { value: "  fresh  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTagsChange).toHaveBeenCalledWith(["existing", "fresh"]);

    // Backspace on empty input removes last tag
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(onTagsChange).toHaveBeenLastCalledWith([]);
  });
});

describe("InlineEditableText", () => {
  it("swaps to semantic input on double-click, commits on Enter, cancels on Escape without MUI", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();

    function Harness() {
      const [editing, setEditing] = useState(false);
      return (
        <InlineEditableText
          value="Track 1"
          editing={editing}
          onEditingChange={setEditing}
          onCommit={onCommit}
          onCancel={onCancel}
          ariaLabel="Track name"
        />
      );
    }

    const { container } = render(<Harness />);
    expect(container.querySelector(".MuiBox-root")).toBeNull();

    fireEvent.doubleClick(screen.getByText("Track 1"));
    const input = screen.getByRole("textbox", { name: "Track name" });
    expect(input.className).toContain("nt-inline-editable-input");

    fireEvent.change(input, { target: { value: "  Drums  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith("Drums");
    expect(screen.queryByRole("textbox")).toBeNull();

    fireEvent.doubleClick(screen.getByText("Track 1"));
    const secondInput = screen.getByRole("textbox", { name: "Track name" });
    fireEvent.change(secondInput, { target: { value: "Discard" } });
    fireEvent.keyDown(secondInput, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});

describe("InspectorValueInput & InspectorToggleRow", () => {
  it("steps and scrubs InspectorValueInput without Emotion/MUI", () => {
    const onCommit = vi.fn();
    const { container } = render(
      <FieldDensityContext.Provider value="compact">
        <InspectorValueInput
          ariaLabel="Gain"
          value="1.0"
          unit="dB"
          scrub={{ step: 0.1, min: 0, max: 2 }}
          onCommit={onCommit}
        />
      </FieldDensityContext.Provider>
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("nt-inspector-value");
    expect(root.className).toContain("nt-inspector-value--compact");
    expect(screen.getByText("dB").className).toContain("nt-inspector-value-unit");

    const input = screen.getByRole("textbox", { name: "Gain" });
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(onCommit).toHaveBeenLastCalledWith("1.1");
  });

  it("renders InspectorToggleRow with Base UI switch without MUI Switch", () => {
    const onChange = vi.fn();
    const { container } = renderThemed(
      <InspectorToggleRow label="Visible" checked={false} onChange={onChange} />
    );

    expect(container.querySelector(".MuiSwitch-root")).toBeNull();
    const sw = screen.getByRole("switch", { name: "Visible" });
    expect(sw.className).toContain("nt-switch");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe("NodeTextField, NodeTextPreview & NodeSwitch", () => {
  it("renders NodeTextField on semantic fast path in node and inspector scopes with sx fallback", () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <EditorUiProvider scope="node">
        <NodeTextField
          defaultValue="Sample text"
          invalid
          inputProps={{ "aria-label": "Prompt" }}
          onChange={onChange}
        />
      </EditorUiProvider>
    );

    expect(container.querySelector(".MuiTextField-root")).toBeNull();
    const root = container.querySelector('[data-nt-part="root"]') as HTMLElement;
    const field = container.querySelector('[data-nt-part="field"]') as HTMLElement;
    const input = screen.getByLabelText("Prompt") as HTMLInputElement;

    expect(root.getAttribute("data-nt-ui")).toBe("base");
    expect(field.classList.contains("nt-editor-control")).toBe(true);
    expect(field.classList.contains("nt-editor-scope-node")).toBe(true);
    expect(field.classList.contains("nt-node-text-field--invalid")).toBe(true);
    expect(field.classList.contains("nodrag")).toBe(true);
    expect(input.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(input, { target: { value: "Updated" } });
    expect(onChange).toHaveBeenCalledTimes(1);

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <EditorUiProvider scope="inspector">
          <NodeTextField defaultValue="Styled" sx={{ mb: 1 }} />
        </EditorUiProvider>
      </ThemeRoot>
    );
    expect(container.querySelector(".MuiTextField-root")).not.toBeNull();
    expect(container.querySelector('[data-nt-ui="base"]')).toBeNull();
  });

  it("renders semantic NodeTextPreview and activates on click and Enter", () => {
    const onActivate = vi.fn();
    const { container } = render(
      <NodeTextPreview
        value="a lighthouse"
        onActivate={onActivate}
        ariaLabel="Edit prompt"
        minRows={3}
        maxRows={3}
      />
    );

    expect(container.querySelector(".MuiBox-root")).toBeNull();
    const preview = screen.getByRole("button", { name: "Edit prompt" });
    expect(preview.className).toContain("nt-node-text-preview");
    expect(preview.className).not.toContain("nodrag");
    expect(preview.className).not.toContain("nowheel");

    fireEvent.click(preview);
    expect(onActivate).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(preview, { key: "Enter" });
    expect(onActivate).toHaveBeenLastCalledWith(null);
  });

  it("renders NodeSwitch on @base-ui/react/switch with 2-arg onChange and sx fallback", () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <EditorUiProvider scope="node">
        <NodeSwitch
          checked={false}
          onChange={onChange}
          inputProps={{ "aria-label": "Enabled" }}
        />
      </EditorUiProvider>
    );

    expect(container.querySelector(".MuiSwitch-root")).toBeNull();
    const sw = screen.getByRole("switch", { name: "Enabled" });
    expect(sw.getAttribute("data-nt-ui")).toBe("base");
    expect(sw.className).toContain("nt-node-switch");
    expect(sw.className).toContain("nt-editor-switch");
    expect(sw.className).toContain("nodrag");
    expect(sw.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][1]).toBe(true);
    expect(onChange.mock.calls[0][0].target.checked).toBe(true);

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <NodeSwitch checked={true} sx={{ ml: 1 }} />
      </ThemeRoot>
    );
    expect(container.querySelector(".MuiSwitch-root")).not.toBeNull();
    expect(container.querySelector('[data-nt-ui="base"]')).toBeNull();
  });
});
