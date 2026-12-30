// @vitest-environment jsdom
import React, { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContextMenu,
  Dialog,
  EditorMenu,
  EditorMenuItem,
  MenuItemPrimitive,
  OVERLAY_STACK_BASE_Z_INDEX,
  OverlayStackProvider,
  Popover,
  PortalContainerProvider,
  ThemeNodetool,
  ThemeRoot,
  Tooltip,
  useOverlayStack
} from "../../index.js";
import { resetTooltipPointerGate } from "../tooltipPointerGate.js";

afterEach(() => {
  cleanup();
  resetTooltipPointerGate();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const renderWithProviders = (
  ui: React.ReactElement,
  options?: { portalContainer?: HTMLElement | (() => HTMLElement | null) }
) =>
  render(
    <ThemeRoot theme={ThemeNodetool} portalContainer={options?.portalContainer}>
      {ui}
    </ThemeRoot>
  );

describe("Wave 6A Base UI Tooltip", () => {
  it("opens on hover with shortcut hint and renders arrow on Base UI markup", () => {
    vi.useFakeTimers();
    renderWithProviders(
      <Tooltip title="Undo" shortcut={["Ctrl", "Z"]} arrow delay={200}>
        <button type="button" aria-label="Undo button" />
      </Tooltip>
    );

    const trigger = screen.getByRole("button", { name: "Undo button" });
    fireEvent.mouseOver(trigger);
    act(() => {
      vi.advanceTimersByTime(250);
    });

    const tooltip = screen.getByRole("tooltip");
    expect(tooltip).toBeDefined();
    expect(tooltip.textContent).toContain("Undo");
    expect(tooltip.textContent).toContain("Ctrl");
    expect(tooltip.textContent).toContain("Z");
    expect(tooltip.className).toContain("nt-tooltip-popup");
    expect(tooltip.querySelector(".nt-tooltip-arrow")).not.toBeNull();
  });

  it("preserves accessible name with describeChild and renders only children when disabled", () => {
    renderWithProviders(
      <>
        <Tooltip title="Extra details" describeChild open>
          <button type="button">Extract</button>
        </Tooltip>
        <Tooltip title="Hidden" disabled open>
          <button type="button">Plain</button>
        </Tooltip>
      </>
    );

    const extractBtn = screen.getByRole("button", { name: "Extract" });
    expect(extractBtn.getAttribute("aria-label")).toBeNull();
    expect(screen.getByRole("tooltip").textContent).toBe("Extra details");
    expect(screen.getByRole("button", { name: "Plain" })).toBeDefined();
    expect(screen.queryByText("Hidden")).toBeNull();
  });

  it("integrates with tooltipPointerGate on pointerdown, pointermove, and keyboard focus", () => {
    vi.useFakeTimers();
    renderWithProviders(
      <>
        <Tooltip title="Run workflow" describeChild delay={100}>
          <button type="button">Run</button>
        </Tooltip>
        <button type="button">Other</button>
      </>
    );

    const runBtn = screen.getByRole("button", { name: "Run" });
    fireEvent.mouseOver(runBtn);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Run workflow");

    // Pointer press closes the open tooltip and suppresses hover until pointer moves.
    act(() => {
      runBtn.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10 })
      );
    });
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.mouseOver(runBtn);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();

    // Moving the pointer past tolerance re-enables hover tooltips.
    act(() => {
      document.body.dispatchEvent(
        new MouseEvent("pointermove", { bubbles: true, clientX: 40, clientY: 40 })
      );
    });
    fireEvent.mouseOver(runBtn);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("Run workflow");
  });

  it("mounts inside PortalContainerProvider or inline when disablePortal is set", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    try {
      const { unmount } = renderWithProviders(
        <Tooltip open title="Inside host">
          <button type="button">Target</button>
        </Tooltip>,
        { portalContainer: host }
      );
      expect(host.contains(screen.getByRole("tooltip"))).toBe(true);
      unmount();

      renderWithProviders(
        <div data-testid="inline-parent">
          <Tooltip
            open
            title="Inline tip"
            slotProps={{ popper: { disablePortal: true } }}
          >
            <button type="button">Inline Target</button>
          </Tooltip>
        </div>,
        { portalContainer: host }
      );
      const inlineParent = screen.getByTestId("inline-parent");
      expect(inlineParent.contains(screen.getByRole("tooltip"))).toBe(true);
      expect(host.contains(screen.getByRole("tooltip"))).toBe(false);
    } finally {
      host.remove();
    }
  });
});

describe("Wave 6A Base UI Popover", () => {
  it("opens, closes on Escape (topmost-only inside Dialog), and restores focus to trigger", async () => {
    const dismissed: string[] = [];

    function Harness() {
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      const [dialogOpen, setDialogOpen] = useState(true);
      const [popoverOpen, setPopoverOpen] = useState(false);

      return (
        <Dialog
          open={dialogOpen}
          title="Parent Dialog"
          onClose={() => {
            dismissed.push("dialog");
            setDialogOpen(false);
          }}
        >
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setPopoverOpen(true)}
          >
            Open Popover
          </button>
          <Popover
            open={popoverOpen}
            anchorEl={triggerRef.current}
            onClose={() => {
              dismissed.push("popover");
              setPopoverOpen(false);
            }}
          >
            <button type="button">Inside Popover</button>
          </Popover>
        </Dialog>
      );
    }

    renderWithProviders(<Harness />);

    const trigger = screen.getByRole("button", { name: "Open Popover" });
    trigger.focus();
    fireEvent.click(trigger);

    const innerButton = screen.getByRole("button", { name: "Inside Popover" });
    expect(innerButton).toBeDefined();

    // First Escape closes ONLY the Popover; Parent Dialog stays open.
    fireEvent.keyDown(innerButton, { key: "Escape" });
    expect(dismissed).toEqual(["popover"]);
    expect(screen.getByText("Parent Dialog")).toBeDefined();
    await vi.waitFor(() => {
      expect(screen.queryByRole("button", { name: "Inside Popover" })).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);

    // Second Escape closes the Parent Dialog.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(dismissed).toEqual(["popover", "dialog"]);
  });

  it("supports virtual anchorPosition and PortalContainerProvider", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    try {
      renderWithProviders(
        <Popover
          open
          anchorReference="anchorPosition"
          anchorPosition={{ top: 140, left: 260 }}
          onClose={vi.fn()}
        >
          <span>Virtual Popover Body</span>
        </Popover>,
        { portalContainer: host }
      );

      const content = screen.getByText("Virtual Popover Body");
      expect(host.contains(content)).toBe(true);
      const popup = content.closest(".nt-popover-popup");
      expect(popup).not.toBeNull();
    } finally {
      host.remove();
    }
  });

  it("consumes outside dismissing pointer press via backdrop so underlying canvas handlers do not fire", () => {
    const onCanvasPointerDown = vi.fn();
    const onCanvasClick = vi.fn();
    const onClose = vi.fn();
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);

    try {
      renderWithProviders(
        <div onPointerDown={onCanvasPointerDown} onClick={onCanvasClick}>
          <Popover open anchorEl={anchor} onClose={onClose}>
            <span>Surface Popover</span>
          </Popover>
        </div>
      );

      const backdrop = document.querySelector<HTMLElement>(".nt-popover-backdrop");
      expect(backdrop).not.toBeNull();
      fireEvent.pointerDown(backdrop!);
      fireEvent.click(backdrop!);

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onCanvasPointerDown).not.toHaveBeenCalled();
      expect(onCanvasClick).not.toHaveBeenCalled();
    } finally {
      anchor.remove();
    }
  });

  it("routes paperSx callers through the MUI sx fallback without colliding with .nt-popover-popup", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    try {
      renderWithProviders(
        <Popover
          open
          anchorEl={anchor}
          paperSx={{ borderRadius: 0 }}
          onClose={vi.fn()}
        >
          <span>Styled Popover</span>
        </Popover>
      );

      const popup = screen.getByText("Styled Popover").closest(".nt-popover-popup-sx");
      expect(popup).not.toBeNull();
      expect(popup?.className).not.toContain("nt-popover-popup ");
    } finally {
      anchor.remove();
    }
  });
});

describe("Wave 6A Base UI ContextMenu & EditorMenu", () => {
  it("supports virtual right-click position, consumes backdrop press, and assigns stack z-index >= 20100", () => {
    const onTimelinePointerDown = vi.fn();
    const onClose = vi.fn();
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function MenuHarness() {
      observedStack = useOverlayStack();
      return (
        <div onPointerDown={onTimelinePointerDown}>
          <ContextMenu
            open
            position={{ x: 180, y: 240 }}
            onClose={onClose}
          >
            <MenuItemPrimitive label="Cut" shortcut="⌘X" />
            <MenuItemPrimitive label="Delete" destructive />
          </ContextMenu>
        </div>
      );
    }

    renderWithProviders(<MenuHarness />);

    expect(screen.getByRole("menuitem", { name: /Cut/ })).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeDefined();
    const entries = observedStack!.getEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].zIndex).toBeGreaterThanOrEqual(OVERLAY_STACK_BASE_Z_INDEX);

    const backdrop = document.querySelector<HTMLElement>(".nt-menu-backdrop");
    expect(backdrop).not.toBeNull();
    fireEvent.pointerDown(backdrop!);
    fireEvent.click(backdrop!);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onTimelinePointerDown).not.toHaveBeenCalled();
  });

  it("handles EditorMenu with anchorPosition, editor marker classes, and topmost-only Escape inside Dialog", async () => {
    const dismissed: string[] = [];

    function EditorMenuHarness() {
      const [dialogOpen, setDialogOpen] = useState(true);
      const [menuOpen, setMenuOpen] = useState(true);
      return (
        <Dialog
          open={dialogOpen}
          title="Inspector Dialog"
          onClose={() => {
            dismissed.push("dialog");
            setDialogOpen(false);
          }}
        >
          <EditorMenu
            open={menuOpen}
            anchorReference="anchorPosition"
            anchorPosition={{ top: 100, left: 150 }}
            onClose={() => {
              dismissed.push("menu");
              setMenuOpen(false);
            }}
          >
            <EditorMenuItem>Rename</EditorMenuItem>
            <EditorMenuItem selected>Duplicate</EditorMenuItem>
          </EditorMenu>
        </Dialog>
      );
    }

    renderWithProviders(<EditorMenuHarness />);

    const popup = document.querySelector(".nt-editor-menu-paper");
    expect(popup).not.toBeNull();
    expect(popup?.className).toContain("nt-editor-menu-list");
    const items = screen.getAllByRole("menuitem");
    expect(items).toHaveLength(2);
    expect(items[0].className).toContain("nt-editor-menu-item");
    expect(items[1].getAttribute("data-selected")).toBe("");

    // Escape closes ONLY EditorMenu, keeping Dialog open.
    fireEvent.keyDown(items[1], { key: "Escape" });
    expect(dismissed).toEqual(["menu"]);
    expect(screen.getByText("Inspector Dialog")).toBeDefined();
    await vi.waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    });
  });

  it("restores focus cleanly to the anchor trigger when ContextMenu closes", async () => {
    function RestoreFocusHarness() {
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      const [open, setOpen] = useState(false);

      return (
        <>
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setOpen(true)}
          >
            Actions
          </button>
          <ContextMenu
            open={open}
            anchorEl={triggerRef.current}
            onClose={() => setOpen(false)}
          >
            <MenuItemPrimitive label="Copy" />
            <MenuItemPrimitive label="Paste" />
          </ContextMenu>
        </>
      );
    }

    renderWithProviders(<RestoreFocusHarness />);
    const trigger = screen.getByRole("button", { name: "Actions" });
    trigger.focus();
    fireEvent.click(trigger);

    const copyItem = screen.getByRole("menuitem", { name: "Copy" });
    expect(document.activeElement).toBe(copyItem);

    fireEvent.keyDown(copyItem, { key: "Escape" });
    await vi.waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "Copy" })).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
  });
});

describe("Wave 6A MenuItemPrimitive", () => {
  it("supports standalone menuitem, radio, checkbox, destructive, disabled, secondary, shortcut, and dividers", () => {
    const onRename = vi.fn();
    const onDisabled = vi.fn();
    const onDelete = vi.fn();

    render(
      <PortalContainerProvider>
        <OverlayStackProvider>
          <ul role="menu">
            <MenuItemPrimitive
              label="Rename"
              secondary="Change the display name"
              shortcut="F2"
              icon={<span data-testid="rename-icon" />}
              onClick={onRename}
            />
            <MenuItemPrimitive
              label="Compact"
              checkable="radio"
              checked
              dividerBefore
            />
            <MenuItemPrimitive
              label="Show Grid"
              checkable="checkbox"
              checked
              shortcut="G"
            />
            <MenuItemPrimitive
              label="Locked"
              disabled
              onClick={onDisabled}
            />
            <MenuItemPrimitive
              label="Delete"
              destructive
              dividerAfter
              onClick={onDelete}
            />
          </ul>
        </OverlayStackProvider>
      </PortalContainerProvider>
    );

    const rename = screen.getByRole("menuitem", { name: /Rename/ });
    expect(screen.getByTestId("rename-icon")).toBeDefined();
    expect(screen.getByText("Change the display name")).toBeDefined();
    expect(screen.getByText("F2")).toBeDefined();
    fireEvent.click(rename);
    expect(onRename).toHaveBeenCalledTimes(1);

    const radio = screen.getByRole("menuitemradio", { name: "Compact" });
    expect(radio.getAttribute("aria-checked")).toBe("true");
    expect(radio.getAttribute("data-selected")).toBe("");

    const checkbox = screen.getByRole("menuitemcheckbox", { name: /Show Grid/ });
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(checkbox.getAttribute("data-selected")).toBeNull();

    const locked = screen.getByRole("menuitem", { name: "Locked" });
    expect(locked.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(locked);
    expect(onDisabled).not.toHaveBeenCalled();

    const del = screen.getByRole("menuitem", { name: "Delete" });
    expect(del.className).toContain("nt-menu-item--error");
    expect(del.getAttribute("data-color")).toBe("error");
    fireEvent.click(del);
    expect(onDelete).toHaveBeenCalledTimes(1);

    // Both dividerBefore and dividerAfter rendered separators.
    expect(screen.getAllByRole("separator")).toHaveLength(2);
  });
});
