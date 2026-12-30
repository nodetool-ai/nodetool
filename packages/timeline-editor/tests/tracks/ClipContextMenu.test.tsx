// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderTimeline as render } from "./_helpers.js";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { ThemeNodetool as mockTheme } from "@nodetool-ai/ui";
import type { TimelineClip } from "@nodetool-ai/timeline";
import { ClipContextMenu } from "../../src/components/Tracks/ClipContextMenu.js";
import { useTimelineStore } from "./_helpers.js";
import { useTimelineUIStore } from "./_helpers.js";
import type { ClipMenuActions } from "../../src/components/Tracks/useClipMenuActions.js";

const mockUseClipMenuActions = vi.fn<() => ClipMenuActions>();
vi.mock("../../src/components/Tracks/useClipMenuActions.js", () => ({
  useClipMenuActions: () => mockUseClipMenuActions()
}));

const makeActions = (
  overrides: Partial<ClipMenuActions> = {}
): ClipMenuActions => ({
  isGenerated: false,
  locked: false,
  canOpenInNodeEditor: false,
  isMidi: false,
  canReplace: true,
  canEditVideo: false,
  canDetectBeats: false,
  detectBeats: vi.fn(),
  splitAtPlayhead: vi.fn(),
  duplicate: vi.fn(),
  insertSilence: vi.fn(),
  deleteSection: vi.fn(),
  duplicateSection: vi.fn(),
  editNotes: vi.fn(),
  regenerateAsCopy: vi.fn(),
  toggleLock: vi.fn(),
  openReplace: vi.fn(),
  openInNodeEditor: vi.fn(),
  openAiEdit: vi.fn(),
  ...overrides
});

const renderMenu = (
  props: Partial<React.ComponentProps<typeof ClipContextMenu>> = {}
) =>
  render(
    <ThemeProvider theme={mockTheme}>
        <ClipContextMenu
          clipId="clip-1"
          position={{ x: 10, y: 10 }}
          isLinked={false}
          onUnlink={vi.fn()}
          onDelete={vi.fn()}
          onSendToWorkflow={vi.fn()}
          onClose={vi.fn()}
          onRequestReplace={vi.fn()}
          onRequestTransform={vi.fn()}
          onError={vi.fn()}
          {...props}
        />
      </ThemeProvider>,
    {
      bindings: {
        inStudio: false,
        canTransformClip: (c) => Boolean(c?.currentAssetId),
        ReplaceClipAssetDialog: () => null,
        TransformClipDialog: () => null,
        SendToWorkflowMenu: () => null,
        openWorkflow: () => undefined
      }
    }
  );

describe("ClipContextMenu", () => {
  beforeEach(() => {
    mockUseClipMenuActions.mockReturnValue(makeActions());
  });

  it("shows Unlink and calls onUnlink when the clip is linked", async () => {
    const onUnlink = vi.fn();
    renderMenu({ isLinked: true, onUnlink });
    await userEvent.click(screen.getByText("Unlink"));
    expect(onUnlink).toHaveBeenCalledTimes(1);
  });

  it("does not render an Unlink item when the clip is not linked", () => {
    renderMenu();
    expect(screen.queryByText("Unlink")).toBeNull();
  });

  it("shows Delete and calls onDelete", async () => {
    const onDelete = vi.fn();
    const onClose = vi.fn();
    renderMenu({ onDelete, onClose });
    await userEvent.click(screen.getByRole("menuitem", { name: /^Delete( Delete)?$/ }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("offers the clip operations that moved off the inspector", async () => {
    const actions = makeActions({
      isGenerated: true,
      canOpenInNodeEditor: true
    });
    mockUseClipMenuActions.mockReturnValue(actions);
    const onClose = vi.fn();
    renderMenu({ onClose });

    await userEvent.click(screen.getByText("Split at playhead"));
    expect(actions.splitAtPlayhead).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    expect(screen.getByText("Duplicate")).toBeTruthy();
    expect(screen.getByText("Regenerate as new clip")).toBeTruthy();
    expect(screen.getByText("Lock")).toBeTruthy();
    expect(screen.getByText("Replace clip…")).toBeTruthy();
    expect(screen.getByText("Open in node editor")).toBeTruthy();
  });

  it("offers the MIDI split that continues crossing notes only for midi", async () => {
    const actions = makeActions({ isMidi: true });
    mockUseClipMenuActions.mockReturnValue(actions);
    renderMenu();
    await userEvent.click(screen.getByText("Split, continue crossing notes"));
    expect(actions.splitAtPlayhead).toHaveBeenCalledWith("split");
  });

  it("plain split keeps the default crossing and non-midi has no option", async () => {
    const actions = makeActions();
    mockUseClipMenuActions.mockReturnValue(actions);
    renderMenu();
    expect(screen.queryByText("Split, continue crossing notes")).toBeNull();
    await userEvent.click(screen.getByText("Split at playhead"));
    expect(actions.splitAtPlayhead).toHaveBeenCalledWith();
  });

  it("repeat, rename and color open their dialog", async () => {
    renderMenu();
    await userEvent.click(screen.getByText("Repeat…"));
    expect(screen.getByRole("spinbutton", { name: /copies/i })).toBeTruthy();
  });

  it("rename patches the clip name", async () => {
    useTimelineStore.setState({
      clips: [
        {
          id: "clip-1",
          trackId: "t1",
          name: "Old",
          startMs: 0,
          durationMs: 1000,
          mediaType: "audio",
          sourceType: "imported"
        } as TimelineClip
      ]
    });
    renderMenu();
    await userEvent.click(screen.getByText("Rename…"));
    const field = screen.getByRole("textbox", { name: /name/i });
    await userEvent.clear(field);
    await userEvent.type(field, "New");
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip-1")?.name
    ).toBe("New");
    useTimelineStore.setState({ clips: [] });
  });

  it("offers Detect beats only for a clip it can measure", async () => {
    const actions = makeActions({ canDetectBeats: true });
    mockUseClipMenuActions.mockReturnValue(actions);
    renderMenu();

    await userEvent.click(screen.getByText("Detect beats"));
    expect(actions.detectBeats).toHaveBeenCalledTimes(1);
  });

  it("hides Detect beats for a clip without measurable audio", () => {
    mockUseClipMenuActions.mockReturnValue(makeActions());
    renderMenu();
    expect(screen.queryByText("Detect beats")).toBeNull();
  });

  it("offers Edit video for a clip with an active video asset", async () => {
    const actions = makeActions({ canEditVideo: true });
    mockUseClipMenuActions.mockReturnValue(actions);
    const onClose = vi.fn();
    renderMenu({ onClose });

    await userEvent.click(screen.getByText("Edit video…"));

    expect(actions.openAiEdit).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("hides generated-only and workflow-only items on a plain clip", () => {
    renderMenu();
    expect(screen.queryByText("Regenerate as new clip")).toBeNull();
    expect(screen.queryByText("Open in node editor")).toBeNull();
  });

  it("labels the lock item by current state", () => {
    mockUseClipMenuActions.mockReturnValue(makeActions({ locked: true }));
    renderMenu();
    expect(screen.getByText("Unlock")).toBeTruthy();
  });

  it("hides Replace clip… when the clip has no media to replace", () => {
    mockUseClipMenuActions.mockReturnValue(makeActions({ canReplace: false }));
    renderMenu();
    expect(screen.queryByText("Replace clip…")).toBeNull();
  });

  it("still offers Split and Duplicate when Replace is hidden", async () => {
    mockUseClipMenuActions.mockReturnValue(makeActions({ canReplace: false }));
    const onClose = vi.fn();
    renderMenu({ onClose });
    expect(screen.getByText("Duplicate")).toBeTruthy();
    await userEvent.click(screen.getByText("Split at playhead"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe("Send to workflow", () => {
    const clip = (
      id: string,
      mediaType: TimelineClip["mediaType"],
      currentAssetId?: string
    ): TimelineClip =>
      ({
        id,
        trackId: "t1",
        name: `Clip ${id}`,
        startMs: 0,
        durationMs: 1000,
        mediaType,
        sourceType: "imported",
        currentAssetId
      }) as TimelineClip;

    beforeEach(() => {
      useTimelineStore.setState({
        clips: [
          clip("clip-1", "video", "asset-v"),
          clip("clip-2", "audio", "asset-a"),
          clip("clip-3", "text"),
          clip("clip-4", "image")
        ]
      });
      useTimelineUIStore.setState({ selectedClipIds: new Set<string>() });
    });

    afterEach(() => {
      useTimelineStore.setState({ clips: [] });
      useTimelineUIStore.setState({ selectedClipIds: new Set<string>() });
    });

    it("sends the right-clicked clip when it is outside the selection", async () => {
      useTimelineUIStore.setState({ selectedClipIds: new Set(["clip-2"]) });
      const onSendToWorkflow = vi.fn();
      renderMenu({ onSendToWorkflow });

      await userEvent.click(screen.getByText("Send 1 clip to workflow…"));

      expect(onSendToWorkflow).toHaveBeenCalledWith(
        [{ type: "video", asset_id: "asset-v", title: "Clip clip-1" }],
        { x: 10, y: 10 }
      );
    });

    it("sends every selected clip that has media, skipping the rest", async () => {
      useTimelineUIStore.setState({
        selectedClipIds: new Set(["clip-1", "clip-2", "clip-3", "clip-4"])
      });
      const onSendToWorkflow = vi.fn();
      renderMenu({ onSendToWorkflow });

      await userEvent.click(screen.getByText("Send 2 clips to workflow…"));

      expect(onSendToWorkflow).toHaveBeenCalledWith(
        [
          { type: "video", asset_id: "asset-v", title: "Clip clip-1" },
          { type: "audio", asset_id: "asset-a", title: "Clip clip-2" }
        ],
        { x: 10, y: 10 }
      );
    });

    it("hides the item for a clip with no rendered media", () => {
      renderMenu({ clipId: "clip-4" });
      expect(screen.queryByText(/to workflow/)).toBeNull();
    });

    it("offers Transform with workflow for a clip with media", async () => {
      const onRequestTransform = vi.fn();
      const onClose = vi.fn();
      renderMenu({ clipId: "clip-2", onRequestTransform, onClose });

      await userEvent.click(screen.getByText("Transform with workflow…"));

      expect(onRequestTransform).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("hides Transform with workflow for clips without a file", () => {
      renderMenu({ clipId: "clip-3" });
      expect(screen.queryByText("Transform with workflow…")).toBeNull();
    });
  });
});

afterEach(cleanup);
