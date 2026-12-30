// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ConfirmDialog, PresetPicker, SearchInput, ThemeRoot } from "../src/index.js";
import { EditorButton } from "../src/editor.js";
import { asResolvedMediaUrl, ResponsiveImage } from "../src/media.js";
import { ThemeNodetool } from "../src/themes.js";

const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({ lng: "en", resources: { en: { translation: {} } } });
});
afterEach(cleanup);

function mount(children: React.ReactNode): void {
  render(
    <I18nextProvider i18n={i18n}>
      <ThemeRoot theme={ThemeNodetool}>{children}</ThemeRoot>
    </I18nextProvider>
  );
}

describe("shared UI without app stores", () => {
  it("uses readable English search labels without an app translator", () => {
    render(
      <ThemeRoot theme={ThemeNodetool}>
        <SearchInput value="" onChange={vi.fn()} />
      </ThemeRoot>
    );
    expect(screen.getByRole("textbox", { name: "Search" })).toBeDefined();
  });

  it("supports keyboard activation and both color schemes", async () => {
    const click = vi.fn();
    mount(<EditorButton onClick={click}>Open</EditorButton>);
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
    await user.keyboard("{Enter}");
    expect(click).toHaveBeenCalledOnce();
    expect(ThemeNodetool.colorSchemes.dark.palette.background.default)
      .not.toBe(ThemeNodetool.colorSchemes.light.palette.background.default);
  });

  it("lets a host suppress autofocus", () => {
    mount(<SearchInput autoFocus autoFocusEnabled={false} value="" onChange={vi.fn()} ariaLabel="Find" />);
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Find" }));
  });

  it("uses the supplied preset availability and labels without a catalogue", async () => {
    const change = vi.fn();
    mount(<PresetPicker presets={[{
      id: "camera.pan", name: "Pan", description: "Move left",
      kind: "camera", tags: [], aliases: [], modes: [], families: [],
      disabledReason: "Requires video"
    }]} value={[]} onChange={change} maxSelection={2} />);
    const item = screen.getByRole("option", { name: "Pan" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    await userEvent.setup().click(item);
    expect(change).not.toHaveBeenCalled();
  });

  it("passes confirmations to the provided notification callback", async () => {
    const notify = vi.fn();
    mount(<ConfirmDialog open title="Remove item" confirmText="Remove" cancelText="Cancel"
      notificationMessage="Removed" notify={notify} onClose={vi.fn()} onConfirm={vi.fn()} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Remove" }));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "info", content: "Removed" }));
  });

  it("rejects unresolved locators and renders a resolved image", () => {
    expect(asResolvedMediaUrl("asset://0123456789abcdef0123456789abcdef")).toBeNull();
    expect(asResolvedMediaUrl("memory://fixture")).toBeNull();
    expect(asResolvedMediaUrl(null)).toBeNull();
    const src = asResolvedMediaUrl("blob:https://example.invalid/local");
    mount(<ResponsiveImage src={src ?? ""} alt="Preview" />);
    expect(screen.getByAltText("Preview").getAttribute("src")).toBe(src);
  });
});
