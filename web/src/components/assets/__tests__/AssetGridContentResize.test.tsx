import React from "react";
import { act, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { useAssetGridStore } from "../../../stores/AssetGridStore";
import { useSettingsStore } from "../../../stores/SettingsStore";
import type { Asset } from "../../../stores/ApiTypes";

jest.mock("../../../serverState/useAssets", () => ({
  __esModule: true,
  default: () => ({
    folderFilesFiltered: [],
    isLoading: true,
    isLoadingMore: false,
    error: null,
    refetchAssets: jest.fn()
  })
}));
jest.mock("../../../stores/ContextMenuStore", () => ({
  __esModule: true,
  default: <T,>(selector: (state: { openContextMenu: jest.Mock }) => T) =>
    selector({ openContextMenu: jest.fn() })
}));
jest.mock("../AssetItem", () => ({
  __esModule: true,
  default: ({ asset }: { asset: Asset }) => (
    <div data-testid="asset-tile">{asset.name}</div>
  )
}));
// jsdom has no layout, so every row counts as visible at its estimated size.
jest.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({
    count,
    estimateSize
  }: {
    count: number;
    estimateSize: (index: number) => number;
  }) => ({
    getTotalSize: () => 0,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        key: index,
        index,
        start: 0,
        size: estimateSize(index)
      })),
    measure: jest.fn()
  })
}));

import AssetGridContent from "../AssetGridContent";

const images = Array.from(
  { length: 6 },
  (_, index) =>
    ({
      id: `img-${index}`,
      name: `still-${index}.png`,
      content_type: "image/png",
      user_id: "u1",
      parent_id: "root",
      created_at: "2026-12-14T00:00:00Z"
    }) as Asset
);

const observed = new Map<Element, ResizeObserverCallback>();

class FakeResizeObserver {
  private targets = new Set<Element>();
  constructor(private callback: ResizeObserverCallback) {}
  observe(target: Element): void {
    this.targets.add(target);
    observed.set(target, this.callback);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
    observed.delete(target);
  }
  disconnect(): void {
    this.targets.forEach((target) => observed.delete(target));
    this.targets.clear();
  }
}

/** Report a width the way a browser does: an element that left the page is 0. */
const layout = (width: number): void => {
  act(() => {
    for (const [target, callback] of [...observed]) {
      const size = target.isConnected ? width : 0;
      callback(
        [
          { target, contentRect: { width: size, height: size } }
        ] as unknown as ResizeObserverEntry[],
        {} as ResizeObserver
      );
    }
  });
};

const grid = (assets: Asset[]): React.ReactElement => (
  <ThemeProvider theme={mockTheme}>
    <AssetGridContent assets={assets} hideSingleGroupHeader />
  </ThemeProvider>
);

const rowHeights = (container: HTMLElement): number[] =>
  Array.from(
    container.querySelectorAll<HTMLElement>(".asset-list > div > div"),
    (row) => parseFloat(row.style.height)
  );

describe("AssetGridContent width", () => {
  const original = globalThis.ResizeObserver;

  beforeEach(() => {
    observed.clear();
    globalThis.ResizeObserver =
      FakeResizeObserver as unknown as typeof ResizeObserver;
    useAssetGridStore.setState({
      typeFilter: "all",
      favoritesOnly: false,
      viewMode: "grid",
      collapsedAssetGroups: [],
      selectedAssetIds: []
    });
    useSettingsStore.setState((state) => ({
      ...state,
      settings: { ...state.settings, assetItemSize: 2 }
    }));
  });

  afterEach(() => {
    globalThis.ResizeObserver = original;
  });

  it("sizes the tiles when assets arrive before the first measurement", () => {
    const { container, rerender } = render(grid([]));
    rerender(grid(images));
    layout(400);

    expect(screen.getAllByTestId("asset-tile")).toHaveLength(images.length);
    const heights = rowHeights(container);
    // Four 84px tiles fit in 400px, so six images need two rows.
    expect(heights).toHaveLength(2);
    heights.forEach((height) => expect(height).toBeGreaterThan(84));
  });

  it("follows the panel width after the loading state is gone", () => {
    const { container, rerender } = render(grid([]));
    layout(400);
    rerender(grid(images));
    layout(200);

    // Two tiles fit in 200px, so six images need three rows.
    expect(rowHeights(container)).toHaveLength(3);
  });
});
