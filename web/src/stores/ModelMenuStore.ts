import { create } from "zustand";
import { PROVIDER_IDS, type ProviderId } from "@nodetool-ai/protocol";
import type { ModelExecutionAvailability } from "@nodetool-ai/protocol";
import type {
  ImageModel,
  LanguageModel,
  EmbeddingModel,
  TTSModel,
  ASRModel,
  RerankModel,
  MusicModel,
  AudioToAudioModel,
  VideoModel
} from "./ApiTypes";
import useModelPreferencesStore from "./ModelPreferencesStore";
import React from "react";
import { rankModels } from "../utils/modelRanking";
import { isLocalProvider } from "../utils/providerDisplay";
import { useRecommendedModelKeys } from "../hooks/useRecommendedModelKeys";

type SidebarTab = "favorites" | "recent";

export type EnabledProvidersMap = Record<string, boolean>;

export interface ModelSelectorModel {
  type: string;
  provider: ProviderId;
  id: string;
  name: string;
  path?: string | null;
  supported_tasks?: string[];
  execution?: ModelExecutionAvailability | null;
}

interface ModelMenuState<TModel extends ModelSelectorModel = LanguageModel> {
  search: string;
  selectedProvider: string | null;
  activeSidebarTab: SidebarTab;
  models: TModel[];

  setSearch: (value: string) => void;
  setSelectedProvider: (provider: string | null) => void;
  setActiveSidebarTab: (tab: SidebarTab) => void;
  setAllModels: (models: TModel[]) => void;
}

const isAkiProviderIdentifier = (provider: string): boolean => {
  const normalized = provider.trim().toLowerCase();
  if (normalized === "aki" || normalized === "aki.io") {
    return true;
  }

  try {
    const candidate = normalized.includes("://")
      ? normalized
      : `https://${normalized}`;
    const host = new URL(candidate).hostname.toLowerCase();
    return host === "aki.io" || host.endsWith(".aki.io");
  } catch {
    // Not a valid URL-like provider identifier, treat as non-AKI.
    return false;
  }
};

/**
 * Providers that need no API key: they use the user's signed-in account or
 * browser tab, or they run on this computer. The substring checks below
 * would otherwise give `gemini_web` the Gemini key and `huggingface-local`
 * the Hugging Face token.
 */
const KEYLESS_PROVIDERS: ReadonlySet<string> = new Set([
  PROVIDER_IDS.GEMINI_WEB,
  PROVIDER_IDS.GOOGLE_FLOW,
  PROVIDER_IDS.SUNO,
  PROVIDER_IDS.CHATGPT,
  PROVIDER_IDS.DREAMINA,
  PROVIDER_IDS.CLAUDE_AGENT_SDK,
  PROVIDER_IDS.CODEX,
  PROVIDER_IDS.ANTIGRAVITY,
  PROVIDER_IDS.COPILOT
]);

export const requiredSecretForProvider = (
  provider?: ProviderId
): string | null => {
  const p = (provider || "").toLowerCase();
  if (KEYLESS_PROVIDERS.has(p) || isLocalProvider(p)) {
    return null;
  }
  // Canonical IDs come from PROVIDER_IDS; the extra literals below ("google",
  // "fal", "kimi", "hf_", 3D providers, …) are aliases / Python-side IDs that
  // aren't part of the TS provider registry but still map to a secret.
  if (p.includes(PROVIDER_IDS.OPENAI)) {
    return "OPENAI_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.ANTHROPIC)) {
    return "ANTHROPIC_API_KEY";
  }
  // Vertex AI needs a project, not the AI Studio key. Checked before the
  // `gemini` substring below would claim it.
  if (p === PROVIDER_IDS.GEMINI_VERTEX) {
    return "GOOGLE_CLOUD_PROJECT";
  }
  if (p.includes(PROVIDER_IDS.GEMINI) || p.includes("google")) {
    return "GEMINI_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.MESHY)) {
    return "MESHY_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.RODIN)) {
    return "RODIN_API_KEY";
  }
  if (p.includes("trellis")) {
    return "TRELLIS_API_KEY";
  }
  if (p.includes("tripo")) {
    return "TRIPO_API_KEY";
  }
  if (p.includes("hunyuan3d")) {
    return "HUNYUAN3D_API_KEY";
  }
  if (p.includes("shap_e") || p.includes("shap-e")) {
    return "SHAP_E_API_KEY";
  }
  if (p.includes("point_e") || p.includes("point-e")) {
    return "POINT_E_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.HUGGINGFACE) || p.includes("hf_")) {
    return "HF_TOKEN";
  }
  if (p.includes(PROVIDER_IDS.REPLICATE)) {
    return "REPLICATE_API_TOKEN";
  }
  if (p.includes("fal")) {
    return "FAL_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.SARVAM)) {
    return "SARVAM_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.DEEPGRAM)) {
    return "DEEPGRAM_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.ASSEMBLYAI)) {
    return "ASSEMBLYAI_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.MOONSHOT) || p.includes("kimi")) {
    return "KIMI_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.MINIMAX)) {
    return "MINIMAX_API_KEY";
  }
  if (p === PROVIDER_IDS.ZAI) {
    return "ZAI_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.ALIBABA)) {
    return "DASHSCOPE_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.BYTEPLUS)) {
    return "BYTEPLUS_ARK_API_KEY";
  }
  if (p.includes(PROVIDER_IDS.TOGETHER)) {
    return "TOGETHER_API_KEY";
  }
  if (p === PROVIDER_IDS.COHERE) {
    return "COHERE_API_KEY";
  }
  if (p === PROVIDER_IDS.VOYAGE || p === "voyage-ai" || p === "voyageai") {
    return "VOYAGE_API_KEY";
  }
  if (p === PROVIDER_IDS.JINA || p === "jina-ai" || p === "jinaai") {
    return "JINA_API_KEY";
  }
  if (p === PROVIDER_IDS.ASSETFEED) {
    return "ASSETFEED_API_KEY";
  }
  if (isAkiProviderIdentifier(p)) {
    return "AKI_API_KEY";
  }
  return null;
};

export const computeProvidersList = <TModel extends ModelSelectorModel>(
  models: TModel[] | undefined
): string[] => {
  const providerCounts = new Map<string, number>();
  (models ?? []).forEach((m) => {
    const provider = m.provider || "Other";
    providerCounts.set(provider, (providerCounts.get(provider) ?? 0) + 1);
  });

  const list = Array.from(providerCounts.entries())
    .filter(([, count]) => count > 0)
    .map(([provider]) => provider)
    .sort((a, b) => a.localeCompare(b));

  return list;
};

interface FilterModelsOptions {
  recentKeys?: readonly string[];
  favoriteKeys?: Iterable<string>;
  recommendedKeys?: readonly string[];
}

export const filterModelsList = <TModel extends ModelSelectorModel>(
  models: TModel[] | undefined,
  selectedProvider: string | null,
  search: string,
  enabledProviders: EnabledProvidersMap | undefined,
  options: FilterModelsOptions = {}
): TModel[] => {
  return rankModels<TModel>(models, search, {
    selectedProvider,
    enabledProviders,
    recentKeys: options.recentKeys,
    favoriteKeys: options.favoriteKeys,
    recommendedKeys: options.recommendedKeys
  });
};

export type ModelMenuStoreHook<TModel extends ModelSelectorModel> = <Selected>(
  selector: (state: ModelMenuState<TModel>) => Selected,
  equalityFn?: (left: Selected, right: Selected) => boolean
) => Selected;

interface ModelMenuData<TModel extends ModelSelectorModel> {
  models: TModel[] | undefined;
  providers: string[];
  filteredModels: TModel[];
  favoriteModels: TModel[];
  recentModels: TModel[];
  totalCount: number;
  filteredCount: number;
}

export const useModelMenuData = <TModel extends ModelSelectorModel>(
  models: TModel[] | undefined,
  storeHook: ModelMenuStoreHook<TModel>
): ModelMenuData<TModel> => {
  const enabledProviders = useModelPreferencesStore((s) => s.enabledProviders);
  const favoritesSet = useModelPreferencesStore((s) => s.favorites);
  const recentsList = useModelPreferencesStore((s) => s.recents);
  const search = storeHook((s) => s.search);
  const selectedProvider = storeHook((s) => s.selectedProvider);
  const recommendedKeys = useRecommendedModelKeys();

  const providers = React.useMemo(() => computeProvidersList(models), [models]);

  const recentKeys = React.useMemo(
    () => recentsList.map((r) => `${r.provider}:${r.id}`),
    [recentsList]
  );

  const filteredModels = React.useMemo(
    () =>
      filterModelsList(models, selectedProvider, search, enabledProviders, {
        recentKeys,
        favoriteKeys: favoritesSet,
        recommendedKeys
      }),
    [
      models,
      selectedProvider,
      search,
      enabledProviders,
      recentKeys,
      favoritesSet,
      recommendedKeys
    ]
  );

  const recentModels = React.useMemo(() => {
    const byKey = new Map<string, TModel>(
      (models ?? []).map((model) => [
        `${model.provider ?? ""}:${model.id ?? ""}`,
        model
      ])
    );
    const mapped: TModel[] = [];
    recentsList.forEach((recentItem) => {
      const model = byKey.get(`${recentItem.provider}:${recentItem.id}`);
      if (model) {
        mapped.push(model);
      }
    });
    return mapped;
  }, [models, recentsList]);

  const favoriteModels = React.useMemo(() => {
    const keyHas = (provider?: string, id?: string) =>
      favoritesSet.has(`${provider ?? ""}:${id ?? ""}`);
    const filtered = (models ?? []).filter((m) => keyHas(m.provider, m.id));
    return [...filtered].sort((a, b) => {
      const nameA = (a.path || a.name || a.id || "").toLowerCase();
      const nameB = (b.path || b.name || b.id || "").toLowerCase();
      return nameA.localeCompare(nameB);
    });
  }, [models, favoritesSet]);

  const totalCount = models?.length ?? 0;
  const filteredCount = filteredModels.length;

  return {
    models,
    providers,
    filteredModels,
    favoriteModels,
    recentModels,
    totalCount,
    filteredCount
  };
};

export const createModelMenuStore = <TModel extends ModelSelectorModel>() =>
  create<ModelMenuState<TModel>>((set) => ({
    search: "",
    selectedProvider: null,
    activeSidebarTab: "favorites",
    models: [],

    setSearch: (value: string) => set({ search: value }),
    setSelectedProvider: (provider: string | null) =>
      set({ selectedProvider: provider }),
    setActiveSidebarTab: (tab: SidebarTab) => set({ activeSidebarTab: tab }),
    setAllModels: (models: TModel[]) => set({ models: models })
  }));

export const useLanguageModelMenuStore = createModelMenuStore<LanguageModel>();
export const useImageModelMenuStore = createModelMenuStore<ImageModel>();
export const useTTSModelMenuStore = createModelMenuStore<TTSModel>();
export const useASRModelMenuStore = createModelMenuStore<ASRModel>();
export const useRerankModelMenuStore = createModelMenuStore<RerankModel>();
export const useMusicModelMenuStore = createModelMenuStore<MusicModel>();
export const useAudioToAudioModelMenuStore =
  createModelMenuStore<AudioToAudioModel>();
export const useVideoModelMenuStore = createModelMenuStore<VideoModel>();
export const useHuggingFaceImageModelMenuStore =
  createModelMenuStore<ImageModel>();
export const useTransformersJsModelMenuStore =
  createModelMenuStore<ImageModel>();
export const useEmbeddingModelMenuStore =
  createModelMenuStore<EmbeddingModel>();
