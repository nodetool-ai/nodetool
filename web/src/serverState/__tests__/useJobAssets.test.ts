import { renderHook } from "@testing-library/react";
import { fetchJobAssets, useJobAssets } from "../useJobAssets";
import { useQuery } from "@tanstack/react-query";
import { trpcClient } from "../../trpc/client";
import { asMock } from "../../test-utils/doubles";
import { mockAsset } from "../../__mocks__/fixtures";

jest.mock("@tanstack/react-query", () => ({
  __esModule: true,
  useQuery: jest.fn()
}));

jest.mock("../../trpc/client", () => ({
  trpcClient: {
    assets: {
      list: {
        query: jest.fn()
      }
    }
  }
}));

jest.mock("../../utils/normalizeAsset", () => ({
  normalizeAssetList: jest.fn((assets: unknown[]) => assets)
}));

describe("useJobAssets", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    asMock(useQuery).mockReturnValue({ data: [mockAsset] });
  });

  it("passes job_id in the query key", () => {
    renderHook(() => useJobAssets("job-123"));
    expect(useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: ["assets", { job_id: "job-123" }]
      })
    );
  });

  it("enables the query when jobId is provided", () => {
    renderHook(() => useJobAssets("job-123"));
    expect(useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true
      })
    );
  });

  it("disables the query when jobId is empty", () => {
    renderHook(() => useJobAssets(""));
    expect(useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false
      })
    );
  });

  it("sets a 5-minute staleTime", () => {
    renderHook(() => useJobAssets("job-456"));
    expect(useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        staleTime: 1000 * 60 * 5
      })
    );
  });

  it("returns query result from useQuery", () => {
    const mockData = [mockAsset];
    asMock(useQuery).mockReturnValue({
      data: mockData,
      isLoading: false,
      error: null
    });
    const { result } = renderHook(() => useJobAssets("job-789"));
    expect(result.current.data).toEqual(mockData);
    expect(result.current.isLoading).toBe(false);
  });

  it("follows next cursors while preserving job_id and deduplicating", async () => {
    const listQuery = asMock(trpcClient.assets.list.query);
    const secondAsset = { ...mockAsset, id: "asset-2" };
    listQuery
      .mockResolvedValueOnce({
        assets: [mockAsset],
        next: "cursor-2"
      })
      .mockResolvedValueOnce({
        assets: [mockAsset, secondAsset],
        next: "cursor-2"
      });

    const controller = new AbortController();
    const assets = await fetchJobAssets("job-123", controller.signal);

    expect(assets.map((asset) => asset.id)).toEqual([mockAsset.id, "asset-2"]);
    expect(listQuery).toHaveBeenCalledTimes(2);
    expect(listQuery).toHaveBeenNthCalledWith(
      1,
      { job_id: "job-123" },
      { signal: controller.signal }
    );
    expect(listQuery).toHaveBeenNthCalledWith(
      2,
      { job_id: "job-123", cursor: "cursor-2" },
      { signal: controller.signal }
    );
  });

  it("aborts subsequent job asset pages when cancelled", async () => {
    const listQuery = asMock(trpcClient.assets.list.query);
    const controller = new AbortController();
    listQuery.mockImplementationOnce(async () => {
      controller.abort(new Error("cancelled"));
      return { assets: [mockAsset], next: "cursor-2" };
    });

    await expect(fetchJobAssets("job-123", controller.signal)).rejects.toThrow(
      "cancelled"
    );
    expect(listQuery).toHaveBeenCalledTimes(1);
  });
});
