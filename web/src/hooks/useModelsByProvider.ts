import { useCallback, useMemo } from "react";
import { skipToken, useQueries, useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { trpc } from "../lib/trpc";
import type {
  LanguageModel,
  ImageModel,
  TTSModel,
  ASRModel,
  MusicModel,
  AudioToAudioModel,
  VideoModel,
  ProviderInfo,
  UnifiedModel
} from "../stores/ApiTypes";
import {
  useLanguageModelProviders,
  useImageModelProviders,
  useTTSProviders,
  useASRProviders,
  useMusicProviders,
  useAudioToAudioProviders,
  useVideoProviders
} from "./useProviders";
import { useActiveWorker } from "./useWorkers";
import {
  useUnavailableModelStore,
  withoutUnavailableModels
} from "../stores/UnavailableModelStore";

/**
 * Collection of React Query hooks that bridge the UI to backend model endpoints.
 *
 * Backend contract (tRPC models router):
 * - trpc.models.llmByProvider({ provider })     → LanguageModel[]
 * - trpc.models.imageByProvider({ provider })   → ImageModel[]
 * - trpc.models.ttsByProvider({ provider })     → TTSModel[]
 * - trpc.models.asrByProvider({ provider })     → ASRModel[]
 * - trpc.models.videoByProvider({ provider })   → VideoModel[]
 * - trpc.models.huggingfaceByType({ model_type }) → UnifiedModel[] filtered by hf.* type
 *
 * Providers are enumerated via use*Providers hooks and fanned out into parallel
 * queries to minimize latency. Each provider's listing goes out as its own
 * request, so a slow catalog does not hold back the others. Each hook returns
 * aggregated models along with loading/fetching/error state so pages can
 * render incremental results safely.
 *
 * A picker passes `enabled: open` so a closed dialog fetches nothing, and a
 * field that only shows its model's name reads one provider through
 * {@link useProviderModelLookup}.
 */

/** Sends a listing outside the batch, so it does not wait on other queries. */
const UNBATCHED = { context: { skipBatch: true } } as const;

/** What a by-provider model hook fetches. */
export interface ModelListOptions {
  /**
   * Fetch only while true, such as while a picker is open. Models already in
   * the cache are still returned. Defaults to true.
   */
  enabled?: boolean;
  /** Only these providers' models are fetched and listed. */
  allowedProviders?: string[];
}

/** `providers` narrowed to `allowedProviders`, compared case-insensitively. */
const useAllowedProviders = (
  providers: ProviderInfo[],
  allowedProviders: string[] | undefined
): ProviderInfo[] => {
  const allowedKey = allowedProviders?.join(",").toLowerCase();
  return useMemo(() => {
    if (allowedKey === undefined) {
      return providers;
    }
    const allowed = new Set(allowedKey.split(","));
    return providers.filter((p) => allowed.has(p.provider.toLowerCase()));
  }, [providers, allowedKey]);
};

/** Model rows as the tRPC models router returns them. */
type WireModelRows = Awaited<
  ReturnType<typeof trpc.models.llmByProvider.query>
>;

/**
 * Read a by-provider model listing as the client model type for its task.
 * A missing listing reads as no models.
 */
export const providerModels = <T extends WireModelRows[number]>(
  rows: WireModelRows | null | undefined
): T[] =>
  // SAFETY: the router types `type` as optional on the wire, but each
  // by-provider procedure fills it with the task's model type, which is the
  // `type` that `T` requires.
  (rows ?? []) as T[];

const fetchLanguageModels = async (
  provider: string
): Promise<LanguageModel[]> =>
  providerModels<LanguageModel>(
    await trpc.models.llmByProvider.query({ provider }, UNBATCHED)
  );

const fetchTTSModels = async (provider: string): Promise<TTSModel[]> =>
  providerModels<TTSModel>(
    await trpc.models.ttsByProvider.query({ provider }, UNBATCHED)
  );

const fetchASRModels = async (provider: string): Promise<ASRModel[]> =>
  providerModels<ASRModel>(
    await trpc.models.asrByProvider.query({ provider }, UNBATCHED)
  );

const fetchMusicModels = async (provider: string): Promise<MusicModel[]> =>
  providerModels<MusicModel>(
    await trpc.models.musicByProvider.query({ provider }, UNBATCHED)
  );

const fetchAudioToAudioModels = async (
  provider: string
): Promise<AudioToAudioModel[]> =>
  providerModels<AudioToAudioModel>(
    await trpc.models.audioToAudioByProvider.query({ provider }, UNBATCHED)
  );

/** A provider that fails to list image or video models lists none. */
const fetchImageModels = async (provider: string): Promise<ImageModel[]> => {
  try {
    return providerModels<ImageModel>(
      await trpc.models.imageByProvider.query({ provider }, UNBATCHED)
    );
  } catch {
    return [];
  }
};

const fetchVideoModels = async (provider: string): Promise<VideoModel[]> => {
  try {
    return providerModels<VideoModel>(
      await trpc.models.videoByProvider.query({ provider }, UNBATCHED)
    );
  } catch {
    return [];
  }
};

/** Per-kind query key prefix and fetcher of a provider's whole listing. */
const PROVIDER_MODEL_LISTINGS = {
  language: { prefix: "language-models", fetch: fetchLanguageModels },
  image: { prefix: "image-models", fetch: fetchImageModels },
  video: { prefix: "video-models", fetch: fetchVideoModels },
  tts: { prefix: "tts-models", fetch: fetchTTSModels },
  asr: { prefix: "asr-models", fetch: fetchASRModels },
  music: { prefix: "music-models", fetch: fetchMusicModels },
  audio_to_audio: {
    prefix: "audio-to-audio-models",
    fetch: fetchAudioToAudioModels
  }
} as const;

type ProviderModelListings = typeof PROVIDER_MODEL_LISTINGS;
export type ProviderModelKind = keyof ProviderModelListings;
type ListedModel<K extends ProviderModelKind> = Awaited<
  ReturnType<ProviderModelListings[K]["fetch"]>
>[number];

/**
 * The listed model `id` of one `provider`, for a field that shows the model it
 * holds. Only that provider's listing is fetched, and it shares the cache
 * entry a picker fills, so opening the picker afterwards costs nothing.
 * Returns undefined until it loads, or when the provider does not list it.
 */
export const useProviderModelLookup = <K extends ProviderModelKind>(
  kind: K,
  provider: string | null | undefined,
  id: string | null | undefined
): ListedModel<K> | undefined => {
  const { prefix, fetch } = PROVIDER_MODEL_LISTINGS[kind];
  const { data } = useQuery({
    queryKey: [prefix, provider],
    queryFn:
      provider && id
        ? async (): Promise<ProviderModels<ListedModel<K>>> => ({
            provider,
            models: (await fetch(provider)) as ListedModel<K>[]
          })
        : skipToken,
    staleTime: MODEL_STALE_TIME,
    refetchOnWindowFocus: false
  });
  const models = data?.models;
  return useMemo(
    () => (id ? models?.find((m) => m.id === id) : undefined),
    [models, id]
  );
};

export interface ModelsByProviderResult<T> {
  models: T[];
  providers: string[];
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null | undefined;
  refetch: () => Promise<void>;
}

interface ProviderModels<T> {
  provider: string;
  models: T[];
}

interface AggregatedProviderModels<T> {
  models: T[];
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null | undefined;
  providerErrors: Array<{ provider: string; error: unknown }>;
  loadingProgress: { total: number; loaded: number; loading: number };
  refetch: () => Promise<void>;
}

/**
 * How long a provider's model list stays fresh. Exported so the per-node
 * constraint hooks (`useMediaModelConstraints`) can register a query that
 * shares these cache entries exactly rather than fighting them over staleness.
 */
export const MODEL_STALE_TIME = 5 * 60 * 1000;

/**
 * Fan one per-provider fetch out across `providers` and flatten the results.
 *
 * The flattening must live in `combine`, not in a `useMemo` over the returned
 * results array: that array is rebuilt every render, so a `useMemo` keyed on it
 * never hits. `combine` is cached against the underlying query results, so
 * `models` keeps a stable identity until a provider's models change.
 */
export const useAggregatedProviderModels = <T>(
  providers: ProviderInfo[],
  providersLoading: boolean,
  queryKeyPrefix: string,
  fetchModels: (provider: string) => Promise<T[]>,
  options: {
    enabled?: boolean;
    /** Extra query key part, such as the task a server-side filter used. */
    keySuffix?: string;
  } = {}
): AggregatedProviderModels<T> => {
  const { enabled = true, keySuffix } = options;
  // Models a provider refused to this user's key stay out of every picker.
  const refusedAt = useUnavailableModelStore((state) => state.refusedAt);
  const combine = useCallback(
    (
      results: Array<UseQueryResult<ProviderModels<T>, Error>>
    ): AggregatedProviderModels<T> => {
      const listed: T[] = [];
      const providerErrors: Array<{ provider: string; error: unknown }> = [];
      let loaded = 0;
      let loading = 0;
      let isFetching = false;
      let error: Error | null | undefined;
      results.forEach((result, index) => {
        if (result.data) {
          for (const model of result.data.models) {
            listed.push(model);
          }
        }
        if (result.error) {
          error ??= result.error;
          const provider = providers[index]?.provider;
          if (provider) {
            providerErrors.push({ provider, error: result.error });
          }
        }
        if (result.data || result.error) {
          loaded += 1;
        }
        if (result.isLoading) {
          loading += 1;
        }
        if (result.isFetching) {
          isFetching = true;
        }
      });
      return {
        models: withoutUnavailableModels(listed, refusedAt),
        isLoading: loading > 0,
        isFetching,
        error,
        providerErrors,
        loadingProgress: { total: providers.length, loaded, loading },
        refetch: async () => {
          await Promise.all(results.map((result) => result.refetch()));
        }
      };
    },
    [providers, refusedAt]
  );

  const queries = useMemo(
    () =>
      providers.map((provider) => ({
        queryKey:
          keySuffix === undefined
            ? [queryKeyPrefix, provider.provider]
            : [queryKeyPrefix, provider.provider, keySuffix],
        queryFn: async (): Promise<ProviderModels<T>> => ({
          provider: provider.provider,
          models: await fetchModels(provider.provider)
        }),
        enabled: enabled && !providersLoading && providers.length > 0,
        staleTime: MODEL_STALE_TIME,
        refetchOnWindowFocus: false
      })),
    [providers, providersLoading, queryKeyPrefix, fetchModels, enabled, keySuffix]
  );

  return useQueries({ queries, combine });
};

interface LanguageModelsByProviderResult extends ModelsByProviderResult<LanguageModel> {
  providerErrors: Array<{ provider: string; error: unknown }>;
  loadingProgress: { total: number; loaded: number; loading: number };
  allowedProviders: string[] | undefined;
}

/**
 * Hook to fetch language models from all providers that support language models.
 * Queries each provider in parallel for better performance.
 */
export const useLanguageModelsByProvider = (options?: ModelListOptions & {
  /**
   * When true, drop models whose `supports_tools` is explicitly `false`.
   * Models with `supports_tools` unset/null are kept (unknown is assumed
   * to support tools — matches the BaseProvider default).
   */
  requireToolSupport?: boolean;
}): LanguageModelsByProviderResult => {
  const { providers: allProviders, isLoading: providersLoading } =
    useLanguageModelProviders();

  const providers = useAllowedProviders(
    allProviders,
    options?.allowedProviders
  );

  const aggregated = useAggregatedProviderModels(
    providers,
    providersLoading,
    "language-models",
    fetchLanguageModels,
    { enabled: options?.enabled }
  );

  const requireToolSupport = options?.requireToolSupport;
  const allModels = useMemo(
    () =>
      requireToolSupport
        ? aggregated.models.filter((m) => m.supports_tools !== false)
        : aggregated.models,
    [aggregated.models, requireToolSupport]
  );

  const providerNames = useMemo(
    () => providers.map((p) => p.provider),
    [providers]
  );

  return {
    models: allModels,
    providers: providerNames,
    isLoading: providersLoading || aggregated.isLoading,
    isFetching: aggregated.isFetching,
    error: aggregated.error,
    providerErrors: aggregated.providerErrors,
    loadingProgress: aggregated.loadingProgress,
    allowedProviders: options?.allowedProviders,
    refetch: aggregated.refetch
  };
};

/**
 * Hook to fetch image models from all providers that support image generation.
 * Queries each provider in parallel for better performance.
 */
export type ImageModelTask =
  | "text_to_image"
  | "image_to_image"
  | "image_edit"
  | "inpainting"
  | "outpaint"
  | "upscale"
  | "remove_background"
  | "relight"
  | "vectorize"
  | "segment"
  | "estimate_depth"
  | "svg_layering"
  | "video_to_image"
  | "layer_decomposition"
  | "dense_perception";

export type VideoModelTask =
  | "audio_to_video"
  | "text_to_video"
  | "image_to_video"
  | "reference_to_video"
  | "video_to_video"
  | "extend_video"
  | "upscale_video"
  | "interpolate_video"
  | "outpaint_video"
  | "matte_video"
  | "lip_sync";

/**
 * Specialized editing tasks. These are reliably detectable and mutually
 * exclusive, so filtering is strict: only models that explicitly declare the
 * task qualify. A model with no tasks never matches a specialized picker.
 */
export const useImageModelsByProvider = (
  opts?: ModelListOptions & { task?: ImageModelTask | ImageModelTask[] }
): ModelsByProviderResult<ImageModel> => {
  const task = opts?.task;
  // Key by content so an inline task array doesn't refetch every render.
  const taskKey = task === undefined ? undefined : [task].flat().join(",");
  const capabilityTasks = useMemo(
    () => (taskKey ? (taskKey.split(",") as ImageModelTask[]) : undefined),
    [taskKey]
  );
  const {
    providers: allProviders,
    isLoading: providersLoading,
    error: providersError
  } = useImageModelProviders(capabilityTasks);
  const providers = useAllowedProviders(allProviders, opts?.allowedProviders);

  // The server keeps only the models that run the task.
  const fetchModels = useCallback(
    async (provider: string): Promise<ImageModel[]> => {
      try {
        return providerModels<ImageModel>(
          await trpc.models.imageByProvider.query(
            taskKey ? { provider, tasks: taskKey.split(",") } : { provider },
            UNBATCHED
          )
        );
      } catch {
        // Return empty array for this provider instead of failing completely
        return [];
      }
    },
    [taskKey]
  );

  const aggregated = useAggregatedProviderModels(
    providers,
    providersLoading,
    "image-models",
    fetchModels,
    { enabled: opts?.enabled, keySuffix: taskKey }
  );
  const allModels = aggregated.models;

  const providerNames = useMemo(
    () => providers.map((p) => p.provider),
    [providers]
  );

  return {
    models: allModels,
    providers: providerNames,
    isLoading: providersLoading || aggregated.isLoading,
    isFetching: aggregated.isFetching,
    error: providersError || aggregated.error,
    refetch: aggregated.refetch
  };
};

/**
 * Hook to fetch per-model media options (aspect ratios, resolutions, durations)
 * for a given provider/model. Runs only once both provider and model are known.
 * The result shape ({ aspectRatios, resolutions, durations }) is inferred from
 * the `models.mediaOptions` tRPC procedure.
 */
export const useMediaOptions = (opts: {
  provider?: string | null;
  model?: string | null;
  task: "image" | "video";
}) => {
  const { provider, model, task } = opts;
  return useQuery({
    queryKey: ["media-options", task, provider ?? null, model ?? null],
    queryFn:
      provider && model
        ? () => trpc.models.mediaOptions.query({ provider, model, task })
        : skipToken,
    enabled: Boolean(provider) && Boolean(model),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false
  });
};

/**
 * Hook to fetch TTS models from all providers that support text-to-speech.
 * Queries each provider in parallel for better performance.
 */
export const useTTSModelsByProvider = (
  options?: ModelListOptions
): ModelsByProviderResult<TTSModel> => {
  const {
    providers: allProviders,
    isLoading: providersLoading,
    error: providersError
  } = useTTSProviders();
  const providers = useAllowedProviders(
    allProviders,
    options?.allowedProviders
  );

  const aggregated = useAggregatedProviderModels(
    providers,
    providersLoading,
    "tts-models",
    fetchTTSModels,
    { enabled: options?.enabled }
  );

  const providerNames = useMemo(
    () => providers.map((p) => p.provider),
    [providers]
  );

  return {
    models: aggregated.models,
    providers: providerNames,
    isLoading: providersLoading || aggregated.isLoading,
    isFetching: aggregated.isFetching,
    // A provider list that failed reports no providers, which a caller cannot
    // tell from an account with none configured unless the error travels.
    error: providersError || aggregated.error,
    refetch: aggregated.refetch
  };
};

/**
 * Hook to fetch ASR models from all providers that support automatic speech recognition.
 * Queries each provider in parallel for better performance.
 */
export const useASRModelsByProvider = (
  options?: ModelListOptions
): ModelsByProviderResult<ASRModel> => {
  const { providers: allProviders, isLoading: providersLoading } =
    useASRProviders();
  const providers = useAllowedProviders(
    allProviders,
    options?.allowedProviders
  );

  const aggregated = useAggregatedProviderModels(
    providers,
    providersLoading,
    "asr-models",
    fetchASRModels,
    { enabled: options?.enabled }
  );

  const providerNames = useMemo(
    () => providers.map((p) => p.provider),
    [providers]
  );

  return {
    models: aggregated.models,
    providers: providerNames,
    isLoading: providersLoading || aggregated.isLoading,
    isFetching: aggregated.isFetching,
    error: aggregated.error,
    refetch: aggregated.refetch
  };
};

/**
 * Hook to fetch audio-to-audio models from every provider that can rewrite a
 * recording (voice changers, separators, denoisers, super-resolution).
 */
export const useAudioToAudioModelsByProvider = (
  options?: ModelListOptions
): ModelsByProviderResult<AudioToAudioModel> => {
    const { providers: allProviders, isLoading: providersLoading } =
      useAudioToAudioProviders();
    const providers = useAllowedProviders(
      allProviders,
      options?.allowedProviders
    );

    const aggregated = useAggregatedProviderModels(
      providers,
      providersLoading,
      "audio-to-audio-models",
      fetchAudioToAudioModels,
      { enabled: options?.enabled }
    );

    const providerNames = useMemo(
      () => providers.map((p) => p.provider),
      [providers]
    );

    return {
      models: aggregated.models,
      providers: providerNames,
      isLoading: providersLoading || aggregated.isLoading,
      isFetching: aggregated.isFetching,
      error: aggregated.error,
      refetch: aggregated.refetch
    };
  };

/**
 * Hook to fetch music models from all providers that support music generation.
 * Queries each provider in parallel for better performance.
 */
export const useMusicModelsByProvider = (
  options?: ModelListOptions
): ModelsByProviderResult<MusicModel> => {
  const { providers: allProviders, isLoading: providersLoading } =
    useMusicProviders();
  const providers = useAllowedProviders(
    allProviders,
    options?.allowedProviders
  );

  const aggregated = useAggregatedProviderModels(
    providers,
    providersLoading,
    "music-models",
    fetchMusicModels,
    { enabled: options?.enabled }
  );

  const providerNames = useMemo(
    () => providers.map((p) => p.provider),
    [providers]
  );

  return {
    models: aggregated.models,
    providers: providerNames,
    isLoading: providersLoading || aggregated.isLoading,
    isFetching: aggregated.isFetching,
    error: aggregated.error,
    refetch: aggregated.refetch
  };
};

/**
 * Hook to fetch video models from all providers that support video generation.
 * Queries each provider in parallel for better performance.
 */
export const useVideoModelsByProvider = (
  opts?: ModelListOptions & { task?: VideoModelTask | VideoModelTask[] }
): ModelsByProviderResult<VideoModel> => {
  const {
    providers: allProviders,
    isLoading: providersLoading,
    error: providersError
  } = useVideoProviders();
  const providers = useAllowedProviders(allProviders, opts?.allowedProviders);

  // Key by content so an inline task array doesn't refetch every render.
  const task = opts?.task;
  const taskKey =
    task === undefined || (Array.isArray(task) && task.length === 0)
      ? undefined
      : [task].flat().join(",");

  // The server keeps only the models that run every task.
  const fetchModels = useCallback(
    async (provider: string) =>
      providerModels<VideoModel>(
        await trpc.models.videoByProvider.query(
          taskKey ? { provider, tasks: taskKey.split(",") } : { provider },
          UNBATCHED
        )
      ),
    [taskKey]
  );

  const aggregated = useAggregatedProviderModels(
    providers,
    providersLoading,
    "video-models",
    fetchModels,
    { enabled: opts?.enabled, keySuffix: taskKey }
  );
  const allModels = aggregated.models;

  const providerNames = useMemo(
    () => providers.map((p) => p.provider),
    [providers]
  );

  return {
    models: allModels,
    providers: providerNames,
    isLoading: providersLoading || aggregated.isLoading,
    isFetching: aggregated.isFetching,
    // See `useTTSModelsByProvider`: a failed provider list must not read as an
    // account with no video provider configured.
    error: providersError || aggregated.error,
    refetch: aggregated.refetch
  };
};

/**
 * Hook to fetch HuggingFace image models by delegating all hf.* typing to the backend.
 * When a modelType is provided, the typed HF endpoint is used directly; otherwise
 * we fall back to the generic image models filtered by provider.
 */
export const useHuggingFaceImageModelsByProvider = (opts?: {
  task?: ImageModelTask;
  modelType?: string;
}): ModelsByProviderResult<ImageModel> => {
  const baseData = useImageModelsByProvider(opts?.task ? { task: opts.task } : undefined);

  // With a worker attached, nodes run on the worker, so the relevant cache
  // (and the dialog's model list) is the worker's — query that instead of
  // the local HF cache.
  const activeWorker = useActiveWorker();
  const scope = activeWorker ? ("worker" as const) : ("local" as const);

  const query = useQuery({
    queryKey: ["hf-models", opts?.modelType ?? "none", opts?.task ?? "all", scope],
    enabled: !!opts?.modelType,
    queryFn: async (): Promise<ImageModel[]> => {
      if (!opts?.modelType) {
        return [];
      }
      const models = await fetchHfModelsByType(opts.modelType, scope);
      return models.map((model) => convertUnifiedToImageModel(model));
    },
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnMount: "always"
  });

  const models = useMemo(() => {
    if (opts?.modelType) {
      return query.data || [];
    }
    const huggingFaceModels = baseData.models.filter((m) => {
      const provider = (m.provider || "").toLowerCase();
      return provider === "huggingface" || provider.startsWith("huggingface");
    });
    return huggingFaceModels;
  }, [opts?.modelType, query.data, baseData.models]);

  const isLoading = opts?.modelType ? query.isLoading : baseData.isLoading;
  const isFetching = opts?.modelType ? query.isFetching : baseData.isFetching;
  const error = opts?.modelType ? query.error : baseData.error;
  const refetch = useMemo(
    () => async () => {
      if (opts?.modelType) {
        await query.refetch();
        return;
      }
      await baseData.refetch();
    },
    [opts?.modelType, query, baseData]
  );

  // Derive providers from the already-filtered HF models so the sidebar
  // never shows unrelated API providers (Fal.ai, Gemini, etc.).
  const providers = useMemo(() => {
    const seen = new Set<string>();
    for (const m of models) {
      const p = m.provider ?? "";
      if (p) seen.add(p);
    }
    return Array.from(seen);
  }, [models]);

  return {
    models: models || [],
    providers,
    isLoading,
    isFetching,
    error,
    refetch
  };
};

const fetchHfModelsByType = async (
  modelType: string,
  scope: "local" | "worker" = "local"
): Promise<UnifiedModel[]> => {
  const normalizedType = modelType.startsWith("hf.") ? modelType : `hf.${modelType}`;
  return trpc.models.huggingfaceByType.query({
    model_type: normalizedType,
    scope
  });
};

const convertUnifiedToImageModel = (model: UnifiedModel): ImageModel => {
  const providerId: ImageModel["provider"] = "huggingface";
  const pipelineTask = model.pipeline_tag
    ? model.pipeline_tag.replace(/-/g, "_")
    : undefined;

  return {
    type: "image_model",
    provider: providerId,
    id: model.id || model.repo_id || "",
    name: model.name || model.repo_id || model.id || "",
    path: model.path || undefined,
    supported_tasks: pipelineTask ? [pipelineTask] : []
  };
};

/**
 * Hook to fetch Transformers.js models for a given `tjs.<task>` type.
 *
 * The backend merges the curated recommended list with anything cached locally
 * in the Transformers.js cache directory. Recommended-but-uncached entries are
 * returned with `downloaded: false` so the picker can show them as
 * downloadable.
 */
export const useTransformersJsModelsByType = (opts?: {
  modelType?: string;
}): ModelsByProviderResult<ImageModel> => {
  const query = useQuery({
    queryKey: ["tjs-models", opts?.modelType ?? "none"],
    enabled: !!opts?.modelType,
    queryFn: async (): Promise<ImageModel[]> => {
      if (!opts?.modelType) return [];
      const models = await trpc.models.transformersJsByType.query({
        model_type: opts.modelType
      });
      return models.map(convertUnifiedToTransformersJsModel);
    },
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnMount: "always"
  });

  const refetch = useMemo(
    () => async () => {
      await query.refetch();
    },
    [query]
  );

  return {
    models: query.data ?? [],
    providers: ["transformers_js"],
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch
  };
};

const convertUnifiedToTransformersJsModel = (
  model: UnifiedModel
): ImageModel & { downloaded: boolean; size_on_disk: number | null } => {
  // Preserve `downloaded` / `size_on_disk` past the conversion — the picker
  // filters by `downloaded === true` and these fields don't live on the
  // ImageModel interface, so we widen via cast.
  return {
    type: "image_model",
    provider: "transformers_js",
    id: model.id || model.repo_id || "",
    name: model.name || model.repo_id || model.id || "",
    path: model.path || undefined,
    supported_tasks: [],
    downloaded: model.downloaded ?? false,
    size_on_disk: model.size_on_disk ?? null
  };
};
