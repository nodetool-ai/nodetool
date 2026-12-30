// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AudioPlayback,
  BatchedColorInput,
  CheckerDropzone,
  ColorSwatch,
  CurveEditor,
  DockDropOverlay,
  DockTabStrip,
  DocumentListPanel,
  DropZone,
  DropZoneOverlay,
  EditorUiProvider,
  Fader,
  FloatingToolbar,
  GradientEditor,
  HoverVideoPreview,
  InspectorSection,
  Knob,
  LabeledToggle,
  LevelMeter,
  MagicGenerationFill,
  MediaAspectRatioMenu,
  MediaControlChip,
  MediaOptionMenu,
  MobileBottomSheet,
  PresetCard,
  PresetPicker,
  ResizeHandle,
  ResponsiveImage,
  ScrollArea,
  ThemeRoot,
  VideoPlayer,
  asResolvedMediaUrl,
  type ResolvedMediaUrl,
  useEditorScope
} from "../../index.js";
import { EditorActivationCover } from "../../editor_ui/index.js";

function mustMediaUrl(url: string): ResolvedMediaUrl {
  const resolved = asResolvedMediaUrl(url);
  if (!resolved) {
    throw new Error(`Invalid test URL: ${url}`);
  }
  return resolved;
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function hasAnyEmotionClass(root: Element): boolean {
  const nodes = [root, ...Array.from(root.querySelectorAll("*"))];
  return nodes.some((el) =>
    typeof el.className === "string" && /\bcss-[a-z0-9]+/i.test(el.className)
  );
}

describe("Wave 6B Part 4 specialized, media, dock, and editor primitives", () => {
  it("renders fast-path specialized & media primitives without Emotion css-* classes", () => {
    const { container } = render(
      <ThemeRoot>
        <AudioPlayback src={mustMediaUrl("https://example.com/a.mp3")} label="Clip audio" />
        <BatchedColorInput value="#ff0000" onChange={vi.fn()} ariaLabel="Tint color" />
        <CheckerDropzone message="Drop image" />
        <ColorSwatch color="#00ff00" selected onClick={vi.fn()} />
        <DockDropOverlay zone="left" />
        <DockTabStrip
          tabs={[
            { id: "a", label: "Alpha" },
            { id: "b", label: "Beta" }
          ]}
          activeId="a"
          ariaLabel="Dock tabs"
          onActivate={vi.fn()}
          onClose={vi.fn()}
        />
        <DropZone>
          <span>Body</span>
        </DropZone>
        <DropZoneOverlay label="Drop here" />
        <Fader value={0.5} min={0} max={1} label="Gain" onChange={vi.fn()} />
        <FloatingToolbar aria-label="Toolbar">
          <button type="button">Action</button>
        </FloatingToolbar>
        <HoverVideoPreview src={mustMediaUrl("https://example.com/v.mp4")} />
        <InspectorSection title="Transform" checked onCheckedChange={vi.fn()} meta="#fff">
          <span>Row</span>
        </InspectorSection>
        <Knob value={0.5} min={0} max={1} label="Pan" caption="Pan" onChange={vi.fn()} />
        <LabeledToggle isOpen={false} onToggle={vi.fn()} label="Details" />
        <LevelMeter read={() => [0.2, 0.3]} active={false} label="Meter" />
        <MagicGenerationFill framed data-testid="magic-fill" />
        <MediaControlChip label="16:9" active />
        <ResizeHandle orientation="vertical" value={200} min={100} max={400} onResize={vi.fn()} ariaLabel="Resize" />
        <ResponsiveImage src={mustMediaUrl("https://example.com/img.png")} alt="Preview" showSkeleton />
        <VideoPlayer src={mustMediaUrl("https://example.com/v.mp4")} label="Demo video" prominentPlay />
        <EditorActivationCover onActivate={vi.fn()} />
      </ThemeRoot>
    );

    expect(hasAnyEmotionClass(container)).toBe(false);
    expect(container.querySelector(".nt-audio-playback")).not.toBeNull();
    expect(container.querySelector(".nt-color-input")).not.toBeNull();
    expect(container.querySelector(".nt-checker-dropzone")).not.toBeNull();
    expect(container.querySelector(".nt-color-swatch")).not.toBeNull();
    expect(container.querySelector(".nt-dock-drop-overlay--left")).not.toBeNull();
    expect(container.querySelector(".nt-dock-tabstrip")).not.toBeNull();
    expect(container.querySelector(".nt-drop-zone")).not.toBeNull();
    expect(container.querySelector(".nt-fader")).not.toBeNull();
    expect(container.querySelector(".nt-floating-toolbar")).not.toBeNull();
    expect(container.querySelector(".nt-hover-video-preview")).not.toBeNull();
    expect(container.querySelector(".nt-inspector-section")).not.toBeNull();
    expect(container.querySelector(".nt-knob")).not.toBeNull();
    expect(container.querySelector(".nt-labeled-toggle")).not.toBeNull();
    expect(container.querySelector(".nt-level-meter")).not.toBeNull();
    expect(container.querySelector(".nt-magic-fill--framed")).not.toBeNull();
    expect(container.querySelector(".nt-media-chip--active")).not.toBeNull();
    expect(container.querySelector(".nt-resize-handle--vertical")).not.toBeNull();
    expect(container.querySelector(".nt-responsive-image__skeleton")).not.toBeNull();
    expect(container.querySelector(".nt-video-player")).not.toBeNull();
    expect(container.querySelector(".nt-editor-activation-cover")).not.toBeNull();
  });

  it("renders CurveEditor, GradientEditor, DocumentListPanel, PresetCard, PresetPicker, and EditorUiContext", () => {
    function ScopeProbe() {
      const scope = useEditorScope();
      return <span data-testid="scope-probe">{scope}</span>;
    }

    const preset = {
      id: "p1",
      name: "Dolly",
      description: "Slow dolly in",
      kind: "camera" as const,
      aliases: [],
      tags: ["cinematic"],
      modes: ["video"],
      families: [{ id: "kling", label: "Kling" }]
    };

    const { container } = render(
      <ThemeRoot>
        <EditorUiProvider scope="inspector">
          <ScopeProbe />
        </EditorUiProvider>
        <CurveEditor
          label="Size"
          value={[{ t: 0, value: 1 }, { t: 1, value: 0 }]}
          onChange={vi.fn()}
        />
        <GradientEditor
          label="Color"
          value={[{ t: 0, color: "#000000" }, { t: 1, color: "#ffffff" }]}
          onChange={vi.fn()}
        />
        <DocumentListPanel
          singular="sketch"
          plural="sketches"
          documents={[{ id: "d1", name: "Intro", updatedAt: new Date().toISOString() }]}
          isLoading={false}
          isError={false}
          emptyDescription="No sketches"
          deleteTarget={null}
          onCancelDelete={vi.fn()}
          onConfirmDelete={vi.fn()}
          renderItem={(doc) => <div className="list-panel-item">{doc.name}</div>}
        />
        <PresetCard preset={preset} selected />
        <PresetPicker presets={[preset]} value={["p1"]} maxSelection={3} onChange={vi.fn()} />
      </ThemeRoot>
    );

    expect(screen.getByTestId("scope-probe").textContent).toBe("inspector");
    expect(container.querySelector(".nt-curve-editor")).not.toBeNull();
    expect(container.querySelector(".nt-gradient-editor")).not.toBeNull();
    expect(container.querySelector(".nt-document-list-panel")).not.toBeNull();
    expect(container.querySelector(".nt-preset-card--selected")).not.toBeNull();
    expect(container.querySelector(".nt-preset-picker__grid")).not.toBeNull();
  });

  it("preserves base .nt-* classes alongside caller className and style overrides", () => {
    const { container } = render(
      <ThemeRoot>
        <AudioPlayback src={mustMediaUrl("https://example.com/a.mp3")} className="custom-audio" />
        <ColorSwatch color="#ff0000" className="custom-swatch" />
        <DropZone data-testid="dz-custom" className="custom-dz">
          <span>x</span>
        </DropZone>
        <FloatingToolbar data-testid="ft-custom" className="custom-ft">
          <button type="button">A</button>
        </FloatingToolbar>
        <LabeledToggle isOpen={false} onToggle={vi.fn()} label="Custom" className="custom-toggle" />
        <ResizeHandle orientation="vertical" value={200} min={100} max={400} onResize={vi.fn()} ariaLabel="Resize custom" className="custom-handle" />
        <ResponsiveImage data-testid="ri-custom" src={mustMediaUrl("https://example.com/img.png")} alt="Custom img" className="custom-img" />
      </ThemeRoot>
    );

    expect(hasAnyEmotionClass(container)).toBe(false);
    expect(container.querySelector(".nt-audio-playback.custom-audio")).not.toBeNull();
    expect(container.querySelector(".nt-color-swatch.custom-swatch")).not.toBeNull();
    expect(screen.getByTestId("dz-custom").classList.contains("nt-drop-zone")).toBe(true);
    expect(screen.getByTestId("ft-custom").classList.contains("nt-floating-toolbar")).toBe(true);
    expect(container.querySelector(".nt-labeled-toggle.custom-toggle")).not.toBeNull();
    expect(screen.getByRole("separator", { name: "Resize custom" }).classList.contains("nt-resize-handle")).toBe(true);
    expect(screen.getByTestId("ri-custom").classList.contains("nt-responsive-image")).toBe(true);
  });

  it("renders MediaOptionMenu with semantic .nt-menu-subheader and MediaAspectRatioMenu with .nt-aspect-menu", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    const onSelect = vi.fn();
    const onClose = vi.fn();

    try {
      const { unmount } = render(
        <ThemeRoot>
          <MediaOptionMenu
            open
            anchorEl={anchor}
            onClose={onClose}
            header="Duration"
            value={5}
            options={[
              { id: 5, label: "5 seconds" },
              { id: 10, label: "10 seconds" }
            ]}
            onChange={onSelect}
          />
        </ThemeRoot>
      );

      const subheader = screen.getByText("Duration");
      expect(subheader.classList.contains("nt-menu-subheader")).toBe(true);
      expect(subheader.className).not.toMatch(/MuiListSubheader/);

      fireEvent.click(screen.getByText("10 seconds"));
      expect(onSelect).toHaveBeenCalledWith(10);
      expect(onClose).toHaveBeenCalledTimes(1);
      unmount();

      render(
        <ThemeRoot>
          <MediaAspectRatioMenu
            open
            anchorEl={anchor}
            onClose={vi.fn()}
            value="16:9"
            options={[
              { id: "16:9", label: "16:9", width: 16, height: 9 },
              { id: "1:1", label: "1:1", width: 1, height: 1 }
            ]}
            onChange={vi.fn()}
          />
        </ThemeRoot>
      );
      expect(document.querySelector(".nt-aspect-menu")).not.toBeNull();
    } finally {
      anchor.remove();
    }
  });

  it("renders MobileBottomSheet on Base UI Dialog with role=dialog, aria-modal, drag handle, Escape, and portal container", () => {
    const customHost = document.createElement("div");
    document.body.appendChild(customHost);
    const onClose = vi.fn();

    try {
      render(
        <ThemeRoot portalContainer={customHost}>
          <MobileBottomSheet
            open
            onClose={onClose}
            title="Layers"
            headerActions={<button type="button">Add layer</button>}
          >
            <ScrollArea data-testid="sheet-scroll" thin>
              <div data-testid="sheet-item">Layer 1</div>
            </ScrollArea>
          </MobileBottomSheet>
        </ThemeRoot>
      );

      const dialog = screen.getByRole("dialog", { name: "Layers" });
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(customHost.contains(dialog)).toBe(true);
      expect(dialog.querySelector(".nt-bottom-sheet__drag-handle")).not.toBeNull();
      expect(dialog.className).not.toMatch(/MuiDrawer/);
      expect(hasAnyEmotionClass(dialog)).toBe(false);

      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      customHost.remove();
    }
  });
});
