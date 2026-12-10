import React from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { trpc } from "../../lib/trpc";
import {
  useLanguageModelsByProvider,
  useImageModelsByProvider,
  useTTSModelsByProvider,
  useVideoModelsByProvider
} from "../useModelsByProvider";

// Mock both the providers list (used internally to fan-out to per-provider
// queries) and the per-provider model-list query that the hook calls.
jest.mock("../../lib/trpc", () => ({
  trpc: {
    models: {
      providers: { query: jest.fn() },
      llmByProvider: { query: jest.fn() },
      imageByProvider: { query: jest.fn() },
      videoByProvider: { query: jest.fn() },
      ttsByProvider: { query: jest.fn() }
    }
  }
}));

// useImageModelsByProvider fans out over the providers returned by
// useImageModelProviders. Keep every other export real so the language-model
// tests above still exercise the real useLanguageModelProviders.
// The video and TTS provider lists are per-test state: a failed provider list
// is one of the cases under test, and it is indistinguishable from an empty
// one unless the hook reports the error.
const OK_VIDEO_PROVIDERS = {
  providers: [{ provider: "fal_ai", capabilities: ["text_to_video"] }],
  isLoading: false,
  error: null as Error | null
};
const OK_TTS_PROVIDERS = {
  providers: [{ provider: "fal_ai", capabilities: ["text_to_speech"] }],
  isLoading: false,
  error: null as Error | null
};
let videoProvidersState: typeof OK_VIDEO_PROVIDERS = OK_VIDEO_PROVIDERS;
let ttsProvidersState: typeof OK_TTS_PROVIDERS = OK_TTS_PROVIDERS;

jest.mock("../useProviders", () => ({
  ...jest.requireActual("../useProviders"),
  useImageModelProviders: () => ({
    providers: [{ provider: "fal_ai", capabilities: ["text_to_image"] }],
    isLoading: false,
    error: null
  }),
  useVideoProviders: () => videoProvidersState,
  useTTSProviders: () => ttsProvidersState
}));

const providersQuery = jest.mocked(trpc.models.providers.query);
const llmByProviderQuery = jest.mocked(trpc.models.llmByProvider.query);
const imageByProviderQuery = jest.mocked(trpc.models.imageByProvider.query);
const videoByProviderQuery = jest.mocked(trpc.models.videoByProvider.query);
const ttsByProviderQuery = jest.mocked(trpc.models.ttsByProvider.query);

const TestWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 }
    }
  });
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
};

const wrapper = () => TestWrapper;

beforeEach(() => {
  jest.clearAllMocks();
  videoProvidersState = OK_VIDEO_PROVIDERS;
  ttsProvidersState = OK_TTS_PROVIDERS;
  providersQuery.mockResolvedValue([
    { provider: "openai", capabilities: ["generate_message"] }
  ]);
});

/**
 * A provider list that could not be read is not a provider list that is empty.
 * The video flow's look step reads `providers.length === 0` as "no provider is
 * set up to render video", so swallowing the error told a creator with several
 * configured providers to go and configure one.
 */
describe("a failed provider list is reported, not read as no providers", () => {
  it("surfaces the video provider-list error", async () => {
    videoProvidersState = {
      providers: [],
      isLoading: false,
      error: new Error("providers unreachable")
    };
    videoByProviderQuery.mockResolvedValue([]);

    const { result } = renderHook(() => useVideoModelsByProvider(), {
      wrapper: wrapper()
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error?.message).toBe("providers unreachable");
  });

  it("surfaces the TTS provider-list error", async () => {
    ttsProvidersState = {
      providers: [],
      isLoading: false,
      error: new Error("providers unreachable")
    };
    ttsByProviderQuery.mockResolvedValue([]);

    const { result } = renderHook(() => useTTSModelsByProvider(), {
      wrapper: wrapper()
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error?.message).toBe("providers unreachable");
  });
});

describe("useLanguageModelsByProvider — requireToolSupport filter", () => {
  it("keeps every model when requireToolSupport is false", async () => {
    llmByProviderQuery.mockResolvedValue([
      { id: "tool-yes", name: "Yes", provider: "openai", supports_tools: true },
      { id: "tool-no", name: "No", provider: "openai", supports_tools: false },
      { id: "tool-unknown", name: "?", provider: "openai" }
    ]);

    const { result } = renderHook(() => useLanguageModelsByProvider(), {
      wrapper: wrapper()
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const ids = result.current.models.map((m) => m.id);
    expect(ids).toEqual(["tool-yes", "tool-no", "tool-unknown"]);
  });

  it("drops models with supports_tools === false when requireToolSupport is true", async () => {
    llmByProviderQuery.mockResolvedValue([
      { id: "tool-yes", name: "Yes", provider: "openai", supports_tools: true },
      { id: "tool-no", name: "No", provider: "openai", supports_tools: false },
      { id: "tool-unknown", name: "?", provider: "openai" }
    ]);

    const { result } = renderHook(
      () => useLanguageModelsByProvider({ requireToolSupport: true }),
      { wrapper: wrapper() }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const ids = result.current.models.map((m) => m.id);
    // `tool-no` is dropped; `tool-yes` and `tool-unknown` (null/undefined)
    // are kept — unknown is treated as supported, matching the
    // BaseProvider.hasToolSupport default.
    expect(ids).toContain("tool-yes");
    expect(ids).toContain("tool-unknown");
    expect(ids).not.toContain("tool-no");
  });

  it("treats supports_tools === null as unknown (kept under requireToolSupport)", async () => {
    llmByProviderQuery.mockResolvedValue([
      { id: "explicit-null", name: "Null", provider: "openai", supports_tools: null }
    ]);

    const { result } = renderHook(
      () => useLanguageModelsByProvider({ requireToolSupport: true }),
      { wrapper: wrapper() }
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.models.map((m) => m.id)).toEqual(["explicit-null"]);
  });
});

// The task rules themselves are tested in @nodetool-ai/protocol
// (model-task-matching.test.ts), where the server applies them.
describe("useVideoModelsByProvider — task filter", () => {
  it("asks the server for the models that run every task", async () => {
    videoByProviderQuery.mockResolvedValue([
      { id: "all", name: "All", provider: "fal_ai" }
    ]);
    const { result } = renderHook(
      () =>
        useVideoModelsByProvider({
          task: ["image_to_video", "text_to_video"]
        }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(videoByProviderQuery).toHaveBeenCalledWith(
      { provider: "fal_ai", tasks: ["image_to_video", "text_to_video"] },
      { context: { skipBatch: true } }
    );
    expect(result.current.models.map((model) => model.id)).toEqual(["all"]);
  });
});

describe("useImageModelsByProvider — task filter", () => {
  const CATALOG = [
    { id: "fal-ai/flux/schnell", name: "Flux Schnell", provider: "fal_ai", supported_tasks: ["text_to_image", "image_to_image"] },
    { id: "fal-ai/clarity-upscaler", name: "Clarity Upscaler", provider: "fal_ai", supported_tasks: ["upscale"] }
  ];

  beforeEach(() => imageByProviderQuery.mockResolvedValue(CATALOG));

  it("asks the server for the models that run any of the tasks", async () => {
    const { result } = renderHook(
      () =>
        useImageModelsByProvider({ task: ["image_to_image", "relight"] }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(imageByProviderQuery).toHaveBeenCalledWith(
      { provider: "fal_ai", tasks: ["image_to_image", "relight"] },
      { context: { skipBatch: true } }
    );
    expect(result.current.models).toHaveLength(CATALOG.length);
  });

  it("no task asks for the full catalog", async () => {
    const { result } = renderHook(() => useImageModelsByProvider(), {
      wrapper: wrapper()
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(imageByProviderQuery).toHaveBeenCalledWith(
      { provider: "fal_ai" },
      { context: { skipBatch: true } }
    );
    expect(result.current.models).toHaveLength(CATALOG.length);
  });

  it("a closed picker fetches nothing", async () => {
    const { result } = renderHook(
      () => useImageModelsByProvider({ task: "upscale", enabled: false }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(imageByProviderQuery).not.toHaveBeenCalled();
    expect(result.current.models).toEqual([]);
  });

  it("fetches only the allowed providers", async () => {
    const { result } = renderHook(
      () => useImageModelsByProvider({ allowedProviders: ["replicate"] }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(imageByProviderQuery).not.toHaveBeenCalled();
    expect(result.current.providers).toEqual([]);
  });

  // The model menu ranks, groups and buckets this array in useMemos keyed on
  // it. A new identity per render silently re-runs all of them.
  it("keeps the same models array across re-renders", async () => {
    const { result, rerender } = renderHook(
      () => useImageModelsByProvider({ task: "text_to_image" }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const first = result.current.models;
    rerender();
    rerender();

    expect(result.current.models).toBe(first);
  });
});
