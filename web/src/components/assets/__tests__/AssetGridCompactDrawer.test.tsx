import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { useAssetGridStore } from "../../../stores/AssetGridStore";
import { useSettingsStore } from "../../../stores/SettingsStore";
import type { Asset } from "../../../stores/ApiTypes";

const mockUploadAsset = jest.fn();
let mockAssetsData: {
  folderFiles: Asset[];
  folderFilesFiltered: Asset[];
  typeCounts: Record<string, number>;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: null;
  projectId: string;
  refetchAssets: jest.Mock;
} = {
  folderFiles: [],
  folderFilesFiltered: [],
  typeCounts: {
    image: 0,
    video: 0,
    audio: 0,
    model_3d: 0,
    text: 0,
    application: 0,
    other: 0
  },
  isLoading: false,
  isLoadingMore: false,
  error: null,
  projectId: "proj-1",
  refetchAssets: jest.fn()
};

jest.mock("../../../serverState/useAssets", () => {
  const hook = () => mockAssetsData;
  return { __esModule: true, default: hook, useAssets: hook };
});
jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: () => ({ uploadAsset: mockUploadAsset, isUploading: false })
}));
jest.mock("../../../lib/websocket/openProjectSignal", () => ({
  useOpenProjectConnection: jest.fn()
}));
jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: <T,>(
    selector: (state: { currentWorkflowId: null }) => T
  ) => selector({ currentWorkflowId: null })
}));
jest.mock("../../../stores/ContextMenuStore", () => ({
  __esModule: true,
  default: <T,>(
    selector: (state: { openMenuType: null; openContextMenu: jest.Mock }) => T
  ) => selector({ openMenuType: null, openContextMenu: jest.fn() })
}));
jest.mock("../../../stores/KeyPressedStore", () => ({
  useKeyPressedStore: <T,>(
    selector: (state: { isKeyPressed: () => boolean }) => T
  ) => selector({ isKeyPressed: () => false })
}));
jest.mock("../../../hooks/assets/useAssetGridShortcuts", () => ({
  useAssetGridShortcuts: jest.fn()
}));
jest.mock("../hooks/useClickOutsideDeselect", () => ({
  __esModule: true,
  default: jest.fn()
}));
jest.mock("../hooks/useImportModeChoice", () => ({
  useImportModeChoice: (onStart: (files: File[]) => void) => ({
    request: null,
    importFiles: onStart,
    choose: jest.fn(),
    cancel: jest.fn()
  })
}));
jest.mock("../AssetViewer", () => ({ __esModule: true, default: () => null }));
jest.mock("../AssetDeleteConfirmation", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../AssetRenameConfirmation", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../ImageCompareDialog", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../TransformWithWorkflowDialog", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../AssetUploadOverlay", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../AssetImportDialog", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../OpenverseDialog", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../context_menus/AssetItemContextMenu", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../context_menus/AssetGridContextMenu", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../audio/AudioPlayer", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../Dropzone", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>
}));
jest.mock("../AssetItem", () => ({
  __esModule: true,
  default: ({ asset }: { asset: Asset }) => (
    <div data-testid="asset-tile">{asset.name}</div>
  )
}));

jest.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 100,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        key: index,
        index,
        start: index * 100,
        size: 100
      })),
    measure: jest.fn()
  })
}));

import AssetGrid from "../AssetGrid";

const makeAsset = (id: string, name: string, content_type: string): Asset =>
  ({
    id,
    name,
    content_type,
    user_id: "u1",
    parent_id: "root",
    created_at: "2026-12-14T00:00:00Z"
  }) as Asset;

describe("AssetGrid compactDrawer mode", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAssetGridStore.setState({
      assetSearchTerm: "",
      typeFilter: "all",
      favoritesOnly: false,
      viewMode: "grid",
      collapsedAssetGroups: [],
      selectedAssetIds: [],
      isGlobalSearchActive: false,
      isGlobalSearchMode: false
    });
    useSettingsStore.setState((state) => ({
      ...state,
      settings: {
        ...state.settings,
        assetsOrder: "date",
        assetItemSize: 2
      }
    }));
  });

  it("renders a single compact toolbar row (Search, Type, Upload, overflow menu) and hides redundant single-group headers", async () => {
    const user = userEvent.setup();
    const images = [
      makeAsset("img-1", "hero.png", "image/png"),
      makeAsset("img-2", "still.png", "image/png")
    ];
    mockAssetsData = {
      ...mockAssetsData,
      folderFiles: images,
      folderFilesFiltered: images,
      typeCounts: {
        image: 2,
        video: 0,
        audio: 0,
        model_3d: 0,
        text: 0,
        application: 0,
        other: 0
      }
    };

    const { container } = render(
      <ThemeProvider theme={mockTheme}>
        <AssetGrid compactDrawer maxItemSize={5} />
      </ThemeProvider>
    );

    // Search input, Upload button, and overflow button sit on Row 2.
    expect(screen.getByPlaceholderText("Search")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "More library options" })
    ).toBeInTheDocument();
    expect(container.querySelector(".asset-menu-toolbar")).toBeNull();
    // Single-group folder hides the redundant IMAGES divider in compact drawer mode.
    expect(container.querySelector(".content-type-header")).toBeNull();

    // Overflow menu exposes Favorites, Sort, and View options.
    await user.click(
      screen.getByRole("button", { name: "More library options" })
    );
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Favorites" }));
    expect(useAssetGridStore.getState().favoritesOnly).toBe(true);

    await user.click(
      screen.getByRole("button", { name: "More library options" })
    );
    await user.click(
      screen.getByRole("menuitemradio", { name: "Name (A to Z)" })
    );
    expect(useSettingsStore.getState().settings.assetsOrder).toBe("name");
  });

  it("shows inline Type dropdown and group headers when multiple asset types exist", async () => {
    const user = userEvent.setup();
    const mixed = [
      makeAsset("img-1", "hero.png", "image/png"),
      makeAsset("aud-1", "score.mp3", "audio/mpeg")
    ];
    mockAssetsData = {
      ...mockAssetsData,
      folderFiles: mixed,
      folderFilesFiltered: mixed,
      typeCounts: {
        image: 1,
        video: 0,
        audio: 1,
        model_3d: 0,
        text: 0,
        application: 0,
        other: 0
      }
    };

    const { container } = render(
      <ThemeProvider theme={mockTheme}>
        <AssetGrid compactDrawer maxItemSize={5} />
      </ThemeProvider>
    );

    // Inline Type selector appears once (in Row 2, not duplicated in AssetFilesPanel).
    const typeTriggers = screen.getAllByRole("button", {
      name: "Filter by file type"
    });
    expect(typeTriggers).toHaveLength(1);
    expect(typeTriggers[0]).toHaveTextContent("Type");

    // Multiple groups keep their dividers when showing all types.
    expect(container.querySelectorAll(".content-type-header")).toHaveLength(2);

    // Collapse all is tucked inside the overflow menu.
    await user.click(
      screen.getByRole("button", { name: "More library options" })
    );
    await user.click(screen.getByRole("menuitem", { name: "Collapse all" }));
    expect(useAssetGridStore.getState().collapsedAssetGroups).toEqual([
      "image",
      "audio"
    ]);
  });
});
