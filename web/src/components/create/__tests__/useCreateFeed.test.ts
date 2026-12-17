import { renderHook } from "@testing-library/react";
import {
  useGenerationActivityStore,
  type GenerationActivity
} from "../../../stores/GenerationActivityStore";
import { useCreateFeed } from "../useCreateFeed";

const mockAssetListUseQuery = jest.fn();

jest.mock("../../../stores/GlobalChatStore", () => {
  const { create } = jest.requireActual("zustand");
  return { __esModule: true, default: create(() => ({ messageCache: {} })) };
});

jest.mock("../../../trpc/client", () => ({
  trpc: {
    generations: {
      list: {
        useQuery: () => ({
          data: { generations: [] },
          isLoading: false,
          error: null,
          refetch: jest.fn()
        })
      }
    },
    assets: {
      list: {
        useQuery: (
          input: { content_type: string; project_id?: string },
          options?: { enabled?: boolean }
        ) => {
          mockAssetListUseQuery(input, options);
          return {
            data: { assets: [] },
            isLoading: false,
            error: null,
            refetch: jest.fn()
          };
        }
      }
    }
  }
}));

const generation = (
  id: string,
  overrides: Partial<GenerationActivity> = {}
): GenerationActivity => ({
  id,
  channel: "rpc",
  status: "generated",
  kind: "image",
  prompt: `prompt ${id}`,
  model: "flux",
  source: null,
  threadId: null,
  startedAt: 100,
  endedAt: 200,
  assetIds: [`asset-${id}`],
  error: null,
  request: { mode: "image", provider: "fake", model: "flux" },
  ...overrides
});

describe("useCreateFeed", () => {
  beforeEach(() => {
    mockAssetListUseQuery.mockClear();
    useGenerationActivityStore.setState({
      generations: {
        a: generation("a", {
          request: { mode: "image", provider: "fake", model: "flux", project_id: "proj-a" }
        }),
        b: generation("b", {
          request: { mode: "image", provider: "fake", model: "flux", project_id: "proj-b" }
        }),
        untagged: generation("untagged")
      }
    });
  });

  it("pauses asset queries and hides unscoped tracked generations when projectId is null", () => {
    const { result } = renderHook(() =>
      useCreateFeed(null, { includeUploads: true, projectId: null })
    );

    expect(result.current.items).toEqual([]);
    expect(result.current.loadingOlder).toBe(true);
    expect(mockAssetListUseQuery).toHaveBeenCalledTimes(3);
    for (const [, options] of mockAssetListUseQuery.mock.calls) {
      expect(options).toMatchObject({ enabled: false });
    }
  });

  it("returns only matching tracked generations and enables scoped queries when projectId is set", () => {
    const { result } = renderHook(() =>
      useCreateFeed(null, { includeUploads: true, projectId: "proj-a" })
    );

    expect(result.current.items.map((item) => item.key)).toEqual(["a:asset-a"]);
    expect(result.current.loadingOlder).toBe(false);
    expect(mockAssetListUseQuery).toHaveBeenCalledTimes(3);
    for (const [input, options] of mockAssetListUseQuery.mock.calls) {
      expect(input).toMatchObject({ project_id: "proj-a" });
      expect(options).toMatchObject({ enabled: true });
    }
  });

  it("lists all tracked generations when projectId is omitted", () => {
    const { result } = renderHook(() => useCreateFeed(null));

    expect(result.current.items.map((item) => item.key).sort()).toEqual([
      "a:asset-a",
      "b:asset-b",
      "untagged:asset-untagged"
    ]);
    expect(result.current.loadingOlder).toBe(false);
  });
});
