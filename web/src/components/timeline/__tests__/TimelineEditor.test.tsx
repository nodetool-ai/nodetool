/**
 * TimelineEditor shell tests.
 *
 * Covers loading / not-found / loaded states and keyboard resize of the
 * tracks drag handle.
 */

import React from "react";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { makeClip, makeSequence } from "@nodetool-ai/timeline";
import { useTimelineStoreApi } from "@nodetool-ai/timeline-editor/instance";
import { useLoadTimelineIntoStore } from "@nodetool-ai/timeline-editor/hooks/useLoadTimelineIntoStore";
import { useTimelineAutosave } from "@nodetool-ai/timeline-editor/hooks/useTimelineAutosave";
import mockTheme from "../../../__mocks__/themeMock";
import { TimelineEditor } from "../../../editor_host/timeline/components/TimelineEditor";
import { useTimelineStore } from "../../../editor_host/timeline/TimelineStore";
import { useTimelineUIStore } from "../../../editor_host/timeline/TimelineUIStore";
import { useCommandMenuStore } from "../../../stores/CommandMenuStore";
import { usePanelStore } from "../../../stores/PanelStore";
import {
  AssetGridStoreProvider,
  ASSETS_ASSET_GRID_STORE_KEY,
  LIBRARY_ASSET_GRID_STORE_KEY,
  useAssetGridStoreApi,
  type AssetGridStoreApi
} from "../../../stores/AssetGridStore";
import type { Asset } from "../../../stores/ApiTypes";
import {
  timelineEditorModeKey,
  useTimelineEditorModeStore
} from "../../../editor_host/timeline/TimelineEditorMode";
import {
  useTimelineFixedLayoutStore
} from "../../../editor_host/timeline/stores/TimelineFixedLayoutStore";
import { createDockLayoutStore } from "../../../stores/dock/DockLayoutStore";
import { timelineDockLayoutModel } from "@nodetool-ai/timeline-editor/stores/TimelineDockLayout";
import { browserDockLayoutStorage } from "../../../stores/dock/browserDockLayoutStores";
import { useTimelineLayoutStore } from "../../../editor_host/timeline/TimelineLayoutStore";

// ── Router mocks ────────────────────────────────────────────────────────────

// The Assistant's composer and the version history query through TanStack
// Query, which these shell tests do not provide.
jest.mock("../../../editor_host/timeline/components/SourceViewerPanel", () => ({
  SourceViewerPanel: () =>
    React.createElement("div", { "data-testid": "source-panel" }, "Source")
}));
jest.mock("../../../editor_host/timeline/components/TimelineVersionHistoryPanel", () => ({
  __esModule: true,
  default: () =>
    React.createElement("div", { "data-testid": "history-panel" }, "History")
}));
jest.mock("../../../editor_host/timeline/components/TimelineAgentPanel", () => ({
  __esModule: true,
  default: () =>
    React.createElement("div", { "data-testid": "assistant-panel" }, "Assistant")
}));

jest.mock("react-router-dom", () => ({
  useParams: jest.fn(),
  useNavigate: jest.fn(),
  useSearchParams: jest.fn()
}));

// ── Data hook mock ───────────────────────────────────────────────────────────

jest.mock("../../../hooks/useTimelineSequence", () => ({
  useTimeline: jest.fn(),
  useTimelines: jest.fn(),
  useCreateTimeline: jest.fn()
}));
jest.mock("../../../editor_host/timeline/hooks/useWorkflowFreshnessCheck", () => ({
  useWorkflowFreshnessCheck: jest.fn()
}));
jest.mock("../../../editor_host/timeline/useGenerateClip", () => ({
  useTimelineGenerationSubscriptions: jest.fn()
}));
jest.mock("@nodetool-ai/timeline-editor/hooks/useLoadTimelineIntoStore", () => ({
  useLoadTimelineIntoStore: jest.fn(
    jest.requireActual("@nodetool-ai/timeline-editor/hooks/useLoadTimelineIntoStore").useLoadTimelineIntoStore
  )
}));
jest.mock("@nodetool-ai/timeline-editor/hooks/useTimelineAutosave", () => ({
  useTimelineAutosave: jest.fn()
}));
jest.mock("../../../utils/timelineBundle", () => ({
  exportTimelineMedia: jest.fn(),
  exportTimelinePremiere: jest.fn(),
  exportTimelineZip: jest.fn()
}));
jest.mock("../../../editor_host/timeline/TimelineGenerationStore", () => ({
  useGeneratingCount: jest.fn(() => 0),
  useFailedCount: jest.fn(() => 0),
  useGeneratingClipIds: jest.fn(() => []),
  useFailedClipIds: jest.fn(() => [])
}));

// ── TracksRegion mock ────────────────────────────────────────────────────────

jest.mock("@nodetool-ai/timeline-editor/views/Tracks/TracksRegion", () => ({
  TracksRegion: ({ heightPx }: { heightPx: number }) =>
    React.createElement(
      "div",
      { "data-testid": "tracks-region", style: { height: heightPx } },
      "Tracks",
      React.createElement("button", { "data-testid": "mock-clip" }, "Clip")
    )
}));

// ── PreviewArea mock ─────────────────────────────────────────────────────────

jest.mock("@nodetool-ai/timeline-editor/views/preview/PreviewArea", () => ({
  PreviewArea: () =>
    React.createElement("div", { "data-testid": "preview-area" }, "Preview")
}));

// The Generate dialog's form pulls in the model pickers, which call TanStack
// Query. The editor shell tests don't render a QueryClientProvider, so swap
// it for a no-op.
jest.mock("../../../editor_host/timeline/components/TimelineGeneratePanel", () => ({
  TimelineGeneratePanel: () =>
    React.createElement("div", { "data-testid": "topbar-prompt" }, "Prompt")
}));

// TranscriptPanel's VoiceCard embeds TTSModelSelect, which queries the TTS
// model list via TanStack Query. Same no-QueryClient constraint as above.
jest.mock("../../properties/TTSModelSelect", () => ({
  __esModule: true,
  default: () =>
    React.createElement("div", { "data-testid": "tts-model-select" }, "TTS")
}));

// The "Save as Asset" folder chooser uses useFolderTree (TanStack Query); no-op
// it for the same no-QueryClientProvider reason as above.
jest.mock("../../assets/SaveToFolderMenu", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

// `TopBar`'s Code button and the inspector tab list both read whether the
// timeline has embedded code via TanStack Query. Same no-QueryClientProvider
// reason as above — these editor shell tests don't render one.
jest.mock("../../../serverState/useTimelineCode", () => ({
  useTimelineHasCode: jest.fn(() => false)
}));

import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import {
  useTimeline,
  useTimelines,
  useCreateTimeline
} from "../../../hooks/useTimelineSequence";
import { useWorkflowFreshnessCheck } from "../../../editor_host/timeline/hooks/useWorkflowFreshnessCheck";
import {
  exportTimelineMedia,
  exportTimelinePremiere,
  exportTimelineZip
} from "../../../utils/timelineBundle";

// ── Helpers ─────────────────────────────────────────────────────────────────

const mockNavigate = jest.fn();
const mockRefetch = jest.fn();
let mockSearchParams: URLSearchParams;
const mockCreateMutate = jest.fn();
const mockCreateReset = jest.fn();
const mockFlushAutosave = jest.fn();

let assetStoreApi: AssetGridStoreApi;
let assetsStoreApi: AssetGridStoreApi;
const CaptureAssetStore = () => {
  assetStoreApi = useAssetGridStoreApi();
  return null;
};
const CaptureAssetsStore = () => {
  assetsStoreApi = useAssetGridStoreApi();
  return null;
};

const renderEditor = (
  props?: Partial<React.ComponentProps<typeof TimelineEditor>>
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <AssetGridStoreProvider persistKey={LIBRARY_ASSET_GRID_STORE_KEY}>
        <CaptureAssetStore />
        <TimelineEditor {...props} />
      </AssetGridStoreProvider>
      <AssetGridStoreProvider persistKey={ASSETS_ASSET_GRID_STORE_KEY}>
        <CaptureAssetsStore />
      </AssetGridStoreProvider>
    </ThemeProvider>
  );

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  useTimelineFixedLayoutStore.setState({ layouts: {}, sizes: {} });
  useTimelineLayoutStore.setState({ dawMode: false });
  useTimelineEditorModeStore.setState({
    modes: { [timelineEditorModeKey(null)]: "expert" }
  });
  mockRefetch.mockClear();
  mockCreateMutate.mockClear();
  mockCreateReset.mockClear();
  mockSearchParams = new URLSearchParams();
  (useParams as jest.Mock).mockReturnValue({ sequenceId: "seq-1" });
  (useNavigate as jest.Mock).mockReturnValue(mockNavigate);
  (useSearchParams as jest.Mock).mockReturnValue([mockSearchParams, jest.fn()]);
  (useWorkflowFreshnessCheck as jest.Mock).mockReturnValue(undefined);
  jest.mocked(useTimelineAutosave).mockImplementation(function useTestAutosave() {
    const { sync } = useTimelineStoreApi();
    React.useEffect(() => {
      sync.save = mockFlushAutosave;
      return () => { sync.save = undefined; };
    }, [sync]);
    return { flush: mockFlushAutosave };
  });
  mockFlushAutosave.mockResolvedValue({
    ok: true,
    updatedAt: "2026-01-01T00:00:01Z"
  });
  (exportTimelineZip as jest.Mock).mockResolvedValue(undefined);
  (exportTimelinePremiere as jest.Mock).mockResolvedValue(0);
  (exportTimelineMedia as jest.Mock).mockResolvedValue(0);
  (useTimelines as jest.Mock).mockReturnValue({ data: [] });
  (useCreateTimeline as jest.Mock).mockReturnValue({
    mutate: mockCreateMutate,
    reset: mockCreateReset,
    isPending: false,
    error: null
  });
});

afterEach(() => {
  assetStoreApi?.getState().handleDeselectAssets();
  assetsStoreApi?.getState().handleDeselectAssets();
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe("TimelineEditor", () => {
  it.each([2, 3])("opens version %s as metadata only without loading or autosaving", (workingColorSpaceVersion) => {
    const sequence = makeSequence({ workingColorSpaceVersion, name: "Future cut" });
    const saved = JSON.stringify(sequence);
    (useTimeline as jest.Mock).mockReturnValue({ data: sequence, isLoading: false, isError: false });
    renderEditor();
    expect(screen.getByText("Future cut")).toBeInTheDocument();
    expect(screen.getByText(`This timeline uses color version ${workingColorSpaceVersion}. This version of NodeTool supports up to version 1. Update NodeTool to edit or export it.`)).toBeInTheDocument();
    expect(screen.queryByTestId("tracks-region")).not.toBeInTheDocument();
    expect(useLoadTimelineIntoStore).not.toHaveBeenCalled();
    expect(useTimelineAutosave).not.toHaveBeenCalled();
    expect(JSON.stringify(sequence)).toBe(saved);
  });

  describe("loading state", () => {
    it("shows a loading spinner in the preview region", () => {
      (useTimeline as jest.Mock).mockReturnValue({
        data: undefined,
        isLoading: true,
        isError: false,
        refetch: mockRefetch
      });

      renderEditor();

      expect(screen.getByText("Loading sequence")).toBeInTheDocument();
    });

    it("does not show not-found UI while loading", () => {
      (useTimeline as jest.Mock).mockReturnValue({
        data: undefined,
        isLoading: true,
        isError: false,
        refetch: mockRefetch
      });

      renderEditor();

      expect(
        screen.queryByText("Sequence not found")
      ).not.toBeInTheDocument();
    });
  });

  describe("not-found / error state", () => {
    it("shows EmptyState with 'Sequence not found' when data is missing", () => {
      (useTimeline as jest.Mock).mockReturnValue({
        data: undefined,
        isLoading: false,
        isError: false,
        refetch: mockRefetch
      });

      renderEditor();

      expect(screen.getByText("Sequence not found")).toBeInTheDocument();
      expect(screen.getByTestId("tracks-region")).toBeInTheDocument();
    });

    it("shows EmptyState when the query returns an error", () => {
      (useTimeline as jest.Mock).mockReturnValue({
        data: undefined,
        isLoading: false,
        isError: true,
        refetch: mockRefetch
      });

      renderEditor();

      expect(screen.getByText("Sequence not found")).toBeInTheDocument();
      expect(screen.getByTestId("tracks-region")).toBeInTheDocument();
    });

    it("calls refetch when Retry is clicked", () => {
      (useTimeline as jest.Mock).mockReturnValue({
        data: undefined,
        isLoading: false,
        isError: false,
        refetch: mockRefetch
      });

      renderEditor();

      fireEvent.click(screen.getByRole("button", { name: "Retry loading sequence" }));
      expect(mockRefetch).toHaveBeenCalled();
    });

    it("shows New sequence and calls create mutation with resolved project id", () => {
      mockSearchParams.set("projectId", "from-url");
      (useTimeline as jest.Mock).mockReturnValue({
        data: undefined,
        isLoading: false,
        isError: false,
        refetch: mockRefetch
      });

      renderEditor();

      expect(
        screen.getByRole("button", { name: "Create new sequence" })
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Create new sequence" }));
      expect(mockCreateReset).toHaveBeenCalled();
      expect(mockCreateMutate).toHaveBeenCalledWith(
        { name: "Untitled sequence", projectId: "from-url" },
        expect.any(Object)
      );
    });
  });

  describe("loaded state — fixed Edit shell (T1, T2, T4, T9)", () => {
    const sequence = makeSequence({
      id: "seq-1",
      name: "My Sequence"
    });

    beforeEach(() => {
      (useTimeline as jest.Mock).mockReturnValue({
        data: sequence,
        isLoading: false,
        isError: false,
        refetch: mockRefetch
      });
    });

    it("renders the chrome-free fixed shell by default with no dock strips, no status bar, and closed side panes", () => {
      renderEditor();

      expect(screen.getByTestId("timeline-fixed-shell")).toBeInTheDocument();
      expect(screen.getByText("Preview")).toBeInTheDocument();
      expect(screen.getByText("Tracks")).toBeInTheDocument();
      expect(document.querySelector("[data-dock-region]")).not.toBeInTheDocument();
      expect(screen.queryByTestId("timeline-right-pane")).not.toBeInTheDocument();
      expect(screen.queryByTestId("timeline-left-pane")).not.toBeInTheDocument();
      expect(screen.queryByText(/^(Local|Cloud)$/)).not.toBeInTheDocument();
      expect(screen.getByTestId("timeline-layout-menu")).toHaveTextContent("Edit");
    });

    it("opens the right pane on Inspector when a clip is selected and closes it when deselected (T2)", () => {
      renderEditor();
      expect(screen.queryByTestId("timeline-right-pane")).not.toBeInTheDocument();

      act(() => {
        useTimelineStore.getState().addTrack("video", "V1");
        const trackId = useTimelineStore.getState().tracks[0]?.id ?? "t1";
        useTimelineStore.getState().addClips([
          makeClip({ id: "c1", trackId, name: "Shot 1", startMs: 0, durationMs: 2000 })
        ]);
        useTimelineUIStore.getState().setSelection(["c1"]);
      });

      expect(screen.getByTestId("timeline-right-pane")).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Inspector" })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("tab", { name: "Assistant" })).toBeInTheDocument();

      act(() => {
        useTimelineUIStore.getState().clearSelection();
      });
      expect(screen.queryByTestId("timeline-right-pane")).not.toBeInTheDocument();
    });

    it("toggles the labeled Assistant button in the doc bar (T8)", async () => {
      renderEditor();
      const toggle = screen.getByTestId("timeline-assistant-toggle");
      expect(toggle).toHaveTextContent("Assistant");
      expect(toggle).toHaveAttribute("aria-pressed", "false");

      await userEvent.click(toggle);
      expect(screen.getByTestId("timeline-right-pane")).toBeInTheDocument();
      expect(screen.getByTestId("assistant-panel")).toBeInTheDocument();
      expect(toggle).toHaveAttribute("aria-pressed", "true");

      await userEvent.click(toggle);
      expect(screen.queryByTestId("timeline-right-pane")).not.toBeInTheDocument();
      expect(toggle).toHaveAttribute("aria-pressed", "false");
    });

    it("opens Version history from the ⋮ menu (T2)", async () => {
      renderEditor();
      await userEvent.click(
        screen.getByRole("button", { name: "More timeline actions" })
      );
      await userEvent.click(await screen.findByText("Version history"));
      expect(await screen.findByTestId("history-panel")).toBeInTheDocument();
    });

    it("shows Source beside Preview only when an asset is selected in the active explorer", () => {
      renderEditor();
      act(() => usePanelStore.getState().setActiveView("library"));
      expect(screen.queryByTestId("source-panel")).not.toBeInTheDocument();

      act(() =>
        assetStoreApi.getState().setSelectedAssets([
          { id: "asset-1", name: "Beach", content_type: "video/mp4" } as Asset
        ])
      );
      expect(screen.getByTestId("source-panel")).toBeInTheDocument();

      act(() => usePanelStore.getState().setActiveView("workflows"));
      expect(screen.queryByTestId("source-panel")).not.toBeInTheDocument();

      // Legacy "assets" view resolves to the consolidated Library store.
      act(() => usePanelStore.getState().setActiveView("assets"));
      expect(screen.getByTestId("source-panel")).toBeInTheDocument();
      act(() => assetsStoreApi.getState().handleDeselectAssets());
      expect(screen.queryByTestId("source-panel")).not.toBeInTheDocument();
      act(() =>
        assetsStoreApi.getState().setSelectedAssets([
          { id: "asset-2", name: "Lake", content_type: "video/mp4" } as Asset
        ])
      );
      expect(screen.getByTestId("source-panel")).toBeInTheDocument();
    });

    it("renders the hairline resize separator with ARIA attributes and keyboard resize", () => {
      renderEditor();
      const separator = screen.getByRole("separator", {
        name: "Resize tracks panel"
      });
      expect(separator).toHaveAttribute("aria-orientation", "horizontal");
      const before = Number(separator.getAttribute("aria-valuenow"));
      fireEvent.keyDown(separator, { key: "ArrowUp" });
      expect(Number(separator.getAttribute("aria-valuenow"))).toBeGreaterThan(before);
      fireEvent.keyDown(separator, { key: "ArrowDown" });
      expect(Number(separator.getAttribute("aria-valuenow"))).toBe(before);
    });

    it("caps preview at ~45% height at 1280x720 so tracks get ~55% height (T9)", () => {
      const originalObserver = globalThis.ResizeObserver;
      class LaptopObserver {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element): void {
          Object.defineProperty(target, "clientHeight", {
            configurable: true,
            value: 640
          });
          this.callback(
            [{ target, contentRect: { width: 1280, height: 640 } } as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver
          );
        }
        unobserve(): void {}
        disconnect(): void {}
      }
      globalThis.ResizeObserver = LaptopObserver as unknown as typeof ResizeObserver;
      try {
        renderEditor();
        const tracks = screen.getByTestId("tracks-region");
        // 55% of 640px editor column = 352px tracks (leaving 288px = 45% preview).
        expect(tracks).toHaveStyle({ height: "352px" });
      } finally {
        globalThis.ResizeObserver = originalObserver;
      }
    });

    it("keeps keyboard focus on the clip when a double-click opens Inspector", async () => {
      renderEditor();
      const clip = screen.getByTestId("mock-clip");
      clip.focus();
      act(() => {
        useTimelineUIStore.getState().setPanelTab("inspector");
      });
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      });
      expect(clip).toHaveFocus();
      expect(screen.getByTestId("timeline-right-pane")).toBeInTheDocument();
    });

    it("mounts DockCanvas only when Custom (dockable) is explicitly chosen (T1)", async () => {
      renderEditor();
      expect(document.querySelector("[data-dock-region]")).not.toBeInTheDocument();

      await userEvent.click(screen.getByTestId("timeline-layout-menu"));
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Custom (dockable)" })
      );

      expect(screen.getByTestId("timeline-layout-menu")).toHaveTextContent("Custom");
      const viewport = document.querySelector("[data-dock-region='viewport']");
      const bottom = document.querySelector("[data-dock-region='bottom']");
      expect(viewport).toContainElement(screen.getByTestId("preview-area"));
      expect(bottom).toContainElement(screen.getByTestId("tracks-region"));
      expect(screen.getByRole("tab", { name: "Inspector" })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Assistant" })).toBeInTheDocument();
    });

    it("opens in Custom (dockable) automatically when a customized dock layout exists in storage (T1 migration)", () => {
      useTimelineEditorModeStore.setState({ modes: {} });
      const dock = createDockLayoutStore(
        timelineDockLayoutModel,
        { anonymous: true },
        browserDockLayoutStorage
      );
      dock.getState().dispatch({ type: "resize", region: "left", size: 420 });

      renderEditor();
      expect(document.querySelector("[data-dock-region='viewport']")).toBeInTheDocument();
      expect(screen.getByTestId("timeline-layout-menu")).toHaveTextContent("Custom");
    });

    it("shows Instruments tab in Custom dock only while the sequence has a MIDI track", async () => {
      useTimelineFixedLayoutStore.getState().setLayout(null, "custom");
      renderEditor();
      expect(screen.queryByRole("tab", { name: "Instruments" })).not.toBeInTheDocument();

      act(() => useTimelineStore.getState().addTrack("midi", "Keys"));
      await userEvent.click(screen.getByRole("tab", { name: "Instruments" }));

      act(() => useTimelineStore.setState({ tracks: [] }));
      expect(screen.queryByRole("tab", { name: "Instruments" })).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Inspector" })).toHaveAttribute("aria-selected", "true");
    });

    it("waits for pending edits to save before exporting the project archive", async () => {
      let finishSave: (
        result:
          | { ok: true; updatedAt: string | null }
          | { ok: false; error: string }
      ) => void = () => {};
      mockFlushAutosave.mockReturnValueOnce(
        new Promise((resolve) => {
          finishSave = resolve;
        })
      );
      renderEditor();

      await userEvent.click(
        screen.getByRole("button", { name: "More timeline actions" })
      );
      await userEvent.click(await screen.findByText("Export project (.zip)"));
      expect(mockFlushAutosave).toHaveBeenCalledWith("seq-1");
      expect(exportTimelineZip).not.toHaveBeenCalled();

      await act(async () => {
        finishSave({
          ok: true,
          updatedAt: "2026-01-01T00:00:01Z"
        });
      });
      await waitFor(() =>
        expect(exportTimelineZip).toHaveBeenCalledWith("seq-1", "My Sequence")
      );
    });

    it("saves pending edits, then downloads the Premiere export", async () => {
      renderEditor();

      await userEvent.click(
        screen.getByRole("button", { name: "More timeline actions" })
      );
      await userEvent.click(await screen.findByText("Export for Premiere Pro"));

      await waitFor(() =>
        expect(exportTimelinePremiere).toHaveBeenCalledWith(
          "seq-1",
          "My Sequence"
        )
      );
      expect(mockFlushAutosave).toHaveBeenCalledTimes(1);
      expect(exportTimelineZip).not.toHaveBeenCalled();
    });

    it("saves pending edits, then downloads the media zip", async () => {
      renderEditor();

      await userEvent.click(
        screen.getByRole("button", { name: "More timeline actions" })
      );
      await userEvent.click(await screen.findByText("Export media (.zip)"));

      await waitFor(() =>
        expect(exportTimelineMedia).toHaveBeenCalledWith("seq-1", "My Sequence")
      );
      expect(mockFlushAutosave).toHaveBeenCalledTimes(1);
      expect(exportTimelinePremiere).not.toHaveBeenCalled();
    });

    it("does not export the project archive when saving fails", async () => {
      mockFlushAutosave.mockResolvedValueOnce({
        ok: false,
        error: "save failed"
      });
      renderEditor();

      await userEvent.click(
        screen.getByRole("button", { name: "More timeline actions" })
      );
      await userEvent.click(await screen.findByText("Export project (.zip)"));

      await waitFor(() => expect(mockFlushAutosave).toHaveBeenCalledTimes(1));
      expect(exportTimelineZip).not.toHaveBeenCalled();
    });
  });

  describe("Simple layout (T3)", () => {
    beforeEach(() => {
      localStorage.clear();
      useTimelineFixedLayoutStore.setState({ layouts: {}, sizes: {} });
      useTimelineEditorModeStore.setState({ modes: {} });
      useTimelineLayoutStore.setState({ dawMode: false });
      useTimelineStore.setState({ width: 1920, height: 1080, fps: 30 });
      (useTimeline as jest.Mock).mockReturnValue({
        data: makeSequence({ id: "seq-1", name: "Under the Bed" }),
        isLoading: false,
        isError: false,
        refetch: mockRefetch
      });
    });

    it("is the default: preview over tracks, Export, closed right pane, no dock or status bar", () => {
      renderEditor();

      expect(screen.getByTestId("preview-area")).toBeInTheDocument();
      expect(screen.getByTestId("tracks-region")).toBeInTheDocument();
      expect(document.querySelector("[data-dock-region]")).not.toBeInTheDocument();
      expect(screen.queryByTestId("timeline-right-pane")).not.toBeInTheDocument();
      expect(screen.queryByText(/^(Local|Cloud)$/)).not.toBeInTheDocument();
      expect(screen.getByTestId("timeline-layout-menu")).toHaveTextContent("Simple");
      expect(screen.getByRole("button", { name: /Export/ })).toBeInTheDocument();
    });

    it("keeps Assistant closed by default and opens Inspector on clip selection in Simple layout (T3)", async () => {
      renderEditor();
      const toggle = screen.getByTestId("timeline-assistant-toggle");
      expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(screen.queryByTestId("assistant-panel")).not.toBeInTheDocument();

      // Selecting a clip opens the shared right pane on Inspector.
      act(() => {
        useTimelineStore.getState().addTrack("video", "V1");
        const trackId = useTimelineStore.getState().tracks[0]?.id ?? "t1";
        useTimelineStore.getState().addClips([
          makeClip({ id: "c-simple", trackId, name: "Intro", startMs: 0, durationMs: 1500 })
        ]);
        useTimelineUIStore.getState().setSelection(["c-simple"]);
      });
      expect(screen.getByTestId("timeline-right-pane")).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Inspector" })).toHaveAttribute("aria-selected", "true");

      // Clicking Assistant switches to Assistant, clicking again closes it.
      await userEvent.click(toggle);
      expect(screen.getByTestId("assistant-panel")).toBeInTheDocument();
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      await userEvent.click(toggle);
      expect(screen.queryByTestId("assistant-panel")).not.toBeInTheDocument();
      expect(toggle).toHaveAttribute("aria-pressed", "false");
    });

    it("opens Project settings from the ⋮ menu", async () => {
      renderEditor();
      await userEvent.click(
        screen.getByRole("button", { name: "More timeline actions" })
      );
      await userEvent.click(await screen.findByText("Project settings"));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });

    it("switches between Simple and Edit through the unified Layout menu and persists it", async () => {
      renderEditor();
      await userEvent.click(screen.getByTestId("timeline-layout-menu"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));

      expect(screen.getByTestId("timeline-layout-menu")).toHaveTextContent("Edit");
      expect(document.querySelector("[data-dock-region]")).not.toBeInTheDocument();
      expect(localStorage.getItem(timelineEditorModeKey(null))).toBe("expert");

      await userEvent.click(screen.getByTestId("timeline-layout-menu"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "Simple" }));
      expect(screen.getByTestId("timeline-layout-menu")).toHaveTextContent("Simple");
      expect(localStorage.getItem(timelineEditorModeKey(null))).toBe("simple");
    });

    it("hides assistant toggle, right-pane tab, dock panel, and agent tab requests when hideAssistant is true", async () => {
      renderEditor({ hideAssistant: true });

      expect(
        screen.queryByTestId("timeline-assistant-toggle")
      ).not.toBeInTheDocument();
      expect(screen.queryByTestId("assistant-panel")).not.toBeInTheDocument();

      // Selecting a clip opens Inspector without an Assistant tab.
      act(() => {
        useTimelineStore.getState().addTrack("video", "V1");
        const trackId = useTimelineStore.getState().tracks[0]?.id ?? "t1";
        useTimelineStore.getState().addClips([
          makeClip({ id: "c-hide", trackId, name: "Intro", startMs: 0, durationMs: 1500 })
        ]);
        useTimelineUIStore.getState().setSelection(["c-hide"]);
      });
      expect(screen.getByTestId("timeline-right-pane")).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Inspector" })).toBeInTheDocument();
      expect(
        screen.queryByRole("tab", { name: "Assistant" })
      ).not.toBeInTheDocument();

      // Programmatic agent panel requests do not mount the assistant panel.
      act(() => {
        useTimelineUIStore.getState().setPanelTab("agent");
      });
      expect(screen.queryByTestId("assistant-panel")).not.toBeInTheDocument();

      // Switching to Custom (dockable) omits Assistant from the dock and Layout menu.
      await userEvent.click(screen.getByTestId("timeline-layout-menu"));
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Custom (dockable)" })
      );
      expect(screen.queryByTestId("assistant-panel")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("tab", { name: "Assistant" })
      ).not.toBeInTheDocument();

      await userEvent.click(screen.getByTestId("timeline-layout-menu"));
      expect(
        screen.queryByRole("menuitem", { name: "Assistant" })
      ).not.toBeInTheDocument();

      const commandIds = useCommandMenuStore
        .getState()
        .contextGroups.flatMap((group) => group.commands.map((cmd) => cmd.id));
      expect(commandIds).not.toContain("dock.open.assistant");
      expect(commandIds).not.toContain("dock.workspace.2");
    });
  });
});
