import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import AssetSearchInput from "../../../components/assets/AssetSearchInput";

// Mock the stores and hooks
jest.mock("../../../stores/AssetGridStore", () => ({
  useAssetGridStore: (
    selector: (state: {
      isGlobalSearchMode: boolean;
      setIsGlobalSearchMode: jest.Mock;
      globalSearchResults: unknown[];
      setGlobalSearchResults: jest.Mock;
      setIsGlobalSearchActive: jest.Mock;
      setGlobalSearchQuery: jest.Mock;
    }) => unknown
  ) => {
    const mockState = {
      isGlobalSearchMode: false,
      setIsGlobalSearchMode: jest.fn(),
      globalSearchResults: [],
      setGlobalSearchResults: jest.fn(),
      setIsGlobalSearchActive: jest.fn(),
      setGlobalSearchQuery: jest.fn()
    };
    return selector(mockState);
  }
}));

jest.mock("../../../serverState/useAssetSearch", () => ({
  useAssetSearch: () => ({
    searchAssets: jest.fn().mockResolvedValue({ assets: [] })
  })
}));

const renderWithTheme = (component: React.ReactElement) => {
  return render(<ThemeRoot>{component}</ThemeRoot>);
};

describe("AssetSearchInput - Basic Functionality", () => {
  const mockOnLocalSearchChange = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should not crash when switching modes", async () => {

    renderWithTheme(
      <AssetSearchInput onLocalSearchChange={mockOnLocalSearchChange} />
    );

    const toggleButton = screen.getByTestId("asset-search-mode-toggle");

    // Should not crash when clicking mode toggle multiple times
    expect(() => {
      fireEvent.click(toggleButton);
      fireEvent.click(toggleButton);
      fireEvent.click(toggleButton);
    }).not.toThrow();
  });

  it("should not crash with empty search input", async () => {

    renderWithTheme(
      <AssetSearchInput onLocalSearchChange={mockOnLocalSearchChange} />
    );

    const searchInput = screen.getByTestId("asset-search-input-field");

    // Should not crash with empty input
    expect(() => {
      fireEvent.change(searchInput, { target: { value: "" } });
    }).not.toThrow();
  });

  it("should not break keyboard navigation", async () => {

    renderWithTheme(
      <AssetSearchInput onLocalSearchChange={mockOnLocalSearchChange} />
    );

    const searchInput = screen.getByTestId("asset-search-input-field");

    // Should not crash with keyboard events
    expect(() => {
      fireEvent.keyDown(searchInput, { key: "Enter" });
      fireEvent.keyDown(searchInput, { key: "Escape" });
      fireEvent.keyDown(searchInput, { key: "Backspace", metaKey: true });
    }).not.toThrow();
  });

  it("should handle rapid mode switching gracefully", async () => {

    renderWithTheme(
      <AssetSearchInput onLocalSearchChange={mockOnLocalSearchChange} />
    );

    const toggleButton = screen.getByTestId("asset-search-mode-toggle");
    const searchInput = screen.getByTestId("asset-search-input-field");

    // Rapid mode switching while typing
    expect(() => {
      fireEvent.change(searchInput, { target: { value: "test" } });
      fireEvent.click(toggleButton);
      fireEvent.change(searchInput, { target: { value: "test2" } });
      fireEvent.click(toggleButton);
    }).not.toThrow();
  });
});
