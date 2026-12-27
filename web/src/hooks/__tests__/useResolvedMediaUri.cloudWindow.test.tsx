import { renderHook } from "@testing-library/react";
import { useQueries, useQuery } from "@tanstack/react-query";

jest.mock("../../lib/cloud/cloudWindow", () => ({
  __esModule: true,
  CLOUD_WINDOW: { server: "https://api.nodetool.ai", account: "u1" },
  isCloudWindow: () => true
}));
jest.mock("../../stores/BASE_URL", () => ({
  __esModule: true,
  BASE_URL: "https://api.nodetool.ai"
}));

const mockGetAsset = jest.fn();
jest.mock("../../stores/AssetStore", () => ({
  __esModule: true,
  useAssetStore: jest.fn(
    (selector: (state: { get: typeof mockGetAsset }) => unknown) =>
      selector({ get: mockGetAsset })
  )
}));

jest.mock("@tanstack/react-query", () => ({
  __esModule: true,
  skipToken: Symbol("skipToken"),
  useQuery: jest.fn(),
  useQueries: jest.fn()
}));

import {
  useResolvedMedia,
  useResolvedMediaUri,
  useResolvedMediaUris
} from "../useResolvedMediaUri";

const mockUseQuery = useQuery as jest.MockedFunction<typeof useQuery>;
const mockUseQueries = useQueries as jest.MockedFunction<typeof useQueries>;

describe("useResolvedMediaUri in Cloud Window (u08-01)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseQuery.mockReturnValue({ data: undefined } as any);
    mockUseQueries.mockReturnValue([] as any);
  });

  it("rewrites relative and same-origin /api/storage and /api/assets URLs in useResolvedMedia", () => {
    mockUseQuery.mockReturnValue({
      data: {
        get_url: "/api/storage/u1/a1.png",
        thumb_url: "https://api.nodetool.ai/api/assets/a1/thumb.jpg",
        content_type: "image/png"
      }
    } as any);

    const { result } = renderHook(() => useResolvedMedia("asset://a1"));
    expect(result.current.url).toBe(
      "nodetool-cloud://api.nodetool.ai/api/storage/u1/a1.png"
    );
    expect(result.current.thumbUrl).toBe(
      "nodetool-cloud://api.nodetool.ai/api/assets/a1/thumb.jpg"
    );
  });

  it("passes external signed HTTPS URLs through in useResolvedMediaUri", () => {
    mockUseQuery.mockReturnValue({
      data: {
        get_url: "https://cdn.example.com/signed/u1/a1.png?sig=1"
      }
    } as any);

    const { result } = renderHook(() => useResolvedMediaUri("asset://a1"));
    expect(result.current).toBe("https://cdn.example.com/signed/u1/a1.png?sig=1");
  });

  it("rewrites same-origin and relative asset URLs in useResolvedMediaUris", () => {
    mockUseQueries.mockReturnValue([
      { data: { get_url: "/api/storage/u1/a1.png" } },
      { data: { get_url: "https://api.nodetool.ai/api/assets/a2/file.mp4" } },
      { data: { get_url: "https://cdn.example.com/signed/a3.png?sig=1" } }
    ] as any);

    const { result } = renderHook(() =>
      useResolvedMediaUris(["asset://a1", "asset://a2", "asset://a3", "/api/storage/u1/static.png"])
    );

    expect(result.current).toEqual([
      "nodetool-cloud://api.nodetool.ai/api/storage/u1/a1.png",
      "nodetool-cloud://api.nodetool.ai/api/assets/a2/file.mp4",
      "https://cdn.example.com/signed/a3.png?sig=1",
      "nodetool-cloud://api.nodetool.ai/api/storage/u1/static.png"
    ]);
  });
});
