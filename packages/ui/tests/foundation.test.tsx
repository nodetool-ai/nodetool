// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React, { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Autocomplete,
  AutocompleteTagInput,
  CASCADE_LAYER_STATEMENT,
  ContextMenu,
  Dialog,
  EditorMenu,
  EditorMenuItem,
  MenuItemPrimitive,
  MobileBottomSheet,
  OVERLAY_STACK_BASE_Z_INDEX,
  OverlayStackProvider,
  Popover,
  PortalContainerProvider,
  SelectField,
  ThemeNodetool,
  ThemeRoot,
  Tooltip,
  generateLayersCss,
  generateStylesCss,
  generateTokensCss,
  useOverlayRegistration,
  useOverlayStack,
  usePortalContainer
} from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const repoRoot = resolve(pkgRoot, "../..");

afterEach(cleanup);

describe("Wave 0.5A token foundation & CSS assets", () => {
  it("keeps checked-in layers.css, tokens.css, and styles.css synchronized with tokenSource.ts", () => {
    const layersCss = readFileSync(join(pkgRoot, "src/layers.css"), "utf8");
    const tokensCss = readFileSync(join(pkgRoot, "src/tokens.css"), "utf8");
    const stylesCss = readFileSync(join(pkgRoot, "src/styles.css"), "utf8");

    expect(layersCss).toBe(generateLayersCss());
    expect(tokensCss).toBe(generateTokensCss());
    expect(stylesCss).toBe(generateStylesCss());

    // Canonical cascade order declared first in both layers.css and styles.css.
    expect(layersCss).toContain(CASCADE_LAYER_STATEMENT);
    const stylesFirstRule = stylesCss
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .trim()
      .split("\n")[0]
      ?.trim();
    expect(stylesFirstRule).toBe(CASCADE_LAYER_STATEMENT);

    // Key tokens and coexistence aliases present inside @layer nt.tokens.
    expect(tokensCss).toContain("@layer nt.tokens");
    expect(tokensCss).toContain("--rounded-md: 6px;");
    expect(tokensCss).toContain("--nt-focus-ring: 2px solid var(--nt-color-primary);");
    expect(tokensCss).toContain("--nt-color-divider: var(--palette-divider);");
    expect(tokensCss).toContain(".dark,");
    expect(tokensCss).toContain(":host(.dark) {");
    expect(tokensCss).toContain(".light,");
    expect(tokensCss).toContain(":host(.light) {");

    // Opt-in .nt-canvas-theme bridge and inheriting .nt-icon rule inside @layer nt.components.
    expect(stylesCss).toContain('@import "./styles/layoutText.css";');
    expect(stylesCss).toContain('@import "./styles/surfacesFeedback.css";');
    expect(stylesCss).toContain('@import "./styles/controlParts.css";');
    expect(stylesCss).toContain('@import "./styles/overlaysPop.css";');
    expect(stylesCss).toContain('@import "./styles/dialogsTabs.css";');
    expect(stylesCss).toContain('@import "./styles/interactiveControls.css";');
    expect(stylesCss).toContain('@import "./styles/selectControls.css";');
    expect(stylesCss).toContain('@import "./styles/formInputs.css";');
    expect(stylesCss).toContain('@import "./styles/actionButtons.css";');
    expect(stylesCss).toContain('@import "./styles/compositeSurfaces.css";');
    expect(stylesCss).toContain('@import "./styles/specializedMedia.css";');
    expect(stylesCss).toContain("@layer nt.components");
    expect(stylesCss).toContain(".nt-canvas-theme");
    expect(stylesCss).toContain("--nt-canvas-accent: var(--nt-color-primary);");
    expect(stylesCss).toContain("--nt-canvas-note-font-size: var(--nt-font-size-body);");
    expect(stylesCss).toContain("font-size: var(--nt-icon-size, 1em);");

    for (const rel of [
      "src/styles/layoutText.css",
      "src/styles/surfacesFeedback.css",
      "src/styles/controlParts.css",
      "src/styles/overlaysPop.css",
      "src/styles/dialogsTabs.css",
      "src/styles/interactiveControls.css",
      "src/styles/selectControls.css",
      "src/styles/formInputs.css",
      "src/styles/actionButtons.css",
      "src/styles/compositeSurfaces.css",
      "src/styles/specializedMedia.css"
    ]) {
      const sheet = readFileSync(join(pkgRoot, rel), "utf8");
      expect(sheet, `${rel} must wrap rules in @layer nt.components`).toContain("@layer nt.components");
      expect(sheet, `${rel} must not contain .Mui* selectors`).not.toMatch(/\.Mui[A-Z]/);
    }

    // .nt-text must not declare `color: inherit` (would override ancestor @layer mui color rules).
    const layoutTextCss = readFileSync(join(pkgRoot, "src/styles/layoutText.css"), "utf8");
    const ntTextRule = layoutTextCss.match(/\.nt-text\s*\{([^}]*)\}/);
    expect(ntTextRule).not.toBeNull();
    expect(ntTextRule?.[1] ?? "").not.toMatch(/\bcolor\s*:/);
  });

  it("copies .css files, emits .css.d.ts declarations, and prunes stale files via build-package-css.mjs", async () => {
    const { buildPackageCss } = (await import(
      pathToFileURL(join(repoRoot, "scripts/build-package-css.mjs")).href
    )) as {
      buildPackageCss: (opts: { cwd: string }) => Promise<{ copied: string[]; pruned: string[] }>;
    };

    const tempDir = await mkdtemp(join(tmpdir(), "nt-css-build-"));
    try {
      await mkdir(join(tempDir, "src/nested"), { recursive: true });
      await mkdir(join(tempDir, "dist/nested"), { recursive: true });
      await writeFile(join(tempDir, "src/styles.css"), "@layer nt.components { .nt-a { gap: 4px; } }\n");
      await writeFile(join(tempDir, "src/nested/part.css"), "@layer nt.components { .nt-b { gap: 8px; } }\n");
      await writeFile(join(tempDir, "dist/stale.css"), ".old {}");
      await writeFile(join(tempDir, "dist/stale.css.d.ts"), "export {};\n");

      const first = await buildPackageCss({ cwd: tempDir });
      expect(first.copied).toEqual(["nested/part.css", "styles.css"]);
      expect(first.pruned).toEqual(["stale.css", "stale.css.d.ts"]);
      expect(readFileSync(join(tempDir, "dist/styles.css"), "utf8")).toContain(".nt-a");
      expect(readFileSync(join(tempDir, "dist/styles.css.d.ts"), "utf8")).toBe("export {};\n");
      expect(readFileSync(join(tempDir, "dist/nested/part.css.d.ts"), "utf8")).toBe("export {};\n");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("ThemeRoot CSS layer and decoupled baseline", () => {
  it("mounts StyledEngineProvider enableCssLayer and places canonical @layer order before Emotion styles (UI-OPUS-1)", () => {
    render(
      <ThemeRoot theme={ThemeNodetool}>
        <Dialog open title="Layered" onClose={vi.fn()}>
          Layered content
        </Dialog>
      </ThemeRoot>
    );
    const headStyles = Array.from(document.head.querySelectorAll("style"));
    expect(headStyles.length).toBeGreaterThan(0);
    expect(headStyles[0].getAttribute("data-nodetool-layers")).toBe("true");
    expect(headStyles[0].textContent).toBe(CASCADE_LAYER_STATEMENT);

    const styleTexts = headStyles.map((el) => el.textContent ?? "").join("\n");
    expect(styleTexts).toContain("@layer mui");
  });

  it("preserves --rounded-* custom properties when injectGlobalBaseline={false}", () => {
    render(
      <ThemeRoot theme={ThemeNodetool} injectGlobalBaseline={false}>
        <div data-testid="no-baseline-child">Child</div>
      </ThemeRoot>
    );
    expect(screen.getByTestId("no-baseline-child")).toBeDefined();
    const styleTexts = Array.from(document.head.querySelectorAll("style"))
      .map((el) => el.textContent ?? "")
      .join("\n");
    expect(styleTexts).toContain("--rounded-md");
    expect(styleTexts).toContain("--rounded-dialog");
  });
});

describe("PortalContainerProvider", () => {
  it("defaults to document.body and redirects Dialog, Popover, ContextMenu, EditorMenu, and Tooltip portals", () => {
    let defaultTarget: HTMLElement | null = null;
    function DefaultProbe() {
      defaultTarget = usePortalContainer();
      return null;
    }
    render(<DefaultProbe />);
    expect(defaultTarget).toBe(document.body);

    const customHost = document.createElement("div");
    customHost.dataset.testid = "fullscreen-host";
    document.body.appendChild(customHost);
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);

    try {
      render(
        <ThemeRoot theme={ThemeNodetool} portalContainer={customHost}>
          <Dialog open title="In Host" onClose={vi.fn()}>
            <span>Dialog body</span>
          </Dialog>
          <Popover open anchorEl={anchor} onClose={vi.fn()}>
            <span>Popover body</span>
          </Popover>
          <ContextMenu open anchorEl={anchor} onClose={vi.fn()}>
            <MenuItemPrimitive label="Context action" />
          </ContextMenu>
          <EditorMenu open anchorEl={anchor} onClose={vi.fn()}>
            <EditorMenuItem>Editor action</EditorMenuItem>
          </EditorMenu>
          <Tooltip open title="Tooltip body">
            <button type="button">Trigger</button>
          </Tooltip>
        </ThemeRoot>
      );

      expect(customHost.contains(screen.getByText("Dialog body"))).toBe(true);
      expect(customHost.contains(screen.getByText("Popover body"))).toBe(true);
      expect(customHost.contains(screen.getByText("Context action"))).toBe(true);
      expect(customHost.contains(screen.getByText("Editor action"))).toBe(true);
      expect(customHost.contains(screen.getByText("Tooltip body"))).toBe(true);
    } finally {
      customHost.remove();
      anchor.remove();
    }
  });
});

describe("OverlayStackProvider", () => {
  it("assigns monotonic LIFO z-indices starting at 20100 and dismisses only the topmost overlay on Escape", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);

    const dismissed: string[] = [];
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function NestedOverlayHarness() {
      const [dialogOpen, setDialogOpen] = useState(true);
      const [popoverOpen, setPopoverOpen] = useState(true);
      const [tooltipOpen, setTooltipOpen] = useState(true);
      observedStack = useOverlayStack();

      return (
        <Dialog
          open={dialogOpen}
          title="Parent Dialog"
          onClose={() => {
            dismissed.push("dialog");
            setDialogOpen(false);
          }}
        >
          <span>Parent content</span>
          <Popover
            open={popoverOpen}
            anchorEl={anchor}
            onClose={() => {
              dismissed.push("popover");
              setPopoverOpen(false);
            }}
          >
            <span>Child popover</span>
            <Tooltip
              open={tooltipOpen}
              title="Inner tooltip"
              onClose={() => {
                dismissed.push("tooltip");
                setTooltipOpen(false);
              }}
            >
              <button type="button">Info</button>
            </Tooltip>
          </Popover>
        </Dialog>
      );
    }

    try {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <NestedOverlayHarness />
        </ThemeRoot>
      );

      expect(observedStack).not.toBeNull();
      const entries = observedStack!.getEntries();
      expect(entries.map((e) => e.kind)).toEqual(["dialog", "popover", "tooltip"]);
      expect(entries[0].zIndex).toBe(OVERLAY_STACK_BASE_Z_INDEX);
      expect(entries[0].zIndex).toBeGreaterThanOrEqual(20100);
      expect(entries[1].zIndex).toBe(entries[0].zIndex + 1);
      expect(entries[2].zIndex).toBe(entries[1].zIndex + 1);

      // 1st Escape dismisses ONLY the topmost tooltip.
      fireEvent.keyDown(document, { key: "Escape" });
      expect(dismissed).toEqual(["tooltip"]);
      expect(observedStack!.getEntries().map((e) => e.kind)).toEqual(["dialog", "popover"]);

      // 2nd Escape dismisses ONLY the popover; parent dialog stays open.
      fireEvent.keyDown(document, { key: "Escape" });
      expect(dismissed).toEqual(["tooltip", "popover"]);
      expect(observedStack!.getEntries().map((e) => e.kind)).toEqual(["dialog"]);

      // 3rd Escape dismisses the parent dialog.
      fireEvent.keyDown(document, { key: "Escape" });
      expect(dismissed).toEqual(["tooltip", "popover", "dialog"]);
      expect(observedStack!.getEntries()).toHaveLength(0);
    } finally {
      anchor.remove();
    }
  });

  it("falls back gracefully when primitives or hooks mount without OverlayStackProvider", () => {
    let regResult: ReturnType<typeof useOverlayRegistration> | null = null;
    function UnmanagedProbe() {
      regResult = useOverlayRegistration({ open: true, kind: "custom" });
      return null;
    }
    render(<UnmanagedProbe />);
    expect(regResult).toMatchObject({ managed: false, zIndex: undefined, isTopmost: true });

    const onClose = vi.fn();
    render(
      <PortalContainerProvider>
        <OverlayStackProvider baseZIndex={20500}>
          <CustomManagedOverlay onDismiss={onClose} />
        </OverlayStackProvider>
      </PortalContainerProvider>
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith("escape");
  });

  it("lets inner controls consume Escape via preventDefault/stopPropagation without closing enclosing Dialog (F1)", () => {
    const onDialogClose = vi.fn();
    render(
      <ThemeRoot theme={ThemeNodetool}>
        <Dialog open title="Inner Escape" onClose={onDialogClose}>
          <input
            data-testid="prevent-input"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
              }
            }}
          />
          <input
            data-testid="stop-input"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
              }
            }}
          />
        </Dialog>
      </ThemeRoot>
    );

    const preventInput = screen.getByTestId("prevent-input");
    const stopInput = screen.getByTestId("stop-input");

    fireEvent.keyDown(preventInput, { key: "Escape" });
    fireEvent.keyDown(stopInput, { key: "Escape" });
    expect(onDialogClose).not.toHaveBeenCalled();

    // Unhandled Escape on document still closes the Dialog.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDialogClose).toHaveBeenCalledTimes(1);
  });

  it("preserves stack order and zIndex when toggling dismissOnEscape on a lower overlay (F2)", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function ToggleEscapeHarness({ disableDialogEscape }: { disableDialogEscape: boolean }) {
      observedStack = useOverlayStack();
      return (
        <Dialog
          open
          title="Lower Dialog"
          disableEscapeKeyDown={disableDialogEscape}
          onClose={vi.fn()}
        >
          <Popover open anchorEl={anchor} onClose={vi.fn()}>
            <span>Upper Popover</span>
          </Popover>
        </Dialog>
      );
    }

    try {
      const { rerender } = render(
        <ThemeRoot theme={ThemeNodetool}>
          <ToggleEscapeHarness disableDialogEscape={false} />
        </ThemeRoot>
      );

      const before = observedStack!.getEntries();
      expect(before.map((e) => e.kind)).toEqual(["dialog", "popover"]);
      const dialogZ = before[0].zIndex;
      const popoverZ = before[1].zIndex;

      rerender(
        <ThemeRoot theme={ThemeNodetool}>
          <ToggleEscapeHarness disableDialogEscape={true} />
        </ThemeRoot>
      );

      const after = observedStack!.getEntries();
      expect(after.map((e) => e.kind)).toEqual(["dialog", "popover"]);
      expect(after[0].zIndex).toBe(dialogZ);
      expect(after[1].zIndex).toBe(popoverZ);
      expect(after[0].dismissOnEscape).toBe(false);
    } finally {
      anchor.remove();
    }
  });

  it("does not let empty-title or controlled-without-onClose tooltips block Dialog Escape (F3)", () => {
    const onDialogCloseEmpty = vi.fn();
    const { unmount } = render(
      <ThemeRoot theme={ThemeNodetool}>
        <Dialog open title="With Empty Tooltip" onClose={onDialogCloseEmpty}>
          <Tooltip open title="">
            <button type="button">Empty</button>
          </Tooltip>
        </Dialog>
      </ThemeRoot>
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDialogCloseEmpty).toHaveBeenCalledTimes(1);
    unmount();

    const onDialogCloseControlled = vi.fn();
    render(
      <ThemeRoot theme={ThemeNodetool}>
        <Dialog open title="With Controlled Tooltip" onClose={onDialogCloseControlled}>
          <Tooltip open title="Static hint">
            <button type="button">Pinned</button>
          </Tooltip>
        </Dialog>
      </ThemeRoot>
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDialogCloseControlled).toHaveBeenCalledTimes(1);
  });

  it("preserves PortalContainerProvider target even when caller forwards container={undefined} (F4)", () => {
    const customHost = document.createElement("div");
    document.body.appendChild(customHost);
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    try {
      render(
        <ThemeRoot theme={ThemeNodetool} portalContainer={customHost}>
          <Dialog open container={undefined} title="Explicit Undefined" onClose={vi.fn()}>
            <span>Dialog in host</span>
          </Dialog>
          <Popover open container={undefined} anchorEl={anchor} onClose={vi.fn()}>
            <span>Popover in host</span>
          </Popover>
          <ContextMenu open container={undefined} anchorEl={anchor} onClose={vi.fn()}>
            <MenuItemPrimitive label="Context in host" />
          </ContextMenu>
          <EditorMenu open container={undefined} anchorEl={anchor} onClose={vi.fn()}>
            <EditorMenuItem>Editor in host</EditorMenuItem>
          </EditorMenu>
        </ThemeRoot>
      );
      expect(customHost.contains(screen.getByText("Dialog in host"))).toBe(true);
      expect(customHost.contains(screen.getByText("Popover in host"))).toBe(true);
      expect(customHost.contains(screen.getByText("Context in host"))).toBe(true);
      expect(customHost.contains(screen.getByText("Editor in host"))).toBe(true);
    } finally {
      customHost.remove();
      anchor.remove();
    }
  });
});

function CustomManagedOverlay({ onDismiss }: { onDismiss: (reason: "escape") => void }) {
  const reg = useOverlayRegistration({
    open: true,
    kind: "custom",
    dismissOnEscape: true,
    onDismiss
  });
  return <div data-testid="custom-overlay" data-z={reg.zIndex} />;
}

describe("UI-OPUS overlay, menu keyboard, portal ref, and performance regressions", () => {
  it("preserves MenuList keyboard focus, ArrowDown navigation, and typeahead in ContextMenu and EditorMenu (UI-OPUS-2)", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    try {
      const { unmount } = render(
        <ThemeRoot theme={ThemeNodetool}>
          <ContextMenu open anchorEl={anchor} onClose={vi.fn()}>
            <MenuItemPrimitive label="Alpha" />
            <MenuItemPrimitive label="Beta" />
            <MenuItemPrimitive label="Gamma" />
          </ContextMenu>
        </ThemeRoot>
      );

      const items = screen.getAllByRole("menuitem");
      expect(items).toHaveLength(3);
      expect(items[0].getAttribute("tabindex")).toBe("0");
      expect(document.activeElement).toBe(items[0]);

      fireEvent.keyDown(items[0], { key: "ArrowDown" });
      expect(document.activeElement).toBe(items[1]);

      fireEvent.keyDown(items[1], { key: "g" });
      expect(document.activeElement).toBe(items[2]);
      unmount();

      render(
        <ThemeRoot theme={ThemeNodetool}>
          <EditorMenu open anchorEl={anchor} onClose={vi.fn()}>
            <EditorMenuItem>Cut</EditorMenuItem>
            <EditorMenuItem>Duplicate</EditorMenuItem>
            <EditorMenuItem>Remove</EditorMenuItem>
          </EditorMenu>
        </ThemeRoot>
      );

      const editorItems = screen.getAllByRole("menuitem");
      expect(editorItems[0].getAttribute("tabindex")).toBe("0");
      expect(document.activeElement).toBe(editorItems[0]);

      fireEvent.keyDown(editorItems[0], { key: "ArrowDown" });
      expect(document.activeElement).toBe(editorItems[1]);

      fireEvent.keyDown(editorItems[1], { key: "r" });
      expect(document.activeElement).toBe(editorItems[2]);
    } finally {
      anchor.remove();
    }
  });

  it("registers Autocomplete, SelectField, and MobileBottomSheet above open Dialog and respects PortalContainer (UI-OPUS-3)", () => {
    const customHost = document.createElement("div");
    document.body.appendChild(customHost);
    const onSelectAutocomplete = vi.fn();
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function DialogWithControls() {
      observedStack = useOverlayStack();
      const [sheetOpen, setSheetOpen] = useState(true);
      return (
        <Dialog open title="Controls Dialog" onClose={vi.fn()}>
          <Autocomplete
            open
            options={[
              { label: "First choice", value: "first" },
              { label: "Second choice", value: "second" }
            ]}
            onChange={(_e, val) => onSelectAutocomplete(val)}
            placeholder="Pick one"
          />
          <SelectField
            open
            label="Mode"
            value="a"
            onChange={vi.fn()}
            options={[
              { value: "a", label: "Mode A" },
              { value: "b", label: "Mode B" }
            ]}
          />
          <MobileBottomSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title="Sheet">
            <span>Sheet body</span>
          </MobileBottomSheet>
        </Dialog>
      );
    }

    try {
      render(
        <ThemeRoot theme={ThemeNodetool} portalContainer={customHost}>
          <DialogWithControls />
        </ThemeRoot>
      );

      const entries = observedStack!.getEntries();
      const dialogEntry = entries.find((e) => e.kind === "dialog");
      const autocompleteEntry = entries.find((e) => e.kind === "popover");
      const selectEntry = entries.find((e) => e.kind === "menu");
      const sheetEntry = entries.find((e) => e.kind === "sheet");

      expect(dialogEntry).toBeDefined();
      expect(autocompleteEntry).toBeDefined();
      expect(selectEntry).toBeDefined();
      expect(sheetEntry).toBeDefined();
      expect(autocompleteEntry!.zIndex).toBeGreaterThan(dialogEntry!.zIndex);
      expect(selectEntry!.zIndex).toBeGreaterThan(dialogEntry!.zIndex);
      expect(sheetEntry!.zIndex).toBeGreaterThan(dialogEntry!.zIndex);

      const option = screen.getByText("Second choice");
      expect(customHost.contains(option)).toBe(true);
      expect(customHost.contains(screen.getByText("Sheet body"))).toBe(true);
      fireEvent.click(option);
      expect(onSelectAutocomplete).toHaveBeenCalledWith({
        label: "Second choice",
        value: "second"
      });
    } finally {
      customHost.remove();
    }
  });

  it("stops Escape propagation at overlay root so React ancestors never receive Escape (UI-OPUS-4)", () => {
    const ancestorEscape = vi.fn();
    const dialogClose = vi.fn();

    render(
      <div
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            ancestorEscape();
          }
        }}
      >
        <ThemeRoot theme={ThemeNodetool}>
          <Dialog open title="Portal Escape" onClose={dialogClose}>
            <button type="button" data-testid="inside-dialog-btn">
              Inside
            </button>
          </Dialog>
        </ThemeRoot>
      </div>
    );

    fireEvent.keyDown(screen.getByTestId("inside-dialog-btn"), { key: "Escape" });
    expect(dialogClose).toHaveBeenCalledTimes(1);
    expect(ancestorEscape).not.toHaveBeenCalled();
  });

  it("keeps Dialog as topmost modal when a Tooltip is open inside it (UI-OPUS-5)", () => {
    let observedStack: ReturnType<typeof useOverlayStack> = null;
    function DialogWithTooltip() {
      observedStack = useOverlayStack();
      return (
        <Dialog open title="Modal Focus" onClose={vi.fn()}>
          <Tooltip open title="Tooltip hint" onClose={vi.fn()}>
            <button type="button">Hover me</button>
          </Tooltip>
        </Dialog>
      );
    }

    render(
      <ThemeRoot theme={ThemeNodetool}>
        <DialogWithTooltip />
      </ThemeRoot>
    );

    const entries = observedStack!.getEntries();
    const dialogEntry = entries.find((e) => e.kind === "dialog");
    const tooltipEntry = entries.find((e) => e.kind === "tooltip");
    expect(dialogEntry).toBeDefined();
    expect(tooltipEntry).toBeDefined();
    expect(observedStack!.isTopmost(tooltipEntry!.id)).toBe(true);
    expect(observedStack!.isTopmostModal(dialogEntry!.id)).toBe(true);
  });

  it("ignores Escape during IME composition (UI-OPUS-6)", () => {
    const onDialogClose = vi.fn();
    render(
      <ThemeRoot theme={ThemeNodetool}>
        <Dialog open title="IME Guard" onClose={onDialogClose}>
          <input data-testid="ime-input" />
        </Dialog>
      </ThemeRoot>
    );

    const input = screen.getByTestId("ime-input");
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    fireEvent.keyDown(document, { key: "Escape", isComposing: true });
    fireEvent.keyDown(document, { key: "Escape", keyCode: 229 });
    expect(onDialogClose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onDialogClose).toHaveBeenCalledTimes(1);
  });

  it("retains managed z-index during exit transition while removing Escape ownership immediately (UI-OPUS-10)", () => {
    let observedStack: ReturnType<typeof useOverlayStack> = null;
    const onClose = vi.fn();

    function ExitHarness({ open }: { open: boolean }) {
      observedStack = useOverlayStack();
      return (
        <Dialog
          open={open}
          title="Exiting"
          onClose={onClose}
          slotProps={{ root: { "data-testid": "exiting-dialog-root" } as Record<string, unknown> }}
        >
          <span>Body</span>
        </Dialog>
      );
    }

    const { rerender } = render(
      <ThemeRoot theme={ThemeNodetool}>
        <ExitHarness open={true} />
      </ThemeRoot>
    );

    const rootEl = screen.getByTestId("exiting-dialog-root");
    const openZ = rootEl.style.zIndex;
    expect(Number(openZ)).toBeGreaterThanOrEqual(OVERLAY_STACK_BASE_Z_INDEX);
    expect(observedStack!.getEntries()).toHaveLength(1);

    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <ExitHarness open={false} />
      </ThemeRoot>
    );

    // Immediately removed as Escape target, but zIndex is retained while mounted/exiting.
    expect(observedStack!.getEntries()).toHaveLength(0);
    if (document.body.contains(rootEl)) {
      expect(rootEl.style.zIndex).toBe(openZ);
    }
  });

  it("does not re-render closed overlays when unrelated overlays open or close (UI-OPUS-11)", () => {
    let closedRenderCount = 0;

    function ClosedTooltipObserver() {
      closedRenderCount += 1;
      useOverlayRegistration({ open: false, kind: "tooltip" });
      return null;
    }

    function ChurnHarness({ open }: { open: boolean }) {
      return (
        <>
          <ClosedTooltipObserver />
          <Dialog open={open} title="Active" onClose={vi.fn()}>
            <span>Open</span>
          </Dialog>
        </>
      );
    }

    const { rerender } = render(
      <ThemeRoot theme={ThemeNodetool}>
        <ChurnHarness open={false} />
      </ThemeRoot>
    );
    expect(closedRenderCount).toBe(1);

    // Opening and closing an unrelated sibling overlay via state inside a sibling must not trigger ClosedTooltipObserver.
    function SiblingToggle() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen((v) => !v)}>
            toggle-sibling
          </button>
          <Dialog open={open} title="Sibling" onClose={() => setOpen(false)}>
            <span>Sibling dialog</span>
          </Dialog>
        </>
      );
    }

    closedRenderCount = 0;
    rerender(
      <ThemeRoot theme={ThemeNodetool}>
        <ClosedTooltipObserver />
        <SiblingToggle />
      </ThemeRoot>
    );
    const baseline = closedRenderCount;
    fireEvent.click(screen.getByText("toggle-sibling"));
    fireEvent.click(screen.getByText("toggle-sibling"));
    expect(closedRenderCount).toBe(baseline);
  });

  it("applies coordinator z-index after caller style.zIndex (UI-OPUS-12)", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    try {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <Popover
            open
            anchorEl={anchor}
            onClose={vi.fn()}
            slotProps={{
              root: {
                "data-testid": "z-override-popover",
                style: { zIndex: 5 }
              } as Record<string, unknown>
            }}
          >
            <span>Managed z-index wins</span>
          </Popover>
        </ThemeRoot>
      );

      const rootEl = screen.getByTestId("z-override-popover");
      expect(Number(rootEl.style.zIndex)).toBeGreaterThanOrEqual(OVERLAY_STACK_BASE_Z_INDEX);
    } finally {
      anchor.remove();
    }
  });

  it("resolves ref-based portal container functions lazily after mount instead of falling back to body (UI-OPUS-17)", () => {
    function LazyRefHost() {
      const hostRef = useRef<HTMLDivElement | null>(null);
      const [open, setOpen] = useState(false);
      return (
        <PortalContainerProvider container={() => hostRef.current}>
          <div ref={hostRef} data-testid="lazy-portal-host">
            <button type="button" onClick={() => setOpen(true)}>
              open-lazy-dialog
            </button>
            <Dialog open={open} title="Lazy Portal" onClose={() => setOpen(false)}>
              <span>Inside lazy ref host</span>
            </Dialog>
          </div>
        </PortalContainerProvider>
      );
    }

    render(
      <ThemeRoot theme={ThemeNodetool}>
        <LazyRefHost />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByText("open-lazy-dialog"));
    const host = screen.getByTestId("lazy-portal-host");
    expect(host.contains(screen.getByText("Inside lazy ref host"))).toBe(true);
  });

  it("unmounts a closed Tooltip from the DOM after exit completes without clobbering Popper onExited (F1)", async () => {
    function ControlledTooltip({ open }: { open: boolean }) {
      return (
        <ThemeRoot theme={ThemeNodetool}>
          <Tooltip open={open} title="Transient tip" slotProps={{ transition: { timeout: 0 } }}>
            <button type="button">Target</button>
          </Tooltip>
        </ThemeRoot>
      );
    }

    const { rerender } = render(<ControlledTooltip open={true} />);
    expect(screen.getByRole("tooltip")).toBeDefined();

    rerender(<ControlledTooltip open={false} />);
    await vi.waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  it("registers AutocompleteTagInput popper above open Dialog and inside PortalContainer (UI-OPUS-3)", () => {
    const customHost = document.createElement("div");
    document.body.appendChild(customHost);
    let observedStack: ReturnType<typeof useOverlayStack> = null;

    function TagInputDialog() {
      observedStack = useOverlayStack();
      const [tags, setTags] = useState<string[]>([]);
      return (
        <Dialog open title="Tags Dialog" onClose={vi.fn()}>
          <AutocompleteTagInput
            label="Tags"
            value={tags}
            onChange={setTags}
            suggestions={["alpha", "beta"]}
          />
        </Dialog>
      );
    }

    try {
      render(
        <ThemeRoot theme={ThemeNodetool} portalContainer={customHost}>
          <TagInputDialog />
        </ThemeRoot>
      );
      const input = screen.getByLabelText("Tags");
      fireEvent.mouseDown(input);
      fireEvent.click(input);

      const option = screen.getByText("alpha");
      expect(customHost.contains(option)).toBe(true);
      const entries = observedStack!.getEntries();
      const dialogEntry = entries.find((e) => e.kind === "dialog");
      const popperEntry = entries.find((e) => e.kind === "popover");
      expect(dialogEntry).toBeDefined();
      expect(popperEntry).toBeDefined();
      expect(popperEntry!.zIndex).toBeGreaterThan(dialogEntry!.zIndex);
    } finally {
      customHost.remove();
    }
  });

  it("preserves caller top-level onKeyDown on EditorMenu, ContextMenu, and Popover (UI-OPUS2-2)", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    const onContextKey = vi.fn();
    const onEditorKey = vi.fn();
    const onPopoverKey = vi.fn();

    try {
      render(
        <ThemeRoot theme={ThemeNodetool}>
          <ContextMenu open anchorEl={anchor} onClose={vi.fn()} onKeyDown={onContextKey}>
            <MenuItemPrimitive label="Context item" />
          </ContextMenu>
          <EditorMenu open anchorEl={anchor} onClose={vi.fn()} onKeyDown={onEditorKey}>
            <EditorMenuItem>Editor item</EditorMenuItem>
          </EditorMenu>
          <Popover open anchorEl={anchor} onClose={vi.fn()} onKeyDown={onPopoverKey}>
            <button type="button">Popover item</button>
          </Popover>
        </ThemeRoot>
      );

      fireEvent.keyDown(screen.getByText("Context item"), { key: "a" });
      fireEvent.keyDown(screen.getByText("Editor item"), { key: "b" });
      fireEvent.keyDown(screen.getByText("Popover item"), { key: "c" });

      expect(onContextKey).toHaveBeenCalledTimes(1);
      expect(onEditorKey).toHaveBeenCalledTimes(1);
      expect(onPopoverKey).toHaveBeenCalledTimes(1);
    } finally {
      anchor.remove();
    }
  });

  it("preserves top-level Dialog onKeyDown, enforces managed zIndex over style.zIndex, and stops ancestor Escape with open Tooltip (UI-OPUS2-4, UI-OPUS-4, UI-OPUS-12)", () => {
    const ancestorEscape = vi.fn();
    const dialogKeyDown = vi.fn();
    const dialogClose = vi.fn();
    const tooltipClose = vi.fn();

    render(
      <div
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            ancestorEscape();
          }
        }}
      >
        <ThemeRoot theme={ThemeNodetool}>
          <Dialog
            open
            title="Top Props"
            onClose={dialogClose}
            onKeyDown={dialogKeyDown}
            style={{ zIndex: 7 }}
            slotProps={{ root: { "data-testid": "top-props-dialog-root" } as Record<string, unknown> }}
          >
            <Tooltip open title="Inside tip" onClose={tooltipClose}>
              <button type="button" data-testid="dialog-inner-btn">
                Action
              </button>
            </Tooltip>
          </Dialog>
        </ThemeRoot>
      </div>
    );

    const rootEl = screen.getByTestId("top-props-dialog-root");
    expect(Number(rootEl.style.zIndex)).toBeGreaterThanOrEqual(OVERLAY_STACK_BASE_Z_INDEX);

    // 1st Escape with Tooltip open inside Dialog: dismisses ONLY tooltip, invokes Dialog onKeyDown, and stops ancestor Escape.
    fireEvent.keyDown(screen.getByTestId("dialog-inner-btn"), { key: "Escape" });
    expect(dialogKeyDown).toHaveBeenCalledTimes(1);
    expect(tooltipClose).toHaveBeenCalledTimes(1);
    expect(dialogClose).not.toHaveBeenCalled();
    expect(ancestorEscape).not.toHaveBeenCalled();
  });

  it("retains Tooltip managed zIndex across re-renders during exit transition (UI-OPUS2-3)", () => {
    function ExitingTooltipHarness({ open, label }: { open: boolean; label: string }) {
      return (
        <ThemeRoot theme={ThemeNodetool}>
          <Tooltip
            open={open}
            title={label}
            slotProps={{
              popper: { "data-testid": "exiting-tip-popper" } as Record<string, unknown>,
              transition: { timeout: 500 }
            }}
          >
            <button type="button">Hover</button>
          </Tooltip>
        </ThemeRoot>
      );
    }

    const { rerender } = render(<ExitingTooltipHarness open={true} label="First" />);
    const popper = screen.getByTestId("exiting-tip-popper");
    const openZ = popper.style.zIndex;
    expect(Number(openZ)).toBeGreaterThanOrEqual(OVERLAY_STACK_BASE_Z_INDEX);

    // Start exit, then trigger a re-render while still mounted/exiting.
    rerender(<ExitingTooltipHarness open={false} label="First" />);
    rerender(<ExitingTooltipHarness open={false} label="Updated during exit" />);
    if (document.body.contains(popper)) {
      expect(popper.style.zIndex).toBe(openZ);
    }
  });
});
