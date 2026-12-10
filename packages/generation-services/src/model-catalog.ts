/**
 * The model catalog shapes that the full server's `models.*` procedures and
 * the sidecar's routes answer: a provider model as a `UnifiedModel`, and where
 * and whether it can run. Both run this file (sidecar.md, rule R6).
 */
import {
  getRegisteredProvider,
  imageModelTasks,
  listRegisteredProviderIds,
  type ModelAdapterInfo,
  type ModelArtifactRef
} from "@nodetool-ai/runtime/provider-registry";
import type {
  ModelExecutionAvailability,
  UnifiedModel
} from "@nodetool-ai/protocol";

export interface ProviderExecutionInfo {
  access: "in_process" | "local_service" | "remote_api";
  displayName: string;
  configured: boolean;
}

function repositoryId(model: UnifiedModel): string | null {
  return model.repo_id || model.adapter?.artifact_ref?.repo_id || null;
}

function isRepositoryModel(model: UnifiedModel): boolean {
  const type = model.type ?? "";
  return (
    type === "llama_model" ||
    type === "llama_cpp_model" ||
    type.startsWith("hf.") ||
    type.startsWith("tjs.")
  );
}

function isTtsRepository(model: UnifiedModel): boolean {
  return (
    model.type === "hf.text_to_speech" ||
    model.pipeline_tag === "text-to-speech"
  );
}

function unavailable(reason: string): ModelExecutionAvailability {
  return {
    kind: "unavailable",
    state: "unavailable",
    label: "Unavailable",
    reason
  };
}

export function readyProviderExecution(
  provider: Pick<ProviderExecutionInfo, "access" | "displayName">
): ModelExecutionAvailability {
  if (provider.access === "remote_api") {
    return {
      kind: "api",
      state: "ready",
      label: "API",
      reason: `Input is sent to ${provider.displayName}. Provider billing applies.`,
      execution_site: "provider",
      runtime_name: provider.displayName
    };
  }
  return {
    kind: "server",
    state: "ready",
    label: "Server",
    reason:
      provider.access === "local_service"
        ? `Runs through ${provider.displayName} on the NodeTool host.`
        : "Runs on the NodeTool host.",
    execution_site: "nodetool_host",
    runtime_name:
      provider.access === "local_service" ? provider.displayName : null
  };
}

function resolveAdapterTarget(
  target: UnifiedModel,
  cachedRepoIds: ReadonlySet<string>,
  providers: ReadonlyMap<string, ProviderExecutionInfo>
): ModelExecutionAvailability {
  const adapter = target.adapter;
  if (!adapter) {
    return unavailable(
      "No local execution adapter is registered for this model."
    );
  }
  if (adapter.state === "missing_dependency") {
    return unavailable(
      adapter.reason ?? "The local execution adapter is not installed."
    );
  }
  if (adapter.state !== "installed") {
    return unavailable(
      adapter.reason ?? "The local execution adapter could not be verified."
    );
  }

  const repoIds = [adapter.artifact_ref, ...(adapter.extra_artifact_refs ?? [])]
    .map((ref) => ref?.repo_id)
    .filter((repoId): repoId is string => Boolean(repoId));
  const provider = target.provider ? providers.get(target.provider) : undefined;
  const filesPresent =
    adapter.files_present ??
    (repoIds.length > 0 &&
      repoIds.every((repoId) => cachedRepoIds.has(repoId.toLowerCase())));
  if (filesPresent) {
    return {
      kind: "server",
      state: "ready",
      label: "Server",
      reason: provider
        ? `Runs through ${provider.displayName} on the NodeTool host.`
        : "Runs on the NodeTool host.",
      execution_site: "nodetool_host",
      runtime_name: provider?.displayName ?? null
    };
  }
  return {
    kind: "server",
    state: "download_required",
    label: "Server",
    reason: "Download the model files to the NodeTool host before use.",
    execution_site: "nodetool_host",
    runtime_name: provider?.displayName ?? null
  };
}

/**
 * Resolve execution truth without treating cached files as proof that a model
 * can run. Local adapter facts, provider origin, and cache state remain
 * independent inputs and are joined only by the adapter's exact repository ID.
 */
export function resolveModelExecutionAvailability(
  models: readonly UnifiedModel[],
  providers: ReadonlyMap<string, ProviderExecutionInfo>
): UnifiedModel[] {
  const cachedRepoIds = new Set<string>();
  const localTargetsByRepo = new Map<string, UnifiedModel>();

  for (const model of models) {
    const repoId = repositoryId(model);
    if (repoId && (model.downloaded === true || Boolean(model.cache_path))) {
      cachedRepoIds.add(repoId.toLowerCase());
    }
    const targetRepo = model.adapter?.artifact_ref?.repo_id;
    if (targetRepo) localTargetsByRepo.set(targetRepo.toLowerCase(), model);
  }

  return models.map((model) => {
    const provider = model.provider ? providers.get(model.provider) : undefined;
    const providerCatalogModel = !isRepositoryModel(model);

    if (providerCatalogModel && provider?.access === "remote_api") {
      return {
        ...model,
        execution: provider.configured
          ? readyProviderExecution(provider)
          : unavailable(
              `Configure ${provider.displayName} before using this model.`
            )
      };
    }

    const repoId = repositoryId(model);
    const target = repoId
      ? localTargetsByRepo.get(repoId.toLowerCase())
      : undefined;
    if (model.adapter || target) {
      return {
        ...model,
        execution: resolveAdapterTarget(
          model.adapter ? model : target!,
          cachedRepoIds,
          providers
        )
      };
    }

    if (providerCatalogModel && provider?.access === "local_service") {
      return {
        ...model,
        execution: readyProviderExecution(provider)
      };
    }

    if (providerCatalogModel && provider?.access === "in_process") {
      return {
        ...model,
        execution: readyProviderExecution(provider)
      };
    }

    if (isTtsRepository(model)) {
      return {
        ...model,
        execution: unavailable(
          model.downloaded || model.cache_path
            ? "Model files are present, but no installed TTS adapter can run them."
            : "No installed TTS adapter can run this model."
        )
      };
    }

    if (model.downloaded === true || Boolean(model.cache_path)) {
      return {
        ...model,
        execution: unavailable(
          "Model files are present, but no execution adapter or provider target was reported."
        )
      };
    }

    if (isRepositoryModel(model)) {
      return {
        ...model,
        execution: {
          kind: "server",
          state: "download_required",
          label: "Server",
          reason: "Download the model files to the NodeTool host before use.",
          execution_site: "nodetool_host"
        }
      };
    }

    return {
      ...model,
      execution: unavailable("No available execution target was found.")
    };
  });
}

/** A provider's language model as the catalog lists it. */
export function toUnifiedLanguageModel(
  model: {
    id: string;
    name: string;
    provider: string;
    adapter?: Parameters<typeof toUnifiedModel>[0]["adapter"];
  },
  supportsTools?: boolean | null
): UnifiedModel {
  const registration = getRegisteredProvider(model.provider);
  // A local model with files to download carries its adapter. The image
  // conversion already maps it, so reuse that mapping.
  if (model.adapter) {
    return {
      ...toUnifiedModel(model, "language_model"),
      supports_tools: supportsTools ?? null
    };
  }
  return {
    id: model.id,
    type: "language_model",
    name: model.name,
    provider: model.provider,
    repo_id: null,
    path: null,
    downloaded: model.provider === "ollama" || model.provider === "llama_cpp",
    tags: [model.provider],
    supports_tools: supportsTools ?? null,
    execution: registration
      ? readyProviderExecution(registration.metadata)
      : null
  };
}

function toUnifiedArtifactRef(ref: ModelArtifactRef) {
  return {
    source: ref.source,
    repo_id: ref.repoId,
    revision: ref.revision ?? null,
    path: ref.path ?? null,
    allow_patterns: ref.allowPatterns ?? null,
    model_type: ref.modelType ?? null
  };
}

function toUnifiedAdapter(adapter: ModelAdapterInfo): NonNullable<UnifiedModel["adapter"]> {
  return {
    state: adapter.state,
    reason_code: adapter.reasonCode ?? null,
    reason: adapter.reason ?? null,
    artifact_ref: adapter.artifactRef ? toUnifiedArtifactRef(adapter.artifactRef) : null,
    extra_artifact_refs: adapter.extraArtifactRefs?.map(toUnifiedArtifactRef) ?? null,
    files_present: adapter.filesPresent ?? null
  };
}

/** A provider's model of `type`, such as `video_model`, as the catalog lists it. */
export function toUnifiedModel(
  model: {
    id: string;
    name: string;
    provider: string;
    voices?: string[];
    capabilities?: string[];
    languages?: string[];
    sampleRate?: number;
    requiresReferenceText?: boolean;
    adapter?: ModelAdapterInfo;
    inpaintModes?: NonNullable<UnifiedModel["inpaint_modes"]>;
    supportedTasks?: string[];
    durations?: number[];
    resolutions?: string[];
    aspectRatios?: string[];
  },
  type: string
): UnifiedModel {
  const registration = getRegisteredProvider(model.provider);
  return {
    id: model.id,
    type,
    name: model.name,
    provider: model.provider,
    repo_id: null,
    path: null,
    downloaded:
      model.provider === "ollama" ||
      model.provider === "llama_cpp" ||
      model.provider === "whisper_cpp" ||
      model.provider === "whisper_cpp_server",
    tags: [model.provider],
    voices: model.voices ?? null,
    capabilities: model.capabilities ?? null,
    languages: model.languages ?? null,
    sample_rate: model.sampleRate ?? null,
    requires_reference_text: model.requiresReferenceText ?? null,
    adapter: model.adapter ? toUnifiedAdapter(model.adapter) : null,
    inpaint_modes: model.inpaintModes,
    supported_tasks:
      (type === "image_model"
        ? imageModelTasks(model)
        : model.supportedTasks) ?? null,
    durations: model.durations ?? null,
    resolutions: model.resolutions ?? null,
    aspect_ratios: model.aspectRatios ?? null,
    execution: registration
      ? readyProviderExecution(registration.metadata)
      : null
  };
}

/** Every registered provider's execution facts, with `configured` for the ids given. */
export function providerExecutionMap(
  configuredProviderIds: readonly string[]
): Map<string, ProviderExecutionInfo> {
  const configured = new Set(configuredProviderIds);
  const providers = new Map<string, ProviderExecutionInfo>();
  for (const providerId of listRegisteredProviderIds()) {
    const metadata = getRegisteredProvider(providerId)?.metadata;
    if (!metadata) continue;
    providers.set(providerId, {
      ...metadata,
      configured: configured.has(providerId)
    });
  }
  return providers;
}
