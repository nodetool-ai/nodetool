// @vitest-environment jsdom
import React, { createRef, useRef, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// jsdom 26 omits PointerEvent, which Base UI's useButton keyboard activation constructs.
if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
  (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = window.MouseEvent;
}
import {
  OVERLAY_STACK_BASE_Z_INDEX,
  OverlayStackProvider,
  PortalContainerProvider,
  ThemeNodetool,
  ThemeRoot,
  useOverlayRegistration,
  useOverlayStack
} from "../../index.js";
import { Dialog } from "../Dialog.js";
import { ConfirmDialog } from "../ConfirmDialog.js";
import { TabGroup, TabPanel } from "../TabGroup.js";
import { CollapsibleSection } from "../CollapsibleSection.js";
import { Collapse } from "../Collapse.js";
import { ScrollArea } from "../ScrollArea.js";
import { Popover } from "../Popover.js";
import { SPACING } from "../spacing.js";

afterEach(cleanup);

function NestedCustomOverlay({
  open,
  kind = "popover",
  onClose,
  children
}: {
  open: boolean;
  kind?: "popover" | "dialog" | "menu";
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const reg = useOverlayRegistration({
    open,
    kind,
    dismissOnEscape: true,
    onDismiss: () => onClose()
  });
  if (!open) {
    return null;
  }
  return (
    <div
      data-testid="nested-custom-overlay"
      style={{ zIndex: reg.zIndex }}
      onKeyDown={reg.onKeyDown}
    >
      {children}
    </div>
  );
}

describe("Wave 6A Base UI Dialog, ConfirmDialog, TabGroup, Collapsible, ScrollArea", () => {
  describe("Dialog", () => {
    it("renders with role=dialog, aria-modal=true, aria-labelledby, title, content, and actions", () => {
      const ref = createRef<HTMLDivElement>();
      const onClose = vi.fn();
      const onConfirm = vi.fn();

      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Dialog
            ref={ref}
            open
            onClose={onClose}
            title="Export project"
            onConfirm={onConfirm}
            confirmText="Export"
            cancelText="Cancel"
            maxWidth="md"
            fullWidth
            minWidth={360}
            className="custom-dialog"
          >
            <div>Export body</div>
          </Dialog>
        </ThemeRoot>
      );

      const dialog = screen.getByRole("dialog");
      expect(dialog).toBeDefined();
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      const labelledBy = dialog.getAttribute("aria-labelledby");
      expect(labelledBy).toBeTruthy();
      expect(document.getElementById(labelledBy!)?.textContent).toContain("Export project");
      expect(dialog.classList.contains("nt-dialog__popup--max-md")).toBe(true);
      expect(dialog.classList.contains("nt-dialog__popup--full-width")).toBe(true);
      expect((dialog as HTMLElement).style.outline).toBe("none");
      expect((dialog as HTMLElement).style.getPropertyValue("--nt-dialog-min-width")).toBe("360px");

      expect(ref.current).not.toBeNull();
      expect(ref.current!.classList.contains("nt-dialog")).toBe(true);
      expect(ref.current!.classList.contains("dialog")).toBe(true);
      expect(ref.current!.classList.contains("custom-dialog")).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Export" }));
      expect(onConfirm).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(onClose).toHaveBeenCalledWith({}, "escapeKeyDown");
    });

    it("does not render when closed and prefers content prop over children", () => {
      const { rerender } = render(
        <ThemeRoot theme={ThemeNodetool}>
          <Dialog open={false} onClose={vi.fn()} title="Hidden">
            <div>Hidden body</div>
          </Dialog>
        </ThemeRoot>
      );
      expect(screen.queryByRole("dialog")).toBeNull();

      rerender(
        <ThemeRoot theme={ThemeNodetool}>
          <Dialog
            open
            onClose={vi.fn()}
            title="Shown"
            content={<div>From content prop</div>}
          >
            <div>From children</div>
          </Dialog>
        </ThemeRoot>
      );
      expect(screen.getByText("From content prop")).toBeDefined();
      expect(screen.queryByText("From children")).toBeNull();
    });

    it("supports fullscreen variant and hideBackdrop", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Dialog open onClose={vi.fn()} title="Viewer" variant="fullscreen" hideBackdrop>
            <div>Media</div>
          </Dialog>
        </ThemeRoot>
      );
      const dialog = screen.getByRole("dialog");
      expect(dialog.classList.contains("nt-dialog__popup--fullscreen")).toBe(true);
      expect(document.querySelector(".nt-dialog__backdrop")).toBeNull();
    });

    it("mounts portals into PortalContainerProvider (direct element and lazy ref resolver)", () => {
      const host = document.createElement("div");
      document.body.appendChild(host);
      try {
        render(
          <ThemeRoot theme={ThemeNodetool} portalContainer={host}>
            <Dialog open container={undefined} onClose={vi.fn()} title="Portaled">
              <span>Inside custom host</span>
            </Dialog>
          </ThemeRoot>
        );
        expect(host.contains(screen.getByText("Inside custom host"))).toBe(true);
      } finally {
        host.remove();
      }

      function LazyPortalHarness() {
        const ref = useRef<HTMLDivElement | null>(null);
        const [open, setOpen] = useState(false);
        return (
          <PortalContainerProvider container={() => ref.current}>
            <div ref={ref} data-testid="lazy-host">
              <button type="button" onClick={() => setOpen(true)}>
                Open lazy
              </button>
              <Dialog open={open} onClose={() => setOpen(false)} title="Lazy">
                <span>Lazy body</span>
              </Dialog>
            </div>
          </PortalContainerProvider>
        );
      }

      render(
        <ThemeRoot theme={ThemeNodetool}>
          <LazyPortalHarness />
        </ThemeRoot>
      );
      fireEvent.click(screen.getByText("Open lazy"));
      expect(screen.getByTestId("lazy-host").contains(screen.getByText("Lazy body"))).toBe(true);
    });

    it("coordinates topmost-only Escape and cooperative focus handoff with a higher nested overlay", () => {
      const anchor = document.createElement("button");
      document.body.appendChild(anchor);
      const dismissed: string[] = [];
      let stack: ReturnType<typeof useOverlayStack> = null;

      function NestedOverlayFocusHarness() {
        stack = useOverlayStack();
        const [dialogOpen, setDialogOpen] = useState(true);
        const [nestedOpen, setNestedOpen] = useState(true);

        return (
          <Dialog
            open={dialogOpen}
            title="Parent Modal"
            onClose={() => {
              dismissed.push("dialog");
              setDialogOpen(false);
            }}
          >
            <button type="button" data-testid="dialog-trigger">
              Dialog button
            </button>
            <Popover
              open={nestedOpen}
              anchorEl={anchor}
              onClose={() => {
                dismissed.push("popover");
                setNestedOpen(false);
              }}
            >
              <input data-testid="popover-input" aria-label="Nested input" />
            </Popover>
          </Dialog>
        );
      }

      try {
        render(
          <ThemeRoot theme={ThemeNodetool}>
            <NestedOverlayFocusHarness />
          </ThemeRoot>
        );

        const entries = stack!.getEntries();
        expect(entries.map((e) => e.kind)).toEqual(["dialog", "popover"]);
        expect(entries[0].zIndex).toBeGreaterThanOrEqual(OVERLAY_STACK_BASE_Z_INDEX);
        expect(entries[1].zIndex).toBeGreaterThan(entries[0].zIndex);

        // Cooperative focus handoff: moving focus into the higher overlay keeps
        // the input focused and does not close the enclosing Dialog on focus-out.
        const nestedInput = screen.getByTestId("popover-input");
        nestedInput.focus();
        expect(document.activeElement).toBe(nestedInput);
        expect(dismissed).toEqual([]);
        expect(screen.getByRole("dialog", { name: "Parent Modal" })).toBeDefined();

        // First Escape dismisses only the topmost popover.
        fireEvent.keyDown(nestedInput, { key: "Escape" });
        expect(dismissed).toEqual(["popover"]);
        expect(screen.getByRole("dialog", { name: "Parent Modal" })).toBeDefined();

        // Second Escape dismisses the parent dialog.
        fireEvent.keyDown(document, { key: "Escape" });
        expect(dismissed).toEqual(["popover", "dialog"]);
        expect(screen.queryByRole("dialog", { name: "Parent Modal" })).toBeNull();
      } finally {
        anchor.remove();
      }
    });

    it("supports cooperative focus handoff to a sibling higher registered overlay outside the Dialog DOM", () => {
      const onDialogClose = vi.fn();
      const onNestedClose = vi.fn();

      function SiblingOverlayHarness() {
        const [nestedOpen, setNestedOpen] = useState(true);
        return (
          <>
            <Dialog open title="Base Dialog" onClose={onDialogClose}>
              <button type="button">Inside Base Dialog</button>
            </Dialog>
            <NestedCustomOverlay
              open={nestedOpen}
              kind="popover"
              onClose={() => {
                onNestedClose();
                setNestedOpen(false);
              }}
            >
              <input data-testid="external-overlay-input" />
            </NestedCustomOverlay>
          </>
        );
      }

      render(
        <OverlayStackProvider>
          <ThemeRoot theme={ThemeNodetool}>
            <SiblingOverlayHarness />
          </ThemeRoot>
        </OverlayStackProvider>
      );

      const externalInput = screen.getByTestId("external-overlay-input");
      externalInput.focus();
      expect(document.activeElement).toBe(externalInput);
      expect(onDialogClose).not.toHaveBeenCalled();

      fireEvent.keyDown(externalInput, { key: "Escape" });
      expect(onNestedClose).toHaveBeenCalledTimes(1);
      expect(onDialogClose).not.toHaveBeenCalled();

      fireEvent.keyDown(document, { key: "Escape" });
      expect(onDialogClose).toHaveBeenCalledTimes(1);
    });

    it("respects disableEscapeKeyDown and supports sx compatibility on root and paper", () => {
      const onClose = vi.fn();
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Dialog
            open
            onClose={onClose}
            title="Locked"
            disableEscapeKeyDown
            sx={{ opacity: 0.95 }}
            slotProps={{
              root: { "data-testid": "sx-dialog-root" } as Record<string, unknown>,
              paper: { sx: { padding: 1 } }
            }}
          >
            <div>Locked body</div>
          </Dialog>
        </ThemeRoot>
      );

      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByTestId("sx-dialog-root").className).toContain("MuiBox-root");
      expect(screen.getByRole("dialog").className).toContain("MuiBox-root");
    });
  });

  describe("ConfirmDialog", () => {
    it("confirms, closes, and posts notification, or cancels cleanly", () => {
      const onConfirm = vi.fn();
      const onClose = vi.fn();
      const notify = vi.fn();

      const { rerender } = render(
        <ThemeRoot theme={ThemeNodetool}>
          <ConfirmDialog
            open
            onClose={onClose}
            onConfirm={onConfirm}
            title="Delete item"
            content="Cannot be undone."
            confirmText="Delete"
            cancelText="Keep"
            destructive
            notify={notify}
            notificationMessage="Item deleted"
            notificationType="success"
            alert
          />
        </ThemeRoot>
      );

      expect(screen.getByRole("dialog")).toBeDefined();
      expect(screen.getByText("Delete item")).toBeDefined();
      expect(screen.getByText("Cannot be undone.")).toBeDefined();

      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith({
        content: "Item deleted",
        type: "success",
        alert: true
      });

      onConfirm.mockClear();
      onClose.mockClear();
      rerender(
        <ThemeRoot theme={ThemeNodetool}>
          <ConfirmDialog
            open
            onClose={onClose}
            onConfirm={onConfirm}
            title="Delete item"
            confirmText="Delete"
            cancelText="Keep"
          />
        </ThemeRoot>
      );

      fireEvent.click(screen.getByRole("button", { name: "Keep" }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onConfirm).not.toHaveBeenCalled();

      onClose.mockClear();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe("TabGroup and TabPanel", () => {
    const TABS = [
      { value: "params", label: "Params", count: 4 },
      { value: "io", label: "I/O", count: 0 },
      { value: "disabled", label: "Disabled", disabled: true },
      { value: "help", label: "Help" }
    ];

    it("renders tablist, tabs, counts, sizes, fullWidth, orientation, and handles click + onReselect", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const onReselect = vi.fn();

      const { rerender } = render(
        <TabGroup
          tabs={TABS}
          value="params"
          onChange={onChange}
          onReselect={onReselect}
          size="small"
          fullWidth
          aria-label="Inspector sections"
        />
      );

      const tablist = screen.getByRole("tablist", { name: "Inspector sections" });
      expect(tablist).toBeDefined();
      const allTabs = screen.getAllByRole("tab");
      expect(allTabs).toHaveLength(4);
      expect(allTabs[0].getAttribute("aria-selected")).toBe("true");
      expect(allTabs[0].textContent).toBe("Params4");
      expect(allTabs[1].textContent).toBe("I/O0");
      expect(allTabs[3].querySelector(".tab-group-count")).toBeNull();

      await user.click(allTabs[0]);
      expect(onReselect).toHaveBeenCalledWith("params");
      expect(onChange).not.toHaveBeenCalled();

      await user.click(allTabs[3]);
      expect(onChange).toHaveBeenCalledWith("help");

      rerender(
        <TabGroup
          tabs={TABS}
          value={false}
          orientation="vertical"
          onChange={onChange}
        />
      );
      expect(screen.getByRole("tablist").getAttribute("aria-orientation")).toBe("vertical");
      for (const tab of screen.getAllByRole("tab")) {
        expect(tab.getAttribute("aria-selected")).toBe("false");
      }
    });

    it("supports keyboard navigation with ArrowRight, ArrowLeft, Home, End, and Enter", async () => {
      const user = userEvent.setup();

      function ControlledTabs() {
        const [active, setActive] = useState("params");
        return (
          <>
            <TabGroup tabs={TABS} value={active} onChange={setActive} aria-label="Sections" />
            <TabPanel value="params" activeValue={active}>
              Params panel
            </TabPanel>
            <TabPanel value="io" activeValue={active}>
              IO panel
            </TabPanel>
            <TabPanel value="help" activeValue={active}>
              Help panel
            </TabPanel>
          </>
        );
      }

      render(<ControlledTabs />);
      const tabs = screen.getAllByRole("tab");
      tabs[0].focus();
      expect(document.activeElement).toBe(tabs[0]);
      expect(screen.getByRole("tabpanel").textContent).toBe("Params panel");

      await user.keyboard("{ArrowRight}");
      expect(document.activeElement).toBe(tabs[1]);
      await user.keyboard("{Enter}");
      expect(tabs[1].getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("tabpanel").textContent).toBe("IO panel");

      await user.keyboard("{End}");
      expect(document.activeElement).toBe(tabs[3]);
      await user.keyboard(" ");
      expect(tabs[3].getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("tabpanel").textContent).toBe("Help panel");

      await user.keyboard("{Home}");
      expect(document.activeElement).toBe(tabs[0]);
      await user.keyboard("{ArrowLeft}");
      expect(document.activeElement).toBe(tabs[3]);
    });
  });

  describe("CollapsibleSection and Collapse", () => {
    it("toggles uncontrolled and controlled CollapsibleSection via click and keyboard with aria-expanded", async () => {
      const user = userEvent.setup();
      const onToggle = vi.fn();

      const { unmount } = render(
        <CollapsibleSection title="Advanced" defaultOpen={false} onToggle={onToggle}>
          <div>Advanced content</div>
        </CollapsibleSection>
      );

      const trigger = screen.getByRole("button", { name: "Advanced" });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");

      await user.click(trigger);
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      expect(onToggle).toHaveBeenCalledWith(true);

      trigger.focus();
      await user.keyboard("{Enter}");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(onToggle).toHaveBeenCalledWith(false);

      unmount();
      onToggle.mockClear();
      const { rerender } = render(
        <CollapsibleSection
          title="Controlled"
          open={false}
          onToggle={onToggle}
          unmountOnExit
        >
          <div>Mounted only when open</div>
        </CollapsibleSection>
      );
      expect(screen.queryByText("Mounted only when open")).toBeNull();
      await user.click(screen.getByRole("button", { name: "Controlled" }));
      expect(onToggle).toHaveBeenCalledWith(true);

      rerender(
        <CollapsibleSection
          title="Controlled"
          open={true}
          onToggle={onToggle}
          unmountOnExit
        >
          <div>Mounted only when open</div>
        </CollapsibleSection>
      );
      expect(screen.getByText("Mounted only when open")).toBeDefined();
    });

    it("avoids nested button elements when title contains an action button", () => {
      const onAction = vi.fn();
      const onToggle = vi.fn();

      render(
        <CollapsibleSection
          defaultOpen
          onToggle={onToggle}
          title={
            <span>
              Section
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAction();
                }}
              >
                Add
              </button>
            </span>
          }
        >
          <div>Body</div>
        </CollapsibleSection>
      );

      const actionBtn = screen.getByRole("button", { name: "Add" });
      expect(actionBtn.closest("button")).toBe(actionBtn);
      expect(actionBtn.parentElement?.closest("button")).toBeNull();

      fireEvent.click(actionBtn);
      expect(onAction).toHaveBeenCalledTimes(1);
      expect(onToggle).not.toHaveBeenCalled();
    });

    it("supports Collapse with in/open, unmountOnExit, mountOnEnter, and timeout", () => {
      const { rerender } = render(
        <Collapse in={false} unmountOnExit timeout={150}>
          <div>Collapsible body</div>
        </Collapse>
      );
      expect(screen.queryByText("Collapsible body")).toBeNull();

      rerender(
        <Collapse in={true} unmountOnExit timeout={150}>
          <div>Collapsible body</div>
        </Collapse>
      );
      expect(screen.getByText("Collapsible body")).toBeDefined();
      const panel = document.querySelector(".nt-collapse__panel") as HTMLElement;
      expect(panel.style.getPropertyValue("--nt-collapse-duration")).toBe("150ms");
    });
  });

  describe("ScrollArea", () => {
    it("forwards ref to the scrollable viewport, fires onScroll, and applies direction, sizing, padding, and sx", () => {
      const ref = createRef<HTMLDivElement>();
      const onScroll = vi.fn();

      render(
        <ThemeRoot theme={ThemeNodetool}>
          <ScrollArea
            ref={ref}
            direction="both"
            thin
            autoHide
            fullHeight
            maxHeight={320}
            maxWidth="100%"
            padding={SPACING.md}
            role="region"
            aria-label="Timeline log"
            onScroll={onScroll}
            data-testid="scroll-root"
          >
            <div>Scrollable content</div>
          </ScrollArea>
        </ThemeRoot>
      );

      const root = screen.getByTestId("scroll-root") as HTMLElement;
      expect(root.classList.contains("nt-scroll-area")).toBe(true);
      expect(root.classList.contains("nt-scroll-area--full-height")).toBe(true);
      expect(root.classList.contains("nt-scroll-area--thin")).toBe(true);
      expect(root.classList.contains("nt-scroll-area--auto-hide")).toBe(true);
      expect(root.style.maxHeight).toBe("320px");
      expect(root.style.maxWidth).toBe("100%");

      const viewport = screen.getByRole("region", { name: "Timeline log" });
      expect(ref.current).toBe(viewport);
      expect(viewport.classList.contains("nt-scroll-area__viewport--both")).toBe(true);
      expect(viewport.classList.contains("nt-scroll-area__viewport--pad-md")).toBe(true);

      fireEvent.scroll(viewport);
      expect(onScroll).toHaveBeenCalledTimes(1);
    });

    it("supports orientation alias and sx compatibility", () => {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <ScrollArea
            orientation="horizontal"
            sx={{ flex: 1, minHeight: 0 }}
            data-testid="scroll-sx"
          >
            <div>Wide content</div>
          </ScrollArea>
        </ThemeRoot>
      );
      const root = screen.getByTestId("scroll-sx");
      expect(root.className).toContain("MuiBox-root");
      expect(root.querySelector(".nt-scroll-area__viewport--horizontal")).not.toBeNull();
    });
  });
});
