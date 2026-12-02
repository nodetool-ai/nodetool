import { isCloudProfile } from "../../lib/cloud-profile.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { TRPCError } from "@trpc/server";
import type { Context } from "../context.js";
import type {
  ModelAdapterInfo,
  ModelArtifactRef,
  PythonBridge
} from "@nodetool-ai/runtime";
import { createLogger, getHfHubCacheDir } from "@nodetool-ai/config";
import { importPack, MissingPackError } from "@nodetool-ai/node-catalog";
type WhisperModule = typeof import("@nodetool-ai/whisper-cpp");
type TransformersModelsModule = typeof import("@nodetool-ai/transformers-js-nodes");
import {
  getProvider,
  getRegisteredProvider,
  imageModelTasks,
  isProviderConfigured,
  listRegisteredProviderIds,
  RECOMMENDED_MODELS,
  OLLAMA_DEFAULT_URL,
  OllamaProvider,
  LMSTUDIO_DEFAULT_URL,
  safeFetch,
  type ProviderId,
  type RecommendedUnifiedModel
} from "@nodetool-ai/runtime";
import { getSecret as getStoredSecret } from "@nodetool-ai/models";
import { syncCustomProviderRegistry } from "../../custom-providers.js";

function secretResolverFor(userId: string) {
  return (key: string) =>
    getStoredSecret(key, userId).then((v) => v ?? undefined);
}

const log = createLogger("nodetool.websocket.trpc.models");
import {
  readCachedHfModels,
  searchCachedHfModels,
  getModelsByHfType,
  filterModelsByHfType,
  deleteCachedHfModel,
  isLlamaCppModelCached as isFlatLlamaCppModelCached,
  isSharedHfHost,
  resolveHfHubAccess,
  type HfHubAccess
} from "@nodetool-ai/huggingface";
import type { TjsModelRef } from "@nodetool-ai/transformers-js-nodes";
import type { UnifiedModel } from "@nodetool-ai/protocol";
import { MODEL_SEARCH_KINDS } from "@nodetool-ai/protocol";
import { rankedModelKeys } from "../../models-api.js";
import { access, readdir } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { join, resolve, sep } from "node:path";
import { z } from "zod";
import { isString } from "../../lib/wire-values.js";
import {
  readyProviderExecution,
  resolveModelExecutionAvailability,
  type ProviderExecutionInfo
} from "../../model-execution-availability.js";

async function loadModelPack<T extends object>(pack: string): Promise<T | undefined> {
  try {
    return await importPack<T>(pack);
  } catch (error) {
    if (!(error instanceof MissingPackError)) {
      throw error;
    }
    log.warn("Model list unavailable because its node pack is missing", { ...error.details, message: error.message });
    return undefined;
  }
}

const modelArtifactRefSchema = z.object({
  source: z.literal("huggingface"),
  repo_id: z.string(),
  revision: z.string().nullish(),
  path: z.string().nullish(),
  allow_patterns: z.array(z.string()).nullish(),
  model_type: z.string().nullish()
});

const modelAdapterInfoSchema = z.object({
  state: z.enum(["installed", "missing_dependency", "unknown"]),
  reason_code: z.string().nullish(),
  reason: z.string().nullish(),
  artifact_ref: modelArtifactRefSchema.nullish(),
  extra_artifact_refs: z.array(modelArtifactRefSchema).nullish(),
  files_present: z.boolean().nullish()
});

const modelExecutionAvailabilitySchema = z.object({
  kind: z.enum(["local", "server", "api", "unavailable"]),
  state: z.enum(["ready", "download_required", "unavailable"]),
  label: z.enum(["Local", "Server", "API", "Unavailable"]),
  reason: z.string().nullish(),
  execution_site: z.enum(["nodetool_host", "provider"]).nullish(),
  runtime_name: z.string().nullish()
});

// ── Local schemas (mirrored in packages/protocol/src/api-schemas/models.ts) ──

// Mirrors UnifiedModel in @nodetool-ai/protocol. Any field omitted here is
// stripped by the tRPC output validator — which is exactly how the `provider`
// field silently disappeared and broke the client-side provider filter.
const unifiedModelSchema = z.object({
  id: z.string(),
  type: z.string().nullish(),
  name: z.string(),
  provider: z.string().nullish(),
  repo_id: z.string().nullish(),
  path: z.string().nullish(),
  artifact_family: z.string().nullish(),
  artifact_component: z.string().nullish(),
  artifact_confidence: z.number().nullish(),
  artifact_evidence: z.array(z.string()).nullish(),
  cache_path: z.string().nullish(),
  allow_patterns: z.array(z.string()).nullish(),
  ignore_patterns: z.array(z.string()).nullish(),
  description: z.string().nullish(),
  readme: z.string().nullish(),
  downloaded: z.boolean().nullish(),
  size_on_disk: z.number().nullish(),
  pipeline_tag: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
  has_model_index: z.boolean().nullish(),
  downloads: z.number().nullish(),
  likes: z.number().nullish(),
  inpaint_modes: z.array(z.enum(["replace", "layer", "extract"])).nullish(),
  supported_tasks: z.array(z.string()).nullish(),
  trending_score: z.number().nullish(),
  image: z.string().nullish(),
  supports_tools: z.boolean().nullish(),
  voices: z.array(z.string()).nullish(),
  capabilities: z.array(z.string()).nullish(),
  languages: z.array(z.string()).nullish(),
  sample_rate: z.number().nullish(),
  requires_reference_text: z.boolean().nullish(),
  adapter: modelAdapterInfoSchema.nullish(),
  execution: modelExecutionAvailabilitySchema.nullish(),
  durations: z.array(z.number()).nullish(),
  resolutions: z.array(z.string()).nullish(),
  aspect_ratios: z.array(z.string()).nullish()
});

const modelsListOutput = z.array(unifiedModelSchema);

const providersOutput = z.array(
  z.object({
    provider: z.string(),
    capabilities: z.array(z.string()),
    access: z.enum(["in_process", "local_service", "remote_api"]).optional(),
    display_name: z.string().optional()
  })
);

const recommendedInput = z.object({
  check_servers: z.boolean().optional().default(false)
});

const hfFastCacheStatusItem = z.object({
  key: z.string(),
  repo_id: z.string(),
  model_type: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  allow_patterns: z
    .union([z.string(), z.array(z.string())])
    .nullable()
    .optional(),
  ignore_patterns: z
    .union([z.string(), z.array(z.string())])
    .nullable()
    .optional()
});

const hfFastCacheStatusInput = z.array(hfFastCacheStatusItem);

const hfFastCacheStatusOutput = z.array(
  z.object({
    key: z.string(),
    downloaded: z.boolean()
  })
);

const hfSearchInput = z.object({
  query: z.string().optional(),
  type: z.string().optional()
});

const hfHubSearchInput = z.object({
  /** Free-text search passed to the Hub's `search` param. */
  query: z.string().optional(),
  /** HF pipeline tag filter, e.g. "audio-text-to-text". */
  pipeline_tag: z.string().optional(),
  /** Max results (Hub caps high; we keep it modest for the UI). */
  limit: z.number().int().min(1).max(100).optional()
});

const hfByTypeInput = z.object({
  model_type: z.string().min(1)
});

const tjsByTypeInput = z.object({
  model_type: z.string().min(1)
});

const hfDeleteInput = z.object({
  repo_id: z.string().min(1)
});

/** Where a model route operates: the local cache (default) or an attached worker. */
const modelScope = z.enum(["local", "worker"]).default("local");

/**
 * Resolve the worker bridge for a `scope: "worker"` request. Requires an
 * attached worker whose image speaks the `models.*` bridge protocol; throws a
 * CONFLICT otherwise so the UI can surface a clear reason.
 */
async function requireWorkerBridge(
  ctx: Pick<Context, "pythonBridge" | "workerManager">
): Promise<PythonBridge> {
  if (!ctx.workerManager) {
    // Server wiring problem, not a runtime state the client can act on.
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Worker support is not configured on this server"
    });
  }
  const active = await ctx.workerManager.getActiveWorker();
  if (!active) {
    throw new TRPCError({ code: "CONFLICT", message: "No worker attached" });
  }
  if (!ctx.pythonBridge.supportsModelManagement()) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This worker's image is too old for model management. Upgrade the worker image."
    });
  }
  return ctx.pythonBridge;
}

const ollamaModelSchema = z.object({
  type: z.string(),
  name: z.string(),
  repo_id: z.string(),
  modified_at: z.string(),
  size: z.number(),
  digest: z.string(),
  details: z.record(z.string(), z.unknown())
});

const ollamaModelsOutput = z.array(ollamaModelSchema);

const providerInput = z.object({
  provider: z.string().min(1)
});

// ── Constants ──────────────────────────────────────────────────────

const LLAMA_CPP_MODEL_TYPES = new Set([
  "llama_cpp_model",
  "llama_cpp",
  "hf.gguf"
]);

// ── Helpers ────────────────────────────────────────────────────────

function isProduction(): boolean {
  const value = (
    process.env.NODETOOL_ENV ??
    process.env.NODE_ENV ??
    ""
  ).toLowerCase();
  return value === "production";
}

function dedupeModels(models: UnifiedModel[]): UnifiedModel[] {
  const seen = new Set<string>();
  const deduped: UnifiedModel[] = [];
  for (const model of models) {
    const key = `${model.provider ?? ""}::${model.repo_id ?? model.id ?? ""}::${model.path ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(model);
    }
  }
  return deduped;
}

function normalizePatterns(
  patterns: string | string[] | null | undefined
): string[] | null {
  if (patterns == null) return null;
  if (isString(patterns)) return patterns ? [patterns] : null;
  const cleaned = patterns.filter((p) => Boolean(p));
  return cleaned.length > 0 ? cleaned : null;
}

// Linear (two-pointer) glob matcher. `*` matches any run of characters, `?`
// matches a single character; all other characters are literal. This avoids
// the catastrophic backtracking of a naive `*` -> `.*` regex compiled from
// client-supplied patterns (ReDoS), while matching the same glob semantics.
// Exported for regression tests.
export function matchesPattern(value: string, pattern: string): boolean {
  let v = 0;
  let p = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (v < value.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === value[v])) {
      v++;
      p++;
    } else if (p < pattern.length && pattern[p] === "*") {
      starIdx = p;
      matchIdx = v;
      p++;
    } else if (starIdx !== -1) {
      p = starIdx + 1;
      matchIdx++;
      v = matchIdx;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

function isIgnored(path: string, ignorePatterns: string[] | null): boolean {
  if (!ignorePatterns || ignorePatterns.length === 0) return false;
  return ignorePatterns.some((pattern) => matchesPattern(path, pattern));
}

function isDownloadedFromFiles(
  files: string[],
  allowPatterns: string[] | null,
  ignorePatterns: string[] | null
): boolean {
  if (files.length === 0) return false;

  if (allowPatterns && allowPatterns.length > 0) {
    return allowPatterns.every((pattern) =>
      files.some(
        (path) =>
          matchesPattern(path, pattern) && !isIgnored(path, ignorePatterns)
      )
    );
  }

  return files.some((path) => !isIgnored(path, ignorePatterns));
}

function getHfCacheRoot(): string {
  return getHfHubCacheDir();
}

function repoToCacheDir(repoId: string): string {
  return `models--${repoId.replaceAll("/", "--")}`;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

// Joins a client-supplied relative path under `baseDir` and rejects any result
// that escapes the base directory (via `..` segments or an absolute path).
// Returns null when the path would escape — callers treat that as "not found"
// so a traversal attempt can't be used as a filesystem existence oracle.
// Exported for regression tests.
export function safeJoinWithin(
  baseDir: string,
  relativePath: string
): string | null {
  const resolvedBase = resolve(baseDir);
  const full = resolve(resolvedBase, relativePath);
  if (full !== resolvedBase && !full.startsWith(resolvedBase + sep)) {
    return null;
  }
  return full;
}

async function listSnapshotDirs(repoId: string): Promise<string[]> {
  const snapshotsRoot = join(
    getHfCacheRoot(),
    repoToCacheDir(repoId),
    "snapshots"
  );
  if (!(await pathExists(snapshotsRoot))) return [];
  const entries = await readdir(snapshotsRoot, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(snapshotsRoot, entry.name));
}

async function repoFileInCache(
  repoId: string,
  relativePath: string
): Promise<boolean> {
  const snapshotDirs = await listSnapshotDirs(repoId);
  const checks = await Promise.all(
    snapshotDirs.map((snapshotDir) => {
      const full = safeJoinWithin(snapshotDir, relativePath);
      return full ? pathExists(full) : Promise.resolve(false);
    })
  );
  return checks.some((exists) => exists);
}

async function listRepoCachedFiles(repoId: string): Promise<string[]> {
  const snapshotDirs = await listSnapshotDirs(repoId);
  const collected = new Set<string>();

  async function walk(root: string, current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(root, full);
        continue;
      }
      if (entry.isFile() || entry.isSymbolicLink()) {
        const rel = full.slice(root.length + 1).replaceAll("\\", "/");
        collected.add(rel);
      }
    }
  }

  for (const snapshotDir of snapshotDirs) {
    await walk(snapshotDir, snapshotDir);
  }

  return [...collected];
}

/** A GGUF is downloaded when it is in the HF hub cache (the `llama_cpp_model`
 * download path) or in llama.cpp's flat cache (the `llama_cpp` download path,
 * which writes `{org}_{repo}_{file}` to {@link getLlamaCppCacheDir}). */
async function isLlamaCppModelCached(
  repoId: string,
  filePath: string
): Promise<boolean> {
  if (await repoFileInCache(repoId, filePath)) {
    return true;
  }
  return isFlatLlamaCppModelCached(repoId, filePath);
}

type ProviderInstance = Awaited<ReturnType<typeof getProvider>>;

export async function getAvailableProviderIds(
  userId: string
): Promise<ProviderId[]> {
  const ids = listRegisteredProviderIds();
  const getSecret = secretResolverFor(userId);
  const checks = await Promise.all(
    ids.map(async (id) => ({
      id,
      available: await isProviderConfigured(id, getSecret)
    }))
  );
  return checks.filter((c) => c.available).map((c) => c.id);
}

async function instantiateProvider(
  provider: ProviderId,
  userId: string
): Promise<ProviderInstance | null> {
  const getSecret = secretResolverFor(userId);
  if (!(await isProviderConfigured(provider, getSecret))) {
    log.debug("Provider not configured", { provider, userId });
    return null;
  }
  try {
    return await getProvider(provider, getSecret);
  } catch (error) {
    log.warn("Provider instantiation failed", {
      provider,
      userId,
      error: summarizeError(error)
    });
    return null;
  }
}

/**
 * Run `fn`, log and return `fallback` on error. Unmasks silent provider
 * failures so the server log shows why a `*ByProvider` query came back empty.
 */
function summarizeError(error: unknown) {
  if (!(error instanceof Error)) {
    return { message: String(error) };
  }

  const summary: Record<string, unknown> = {
    name: error.name,
    message: error.message
  };

  const cause = error.cause;
  if (cause instanceof Error) {
    const causeSummary: Record<string, unknown> = {
      name: cause.name,
      message: cause.message
    };

    const causeWithFields = cause as Error & {
      code?: string;
      errno?: number;
      syscall?: string;
      address?: string;
      port?: number;
    };

    if (causeWithFields.code) {
      causeSummary.code = causeWithFields.code;
    }
    if (causeWithFields.errno != null) {
      causeSummary.errno = causeWithFields.errno;
    }
    if (causeWithFields.syscall) {
      causeSummary.syscall = causeWithFields.syscall;
    }
    if (causeWithFields.address) {
      causeSummary.address = causeWithFields.address;
    }
    if (causeWithFields.port != null) {
      causeSummary.port = causeWithFields.port;
    }

    summary.cause = causeSummary;
  }

  return summary;
}

async function safeProviderCall<T>(
  label: string,
  context: Record<string, unknown>,
  fn: () => Promise<T>,
  fallback: T
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    log.warn(`${label} failed`, { ...context, error: summarizeError(error) });
    return fallback;
  }
}

async function isServerReachable(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function getServerAvailability(
  userId: string
): Promise<Record<string, boolean>> {
  if (isProduction()) {
    return { ollama: false, llama_cpp: false, lmstudio: false, vllm: false };
  }

  // Resolve URLs the same way getProvider() does: secret store → env →
  // default. Otherwise a user-set URL in Settings → API Keys wouldn't filter
  // the recommended-models list correctly.
  const getSecret = secretResolverFor(userId);
  const resolve = async (key: string, fallback: string): Promise<string> => {
    const fromStore = await getSecret(key);
    return (fromStore || process.env[key] || fallback).replace(/\/+$/, "");
  };

  const [ollamaUrl, llamaUrl, lmstudioUrl, vllmUrl] = await Promise.all([
    resolve("OLLAMA_API_URL", OLLAMA_DEFAULT_URL),
    resolve("LLAMA_CPP_URL", ""),
    resolve("LMSTUDIO_API_URL", LMSTUDIO_DEFAULT_URL),
    resolve("VLLM_BASE_URL", "")
  ]);

  const [ollama, llama, lmstudio, vllm] = await Promise.all([
    isServerReachable(`${ollamaUrl}/api/tags`),
    llamaUrl
      ? isServerReachable(`${llamaUrl}/v1/models`)
      : Promise.resolve(false),
    isServerReachable(`${lmstudioUrl}/v1/models`),
    vllmUrl ? isServerReachable(`${vllmUrl}/v1/models`) : Promise.resolve(false)
  ]);

  return { ollama, llama_cpp: llama, lmstudio, vllm };
}

async function serverAllowsModel(
  model: RecommendedUnifiedModel,
  servers: Record<string, boolean>,
  userId: string
): Promise<boolean> {
  if (model.provider === "ollama") return servers.ollama ?? false;
  if (model.provider === "llama_cpp") return servers.llama_cpp ?? false;
  if (model.provider === "lmstudio") return servers.lmstudio ?? false;
  if (model.provider === "vllm") return servers.vllm ?? false;
  if (model.provider)
    return await isProviderConfigured(
      model.provider,
      secretResolverFor(userId)
    );
  return true;
}

async function withWhisperDownloadStatus<T extends UnifiedModel>(
  models: T[],
  userId: string
): Promise<T[]> {
  if (!models.some((model) => model.provider === "whisper_cpp")) {
    return models;
  }
  const whisper = await loadModelPack<WhisperModule>("whisper-cpp");
  if (!whisper) {
    return models.filter((model) => model.provider !== "whisper_cpp");
  }
  const { discoverASRModels, discoverVadModels } = whisper;
  const modelsDir = await secretResolverFor(userId)("WHISPER_CPP_MODELS_DIR");
  const whisperFiles = new Map(
    (
      await Promise.all([
        discoverASRModels(modelsDir),
        discoverVadModels(modelsDir)
      ])
    )
      .flat()
      .map((model) => [model.id.split(/[\\/]/).at(-1), model.id] as const)
  );
  return Promise.all(
    models.map(async (model) =>
      model.provider === "whisper_cpp" && model.repo_id && model.path
        ? {
            ...model,
            id: whisperFiles.get(model.path) ?? model.id,
            downloaded:
              whisperFiles.has(model.path) ||
              (await repoFileInCache(model.repo_id, model.path))
          }
        : model
    )
  );
}

async function getRecommendedModels(
  checkServers: boolean,
  userId: string
): Promise<UnifiedModel[]> {
  const models = await withWhisperDownloadStatus(
    [...RECOMMENDED_MODELS],
    userId
  );
  if (!checkServers) return models;
  const servers = await getServerAvailability(userId);
  const filtered: UnifiedModel[] = [];
  for (const model of models) {
    if (await serverAllowsModel(model, servers, userId)) {
      filtered.push(model);
    }
  }
  return filtered;
}

interface HfHubModel {
  id?: string;
  modelId?: string;
  pipeline_tag?: string | null;
  tags?: string[];
  downloads?: number;
  likes?: number;
  trendingScore?: number;
  gated?: boolean | string;
}

/** Map a HF Hub API model record onto our UnifiedModel shape. */
function hubModelToUnified(
  m: HfHubModel,
  fallbackTag?: string
): UnifiedModel | null {
  const repoId = m.id ?? m.modelId;
  if (!repoId) return null;
  const tag = m.pipeline_tag ?? fallbackTag ?? undefined;
  // Hub pipeline tags are dash-cased ("audio-text-to-text"); our model types
  // are the same task underscore-cased and prefixed "hf.".
  const type = tag ? `hf.${tag.replace(/-/g, "_")}` : "hf.model";
  return {
    id: repoId,
    type,
    name: repoId,
    repo_id: repoId,
    provider: "huggingface",
    downloaded: false,
    pipeline_tag: m.pipeline_tag ?? null,
    tags: m.tags ?? null,
    downloads: m.downloads ?? null,
    likes: m.likes ?? null,
    trending_score: m.trendingScore ?? null
  };
}

/**
 * Search the live HuggingFace Hub (`<endpoint>/api/models`, where the endpoint
 * is https://huggingface.co or the user's `HF_ENDPOINT` mirror) by free-text
 * and/or pipeline tag. Returns downloadable repos sorted by popularity.
 * Network/HTTP failures degrade to an empty list.
 *
 * `access` comes from `resolveHfHubAccess`, which sends server credentials
 * only to the operator endpoint. On a shared server a user's own endpoint is
 * fetched through `safeFetch`.
 */
export async function searchHuggingFaceHub(
  query: string | undefined,
  pipelineTag: string | undefined,
  limit: number,
  access: HfHubAccess
): Promise<UnifiedModel[]> {
  if (!query && !pipelineTag) return [];
  const params = new URLSearchParams();
  if (query) params.set("search", query);
  if (pipelineTag) params.set("pipeline_tag", pipelineTag);
  params.set("limit", String(limit));
  params.set("sort", "downloads");
  params.set("direction", "-1");

  const headers: Record<string, string> = { Accept: "application/json" };
  if (access.token) headers.Authorization = `Bearer ${access.token}`;

  try {
    const url = `${access.endpoint}/api/models?${params.toString()}`;
    const res =
      access.userEndpoint && isSharedHfHost()
        ? await safeFetch(url, { headers })
        : await fetch(url, { headers });
    if (!res.ok) {
      log.warn("HF Hub search failed: %d %s", res.status, res.statusText);
      return [];
    }
    const data = (await res.json()) as HfHubModel[];
    return data
      .map((m) => hubModelToUnified(m, pipelineTag))
      .filter((m): m is UnifiedModel => m !== null);
  } catch (err) {
    log.warn("HF Hub search error: %s", (err as Error).message);
    return [];
  }
}

function selectRecommended(
  modality: RecommendedUnifiedModel["modality"],
  task?: RecommendedUnifiedModel["task"]
): UnifiedModel[] {
  return RECOMMENDED_MODELS.filter(
    (model) => model.modality === modality && (!task || model.task === task)
  );
}

// ── Transformers.js helpers ────────────────────────────────────────

function tjsRefToUnified(
  ref: TjsModelRef,
  modelType: string,
  downloaded: boolean,
  sizeBytes: number | null
): UnifiedModel {
  return {
    id: ref.repo_id,
    type: modelType,
    name: ref.repo_id,
    provider: "transformers_js",
    repo_id: ref.repo_id,
    path: ref.path ?? null,
    downloaded,
    size_on_disk: sizeBytes ?? null
  };
}

/**
 * Find which `tjs.<task>` types each cached repo is recommended under.
 * A repo can match multiple types if listed in several recommended lists
 * (rare, but supported); we just return the set of (type, ref) pairings.
 */
function tjsCachedAsRecommended(repoId: string, models: TransformersModelsModule): TjsModelRef[] {
  const { TJS_MODEL_TYPES, recommendedFor } = models;
  const out: TjsModelRef[] = [];
  for (const type of TJS_MODEL_TYPES) {
    const match = recommendedFor(type).find((r) => r.repo_id === repoId);
    if (match) out.push(match);
  }
  return out;
}

function toUnifiedLanguageModel(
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

function toUnifiedModel(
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

function toOllamaModel(model: { id: string; name: string }) {
  return {
    type: "llama_model",
    name: model.name,
    repo_id: model.id,
    modified_at: "",
    size: 0,
    digest: "",
    details: {} as Record<string, unknown>
  };
}

function providerExecutionMap(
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

async function resolveProviderModelExecution(
  models: readonly UnifiedModel[],
  configuredProviderIds: readonly string[]
): Promise<UnifiedModel[]> {
  if (!models.some((model) => model.adapter)) {
    return resolveModelExecutionAvailability(
      models,
      providerExecutionMap(configuredProviderIds)
    );
  }
  let cachedModels: UnifiedModel[] = [];
  try {
    cachedModels = await readCachedHfModels();
  } catch {
    // A failed cache scan means local adapters remain download-required.
  }
  if (
    models.some((model) =>
      model.adapter?.artifact_ref?.model_type?.startsWith("tjs.")
    )
  ) {
    try {
      const tjs = await loadModelPack<TransformersModelsModule>("transformers-js");
      const cached = tjs ? await tjs.scanTransformersJsCache(tjs.getTransformersJsCacheDir()) : [];
      cachedModels.push(
        ...cached.map((c) =>
          tjsRefToUnified({ repo_id: c.repo_id }, "tjs.cached", true, c.size_bytes)
        )
      );
    } catch {
      // Transformers.js adapters remain download-required.
    }
  }
  return resolveModelExecutionAvailability(
    [...models, ...cachedModels],
    providerExecutionMap(configuredProviderIds)
  ).slice(0, models.length);
}

export async function getAllModels(userId: string): Promise<UnifiedModel[]> {
  const all: UnifiedModel[] = [];

  all.push(...(await getRecommendedModels(false, userId)));

  const availableIds = await getAvailableProviderIds(userId);
  const providerModelsPromises = availableIds.map(async (providerId) => {
    try {
      const instance = await instantiateProvider(providerId, userId);
      if (!instance) return [];
      const models = await instance.getAvailableLanguageModels();
      const toolFlags = await Promise.all(
        models.map((m) =>
          instance.hasToolSupport(m.id).catch(() => null as boolean | null)
        )
      );
      return models.map((m, i) => toUnifiedLanguageModel(m, toolFlags[i]));
    } catch {
      // Provider unavailable — skip
      return [];
    }
  });

  const providerModelsArrays = await Promise.all(providerModelsPromises);
  for (const models of providerModelsArrays) {
    all.push(...models);
  }

  const localProviderIds = availableIds.filter(
    (providerId) =>
      getRegisteredProvider(providerId)?.metadata.access !== "remote_api"
  );
  all.push(...(await collectProviderCatalogModels(userId, localProviderIds)));

  if (!isProduction()) {
    try {
      const hfModels = await readCachedHfModels();
      all.push(...hfModels);
    } catch {
      // HF models unavailable — continue without them
    }

    try {
      const tjs = await loadModelPack<TransformersModelsModule>("transformers-js");
      const cached = tjs ? await tjs.scanTransformersJsCache(tjs.getTransformersJsCacheDir()) : [];
      for (const c of cached) {
        // Surface each cached repo under its first matched recommended type
        // (e.g. "tjs.text_generation") so it lands in the right sidebar bucket;
        // fall back to "tjs.cached" for repos not in any recommended list.
        const recommendedTypes = tjs?.TJS_MODEL_TYPES.filter((t) =>
          tjs.recommendedFor(t).some((r) => r.repo_id === c.repo_id)
        ) ?? [];
        const modelType = recommendedTypes[0] ?? "tjs.cached";
        all.push(
          tjsRefToUnified({ repo_id: c.repo_id }, modelType, true, c.size_bytes)
        );
      }
    } catch {
      // Transformers.js cache unavailable — continue without it
    }
  }

  return resolveModelExecutionAvailability(
    dedupeModels(all),
    providerExecutionMap(availableIds)
  );
}

// ── availableForKind helpers ───────────────────────────────────────

const availableForKindInput = z.object({
  kind: z.enum(MODEL_SEARCH_KINDS)
});

type ModelSearchKind = (typeof MODEL_SEARCH_KINDS)[number];

const KIND_TO_MODALITY = {
  text_generation: "language",
  embedding: "language",
  text_to_image: "image",
  image_to_image: "image",
  text_to_speech: "tts",
  text_to_music: "music",
  audio_to_audio: "audio_to_audio",
  speech_to_text: "asr",
  text_to_video: "video",
  image_to_video: "video",
  video_to_video: "video",
  reference_to_video: "video"
} satisfies Record<ModelSearchKind, RecommendedUnifiedModel["modality"]>;

async function collectProviderModelsForKind(
  userId: string,
  kind: ModelSearchKind
): Promise<UnifiedModel[]> {
  const out: UnifiedModel[] = [];
  const providerIds = await getAvailableProviderIds(userId);
  for (const providerId of providerIds) {
    await safeProviderCall(
      "availableForKind",
      { provider: providerId, kind, userId },
      async () => {
        const instance = await instantiateProvider(providerId, userId);
        if (!instance) return;
        switch (kind) {
          case "text_generation": {
            const models = await instance.getAvailableLanguageModels();
            const toolFlags = await Promise.all(
              models.map((m) =>
                instance
                  .hasToolSupport(m.id)
                  .catch(() => null as boolean | null)
              )
            );
            models.forEach((m, i) =>
              out.push(toUnifiedLanguageModel(m, toolFlags[i]))
            );
            return;
          }
          case "embedding": {
            const models = await instance.getAvailableEmbeddingModels();
            for (const m of models)
              out.push(toUnifiedModel(m, "embedding_model"));
            return;
          }
          case "text_to_image":
          case "image_to_image": {
            const models = await instance.getAvailableImageModels();
            for (const m of models) {
              if (m.supportedTasks && !m.supportedTasks.includes(kind))
                continue;
              out.push(toUnifiedModel(m, "image_model"));
            }
            return;
          }
          case "text_to_speech": {
            const models = await instance.getAvailableTTSModels();
            for (const m of models) out.push(toUnifiedModel(m, "tts_model"));
            return;
          }
          case "text_to_music": {
            const models = await instance.getAvailableMusicModels();
            for (const m of models) {
              // A cover-, edit- or stem-only model cannot generate from a prompt.
              if (m.supportedTasks && !m.supportedTasks.includes(kind))
                continue;
              out.push(toUnifiedModel(m, "music_model"));
            }
            return;
          }
          case "audio_to_audio": {
            const models = await instance.getAvailableAudioToAudioModels();
            for (const m of models)
              out.push(toUnifiedModel(m, "audio_to_audio_model"));
            return;
          }
          case "speech_to_text": {
            const models = await instance.getAvailableASRModels();
            for (const m of models) out.push(toUnifiedModel(m, "asr_model"));
            return;
          }
          case "text_to_video":
          case "image_to_video":
          case "video_to_video":
          case "reference_to_video": {
            const models = await instance.getAvailableVideoModels();
            for (const m of models) {
              if (m.supportedTasks && !m.supportedTasks.includes(kind))
                continue;
              out.push(toUnifiedModel(m, "video_model"));
            }
            return;
          }
        }
      },
      undefined
    );
  }
  return out;
}

/**
 * Every remote model the user's configured providers can enumerate, across all
 * non-language-model types (embeddings, images, TTS, music, ASR, video), for the
 * SDK model catalog. Unlike `collectProviderModelsForKind` this makes one pass
 * per provider (each `getAvailable*Models` called once, no task filtering) so
 * text_to_image and image_to_image capable models are both included. Language
 * models are not collected here — `getAllModels` already enumerates them.
 */
export async function collectProviderCatalogModels(
  userId: string,
  providerIdsOverride?: readonly string[]
): Promise<UnifiedModel[]> {
  const providerIds =
    providerIdsOverride ?? (await getAvailableProviderIds(userId));
  const perProvider = await Promise.all(
    providerIds.map((providerId) =>
      safeProviderCall(
        "catalogModels",
        { provider: providerId, userId },
        async () => {
          const instance = await instantiateProvider(providerId, userId);
          if (!instance) return [];
          const collect = (
            fetchModels: () => Promise<Parameters<typeof toUnifiedModel>[0][]>,
            type: string
          ) =>
            safeProviderCall(
              `catalogModels:${type}`,
              { provider: providerId, userId },
              async () =>
                (await fetchModels()).map((m) => toUnifiedModel(m, type)),
              [] as UnifiedModel[]
            );
          const lists = await Promise.all([
            collect(() => instance.getAvailableImageModels(), "image_model"),
            collect(
              () => instance.getAvailableEmbeddingModels(),
              "embedding_model"
            ),
            collect(() => instance.getAvailableTTSModels(), "tts_model"),
            collect(() => instance.getAvailableMusicModels(), "music_model"),
            collect(
              () => instance.getAvailableAudioToAudioModels(),
              "audio_to_audio_model"
            ),
            collect(() => instance.getAvailableASRModels(), "asr_model"),
            collect(() => instance.getAvailableVideoModels(), "video_model")
          ]);
          return lists.flat();
        },
        [] as UnifiedModel[]
      )
    )
  );
  return perProvider.flat();
}

function curatedForKind(kind: ModelSearchKind): UnifiedModel[] {
  const modality = KIND_TO_MODALITY[kind];
  // For text_generation/embedding/image/video, RECOMMENDED_MODELS entries are
  // tagged with the specific task. TTS, ASR and music entries have no task
  // field — modality alone is enough.
  const taskRequired =
    kind !== "text_to_speech" &&
    kind !== "speech_to_text" &&
    kind !== "text_to_music";
  return RECOMMENDED_MODELS.filter(
    (r) =>
      r.modality === modality &&
      r.type !== "hf.whisper_cpp_vad" &&
      (!taskRequired || r.task === kind)
  );
}

// ── Router ─────────────────────────────────────────────────────────

export const modelsRouter = router({
  /**
   * List providers and their capabilities.
   */
  providers: protectedProcedure
    .output(providersOutput)
    .query(async ({ ctx }) => {
      const userId = ctx.userId;
      // The registry is a process global but a custom provider's catalog is
      // per user, so the caller's own definitions have to be in it before the
      // enumeration below — otherwise a second account's endpoints are the
      // ones listed, or none are after a restart.
      await syncCustomProviderRegistry(userId);
      const infos: Array<{
        provider: string;
        capabilities: string[];
        access: "in_process" | "local_service" | "remote_api";
        display_name: string;
      }> = [];
      const providerIds = await getAvailableProviderIds(userId);
      const instances = await Promise.all(
        providerIds.map(async (providerId) => ({
          providerId,
          instance: await instantiateProvider(providerId, userId)
        }))
      );
      for (const { providerId, instance } of instances) {
        if (!instance) continue;
        const metadata = getRegisteredProvider(providerId)?.metadata;
        infos.push({
          provider: providerId,
          capabilities: instance.getCapabilities(),
          access: metadata?.access ?? "remote_api",
          display_name: metadata?.displayName ?? providerId
        });
      }
      return infos;
    }),

  /**
   * Get recommended models, optionally checking local server availability.
   */
  recommended: protectedProcedure
    .input(recommendedInput)
    .output(modelsListOutput)
    .query(async ({ input, ctx }) => {
      return getRecommendedModels(input.check_servers ?? false, ctx.userId);
    }),

  /**
   * Every ranked route as a `<provider>:<model_id>` key, best model first.
   * The model menu orders an empty query with it.
   */
  rankedKeys: protectedProcedure
    .output(z.array(z.string()))
    .query(() => rankedModelKeys()),

  recommendedImageTextToImage: protectedProcedure
    .output(modelsListOutput)
    .query(() => selectRecommended("image", "text_to_image")),

  recommendedImageImageToImage: protectedProcedure
    .output(modelsListOutput)
    .query(() => selectRecommended("image", "image_to_image")),

  recommendedLanguageEmbedding: protectedProcedure
    .output(modelsListOutput)
    .query(() => selectRecommended("language", "embedding")),

  recommendedAsr: protectedProcedure.output(modelsListOutput).query(({ ctx }) =>
    withWhisperDownloadStatus(
      selectRecommended("asr").filter(
        (model) => model.type !== "hf.whisper_cpp_vad"
      ),
      ctx.userId
    )
  ),

  recommendedTts: protectedProcedure
    .output(modelsListOutput)
    .query(() => selectRecommended("tts")),

  recommendedVideoTextToVideo: protectedProcedure
    .output(modelsListOutput)
    .query(() => selectRecommended("video", "text_to_video")),

  recommendedVideoImageToVideo: protectedProcedure
    .output(modelsListOutput)
    .query(() => selectRecommended("video", "image_to_video")),

  /**
   * All models available to the user for a given task kind. Aggregates the
   * configured providers' enumerated models and merges the curated
   * RECOMMENDED_MODELS list as a fallback. Deduped by `(provider, id)`.
   * Powers `ui_search_models` for the workflow-builder agent.
   */
  availableForKind: protectedProcedure
    .input(availableForKindInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      const fromProviders = await collectProviderModelsForKind(
        ctx.userId,
        input.kind
      );
      const curated = curatedForKind(input.kind);
      const seen = new Set<string>();
      const deduped: UnifiedModel[] = [];
      for (const m of [...fromProviders, ...curated]) {
        const key = `${m.provider ?? ""}|${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(m);
      }
      return deduped;
    }),

  /**
   * All models (recommended + provider models + HF cached).
   */
  all: protectedProcedure
    .output(modelsListOutput)
    .query(async ({ ctx }) => getAllModels(ctx.userId)),

  /**
   * HuggingFace cached models. `scope: "worker"` lists the attached worker's
   * cache via the Python bridge; the default `"local"` scans the local FS.
   */
  huggingfaceList: protectedProcedure
    .input(z.object({ scope: modelScope }).optional())
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      if (input?.scope === "worker") {
        const bridge = await requireWorkerBridge(ctx);
        return (await bridge.listCachedModels()) as UnifiedModel[];
      }
      if (isProduction()) return [];
      try {
        return await readCachedHfModels();
      } catch {
        return [];
      }
    }),

  /**
   * Delete a HuggingFace cached model. `scope: "worker"` deletes from the
   * attached worker's cache via the Python bridge.
   */
  huggingfaceDelete: protectedProcedure
    .input(hfDeleteInput.extend({ scope: modelScope }))
    .output(z.boolean())
    .mutation(async ({ ctx, input }) => {
      if (input.scope === "worker") {
        const bridge = await requireWorkerBridge(ctx);
        return bridge.deleteCachedModel(input.repo_id);
      }
      if (isProduction()) return false;
      try {
        return await deleteCachedHfModel(input.repo_id);
      } catch {
        return false;
      }
    }),

  /**
   * Search HuggingFace cached models.
   */
  huggingfaceSearch: protectedProcedure
    .input(hfSearchInput)
    .output(modelsListOutput)
    .query(async ({ input }) => {
      if (isProduction()) return [];
      const rawQuery = input.query;
      const type = input.type;
      const query =
        rawQuery && !rawQuery.includes("*") ? `*${rawQuery}*` : rawQuery;
      try {
        return await searchCachedHfModels(
          query ? [query] : undefined,
          type ? [type] : undefined
        );
      } catch {
        return [];
      }
    }),

  /**
   * Search the live HuggingFace Hub by free-text and/or pipeline tag.
   * Unlike `huggingfaceSearch` (which only scans the local cache), this hits
   * the online Hub so the Model Manager can browse & download any public repo.
   */
  huggingfaceHubSearch: protectedProcedure
    .input(hfHubSearchInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      const access = await resolveHfHubAccess(
        (key) => getStoredSecret(key, ctx.userId),
        "search"
      );
      return await searchHuggingFaceHub(
        input.query,
        input.pipeline_tag,
        input.limit ?? 50,
        access
      );
    }),

  /**
   * HuggingFace models by type.
   */
  huggingfaceByType: protectedProcedure
    .input(hfByTypeInput.extend({ scope: modelScope }))
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      if (input.scope === "worker") {
        const bridge = await requireWorkerBridge(ctx);
        // SAFETY: the worker sends full `UnifiedModel` JSON, but the bridge
        // types the reply as `UnifiedModelLike`, which declares neither `type`
        // nor `path` — the two fields this filter reads.
        const cached =
          (await bridge.listCachedModels()) as unknown as Parameters<
            typeof filterModelsByHfType
          >[0];
        return filterModelsByHfType(cached, input.model_type) as UnifiedModel[];
      }
      // Scans the server's own HuggingFace cache, like huggingfaceList.
      if (isCloudProfile()) return [];
      try {
        return await getModelsByHfType(input.model_type);
      } catch {
        return [];
      }
    }),

  /**
   * Transformers.js models for a given `tjs.<task>` type.
   *
   * Merges the curated recommended list with anything already present in the
   * Transformers.js cache directory. Recommended entries always appear,
   * marked `downloaded` based on cache presence; off-list cached repos that
   * happen to be recommended under another type are NOT shown here (they only
   * show up under their own type).
   */
  transformersJsByType: protectedProcedure
    .input(tjsByTypeInput)
    .output(modelsListOutput)
    .query(async ({ input }) => {
      if (isProduction()) return [];
      const tjs = await loadModelPack<TransformersModelsModule>("transformers-js");
      if (!tjs) return [];
      const { recommendedFor, getTransformersJsCacheDir, scanTransformersJsCache } = tjs;
      const modelType = input.model_type;
      const recs = recommendedFor(modelType);
      const cacheDir = getTransformersJsCacheDir();

      const cached = await scanTransformersJsCache(cacheDir).catch(() => []);
      const cacheSizes = new Map(cached.map((c) => [c.repo_id, c.size_bytes]));

      const out: UnifiedModel[] = [];
      const seen = new Set<string>();

      for (const ref of recs) {
        out.push(
          tjsRefToUnified(
            ref,
            modelType,
            cacheSizes.has(ref.repo_id),
            cacheSizes.get(ref.repo_id) ?? null
          )
        );
        seen.add(ref.repo_id);
      }

      // Surface any cached repo that isn't recommended for this type but
      // also doesn't have a "home" type — so users see everything they
      // downloaded for this task without losing the recommended sort.
      for (const c of cached) {
        if (seen.has(c.repo_id)) continue;
        const homes = tjsCachedAsRecommended(c.repo_id, tjs);
        if (homes.length > 0) continue;
        out.push(
          tjsRefToUnified({ repo_id: c.repo_id }, modelType, true, c.size_bytes)
        );
      }

      return out;
    }),

  /**
   * Recommended Transformers.js models for a given `tjs.<task>` type.
   *
   * Same curated list as the recommended-first half of `transformersJsByType`,
   * minus the off-list cached repos. Used by the model picker's
   * "Recommended downloads" panel so users can see what's worth fetching even
   * if nothing is cached yet.
   */
  transformersJsRecommended: protectedProcedure
    .input(tjsByTypeInput)
    .output(modelsListOutput)
    .query(async ({ input }) => {
      if (isProduction()) return [];
      const tjs = await loadModelPack<TransformersModelsModule>("transformers-js");
      if (!tjs) return [];
      const { recommendedFor, getTransformersJsCacheDir, scanTransformersJsCache } = tjs;
      const modelType = input.model_type;
      const recs = recommendedFor(modelType);
      if (recs.length === 0) return [];

      const cacheDir = getTransformersJsCacheDir();
      const cached = await scanTransformersJsCache(cacheDir).catch(() => []);
      const cacheSizes = new Map(cached.map((c) => [c.repo_id, c.size_bytes]));

      return recs.map((ref) =>
        tjsRefToUnified(
          ref,
          modelType,
          cacheSizes.has(ref.repo_id),
          cacheSizes.get(ref.repo_id) ?? null
        )
      );
    }),

  ollamaStatus: protectedProcedure
    .output(z.enum(["connected", "unreachable", "unavailable"]))
    .query(async ({ ctx }) => {
      if (isProduction()) {
        return "unavailable" as const;
      }
      const getSecret = secretResolverFor(ctx.userId);
      const url = ((await getSecret("OLLAMA_API_URL")) || process.env.OLLAMA_API_URL || OLLAMA_DEFAULT_URL).replace(/\/+$/, "");
      return await isServerReachable(`${url}/api/tags`) ? "connected" as const : "unreachable" as const;
    }),

  ollama: protectedProcedure.output(ollamaModelsOutput).query(async ({ ctx }) =>
    safeProviderCall(
      "ollama models",
      { provider: "ollama", userId: ctx.userId },
      async () => {
        const instance = await instantiateProvider("ollama", ctx.userId);
        if (!instance) return [];
        const models = await instance.getAvailableLanguageModels();
        return models.map(toOllamaModel);
      },
      []
    )
  ),

  /**
   * Delete a model from the local Ollama server. Returns false when Ollama is
   * not configured or does not have the model.
   */
  ollamaDelete: protectedProcedure
    .input(z.object({ model: z.string().min(1) }))
    .output(z.boolean())
    .mutation(async ({ ctx, input }) =>
      safeProviderCall(
        "ollama delete",
        { provider: "ollama", userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider("ollama", ctx.userId);
          if (!(instance instanceof OllamaProvider)) return false;
          return instance.deleteModel(input.model);
        },
        false
      )
    ),

  llmByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) =>
      safeProviderCall(
        "llmByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableLanguageModels();
          const toolFlags = await Promise.all(
            models.map((m) =>
              instance.hasToolSupport(m.id).catch(() => null as boolean | null)
            )
          );
          const unified = models.map((m, i) =>
            toUnifiedLanguageModel(m, toolFlags[i])
          );
          // Only a local model has files to download.
          return unified.some((model) => model.adapter)
            ? resolveProviderModelExecution(unified, [input.provider])
            : unified;
        },
        []
      )
    ),

  /**
   * Aspect ratios / resolutions / (video) durations a given model supports.
   * Empty arrays are intentional — the client falls back to the full static
   * lists when a model declares no constraints.
   */
  mediaOptions: protectedProcedure
    .input(
      z.object({
        provider: z.string().min(1),
        model: z.string().min(1),
        task: z.enum(["image", "video"])
      })
    )
    .output(
      z.object({
        aspectRatios: z.array(z.string()),
        resolutions: z.array(z.string()),
        durations: z.array(z.number()).nullish()
      })
    )
    .query(async ({ ctx, input }) =>
      safeProviderCall(
        "mediaOptions",
        { provider: input.provider, task: input.task, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) {
            return { aspectRatios: [], resolutions: [], durations: null };
          }
          if (input.task === "image") {
            const models = await instance.getAvailableImageModels();
            const m = models.find((x) => x.id === input.model);
            return {
              aspectRatios: m?.aspectRatios ?? [],
              resolutions: m?.resolutions ?? [],
              durations: null
            };
          }
          const models = await instance.getAvailableVideoModels();
          const m = models.find((x) => x.id === input.model);
          return {
            aspectRatios: m?.aspectRatios ?? [],
            resolutions: m?.resolutions ?? [],
            durations: m?.durations ?? null
          };
        },
        { aspectRatios: [], resolutions: [], durations: null }
      )
    ),

  imageByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      const models = await safeProviderCall(
        "imageByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableImageModels();
          return models.map((m) => toUnifiedModel(m, "image_model"));
        },
        []
      );
      // Only a local model has files to download. Remote catalogs keep the
      // execution state that toUnifiedModel gave them.
      return models.some((model) => model.adapter)
        ? resolveProviderModelExecution(models, [input.provider])
        : models;
    }),

  rerankByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      const models = await safeProviderCall(
        "rerankByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableRerankModels();
          return models.map((m) => toUnifiedModel(m, "rerank_model"));
        },
        []
      );
      return resolveProviderModelExecution(models, [input.provider]);
    }),

  tts: protectedProcedure.output(modelsListOutput).query(async ({ ctx }) => {
    const availableIds = await getAvailableProviderIds(ctx.userId);
    const results = await Promise.all(
      availableIds.map((providerId) =>
        safeProviderCall(
          "tts (aggregate)",
          { provider: providerId, userId: ctx.userId },
          async () => {
            const instance = await instantiateProvider(providerId, ctx.userId);
            if (!instance) return [] as UnifiedModel[];
            const models = await instance.getAvailableTTSModels();
            return models.map((m) => toUnifiedModel(m, "tts_model"));
          },
          [] as UnifiedModel[]
        )
      )
    );
    return resolveProviderModelExecution(results.flat(), availableIds);
  }),

  ttsByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      const models = await safeProviderCall(
        "ttsByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableTTSModels();
          return models.map((m) => toUnifiedModel(m, "tts_model"));
        },
        []
      );
      return resolveProviderModelExecution(models, [input.provider]);
    }),

  music: protectedProcedure.output(modelsListOutput).query(async ({ ctx }) => {
    const availableIds = await getAvailableProviderIds(ctx.userId);
    const results = await Promise.all(
      availableIds.map((providerId) =>
        safeProviderCall(
          "music (aggregate)",
          { provider: providerId, userId: ctx.userId },
          async () => {
            const instance = await instantiateProvider(providerId, ctx.userId);
            if (!instance) return [] as UnifiedModel[];
            const models = await instance.getAvailableMusicModels();
            return models.map((m) => toUnifiedModel(m, "music_model"));
          },
          [] as UnifiedModel[]
        )
      )
    );
    return results.flat();
  }),

  musicByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) =>
      safeProviderCall(
        "musicByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableMusicModels();
          return models.map((m) => toUnifiedModel(m, "music_model"));
        },
        []
      )
    ),

  audioToAudio: protectedProcedure
    .output(modelsListOutput)
    .query(async ({ ctx }) => {
      const availableIds = await getAvailableProviderIds(ctx.userId);
      const results = await Promise.all(
        availableIds.map((providerId) =>
          safeProviderCall(
            "audioToAudio (aggregate)",
            { provider: providerId, userId: ctx.userId },
            async () => {
              const instance = await instantiateProvider(
                providerId,
                ctx.userId
              );
              if (!instance) return [] as UnifiedModel[];
              const models = await instance.getAvailableAudioToAudioModels();
              return models.map((m) =>
                toUnifiedModel(m, "audio_to_audio_model")
              );
            },
            [] as UnifiedModel[]
          )
        )
      );
      return results.flat();
    }),

  audioToAudioByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) =>
      safeProviderCall(
        "audioToAudioByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableAudioToAudioModels();
          return models.map((m) => toUnifiedModel(m, "audio_to_audio_model"));
        },
        []
      )
    ),

  asr: protectedProcedure.output(modelsListOutput).query(async ({ ctx }) => {
    const availableIds = await getAvailableProviderIds(ctx.userId);
    const results = await Promise.all(
      availableIds.map((providerId) =>
        safeProviderCall(
          "asr (aggregate)",
          { provider: providerId, userId: ctx.userId },
          async () => {
            const instance = await instantiateProvider(providerId, ctx.userId);
            if (!instance) return [] as UnifiedModel[];
            const models = await instance.getAvailableASRModels();
            return models.map((m) => toUnifiedModel(m, "asr_model"));
          },
          [] as UnifiedModel[]
        )
      )
    );
    return resolveProviderModelExecution(results.flat(), availableIds);
  }),

  asrByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      const models = await safeProviderCall(
        "asrByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableASRModels();
          return models.map((m) => toUnifiedModel(m, "asr_model"));
        },
        []
      );
      return resolveProviderModelExecution(models, [input.provider]);
    }),

  video: protectedProcedure.output(modelsListOutput).query(async ({ ctx }) => {
    const availableIds = await getAvailableProviderIds(ctx.userId);
    const results = await Promise.all(
      availableIds.map((providerId) =>
        safeProviderCall(
          "video (aggregate)",
          { provider: providerId, userId: ctx.userId },
          async () => {
            const instance = await instantiateProvider(providerId, ctx.userId);
            if (!instance) return [] as UnifiedModel[];
            const models = await instance.getAvailableVideoModels();
            return models.map((m) => toUnifiedModel(m, "video_model"));
          },
          [] as UnifiedModel[]
        )
      )
    );
    return results.flat();
  }),

  videoByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) =>
      safeProviderCall(
        "videoByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableVideoModels();
          return models.map((m) => toUnifiedModel(m, "video_model"));
        },
        []
      )
    ),

  /** 3D generation models from every available provider (Model3DModelSelect). */
  model3d: protectedProcedure.output(modelsListOutput).query(async ({ ctx }) => {
    const availableIds = await getAvailableProviderIds(ctx.userId);
    const results = await Promise.all(
      availableIds.map((providerId) =>
        safeProviderCall(
          "model3d (aggregate)",
          { provider: providerId, userId: ctx.userId },
          async () => {
            const instance = await instantiateProvider(providerId, ctx.userId);
            if (!instance) return [] as UnifiedModel[];
            const models = await instance.getAvailable3DModels();
            return models.map((m) => toUnifiedModel(m, "model_3d_model"));
          },
          [] as UnifiedModel[]
        )
      )
    );
    return results.flat();
  }),

  model3dByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) =>
      safeProviderCall(
        "model3dByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailable3DModels();
          return models.map((m) => toUnifiedModel(m, "model_3d_model"));
        },
        []
      )
    ),

  embeddingByProvider: protectedProcedure
    .input(providerInput)
    .output(modelsListOutput)
    .query(async ({ ctx, input }) => {
      const models = await safeProviderCall(
        "embeddingByProvider",
        { provider: input.provider, userId: ctx.userId },
        async () => {
          const instance = await instantiateProvider(
            input.provider as ProviderId,
            ctx.userId
          );
          if (!instance) return [];
          const models = await instance.getAvailableEmbeddingModels();
          return models.map((m) => toUnifiedModel(m, "embedding_model"));
        },
        []
      );
      return resolveProviderModelExecution(models, [input.provider]);
    }),

  /**
   * Fast batch cache status check for multiple models.
   */
  huggingfaceCacheStatus: protectedProcedure
    .input(hfFastCacheStatusInput)
    .output(hfFastCacheStatusOutput)
    .mutation(async ({ input }) => {
      // The caches it probes are the server's, which production never offers
      // to its users.
      if (isCloudProfile()) {
        return input.map((item) => ({ key: item.key, downloaded: false }));
      }
      return Promise.all(
        input.map(async (item) => {
          const allowPatterns = normalizePatterns(item.allow_patterns);
          const ignorePatterns = normalizePatterns(item.ignore_patterns);

          if (item.model_type && LLAMA_CPP_MODEL_TYPES.has(item.model_type)) {
            if (!item.path) return { key: item.key, downloaded: false };
            return {
              key: item.key,
              downloaded: await isLlamaCppModelCached(item.repo_id, item.path)
            };
          }

          if (item.path) {
            return {
              key: item.key,
              downloaded: await repoFileInCache(item.repo_id, item.path)
            };
          }

          const files = await listRepoCachedFiles(item.repo_id);
          return {
            key: item.key,
            downloaded: isDownloadedFromFiles(
              files,
              allowPatterns,
              ignorePatterns
            )
          };
        })
      );
    }),

  /**
   * Pull an Ollama model (stub — streaming not supported via tRPC).
   */
  pullOllamaModel: protectedProcedure
    .input(z.object({ model: z.string().min(1) }))
    .output(
      z.object({
        status: z.string(),
        message: z.string()
      })
    )
    .mutation(() => ({
      status: "unavailable",
      message:
        "Streaming Ollama model pulls are not available in the TS standalone server. Use the Ollama API directly or the Python backend."
    }))
});
