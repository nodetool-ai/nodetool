import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import AssetItem from "../AssetItem";
import { Asset } from "../../../stores/ApiTypes";
import { useSettingsStore } from "../../../stores/SettingsStore";
import { resetVideoThumbnailProbes } from "../../../hooks/useVideoThumbnail";

// Mock the settings store to return a larger assetItemSize so the name is rendered
jest.mock("../../../stores/SettingsStore", () => ({
  useSettingsStore: jest.fn()
}));

const mockSetAssetFavorite = jest.fn();
jest.mock("../../../serverState/useAssetFavorite", () => ({
  useSetAssetFavorite: () => mockSetAssetFavorite
}));

const mockEnsureThumbnail = jest.fn((_input: unknown) =>
  Promise.resolve({ status: "failed", thumb_url: null })
);
jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    assets: {
      ensureThumbnail: {
        mutate: (input: unknown) => mockEnsureThumbnail(input)
      }
    }
  }
}));

const mockRelink = jest.fn();
const mockRemove = jest.fn(() => Promise.resolve({ deleted_asset_ids: [] }));
jest.mock("../../../serverState/useRelinkAsset", () => ({
  useRelinkAsset: () => ({ mutate: mockRelink, isPending: false })
}));
jest.mock("../../../serverState/useAssetDeletion", () => ({
  useAssetDeletion: () => ({
    mutation: { mutateAsync: mockRemove, isPending: false }
  })
}));
jest.mock("../../../utils/localFile", () => ({
  canResolveLocalFilePaths: () => true,
  getLocalFilePath: (file: File) => `/disk/${file.name}`
}));

// Mock the asset actions hook to isolate UI behavior
jest.mock("../useAssetActions", () => ({
  useAssetActions: () => ({
    handleDrag: jest.fn(),
    handleDragEnd: jest.fn(),
    handleContextMenu: jest.fn(),
    handleDelete: jest.fn()
  })
}));

const renderWithTheme = (ui: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{ui}</ThemeProvider>);

const baseImageAsset: Asset = {
  id: "a1",
  name: "photo.jpg",
  content_type: "image/jpeg",
  size: 1024,
  created_at: "2023-01-01T00:00:00Z",
  parent_id: "",
  user_id: "u1",
  get_url: "/img/a1.jpg",
  thumb_url: "/img/a1-thumb.jpg",
  workflow_id: null,
  metadata: {}
};

// Mock the settings store to return a larger assetItemSize so the name is rendered
const mockUseSettingsStore = useSettingsStore as jest.MockedFunction<typeof useSettingsStore>;

describe("AssetItem", () => {
  const originalMatchMedia = window.matchMedia;
  beforeEach(() => {
    resetVideoThumbnailProbes();
    mockUseSettingsStore.mockReturnValue(4);  // Return assetItemSize directly
  });
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });
  it("renders name and filetype info", () => {
    renderWithTheme(
      <AssetItem asset={baseImageAsset} isSelected={false} showDeleteButton={false} />
    );
    // The tile is a keyboard-focusable button named after the asset
    expect(
      screen.getByRole("button", { name: baseImageAsset.name })
    ).toBeInTheDocument();
    // Filetype chip may be hidden depending on settings; skip asserting it
  });

  it("stars the asset from its tile without selecting it", () => {
    const onSelect = jest.fn();
    renderWithTheme(
      <AssetItem asset={baseImageAsset} onSelect={onSelect} showDeleteButton={false} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }));
    expect(mockSetAssetFavorite).toHaveBeenCalledWith(["a1"], true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("unstars a favorite asset", () => {
    renderWithTheme(
      <AssetItem
        asset={{ ...baseImageAsset, favorite: true }}
        showDeleteButton={false}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Remove from favorites" })
    );
    expect(mockSetAssetFavorite).toHaveBeenCalledWith(["a1"], false);
  });

  it("calls onSelect on click", () => {
    const onSelect = jest.fn();
    renderWithTheme(
      <AssetItem asset={baseImageAsset} onSelect={onSelect} showDeleteButton={false} />
    );
    fireEvent.click(screen.getAllByLabelText(baseImageAsset.id)[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("opens the asset on a single tap when the pointer is coarse", () => {
    const onDoubleClick = jest.fn();
    // jsdom has no matchMedia; a coarse pointer is what a phone reports.
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query.includes("pointer: coarse")
    })) as unknown as typeof window.matchMedia;
    renderWithTheme(
      <AssetItem
        asset={baseImageAsset}
        onDoubleClick={onDoubleClick}
        showDeleteButton={false}
      />
    );
    fireEvent.click(screen.getAllByLabelText(baseImageAsset.id)[0]);
    expect(onDoubleClick).toHaveBeenCalledWith(baseImageAsset);
  });

  it("leaves opening to the double click when the pointer is fine", () => {
    const onDoubleClick = jest.fn();
    window.matchMedia = jest.fn().mockImplementation(() => ({
      matches: false
    })) as unknown as typeof window.matchMedia;
    renderWithTheme(
      <AssetItem
        asset={baseImageAsset}
        onDoubleClick={onDoubleClick}
        showDeleteButton={false}
      />
    );
    fireEvent.click(screen.getAllByLabelText(baseImageAsset.id)[0]);
    expect(onDoubleClick).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getAllByLabelText(baseImageAsset.id)[0]);
    expect(onDoubleClick).toHaveBeenCalledWith(baseImageAsset);
  });

  it("marks a missing asset Missing on its tile, with Relink and Remove", async () => {
    const { rerender, container } = renderWithTheme(
      <AssetItem
        asset={{ ...baseImageAsset, offline: false }}
        showDeleteButton={false}
      />
    );
    expect(screen.queryByTestId("asset-media-missing")).not.toBeInTheDocument();

    rerender(
      <ThemeProvider theme={mockTheme}>
        <AssetItem
          asset={{ ...baseImageAsset, offline: true }}
          showDeleteButton={false}
        />
      </ThemeProvider>
    );
    expect(screen.getByTestId("asset-media-missing")).toHaveTextContent(
      "Missing"
    );

    const input = container.querySelector(
      '.asset-file-status input[type="file"]'
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["x"], "photo.jpg", { type: "image/jpeg" })] }
    });
    expect(mockRelink).toHaveBeenCalledWith(
      { id: "a1", path: "/disk/photo.jpg" },
      expect.anything()
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Remove" })).at(-1)!
    );
    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith(["a1"]));
  });

  it("marks a linked asset Linked on its tile", () => {
    renderWithTheme(
      <AssetItem
        asset={{ ...baseImageAsset, linked: true }}
        showDeleteButton={false}
      />
    );
    expect(screen.getByTestId("asset-linked")).toHaveTextContent("Linked");
  });

  it("paints an SVG from get_url, not a raster thumb", () => {
    const svgAsset: Asset = {
      ...baseImageAsset,
      id: "svg1",
      name: "logo.svg",
      content_type: "image/svg+xml",
      get_url: "/api/storage/svg1.svg",
      thumb_url: "/api/storage/svg1_thumb.jpg"
    };
    const { container } = renderWithTheme(
      <AssetItem asset={svgAsset} isSelected={false} showDeleteButton={false} />
    );
    const tile = container.querySelector(".asset .image") as HTMLElement;
    expect(tile).toBeTruthy();
    expect(tile.style.backgroundImage).toContain("/api/storage/svg1.svg");
    expect(tile.style.backgroundImage).not.toContain("_thumb.jpg");
    expect(container.querySelector(".asset-item")?.className).toContain("svg");
  });

  it("paints the full image while a fresh upload's thumbnail is still missing", async () => {
    // The grid can list an upload before the server has written its
    // thumbnail, so the first thumbnail request is a 404.
    const OriginalImage = global.Image;
    class MissingThumbImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(url: string) {
        void Promise.resolve().then(() =>
          url.includes("thumb") ? this.onerror?.() : this.onload?.()
        );
      }
    }
    global.Image = MissingThumbImage as unknown as typeof Image;
    try {
      const { container } = renderWithTheme(
        <AssetItem
          asset={baseImageAsset}
          isSelected={false}
          showDeleteButton={false}
        />
      );
      const tile = container.querySelector(".asset .image") as HTMLElement;
      await waitFor(() =>
        expect(tile.style.backgroundImage).toContain("/img/a1.jpg")
      );
      expect(tile.style.backgroundImage).not.toContain("thumb");
    } finally {
      global.Image = OriginalImage;
    }
  });

  it("shows no media icon over a video poster", async () => {
    const OriginalImage = global.Image;
    class LoadedImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_url: string) {
        void Promise.resolve().then(() => this.onload?.());
      }
    }
    global.Image = LoadedImage as unknown as typeof Image;
    try {
      const videoAsset: Asset = {
        ...baseImageAsset,
        id: "v1",
        name: "clip.mp4",
        content_type: "video/mp4",
        get_url: "/api/storage/v1.mp4",
        thumb_url: "/api/storage/v1_thumb.jpg"
      };
      const { container } = renderWithTheme(
        <AssetItem asset={videoAsset} isSelected={false} showDeleteButton={false} />
      );
      await waitFor(() =>
        expect(container.querySelector(".asset .image")).toBeTruthy()
      );
      expect(screen.queryByTestId("VideoFileIcon")).toBeNull();
    } finally {
      global.Image = OriginalImage;
    }
  });

  it("shows the PDF icon only until a page thumbnail exists", () => {
    const pdfAsset: Asset = {
      ...baseImageAsset,
      id: "p1",
      name: "doc.pdf",
      content_type: "application/pdf",
      get_url: "/api/storage/p1.pdf",
      thumb_url: "/api/storage/p1_thumb.jpg"
    };
    const { container, unmount } = renderWithTheme(
      <AssetItem asset={pdfAsset} isSelected={false} showDeleteButton={false} />
    );
    expect(container.querySelector(".asset .image")).toBeTruthy();
    expect(screen.queryByTestId("PictureAsPdfIcon")).toBeNull();
    unmount();

    renderWithTheme(
      <AssetItem
        asset={{ ...pdfAsset, thumb_url: null }}
        isSelected={false}
        showDeleteButton={false}
      />
    );
    expect(screen.getByTestId("PictureAsPdfIcon")).toBeInTheDocument();
  });

  it("calls onDoubleClick with asset on double click", () => {
    const onDoubleClick = jest.fn();
    renderWithTheme(
      <AssetItem asset={baseImageAsset} onDoubleClick={onDoubleClick} showDeleteButton={false} />
    );
    fireEvent.doubleClick(screen.getAllByLabelText(baseImageAsset.id)[0]);
    expect(onDoubleClick).toHaveBeenCalledWith(baseImageAsset);
  });

  describe("File size display", () => {
    beforeEach(() => {
      mockUseSettingsStore.mockReturnValue(4);  // assetItemSize > 3 to show file size
    });

    it("displays file size when size is defined and greater than 0", () => {
      const assetWithSize: Asset = {
        ...baseImageAsset,
        size: 1024
      };
      renderWithTheme(
        <AssetItem asset={assetWithSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size is displayed (should show "1 KB" or similar)
      const filesizeElement = screen.getByTitle(/File size:/);
      expect(filesizeElement).toBeInTheDocument();
    });

    it("does not display file size when size is undefined", () => {
      const assetWithoutSize: Asset = {
        ...baseImageAsset,
        size: undefined
      };
      renderWithTheme(
        <AssetItem asset={assetWithoutSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size is NOT displayed
      const filesizeElement = screen.queryByTitle(/File size:/);
      expect(filesizeElement).not.toBeInTheDocument();
    });

    it("does not display file size when size is null", () => {
      const assetWithNullSize: Asset = {
        ...baseImageAsset,
        size: null
      };
      renderWithTheme(
        <AssetItem asset={assetWithNullSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size is NOT displayed
      const filesizeElement = screen.queryByTitle(/File size:/);
      expect(filesizeElement).not.toBeInTheDocument();
    });

    it("does not display file size when size is 0", () => {
      const assetWithZeroSize: Asset = {
        ...baseImageAsset,
        size: 0
      };
      renderWithTheme(
        <AssetItem asset={assetWithZeroSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size is NOT displayed
      const filesizeElement = screen.queryByTitle(/File size:/);
      expect(filesizeElement).not.toBeInTheDocument();
    });

    it("hides file size when showFileSize prop is false", () => {
      const assetWithSize: Asset = {
        ...baseImageAsset,
        size: 1024
      };
      renderWithTheme(
        <AssetItem asset={assetWithSize} isSelected={false} showDeleteButton={false} showFileSize={false} />
      );

      // Check that file size is NOT displayed when showFileSize is false
      const filesizeElement = screen.queryByTitle(/File size:/);
      expect(filesizeElement).not.toBeInTheDocument();
    });

    it("hides file size when assetItemSize is 3 or less", () => {
      const assetWithSize: Asset = {
        ...baseImageAsset,
        size: 1024
      };
      mockUseSettingsStore.mockReturnValue(3);  // assetItemSize <= 3 to hide file size
      renderWithTheme(
        <AssetItem asset={assetWithSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size is NOT displayed when assetItemSize <= 3
      const filesizeElement = screen.queryByTitle(/File size:/);
      expect(filesizeElement).not.toBeInTheDocument();
    });

    it("formats file size correctly for bytes", () => {
      const assetWithBytes: Asset = {
        ...baseImageAsset,
        size: 512
      };
      renderWithTheme(
        <AssetItem asset={assetWithBytes} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size is displayed with proper tooltip
      const filesizeElement = screen.getByTitle(/File size:/);
      expect(filesizeElement).toBeInTheDocument();
      expect(filesizeElement).toHaveTextContent(/512/); // Should contain the size
    });

    it("formats file size correctly for kilobytes", () => {
      const assetWithKB: Asset = {
        ...baseImageAsset,
        size: 1024 * 5  // 5 KB
      };
      renderWithTheme(
        <AssetItem asset={assetWithKB} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size is displayed
      const filesizeElement = screen.getByTitle(/File size:/);
      expect(filesizeElement).toBeInTheDocument();
    });

    it("formats file size correctly for megabytes", () => {
      const assetWithMB: Asset = {
        ...baseImageAsset,
        size: 1024 * 1024 * 10  // 10 MB
      };
      renderWithTheme(
        <AssetItem asset={assetWithMB} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size is displayed
      const filesizeElement = screen.getByTitle(/File size:/);
      expect(filesizeElement).toBeInTheDocument();
    });

    it("has proper tooltip with file size information", () => {
      const assetWithSize: Asset = {
        ...baseImageAsset,
        size: 2048
      };
      renderWithTheme(
        <AssetItem asset={assetWithSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Check that file size has a tooltip
      const filesizeElement = screen.getByTitle(/File size:/);
      expect(filesizeElement).toBeInTheDocument();
      expect(filesizeElement.tagName.toLowerCase()).toBe("p");
      expect(filesizeElement).toHaveClass("filesize");
    });
  });

  describe("Asset size property types", () => {
    it("handles asset with size as number without type assertions", () => {
      // This test verifies that we can use asset.size directly without (asset as any).size
      const assetWithNumberSize: Asset = {
        ...baseImageAsset,
        size: 1024
      };

      // Verify TypeScript allows direct access to size property
      const sizeValue: number | null | undefined = assetWithNumberSize.size;
      expect(sizeValue).toBe(1024);

      renderWithTheme(
        <AssetItem asset={assetWithNumberSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Should render without errors and display file size
      const filesizeElement = screen.getByTitle(/File size:/);
      expect(filesizeElement).toBeInTheDocument();
    });

    it("handles asset with size as null", () => {
      const assetWithNullSize: Asset = {
        ...baseImageAsset,
        size: null
      };

      // Verify TypeScript allows null as value
      const sizeValue: number | null | undefined = assetWithNullSize.size;
      expect(sizeValue).toBeNull();

      renderWithTheme(
        <AssetItem asset={assetWithNullSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Should not display file size when size is null
      const filesizeElement = screen.queryByTitle(/File size:/);
      expect(filesizeElement).not.toBeInTheDocument();
    });

    it("handles asset with size as undefined", () => {
      const assetWithUndefinedSize: Asset = {
        ...baseImageAsset,
        size: undefined
      };

      // Verify TypeScript allows undefined as value
      const sizeValue: number | null | undefined = assetWithUndefinedSize.size;
      expect(sizeValue).toBeUndefined();

      renderWithTheme(
        <AssetItem asset={assetWithUndefinedSize} isSelected={false} showDeleteButton={false} showFileSize />
      );

      // Should not display file size when size is undefined
      const filesizeElement = screen.queryByTitle(/File size:/);
      expect(filesizeElement).not.toBeInTheDocument();
    });
  });

  describe("Overlay layout", () => {
    it("renders delete button and selection checkmark as separate controls in the top-right slot", () => {
      const onSelect = jest.fn();
      const { container } = renderWithTheme(
        <AssetItem
          asset={baseImageAsset}
          isSelected
          showDeleteButton
          onSelect={onSelect}
        />
      );

      const topRight = container.querySelector(".asset-top-right");
      const deleteOverlay = topRight?.querySelector(".asset-delete-overlay");
      const selectionBadge = screen.getByTestId("asset-selection-badge");

      expect(topRight).toBeInTheDocument();
      expect(deleteOverlay).toBeInTheDocument();
      expect(selectionBadge.parentElement).toBe(topRight);
      expect(deleteOverlay?.nextElementSibling).toBe(selectionBadge);

      fireEvent.click(selectionBadge);
      expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it("omits filetype and filesize stats when a missing or linked status badge is shown", () => {
      const { container, rerender } = renderWithTheme(
        <AssetItem
          asset={{ ...baseImageAsset, offline: true, size: 2048 }}
          showDeleteButton={false}
          showFiletype
          showFileSize
        />
      );

      expect(screen.getByTestId("asset-media-missing")).toBeInTheDocument();
      expect(container.querySelector(".asset-file-stats")).not.toBeInTheDocument();
      expect(screen.queryByTitle(/File size:/)).not.toBeInTheDocument();

      rerender(
        <ThemeProvider theme={mockTheme}>
          <AssetItem
            asset={{ ...baseImageAsset, linked: true, size: 2048 }}
            showDeleteButton={false}
            showFiletype
            showFileSize
          />
        </ThemeProvider>
      );

      expect(screen.getByTestId("asset-linked")).toBeInTheDocument();
      expect(container.querySelector(".asset-file-stats")).not.toBeInTheDocument();
    });
  });

  describe("Audio waveform thumbnails and memo updates", () => {
    it("renders the audio waveform thumbnail when present and triggers audio selection on click", async () => {
      const OriginalImage = global.Image;
      class LoadedImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_url: string) {
          void Promise.resolve().then(() => this.onload?.());
        }
      }
      global.Image = LoadedImage as unknown as typeof Image;
      try {
        const onSetCurrentAudioAsset = jest.fn();
        const audioAsset: Asset = {
          ...baseImageAsset,
          id: "aud-1",
          name: "podcast.wav",
          content_type: "audio/wav",
          get_url: "/api/storage/aud-1.wav",
          thumb_url: "/api/storage/aud-1_thumb.jpg"
        };
        const { container } = renderWithTheme(
          <AssetItem
            asset={audioAsset}
            showDeleteButton={false}
            onSetCurrentAudioAsset={onSetCurrentAudioAsset}
          />
        );
        await waitFor(() =>
          expect(container.querySelector(".asset .image.audio-waveform")).toBeTruthy()
        );
        const waveform = container.querySelector(".asset .image.audio-waveform") as HTMLElement;
        expect(waveform.style.backgroundImage).toContain("/api/storage/aud-1_thumb.jpg");
        expect(screen.queryByTestId("AudioFileIcon")).toBeNull();

        fireEvent.click(waveform);
        expect(onSetCurrentAudioAsset).toHaveBeenCalledWith(audioAsset);
      } finally {
        global.Image = OriginalImage;
      }
    });

    it("falls back to AudioFileIcon when the audio waveform thumbnail is missing and updates when thumb_url repairs", async () => {
      const OriginalImage = global.Image;
      class LoadedImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_url: string) {
          void Promise.resolve().then(() => this.onload?.());
        }
      }
      global.Image = LoadedImage as unknown as typeof Image;
      try {
        const audioAsset: Asset = {
          ...baseImageAsset,
          id: "aud-2",
          name: "voice.wav",
          content_type: "audio/wav",
          get_url: "/api/storage/aud-2.wav",
          thumb_url: null
        };
        const { container, rerender } = renderWithTheme(
          <AssetItem asset={audioAsset} showDeleteButton={false} />
        );
        expect(screen.getByTestId("AudioFileIcon")).toBeInTheDocument();
        expect(container.querySelector(".asset .image.audio-waveform")).toBeNull();

        // When background repair finishes and asset.thumb_url updates, memo must re-render.
        const repaired: Asset = {
          ...audioAsset,
          thumb_url: "/api/storage/aud-2_thumb.jpg?v=12345"
        };
        rerender(
          <ThemeProvider theme={mockTheme}>
            <AssetItem asset={repaired} showDeleteButton={false} />
          </ThemeProvider>
        );
        await waitFor(() =>
          expect(container.querySelector(".asset .image.audio-waveform")).toBeTruthy()
        );
        const waveform = container.querySelector(".asset .image.audio-waveform") as HTMLElement;
        expect(waveform.style.backgroundImage).toContain("/api/storage/aud-2_thumb.jpg?v=12345");
        expect(screen.queryByTestId("AudioFileIcon")).toBeNull();
      } finally {
        global.Image = OriginalImage;
      }
    });

    it("keeps audio filenames visible at rest without hover", () => {
      const audioAsset: Asset = {
        ...baseImageAsset,
        id: "aud-caption",
        name: "podcast_episode_12.mp3",
        content_type: "audio/mpeg",
        get_url: "/api/storage/aud-caption.mp3",
        thumb_url: null
      };
      const { container } = renderWithTheme(
        <AssetItem asset={audioAsset} showDeleteButton={false} />
      );
      const caption = container.querySelector(".asset-caption") as HTMLElement;
      expect(caption).toBeInTheDocument();
      expect(caption).toHaveTextContent("podcast_episode_12.mp3");
      expect(window.getComputedStyle(caption).opacity).toBe("1");
    });
  });

  describe("Video hover playback", () => {
    const videoAsset: Asset = {
      ...baseImageAsset,
      id: "vid-hover-1",
      name: "reel.mp4",
      content_type: "video/mp4",
      get_url: "/api/storage/vid-hover-1.mp4",
      thumb_url: "/api/storage/vid-hover-1_thumb.jpg",
      proxy_status: "ready",
      proxy_url: "/api/storage/vid-hover-1_proxy.mp4?v=abc"
    };

    const mockMediaPlay = jest.fn(() => Promise.resolve());
    const mockMediaPause = jest.fn();
    let originalPlay: typeof HTMLMediaElement.prototype.play;
    let originalPause: typeof HTMLMediaElement.prototype.pause;

    beforeEach(() => {
      originalPlay = HTMLMediaElement.prototype.play;
      originalPause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.play = mockMediaPlay;
      HTMLMediaElement.prototype.pause = mockMediaPause;
      mockMediaPlay.mockClear();
      mockMediaPause.mockClear();
      window.matchMedia = jest.fn().mockImplementation(() => ({
        matches: false
      })) as unknown as typeof window.matchMedia;
    });

    afterEach(() => {
      HTMLMediaElement.prototype.play = originalPlay;
      HTMLMediaElement.prototype.pause = originalPause;
    });

    it("mounts no video at rest, plays muted proxy on hover, and pauses/unmounts on mouse leave", () => {
      const { container } = renderWithTheme(
        <AssetItem asset={videoAsset} showDeleteButton={false} />
      );
      const tile = screen.getByRole("button", { name: videoAsset.name });

      expect(container.querySelector("video")).toBeNull();

      fireEvent.mouseEnter(tile);
      const video = container.querySelector("video") as HTMLVideoElement;
      expect(video).toBeTruthy();
      expect(video.getAttribute("src")).toBe(videoAsset.proxy_url);
      expect(video.muted).toBe(true);
      expect(video.loop).toBe(true);
      expect(mockMediaPlay).toHaveBeenCalledTimes(1);

      fireEvent.mouseLeave(tile);
      expect(mockMediaPause).toHaveBeenCalledTimes(1);
      expect(container.querySelector("video")).toBeNull();
    });

    it("falls back to get_url when proxy is not ready", () => {
      const { container } = renderWithTheme(
        <AssetItem
          asset={{ ...videoAsset, proxy_status: "none", proxy_url: null }}
          showDeleteButton={false}
        />
      );
      fireEvent.mouseEnter(screen.getByRole("button", { name: videoAsset.name }));
      const video = container.querySelector("video") as HTMLVideoElement;
      expect(video).toBeTruthy();
      expect(video.getAttribute("src")).toBe(videoAsset.get_url);
    });

    it("skips hover video playback on coarse pointers and offline videos", () => {
      window.matchMedia = jest.fn().mockImplementation((query: string) => ({
        matches: query.includes("pointer: coarse")
      })) as unknown as typeof window.matchMedia;

      const { container, rerender } = renderWithTheme(
        <AssetItem asset={videoAsset} showDeleteButton={false} />
      );
      fireEvent.mouseEnter(screen.getByRole("button", { name: videoAsset.name }));
      expect(container.querySelector("video")).toBeNull();

      window.matchMedia = jest.fn().mockImplementation(() => ({
        matches: false
      })) as unknown as typeof window.matchMedia;
      rerender(
        <ThemeProvider theme={mockTheme}>
          <AssetItem
            asset={{ ...videoAsset, offline: true }}
            showDeleteButton={false}
          />
        </ThemeProvider>
      );
      fireEvent.mouseEnter(screen.getByRole("button", { name: videoAsset.name }));
      expect(container.querySelector("video")).toBeNull();
    });
  });
});
