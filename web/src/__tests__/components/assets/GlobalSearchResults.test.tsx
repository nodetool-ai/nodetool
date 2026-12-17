import React from "react";
import "@testing-library/jest-dom";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import GlobalSearchResults from "../../../components/assets/GlobalSearchResults";
import { AssetWithPath } from "../../../stores/ApiTypes";
import mockTheme from "../../../__mocks__/themeMock";

jest.mock("../../../stores/BASE_URL", () => ({
  BASE_URL: "http://localhost:7777"
}));

// MUI Tooltip can access theme vars; keep Tooltip pass-through
jest.mock("@mui/material", () => {
  const actual = jest.requireActual("@mui/material");
  return {
    ...actual,
    Tooltip: ({ children }: React.PropsWithChildren) => <>{children}</>
  };
});

// Mock the stores and hooks
jest.mock("../../../hooks/assets/useAssetSelection", () => ({
  useAssetSelection: () => ({
    selectedAssetIds: [],
    handleSelectAsset: jest.fn()
  })
}));

jest.mock("../../../config/IconForType", () => ({
  IconForType: () => <div>Icon</div>
}));

jest.mock("@mui/material/styles", () => ({
  ...jest.requireActual("@mui/material/styles"),
  useTheme: () => mockTheme
}));

jest.mock("../../../stores/ContextMenuStore", () => ({
  __esModule: true,
  default: (selector: (state: { openContextMenu: jest.Mock }) => unknown) => {
    const mockState = {
      openContextMenu: jest.fn()
    };
    return selector(mockState);
  }
}));

const mockSetGlobalSearchResults = jest.fn();
const mockSearchAssets = jest.fn();
const mockSetGlobalSearchPagination = jest.fn();
const mockSetGlobalSearchLoadingMore = jest.fn();
let mockPagination = {
  query: "test",
  scopeKey: "project-a",
  nextCursor: null as string | null,
  totalCount: null as number | null,
  isSearching: false,
  isLoadingMore: false
};

jest.mock("../../../serverState/useAssetSearch", () => ({
  GLOBAL_SEARCH_PAGE_SIZE: 100,
  useAssetSearch: () => ({
    searchAssets: mockSearchAssets,
    isSearching: false,
    scopeKey: "project-a",
    pagination: mockPagination,
    setGlobalSearchPagination: mockSetGlobalSearchPagination,
    setGlobalSearchLoadingMore: mockSetGlobalSearchLoadingMore
  })
}));

jest.mock("../../../stores/AssetGridStore", () => ({
  useAssetGridStore: (
    selector: (state: {
      globalSearchQuery: string;
      setGlobalSearchResults: jest.Mock;
    }) => unknown
  ) => {
    const mockState = {
      globalSearchQuery: "test",
      setGlobalSearchResults: mockSetGlobalSearchResults
    };
    return selector(mockState);
  }
}));

const renderWithTheme = (component: React.ReactElement) => {
  return render(<ThemeProvider theme={mockTheme}>{component}</ThemeProvider>);
};

describe("GlobalSearchResults - Stability", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPagination = {
      query: "test",
      scopeKey: "project-a",
      nextCursor: null,
      totalCount: null,
      isSearching: false,
      isLoadingMore: false
    };
  });

  const mockAssets: AssetWithPath[] = [
    {
      id: "1",
      name: "test-image.jpg",
      content_type: "image/jpeg",
      size: 1024,
      user_id: "user1",
      parent_id: "folder1",
      workflow_id: null,
      created_at: new Date().toISOString(),
      get_url: "/api/assets/1",
      thumb_url: "/api/assets/1/thumb",
      folder_name: "Test Folder",
      folder_path: "Home / Test Folder",
      folder_id: "folder1",
      project_id: "project-b"
    }
  ];

  it("should render without crashing", () => {
    expect(() => {
      renderWithTheme(<GlobalSearchResults results={mockAssets} />);
    }).not.toThrow();
  });

  it("should handle empty results gracefully", () => {
    expect(() => {
      renderWithTheme(<GlobalSearchResults results={[]} />);
    }).not.toThrow();

    // Should show empty state
    expect(
      screen.getByText(/no assets found matching your search/i)
    ).toBeInTheDocument();
  });

  it("should not break when clicking results", () => {
    const mockOnAssetDoubleClick = jest.fn();

    renderWithTheme(
      <GlobalSearchResults
        results={mockAssets}
        onAssetDoubleClick={mockOnAssetDoubleClick}
      />
    );

    const resultItem = screen
      .getByText("test-image.jpg")
      .closest(".search-result-item");

    expect(() => {
      if (resultItem) {
        fireEvent.click(resultItem);
        fireEvent.doubleClick(resultItem);
      }
    }).not.toThrow();
  });

  it("preserves the result project when navigating to its folder", async () => {
    const onNavigateToFolder = jest.fn();
    renderWithTheme(
      <GlobalSearchResults
        results={mockAssets}
        onNavigateToFolder={onNavigateToFolder}
      />
    );

    await userEvent.click(screen.getByRole("button", { name: "Go to folder" }));

    expect(onNavigateToFolder).toHaveBeenCalledWith(
      "folder1",
      "Home / Test Folder",
      "project-b"
    );
  });

  it("should handle large result sets without freezing", () => {
    const largeAssetList: AssetWithPath[] = Array.from(
      { length: 100 },
      (_, i) => ({
        id: `asset-${i}`,
        name: `asset-${i}.jpg`,
        content_type: "image/jpeg",
        size: 1024 * i,
        user_id: "user1",
        parent_id: "folder1",
        workflow_id: null,
        created_at: new Date().toISOString(),
        get_url: `/api/assets/asset-${i}`,
        thumb_url: `/api/assets/asset-${i}/thumb`,
        folder_name: "Test Folder",
        folder_path: "Home / Test Folder",
        folder_id: "folder1"
      })
    );

    expect(() => {
      renderWithTheme(<GlobalSearchResults results={largeAssetList} />);
    }).not.toThrow();
  });

  it("displays server total separately from loaded count and loads the next page", async () => {
    mockPagination = {
      query: "test",
      scopeKey: "project-a",
      nextCursor: "cursor-2",
      totalCount: 250,
      isSearching: false,
      isLoadingMore: false
    };
    const nextAsset: AssetWithPath = {
      ...mockAssets[0],
      id: "2",
      name: "page2-image.jpg"
    };
    mockSearchAssets.mockResolvedValueOnce({
      assets: [mockAssets[0], nextAsset],
      next_cursor: "cursor-3",
      total_count: 250
    });

    renderWithTheme(<GlobalSearchResults results={mockAssets} />);

    expect(screen.getByTestId("global-search-results-count")).toHaveTextContent(
      /250 results for "test" · 1 of 250/i
    );

    await userEvent.click(screen.getByTestId("global-search-load-more"));

    expect(mockSearchAssets).toHaveBeenCalledWith(
      "test",
      undefined,
      100,
      "cursor-2",
      expect.any(AbortSignal)
    );
    expect(mockSetGlobalSearchResults).toHaveBeenCalledWith([
      mockAssets[0],
      nextAsset
    ]);
    expect(mockSetGlobalSearchPagination).toHaveBeenCalledWith({
      query: "test",
      nextCursor: "cursor-3",
      totalCount: 250
    });
  });
});
