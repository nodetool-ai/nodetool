import React from "react";
import { render, screen } from "@testing-library/react";

import type { Asset } from "../../../stores/ApiTypes";
import type { CreateFeedItem } from "../createFeed";

const viewerProps: { sortedAssets?: Asset[]; asset?: Asset }[] = [];
jest.mock("../../assets/AssetViewer", () => ({
  __esModule: true,
  default: (props: { sortedAssets?: Asset[]; asset?: Asset }) => {
    viewerProps.push(props);
    return <div data-testid="viewer" />;
  }
}));

const fetchedById: Record<string, Asset> = {};
jest.mock("../../../hooks/assets/useAssetsForLocators", () => ({
  __esModule: true,
  useAssetsForLocators: (sources: (string | null)[]) =>
    sources.map((source) =>
      source ? fetchedById[source.replace("asset://", "")] : undefined
    )
}));

import CreateFeedViewer, { galleryAssetsFor } from "../CreateFeedViewer";

const asset = (id: string, contentType: string): Asset =>
  ({
    id,
    content_type: contentType,
    name: id,
    get_url: `/storage/${id}`
  }) as Asset;

const item = (
  key: string,
  kind: CreateFeedItem["kind"],
  record: Asset | null,
  assetId: string | null = record?.id ?? null
): CreateFeedItem => ({
  key,
  kind,
  status: assetId ? "generated" : "generating",
  prompt: null,
  model: null,
  presetIds: [],
  assetId,
  asset: record,
  createdAt: 0,
  error: null,
  generation: null,
  request: null
});

describe("galleryAssetsFor", () => {
  it("lists the shown tiles in order and skips takes with no asset yet", () => {
    const a = asset("a", "image/png");
    const c = asset("c", "image/png");
    const items = [
      item("a", "image", a),
      item("b", "image", null, null),
      item("c", "image", null, "c")
    ];
    expect(galleryAssetsFor(items, [undefined, undefined, c], a)).toEqual([
      a,
      c
    ]);
  });

  it("stands the opened asset in for its tile until the fetch lands", () => {
    const opened = asset("c", "image/png");
    const items = [item("c", "image", null, "c")];
    expect(galleryAssetsFor(items, [undefined], opened)).toEqual([opened]);
  });
});

describe("CreateFeedViewer", () => {
  beforeEach(() => {
    viewerProps.length = 0;
  });

  it("pages only through the tiles the grid shows", async () => {
    const image1 = asset("i1", "image/png");
    const image2 = asset("i2", "image/png");
    fetchedById.i2 = image2;
    // Home filtered to images: the video tile is not in the list it passes.
    const shown = [item("i1", "image", image1), item("g:i2", "image", null, "i2")];

    render(
      <CreateFeedViewer items={shown} asset={image1} onClose={jest.fn()} />
    );

    await screen.findByTestId("viewer");
    const last = viewerProps[viewerProps.length - 1];
    expect(last.asset).toBe(image1);
    expect(last.sortedAssets?.map((entry) => entry.id)).toEqual(["i1", "i2"]);
  });
});
