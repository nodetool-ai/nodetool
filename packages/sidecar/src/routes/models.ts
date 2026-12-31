/**
 * The provider and model list of the model picker: `models.providers`,
 * `settings.providerCatalog`, `settings.providerCredits`, `models.rankedKeys`
 * and the `models.*ByProvider` queries, with the full server's names and
 * output shapes
 * (packages/websocket/src/trpc/routers/models.ts and settings.ts). A provider
 * is available when its keys resolve from the daemon's secret store, then the
 * environment, as `isProviderConfigured` decides on the server.
 *
 * The sidecar has no custom providers (they live in the database rows the
 * server reads) and no Hugging Face cache scan: a local model with an adapter
 * and no files reported is listed as needing a download.
 *
 * The daemon holds every `secrets.get` while the master key waits for the
 * macOS keychain prompt, so a key read ends at the client deadline. A route
 * answers that wait as SERVICE_UNAVAILABLE with KEYCHAIN_WAIT_MESSAGE, which
 * the native picker shows. The answer has no list then, also not the
 * providers that need no key: their optional settings are secrets too.
 */
import { createHash } from "node:crypto";

import { createLogger, settingCatalog } from "@nodetool-ai/config";
import { ClientErrorCode, DaemonError } from "@nodetool-ai/daemon-client";
import {
  providerExecutionMap,
  resolveModelExecutionAvailability,
  toUnifiedLanguageModel,
  toUnifiedModel
} from "@nodetool-ai/generation-services/model-catalog";
import { isCustomProviderId, type UnifiedModel } from "@nodetool-ai/protocol";
import { providerCreditsInput, type ProviderCreditsOutput } from "@nodetool-ai/protocol/api-schemas/settings.js";
import {
  creditAccountFor,
  getProvider,
  getProviderCredentialGroups,
  getRegisteredProvider,
  hasCreditEndpoint,
  isOAuthTokenKey,
  isProviderConfigured,
  listRegisteredProviderIds,
  readProviderCredit,
  resolveActiveProviderCredential,
  resolveCredentialValue,
  type BaseProvider
} from "@nodetool-ai/runtime/provider-registry";

import { TrpcRouteError, type RouteContext, type TrpcRoute } from "./trpc.js";

const log = createLogger("nodetool.sidecar.models");

const MODEL_LIST_CACHE_TTL_MS = 5 * 60 * 1000;
const MODEL_LIST_CACHE_MAX_ENTRIES = 256;

interface CachedModels {
  models: UnifiedModel[];
  expiresAt: number;
}

const modelListCache = new Map<string, CachedModels>();
const inFlightByProvider = new Map<string, Promise<UnifiedModel[]>>();
const inFlightProviders = new Map<string, Promise<Awaited<ReturnType<typeof providers>>>>();
const inFlightProviderCatalog = new Map<string, Promise<Awaited<ReturnType<typeof providerCatalog>>>>();

/** Clears cached model lists (for tests). */
export function clearModelRouteCache(): void {
  modelListCache.clear();
  inFlightByProvider.clear();
  inFlightProviders.clear();
  inFlightProviderCatalog.clear();
}

function readCachedModels(key: string): UnifiedModel[] | undefined {
  const entry = modelListCache.get(key);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    modelListCache.delete(key);
    return undefined;
  }
  return entry.models;
}

function writeCachedModels(key: string, models: UnifiedModel[]): void {
  const now = Date.now();
  if (modelListCache.size >= MODEL_LIST_CACHE_MAX_ENTRIES) {
    for (const [existingKey, existing] of modelListCache) {
      if (now >= existing.expiresAt) modelListCache.delete(existingKey);
    }
    if (modelListCache.size >= MODEL_LIST_CACHE_MAX_ENTRIES) {
      const oldest = modelListCache.keys().next().value;
      if (oldest !== undefined) modelListCache.delete(oldest);
    }
  }
  modelListCache.set(key, { models, expiresAt: now + MODEL_LIST_CACHE_TTL_MS });
}

interface CredentialSnapshot {
  readonly fingerprint: string;
  readonly secret: Secret;
}

async function snapshotProviderCredentials(
  providerId: string,
  secret: Secret
): Promise<CredentialSnapshot> {
  const registration = getRegisteredProvider(providerId);
  if (!registration) {
    return { fingerprint: "", secret };
  }
  const groupKeys = getProviderCredentialGroups(providerId).flat();
  const keys = [
    ...new Set([
      ...Object.keys(registration.kwargs),
      ...Object.keys(registration.optionalKwargs),
      ...groupKeys
    ])
  ]
    .filter((key) => !key.startsWith("_"))
    .sort();
  const reauthKeys = [
    ...new Set(groupKeys.filter((key) => isOAuthTokenKey(key)))
  ]
    .map((key) => `${key}__REAUTH_REQUIRED`)
    .sort();

  // Resolve credential keys BEFORE reading dependent `__REAUTH_REQUIRED`
  // markers so a failing OAuth refresh records its reauth state before the
  // marker is sampled (F36).
  const credentialRawEntries = await Promise.all(
    keys.map(
      async (key) => [key, (await secret(key)) ?? null] as const
    )
  );
  const reauthRawEntries = await Promise.all(
    reauthKeys.map(
      async (key) => [key, (await secret(key)) ?? null] as const
    )
  );
  const rawValues = new Map<string, string | null>([
    ...credentialRawEntries,
    ...reauthRawEntries
  ]);
  const snapshotSecret: Secret = async (key) =>
    rawValues.has(key) ? (rawValues.get(key) ?? null) : secret(key);

  const resolvedEntries = await Promise.all(
    keys.map(
      async (key) =>
        [key, (await resolveCredentialValue(key, snapshotSecret)) ?? ""] as const
    )
  );
  const hash = createHash("sha256");
  for (const [key, value] of resolvedEntries) {
    hash.update(key);
    hash.update("\0");
    hash.update(value);
    hash.update("\0");
  }
  for (const key of reauthKeys) {
    hash.update(key);
    hash.update("\0");
    hash.update(rawValues.get(key) ?? "");
    hash.update("\0");
  }
  return {
    fingerprint: hash.digest("hex"),
    secret: snapshotSecret
  };
}

function coalesceInFlight<T>(map: Map<string, Promise<T>>, key: string, run: () => Promise<T>): Promise<T> {
  const existing = map.get(key);
  if (existing) return existing;
  const promise = run().finally(() => {
    if (map.get(key) === promise) map.delete(key);
  });
  map.set(key, promise);
  return promise;
}

type Secret = RouteContext["secret"];

/** What a route answers while a key read waits for the macOS keychain prompt. */
export const KEYCHAIN_WAIT_MESSAGE = "NodeTool is waiting for keychain access. Answer the macOS prompt, then refresh.";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `secret`, with a read that ends at the client deadline thrown as the keychain wait. */
function keychainAware(secret: Secret): Secret {
  return async (key) => {
    try {
      return await secret(key);
    } catch (error) {
      if (error instanceof DaemonError && error.code === ClientErrorCode.timeout) {
        throw new TrpcRouteError("SERVICE_UNAVAILABLE", KEYCHAIN_WAIT_MESSAGE);
      }
      throw error;
    }
  };
}

/** Run `fn`, and answer `fallback` when it throws, as the server's safeProviderCall. A route error still answers. */
async function safeProviderCall<T>(label: string, provider: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof TrpcRouteError) throw error;
    log.warn(`${label} failed`, { provider, error: messageOf(error) });
    return fallback;
  }
}

/** The provider when its keys resolve, else null, as the server's instantiateProvider. */
async function instantiateProvider(providerId: string, secret: Secret): Promise<BaseProvider | null> {
  if (!(await isProviderConfigured(providerId, secret))) return null;
  try {
    return await getProvider(providerId, secret);
  } catch (error) {
    if (error instanceof TrpcRouteError) throw error;
    log.warn("Provider instantiation failed", { provider: providerId, error: messageOf(error) });
    return null;
  }
}

/** The `provider` of a `*ByProvider` input. */
function providerOf(input: unknown, name: string): string {
  const provider = typeof input === "object" && input !== null ? (input as { provider?: unknown }).provider : undefined;
  if (typeof provider !== "string" || provider.length === 0) {
    throw new TrpcRouteError("BAD_REQUEST", `${name} needs a provider.`);
  }
  return provider;
}

/** Whether a `*ByProvider` call asked to bypass the remote model cache. */
function refreshOf(input: unknown): boolean {
  return typeof input === "object" && input !== null && (input as { refresh?: unknown }).refresh === true;
}

/** How a `*ByProvider` query lists and finishes the models of one provider. */
interface ByProvider {
  name: string;
  list(instance: BaseProvider): Promise<UnifiedModel[]>;
  /** `always`: resolve execution for every list. `adapter`: only when a model has an adapter. */
  execution?: "always" | "adapter";
}

const BY_PROVIDER: readonly ByProvider[] = [
  {
    name: "models.llmByProvider",
    execution: "adapter",
    list: async (instance) => {
      const models = await instance.getAvailableLanguageModels();
      const tools = await Promise.all(models.map((m) => instance.hasToolSupport(m.id).catch(() => null)));
      return models.map((m, i) => toUnifiedLanguageModel(m, tools[i]));
    }
  },
  {
    name: "models.imageByProvider",
    execution: "adapter",
    list: async (instance) => (await instance.getAvailableImageModels()).map((m) => toUnifiedModel(m, "image_model"))
  },
  {
    name: "models.videoByProvider",
    list: async (instance) => (await instance.getAvailableVideoModels()).map((m) => toUnifiedModel(m, "video_model"))
  },
  {
    name: "models.ttsByProvider",
    execution: "always",
    list: async (instance) => (await instance.getAvailableTTSModels()).map((m) => toUnifiedModel(m, "tts_model"))
  },
  {
    name: "models.asrByProvider",
    execution: "always",
    list: async (instance) => (await instance.getAvailableASRModels()).map((m) => toUnifiedModel(m, "asr_model"))
  },
  {
    name: "models.musicByProvider",
    list: async (instance) => (await instance.getAvailableMusicModels()).map((m) => toUnifiedModel(m, "music_model"))
  },
  {
    name: "models.audioToAudioByProvider",
    list: async (instance) =>
      (await instance.getAvailableAudioToAudioModels()).map((m) => toUnifiedModel(m, "audio_to_audio_model"))
  },
  {
    name: "models.embeddingByProvider",
    execution: "always",
    list: async (instance) =>
      (await instance.getAvailableEmbeddingModels()).map((m) => toUnifiedModel(m, "embedding_model"))
  },
  {
    name: "models.rerankByProvider",
    execution: "always",
    list: async (instance) => (await instance.getAvailableRerankModels()).map((m) => toUnifiedModel(m, "rerank_model"))
  },
  {
    name: "models.model3dByProvider",
    list: async (instance) => (await instance.getAvailable3DModels()).map((m) => toUnifiedModel(m, "model_3d_model"))
  }
];

function byProviderRoute(spec: ByProvider): TrpcRoute {
  return {
    name: spec.name,
    kind: "query",
    async handle(input, { secret }) {
      const provider = providerOf(input, spec.name);
      const forceRefresh = refreshOf(input);
      const awareSecret = keychainAware(secret);
      const snapshot = await snapshotProviderCredentials(provider, awareSecret);
      if (!(await isProviderConfigured(provider, snapshot.secret))) {
        return [];
      }
      const registration = getRegisteredProvider(provider);
      const remoteApi = (registration?.metadata.access ?? "remote_api") === "remote_api";
      const fingerprint = snapshot.fingerprint;
      const cacheKey = `${spec.name}\0${provider}\0${fingerprint}`;

      if (remoteApi && !forceRefresh) {
        const cached = readCachedModels(cacheKey);
        if (cached) return cached;
      }

      const load = async (): Promise<UnifiedModel[]> => {
        let succeeded = false;
        const models = await safeProviderCall(
          spec.name,
          provider,
          async () => {
            const instance = await getProvider(provider, snapshot.secret);
            if (!instance) return [];
            const listed = await spec.list(instance);
            succeeded = true;
            return listed;
          },
          [] as UnifiedModel[]
        );
        const resolve = spec.execution === "always" || (spec.execution === "adapter" && models.some((m) => m.adapter));
        const finished = resolve ? resolveModelExecutionAvailability(models, providerExecutionMap([provider])) : models;
        if (remoteApi && succeeded) {
          const current = await snapshotProviderCredentials(provider, awareSecret);
          if (current.fingerprint === fingerprint) {
            writeCachedModels(cacheKey, finished);
          }
        }
        return finished;
      };

      if (forceRefresh) {
        return load();
      }
      return coalesceInFlight(inFlightByProvider, cacheKey, load);
    }
  };
}

/** `models.providers`: each provider whose keys resolve, with its capabilities. */
async function providers(secret: Secret) {
  const ids = listRegisteredProviderIds().filter((id) => !isCustomProviderId(id));
  const instances = await Promise.all(
    ids.map(async (providerId) => ({ providerId, instance: await instantiateProvider(providerId, secret) }))
  );
  return instances.flatMap(({ providerId, instance }) => {
    if (!instance) return [];
    const metadata = getRegisteredProvider(providerId)?.metadata;
    return [
      {
        provider: providerId,
        capabilities: instance.getCapabilities(),
        access: metadata?.access ?? "remote_api",
        display_name: metadata?.displayName ?? providerId
      }
    ];
  });
}

/** `settings.providerCatalog`: every registered provider, whether its keys resolve, and the keys it accepts. */
async function providerCatalog(secret: Secret) {
  const visibleKeys = new Set(settingCatalog().map((definition) => definition.envVar));
  const eligible = listRegisteredProviderIds()
    .filter((provider) => !isCustomProviderId(provider))
    .map((provider) => ({ provider, registration: getRegisteredProvider(provider) }))
    .filter((entry): entry is { provider: string; registration: NonNullable<ReturnType<typeof getRegisteredProvider>> } =>
      Boolean(entry.registration)
    );
  return Promise.all(
    eligible.map(async ({ provider, registration }) => {
      const keys = [
        ...new Set([
          ...Object.keys(registration.kwargs),
          ...Object.keys(registration.optionalKwargs),
          ...getProviderCredentialGroups(provider).flat()
        ])
      ].filter((key) => visibleKeys.has(key));
      return {
        provider,
        name: registration.metadata.displayName,
        configured: await isProviderConfigured(provider, secret),
        keys
      };
    })
  );
}

/**
 * `settings.providerCredits`: the known credit of each provider whose key
 * resolves, as the server answers it. A provider with a balance endpoint is
 * asked, and the answer is cached for ten minutes unless `refresh`. Any other
 * provider reports only a payment refusal that a provider call recorded. The
 * cache is the runtime's, keyed by provider and key, so the provider
 * instances that the sidecar builds for each call all write to it.
 */
async function providerCredits(input: unknown, secret: Secret): Promise<ProviderCreditsOutput> {
  const parsed = providerCreditsInput.safeParse(input ?? undefined);
  if (!parsed.success) {
    throw new TrpcRouteError("BAD_REQUEST", "settings.providerCredits takes { refresh?: boolean, provider?: string }.");
  }
  const only = parsed.data?.provider;
  const rows = await Promise.all(
    listRegisteredProviderIds().map(async (provider) => {
      if ((only && provider !== only) || isCustomProviderId(provider)) return null;
      const active = await resolveActiveProviderCredential(provider, secret);
      if (!active) return null;
      // Region settings such as KIMI_REGION pick the balance host.
      const settings: Record<string, string> = {};
      if (hasCreditEndpoint(provider)) {
        for (const key of Object.keys(getRegisteredProvider(provider)?.optionalKwargs ?? {})) {
          const setting = (await secret(key))?.trim();
          if (setting) settings[key] = setting;
        }
      }
      const credit = await readProviderCredit(creditAccountFor(provider, active.value, { settings }), {
        refresh: parsed.data?.refresh === true
      });
      return { provider, supported: hasCreditEndpoint(provider), credit };
    })
  );
  return rows.filter((row) => row !== null);
}

export const modelRoutes: readonly TrpcRoute[] = [
  {
    name: "models.providers",
    kind: "query",
    handle: (_input, { secret, userId }) =>
      coalesceInFlight(inFlightProviders, userId, () => providers(keychainAware(secret)))
  },
  {
    name: "settings.providerCatalog",
    kind: "query",
    handle: (_input, { secret, userId }) =>
      coalesceInFlight(inFlightProviderCatalog, userId, () => providerCatalog(keychainAware(secret)))
  },
  {
    name: "settings.providerCredits",
    kind: "query",
    handle: (input, { secret }) => providerCredits(input, keychainAware(secret))
  },
  {
    name: "models.rankedKeys",
    kind: "query",
    handle: async () => (await import("@nodetool-ai/model-pricing")).rankedModelKeys()
  },
  ...BY_PROVIDER.map(byProviderRoute)
];
