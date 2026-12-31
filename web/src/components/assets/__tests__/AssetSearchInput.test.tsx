import fs from "fs";
import path from "path";
import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useAssetGridStore } from "../../../stores/AssetGridStore";
import AssetSearchInput from "../AssetSearchInput";

const mockSearchAssets = jest.fn();
const mockSetGlobalSearchPagination = jest.fn();
const mockSetGlobalSearchSearching = jest.fn();
const mockClearGlobalSearchPagination = jest.fn();

jest.mock("../../../serverState/useAssetSearch", () => ({
  GLOBAL_SEARCH_PAGE_SIZE: 100,
  useAssetSearch: () => ({
    searchAssets: mockSearchAssets,
    isSearching: false,
    setGlobalSearchPagination: mockSetGlobalSearchPagination,
    setGlobalSearchSearching: mockSetGlobalSearchSearching,
    clearGlobalSearchPagination: mockClearGlobalSearchPagination
  })
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockSearchAssets.mockResolvedValue({
    assets: [],
    next_cursor: null,
    total_count: 0
  });
  useAssetGridStore.setState(useAssetGridStore.getInitialState());
});

it("switches search scope with Tab, Enter and Space", async () => {
  const user = userEvent.setup();
  render(
    <ThemeRoot>
      <AssetSearchInput onLocalSearchChange={jest.fn()} />
    </ThemeRoot>
  );

  await user.tab();
  expect(screen.getByRole("button", { name: "Switch to global search" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("textbox", { name: "Search all assets" })).toHaveAttribute(
    "data-search-mode",
    "global"
  );
  expect(screen.getByRole("button", { name: "Switch to local search" })).toHaveFocus();
  await user.keyboard(" ");
  expect(screen.getByRole("textbox", { name: "Search all assets" })).toHaveAttribute(
    "data-search-mode",
    "local"
  );
});

it("clears a search by keyboard and returns focus to the input", async () => {
  const user = userEvent.setup();
  const onLocalSearchChange = jest.fn();
  render(
    <ThemeRoot>
      <AssetSearchInput onLocalSearchChange={onLocalSearchChange} />
    </ThemeRoot>
  );
  const input = screen.getByRole("textbox", { name: "Search all assets" });
  expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  await user.tab();
  await user.tab();
  expect(input).toHaveFocus();
  await user.keyboard("flowers");
  await user.tab();
  expect(screen.getByRole("button", { name: "Clear search" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(input).toHaveValue("");
  expect(input).toHaveFocus();
  expect(onLocalSearchChange).toHaveBeenLastCalledWith("");
  expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  await user.tab();
  expect(document.body).toHaveFocus();
});

it("uses the compact label font size to match toolbar controls", () => {
  render(
    <ThemeRoot>
      <AssetSearchInput onLocalSearchChange={jest.fn()} />
    </ThemeRoot>
  );
  const input = screen.getByRole("textbox", { name: "Search all assets" });
  expect(input).toHaveClass("nt-search-input-control");
  expect(input.closest(".nt-search-input")).toHaveClass("nt-search-input--dense");
  const css = fs.readFileSync(
    path.resolve(__dirname, "../../../../../packages/ui/src/styles/formInputs.css"),
    "utf8"
  );
  expect(css).toMatch(
    /\.nt-search-input--dense\s+\.nt-search-input-control\s*\{[^}]*font-size:\s*var\(--nt-font-size-label\)/
  );
});

it("retains next_cursor and total_count when running a global search", async () => {
  const user = userEvent.setup();
  mockSearchAssets.mockResolvedValue({
    assets: [{ id: "a1", name: "fox.png" }],
    next_cursor: "cursor-2",
    total_count: 250
  });

  render(
    <ThemeRoot>
      <AssetSearchInput onLocalSearchChange={jest.fn()} debounceTime={0} />
    </ThemeRoot>
  );

  await user.click(screen.getByRole("button", { name: "Switch to global search" }));
  await user.type(screen.getByRole("textbox", { name: "Search all assets" }), "fox");

  await waitFor(() =>
    expect(mockSetGlobalSearchPagination).toHaveBeenCalledWith({
      query: "fox",
      nextCursor: "cursor-2",
      totalCount: 250
    })
  );
});
