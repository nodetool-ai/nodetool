import React from "react";
import { act, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { makeClip } from "@nodetool-ai/timeline";

import mockTheme from "../../../__mocks__/themeMock";
import type { Asset } from "../../../stores/ApiTypes";
import {
  AssetGridStoreProvider,
  LIBRARY_ASSET_GRID_STORE_KEY,
  getSelectedAssetForExplorer,
  useAssetGridStoreApi,
  type AssetGridStoreApi
} from "../../../stores/AssetGridStore";
import { usePanelStore } from "../../../stores/PanelStore";
import { createTimelineInstance, TimelineProvider } from "../../../editor_host/timeline/TimelineInstance";
import { revealClipMedia } from "../../../editor_host/timeline/components/matchFrame";
import { SourceViewerPanel } from "../../../editor_host/timeline/components/SourceViewerPanel";

const mockAssetGet = jest.fn();

jest.mock("../../../stores/AssetStore", () => ({
  useAssetStore: {
    getState: () => ({
      get: (...args: unknown[]) => mockAssetGet(...args)
    })
  }
}));

jest.mock("../../ui_primitives/VideoPlayer", () => ({
  VideoPlayer: ({ label }: { label?: string }) => (
    <div data-testid="mock-video-player" data-label={label} />
  )
}));

describe("revealClipMedia and SourceViewerPanel integration", () => {
  let libraryApi: AssetGridStoreApi | null = null;

  const CaptureLibrary = () => {
    libraryApi = useAssetGridStoreApi();
    return null;
  };

  beforeEach(() => {
    mockAssetGet.mockReset();
    usePanelStore.getState().setVisibility(false);
    usePanelStore.getState().setActiveView("files");
    const view = render(
      <AssetGridStoreProvider persistKey={LIBRARY_ASSET_GRID_STORE_KEY}>
        <CaptureLibrary />
      </AssetGridStoreProvider>
    );
    act(() => {
      libraryApi?.getState().handleDeselectAssets();
    });
    view.unmount();
  });

  it("reveals clip media in the Library store, updates both selectedAssets and selectedAssetIds, and shows it in SourceViewerPanel", async () => {
    const revealedAsset: Asset = {
      id: "clip-asset-42",
      user_id: "user-1",
      workflow_id: null,
      parent_id: "user-1",
      name: "Ocean Sunrise.mp4",
      content_type: "video/mp4",
      size: 4096,
      created_at: "2026-12-14T00:00:00Z",
      get_url: "/assets/clip-asset-42",
      thumb_url: null,
      duration: 8,
      metadata: null
    };
    mockAssetGet.mockResolvedValueOnce(revealedAsset);

    const instance = createTimelineInstance();
    const { doc, ui } = instance;
    doc.getState().addTrack("video", "V1");
    const v1 = doc.getState().tracks[0].id;
    doc.getState().addClips([
      makeClip({
        trackId: v1,
        mediaType: "video",
        startMs: 1000,
        durationMs: 4000,
        inPointMs: 500,
        currentAssetId: revealedAsset.id,
        status: "generated"
      })
    ]);

    const ok = await revealClipMedia(
      doc.getState(),
      ui.getState(),
      2500,
      "match"
    );

    expect(ok).toBe(true);
    expect(usePanelStore.getState().panel.activeView).toBe("library");
    expect(usePanelStore.getState().panel.isVisible).toBe(true);
    expect(getSelectedAssetForExplorer("library")).toEqual(revealedAsset);
    expect(getSelectedAssetForExplorer("assets")).toEqual(revealedAsset);
    expect(libraryApi?.getState().selectedAssets).toEqual([revealedAsset]);
    expect(libraryApi?.getState().selectedAssetIds).toEqual([revealedAsset.id]);
    expect(ui.getState().panelTab).toBe("source");
    expect(ui.getState().sourceCue).toEqual({
      assetId: revealedAsset.id,
      timeMs: 2000
    });

    render(
      <ThemeProvider theme={mockTheme}>
        <TimelineProvider instance={instance}>
          <SourceViewerPanel />
        </TimelineProvider>
      </ThemeProvider>
    );

    expect(screen.getByText("Ocean Sunrise.mp4")).toBeInTheDocument();
  });
});
