import {
  createLogger,
  mayUseServerCredential,
  registerUserCredentialKey
} from "@nodetool-ai/config";
import { getMcpOAuthPreset } from "@nodetool-ai/protocol";
import { AsyncLocalStorage } from "../async-local-storage.js";
import { externalMcpAccessFor } from "../external-mcp-access.js";
import type { BaseProvider } from "./base-provider.js";
import { matchServerForProfile } from "./mcp-service-profile.js";
import { creditAccountFor } from "./provider-credits.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not a behavioural contract.
const log = createLogger("nodetool.runtime.provider-registry");

/** A provider class as the registry constructs it: from its resolved kwargs. */
export type ProviderConstructor = new (
  kwargs: Record<string, unknown>
) => BaseProvider;

/** Deferred loader for a provider class, imported on first instantiation. */
export type ProviderLoader = () => Promise<ProviderConstructor>;

export type ProviderAccess = "in_process" | "local_service" | "remote_api";

export interface ProviderRegistrationMetadata {
  /** Describes where model inference runs, independently from cache state. */
  access: ProviderAccess;
  displayName: string;
  /**
   * Alternative credential groups (OR of ANDs). When set, a provider is
   * considered configured as soon as any group has every key resolvable.
   * All named keys are also registered as user credentials and resolved into
   * constructor kwargs when present.
   */
  credentialAlternatives?: readonly (readonly string[])[];
  /**
   * External MCP connection metadata for profile-backed MCP generation
   * providers (replaces hardcoded `providerId === "kling_mcp"` checks).
   */
  connection?: { readonly kind: "mcp"; readonly service: string };
}

export interface ProviderRegistration {
  cls?: ProviderConstructor;
  load?: ProviderLoader;
  loadPromise?: Promise<ProviderConstructor>;
  kwargs: Record<string, unknown>;
  // Keys that should be resolved from the secret store / env when available,
  // but are NOT required for the provider to be considered configured. The
  // mapped value is the fallback default used when nothing is resolvable.
  optionalKwargs: Record<string, unknown>;
  metadata: ProviderRegistrationMetadata;
}

/**
 * Resolve a credential by name. Callers bind any user/account identity into
 * the closure before passing it in — this module deliberately has no notion
 * of users or storage backends.
 */
export type GetSecret = (
  key: string
) => Promise<string | null | undefined> | string | null | undefined;

/** The winning credential key and value resolved for a provider instance. */
export interface ActiveProviderCredential {
  readonly key: string;
  readonly value: string;
  /** Payer attribution resolved from the exact same credential snapshot. */
  readonly keySource?: "user" | "server";
}

/** Authentication methods a registered provider accepts. */
export interface ProviderAuthMethods {
  readonly oauth: boolean;
  readonly apiKeys: readonly string[];
}

/**
 * Synthetic sentinel key suffix queried via `getSecret` to detect a stored
 * OAuth credential that has expired and cannot be refreshed. Matches
 * `mcpOAuthReauthKey(key)` in `@nodetool-ai/protocol`.
 */
const OAUTH_REAUTH_SUFFIX = "__REAUTH_REQUIRED";

const OAUTH_ACCESS_TOKEN_KEYS = new Set([
  "CODEX_ACCESS_TOKEN",
  "PIKA_ACCESS_TOKEN",
  "RUNWAY_ACCESS_TOKEN",
  "KREA_ACCESS_TOKEN",
  "HIGGSFIELD_ACCESS_TOKEN",
  "SUNO_ACCESS_TOKEN",
  "GOOGLE_ACCESS_TOKEN"
]);

/** Whether a credential key represents an OAuth sign-in bearer rather than a pasted API key. */
export function isOAuthTokenKey(key: string): boolean {
  return OAUTH_ACCESS_TOKEN_KEYS.has(key);
}

function oauthReauthKey(key: string): string {
  return `${key}${OAUTH_REAUTH_SUFFIX}`;
}

async function isGroupBlockedByExpiredOAuth(
  group: readonly string[],
  getSecret: GetSecret
): Promise<boolean> {
  for (const key of group) {
    if (!isCredentialKeyName(key)) continue;
    const marker = await getSecret(oauthReauthKey(key));
    if (nonEmptyString(marker) !== null) {
      return true;
    }
  }
  return false;
}

const _PROVIDER_REGISTRY = new Map<string, ProviderRegistration>();

interface BoundProviderMeta {
  readonly credential: ActiveProviderCredential | null;
  readonly liveBearer: boolean;
}

/** Active credential and live-bearer capability for each registry-built provider. */
const _BOUND_PROVIDER_META = new WeakMap<BaseProvider, BoundProviderMeta>();

/**
 * Return the active credential that was actually used when {@link getProvider}
 * constructed `provider`, or `undefined` if `provider` was not constructed by
 * the registry.
 */
export function getBoundProviderCredential(
  provider: BaseProvider
): ActiveProviderCredential | null | undefined {
  return _BOUND_PROVIDER_META.get(provider)?.credential;
}

/**
 * Whether `provider` was constructed with a live `_resolveAccessToken` bearer
 * resolver (e.g. Pika, Runway, OAuth-backed Krea). Static-bearer providers such
 * as Codex return `false` and must be reconstructed when their bearer rotates.
 */
export function hasLiveBearerResolver(provider: BaseProvider): boolean {
  return _BOUND_PROVIDER_META.get(provider)?.liveBearer === true;
}

/**
 * Per-generation pinned credential scope so generation acceptance, prediction
 * ledger attribution (`key_source`), and provider construction all observe the
 * exact same credential without TOCTOU races.
 */
const _BOUND_CREDENTIAL_SCOPE = new AsyncLocalStorage<
  ReadonlyMap<string, ActiveProviderCredential>
>();

/** Pin `credential` as the active credential for `providerId` across `fn`. */
export function runWithBoundProviderCredential<T>(
  providerId: string,
  credential: ActiveProviderCredential | null | undefined,
  fn: () => T
): T {
  if (!credential) return fn();
  const next = new Map(_BOUND_CREDENTIAL_SCOPE.getStore() ?? []);
  next.set(providerId, credential);
  return _BOUND_CREDENTIAL_SCOPE.run(next, fn);
}

/** Read the pinned credential for `providerId` in the current generation scope, if any. */
export function currentBoundProviderCredential(
  providerId: string
): ActiveProviderCredential | undefined {
  return _BOUND_CREDENTIAL_SCOPE.getStore()?.get(providerId);
}

export type CredentialSourceLookup = (
  key: string,
  userId: string
) => "user" | "server" | Promise<"user" | "server">;

export type AtomicSecretWithSourceLookup = (
  key: string,
  userId: string
) => Promise<{ readonly value: string; readonly source: "user" | "server" } | null>;

let _credentialSourceLookup: CredentialSourceLookup | null = null;
let _atomicSecretWithSourceLookup: AtomicSecretWithSourceLookup | null = null;

/**
 * Install the host's user-vs-server credential source lookup (e.g. from
 * `@nodetool-ai/models` `credentialSource`) so the generation seam can capture
 * `keySource` at credential snapshot time.
 */
export function setCredentialSourceLookup(
  lookup: CredentialSourceLookup | null
): void {
  _credentialSourceLookup = lookup;
}

/**
 * Install an atomic secret+source resolver (e.g. `getSecretWithSource` from
 * `@nodetool-ai/models`) so value and `"user" | "server"` provenance come from
 * ONE lookup with zero TOCTOU window between them.
 */
export function setAtomicSecretWithSourceLookup(
  lookup: AtomicSecretWithSourceLookup | null
): void {
  _atomicSecretWithSourceLookup = lookup;
}

/** Resolve `"user" | "server"` for `(key, userId)` using the installed host lookup, if any. */
export async function resolveCredentialKeySource(
  key: string,
  userId: string
): Promise<"user" | "server" | null> {
  if (!_credentialSourceLookup) return null;
  return _credentialSourceLookup(key, userId);
}

/**
 * Atomically resolve the active credential AND its `"user" | "server"` source
 * for `(providerId, userId)` when the host installed
 * {@link setAtomicSecretWithSourceLookup}. Returns `undefined` when no atomic
 * lookup is installed so callers can fall back to `context.getSecret`.
 */
export async function resolveActiveProviderCredentialAtomic(
  providerId: string,
  userId: string
): Promise<ActiveProviderCredential | null | undefined> {
  if (!_atomicSecretWithSourceLookup) return undefined;
  const reg = _PROVIDER_REGISTRY.get(providerId);
  if (!reg) return null;
  const lookup = _atomicSecretWithSourceLookup;

  const resolveKeyAtomic = async (
    key: string
  ): Promise<{ value: string; source: "user" | "server" } | null> => {
    const found = await lookup(key, userId);
    if (found && nonEmptyString(found.value) !== null) {
      return { value: found.value, source: found.source };
    }
    if (isOAuthTokenKey(key)) {
      const reauth = await lookup(oauthReauthKey(key), userId);
      if (reauth && nonEmptyString(reauth.value) !== null) {
        return null;
      }
    }
    const envVal = readCredentialEnv(key);
    return envVal ? { value: envVal, source: "server" } : null;
  };

  const alternatives = reg.metadata.credentialAlternatives;
  if (alternatives && alternatives.length > 0) {
    for (const group of alternatives) {
      const resolved: Record<
        string,
        { value: string; source: "user" | "server" }
      > = {};
      let complete = true;
      for (const key of group) {
        const entry = await resolveKeyAtomic(key);
        if (!entry) {
          complete = false;
          break;
        }
        resolved[key] = entry;
      }
      if (!complete) {
        for (const key of group) {
          if (!isOAuthTokenKey(key)) continue;
          const marker = await lookup(oauthReauthKey(key), userId);
          if (marker && nonEmptyString(marker.value) !== null) {
            return null;
          }
        }
        continue;
      }
      const primaryKey = group.find((key) => isCredentialKeyName(key));
      if (!primaryKey) return null;
      const primary = resolved[primaryKey];
      return primary
        ? { key: primaryKey, value: primary.value, keySource: primary.source }
        : null;
    }
    return null;
  }

  for (const key of Object.keys(reg.kwargs)) {
    if (isCredentialKeyName(key)) {
      const preset = nonEmptyString(reg.kwargs[key]);
      if (preset !== null) return { key, value: preset, keySource: "server" };
      const entry = await resolveKeyAtomic(key);
      return entry
        ? { key, value: entry.value, keySource: entry.source }
        : null;
    }
  }
  return null;
}

export function registerProvider(
  providerId: string,
  cls: ProviderConstructor,
  kwargs: Record<string, unknown> = {},
  optionalKwargs: Record<string, unknown> = {},
  metadata: Partial<ProviderRegistrationMetadata> = {}
): void {
  // A required credential is the user's to supply. Registering it lets the
  // cloud profile withhold the server's copy (see mayUseServerCredential).
  for (const [key, value] of Object.entries(kwargs)) {
    if ((value === "" || value == null) && isCredentialKeyName(key)) {
      registerUserCredentialKey(key);
    }
  }
  for (const group of metadata.credentialAlternatives ?? []) {
    for (const key of group) {
      if (isCredentialKeyName(key)) {
        registerUserCredentialKey(key);
      }
    }
  }
  const resolvedMetadata: ProviderRegistrationMetadata = {
    access: metadata.access ?? "remote_api",
    displayName: metadata.displayName ?? providerId
  };
  if (metadata.credentialAlternatives) {
    resolvedMetadata.credentialAlternatives = metadata.credentialAlternatives;
  }
  if (metadata.connection) {
    resolvedMetadata.connection = metadata.connection;
  }
  _PROVIDER_REGISTRY.set(providerId, {
    cls,
    kwargs,
    optionalKwargs,
    metadata: resolvedMetadata
  });
}

/**
 * Register a provider whose class module is loaded lazily on the first
 * {@link getProvider} call. Metadata and credential checks stay synchronous
 * without importing the provider's SDK upfront.
 */
export function registerLazyProvider(
  providerId: string,
  load: ProviderLoader,
  kwargs: Record<string, unknown> = {},
  optionalKwargs: Record<string, unknown> = {},
  metadata: Partial<ProviderRegistrationMetadata> = {}
): void {
  for (const [key, value] of Object.entries(kwargs)) {
    if ((value === "" || value == null) && isCredentialKeyName(key)) {
      registerUserCredentialKey(key);
    }
  }
  for (const group of metadata.credentialAlternatives ?? []) {
    for (const key of group) {
      if (isCredentialKeyName(key)) {
        registerUserCredentialKey(key);
      }
    }
  }
  const resolvedMetadata: ProviderRegistrationMetadata = {
    access: metadata.access ?? "remote_api",
    displayName: metadata.displayName ?? providerId
  };
  if (metadata.credentialAlternatives) {
    resolvedMetadata.credentialAlternatives = metadata.credentialAlternatives;
  }
  if (metadata.connection) {
    resolvedMetadata.connection = metadata.connection;
  }
  _PROVIDER_REGISTRY.set(providerId, {
    load,
    kwargs,
    optionalKwargs,
    metadata: resolvedMetadata
  });
}

export function getRegisteredProvider(
  providerId: string
): ProviderRegistration | null {
  return _PROVIDER_REGISTRY.get(providerId) ?? null;
}

export function listRegisteredProviderIds(): string[] {
  return Array.from(_PROVIDER_REGISTRY.keys());
}

/** Remove a provider from the registry. Returns true if one was removed. */
export function unregisterProvider(providerId: string): boolean {
  return _PROVIDER_REGISTRY.delete(providerId);
}

/**
 * Environment variable names accepted in place of a credential key, in order.
 *
 * A provider's own SDK often reads a different name than NodeTool's registered
 * key, so a machine set up for that SDK looks unconfigured here and the run
 * fails with a 401 that names the wrong thing. Only names the vendor itself
 * documents, or names a NodeTool release already accepted, belong in this
 * list — it is an interop shim, not a guessing game.
 */
const CREDENTIAL_ENV_ALIASES: Record<string, readonly string[]> = {
  // fal's own JS and Python clients read FAL_KEY.
  FAL_API_KEY: ["FAL_KEY"],
  // The Hugging Face nodes read HUGGINGFACE_API_KEY before they moved onto
  // the provider, so machines configured with it keep working.
  HF_TOKEN: ["HUGGINGFACE_API_KEY"]
};

/** Whether a kwarg name holds a credential rather than a URL or a region. */
function isCredentialKeyName(key: string): boolean {
  return (
    !key.startsWith("_") &&
    (key.includes("KEY") || key.includes("TOKEN") || key.includes("SECRET"))
  );
}

/**
 * `process.env[key]`, falling back to the names that vendor's SDK uses.
 * Undefined when the cloud profile withholds the server's copy of `key`.
 */
export function readCredentialEnv(key: string): string | undefined {
  if (!mayUseServerCredential(key)) return undefined;
  const direct = process.env[key];
  if (direct) return direct;
  for (const alias of CREDENTIAL_ENV_ALIASES[key] ?? []) {
    const value = process.env[alias];
    if (value) return value;
  }
  return undefined;
}

/** Resolve one credential exactly as provider construction does. */
export async function resolveCredentialValue(
  key: string,
  getSecret: GetSecret
): Promise<string | undefined> {
  const stored = await getSecret(key);
  if (stored) return stored;
  // When a user's stored OAuth credential has expired and cannot be refreshed,
  // never fall back silently to a server environment bearer.
  if (isOAuthTokenKey(key)) {
    const reauth = await getSecret(oauthReauthKey(key));
    if (nonEmptyString(reauth) !== null) {
      return undefined;
    }
  }
  return readCredentialEnv(key);
}

/**
 * Resolve and cache the constructor for a registered provider, triggering its
 * lazy loader once if needed.
 */
export async function loadProviderClass(
  providerId: string
): Promise<ProviderConstructor> {
  const registration = _PROVIDER_REGISTRY.get(providerId);
  if (!registration) {
    throw new Error(`No provider registered for "${providerId}"`);
  }
  if (registration.cls) {
    return registration.cls;
  }
  if (!registration.load) {
    throw new Error(`Provider "${providerId}" has no constructor`);
  }
  registration.loadPromise ??= registration.load().then(
    (cls) => {
      registration.cls = cls;
      registration.loadPromise = undefined;
      return cls;
    },
    (error: unknown) => {
      registration.loadPromise = undefined;
      throw error;
    }
  );
  return registration.loadPromise;
}

/**
 * Build a fresh provider instance, resolving any unset credential kwargs via
 * `getSecret` first, then `process.env` as fallback. The caller owns any
 * caching — instance reuse is a property of a ProcessingContext, not a module
 * global.
 */
export async function getProvider(
  providerId: string,
  getSecret: GetSecret,
  userId?: string
): Promise<BaseProvider> {
  const registration = _PROVIDER_REGISTRY.get(providerId);
  if (!registration) {
    throw new Error(`No provider registered for "${providerId}"`);
  }

  const pinnedCredential = currentBoundProviderCredential(providerId);

  // A kwarg is "needs resolution" when the registration declares the key with
  // an empty-string / null / undefined value. Valid falsy defaults like `0`
  // or `false` on numeric/boolean kwargs are preserved.
  const kwargs = { ...registration.kwargs };
  for (const [key, value] of Object.entries(kwargs)) {
    if (value === "" || value == null) {
      if (pinnedCredential && pinnedCredential.key === key) {
        kwargs[key] = pinnedCredential.value;
        continue;
      }
      const resolved = await resolveCredentialValue(key, getSecret);
      if (resolved) {
        kwargs[key] = resolved;
      }
    }
  }

  // Optional kwargs: resolve from secret store / env when available, else use
  // the registered default. These are not required for the provider to be
  // "configured" (see isProviderConfigured) but still flow into the
  // constructor so user-set values (e.g. LMSTUDIO_API_URL) take effect on
  // every getProvider() call without a restart.
  for (const [key, fallback] of Object.entries(registration.optionalKwargs)) {
    const fromSecret = await getSecret(key);
    if (fromSecret) {
      kwargs[key] = fromSecret;
      continue;
    }
    const envVal = mayUseServerCredential(key) ? process.env[key] : undefined;
    if (envVal) {
      kwargs[key] = envVal;
      continue;
    }
    kwargs[key] = fallback;
  }

  const alternatives = registration.metadata.credentialAlternatives;
  if (alternatives && alternatives.length > 0) {
    if (pinnedCredential) {
      const matchingGroup = alternatives.find((group) =>
        group.includes(pinnedCredential.key)
      );
      if (matchingGroup) {
        const resolvedGroup: Record<string, string> = {};
        let complete = true;
        for (const key of matchingGroup) {
          if (key === pinnedCredential.key) {
            resolvedGroup[key] = pinnedCredential.value;
            continue;
          }
          const existing = nonEmptyString(kwargs[key]);
          if (existing !== null) {
            resolvedGroup[key] = existing;
            continue;
          }
          const resolved = nonEmptyString(
            await resolveCredentialValue(key, getSecret)
          );
          if (resolved === null) {
            complete = false;
            break;
          }
          resolvedGroup[key] = resolved;
        }
        if (complete) {
          Object.assign(kwargs, resolvedGroup);
        }
      }
    } else {
      for (const group of alternatives) {
        const resolvedGroup: Record<string, string> = {};
        let complete = true;
        for (const key of group) {
          const existing = nonEmptyString(kwargs[key]);
          if (existing !== null) {
            resolvedGroup[key] = existing;
            continue;
          }
          const resolved = nonEmptyString(
            await resolveCredentialValue(key, getSecret)
          );
          if (resolved === null) {
            complete = false;
            break;
          }
          resolvedGroup[key] = resolved;
        }
        if (complete) {
          Object.assign(kwargs, resolvedGroup);
          break;
        }
        if (await isGroupBlockedByExpiredOAuth(group, getSecret)) {
          const displayName = registration.metadata.displayName;
          throw new Error(
            `${displayName} sign-in expired and could not be refreshed. Sign in to ${displayName} again in Settings → Models & Providers, or disconnect it to use an API key.`
          );
        }
      }
    }
  }

  const creditSettings: Record<string, string> = {};
  for (const key of Object.keys(registration.optionalKwargs)) {
    const value = kwargs[key];
    if (typeof value === "string") creditSettings[key] = value;
  }

  const ProviderClass = await loadProviderClass(providerId);
  // Only host callers supply the owner. Never read it from a model or workflow.
  if (registration.metadata.connection?.kind === "mcp") {
    kwargs._userId = userId;
  }

  let provider: BaseProvider | null = null;
  let lastBoundCredential: string | undefined;
  const bindCredentialAccount = (credential: string | undefined): void => {
    if (!provider || typeof provider.bindCreditAccount !== "function") return;
    if (credential === lastBoundCredential) return;
    lastBoundCredential = credential;
    provider.bindCreditAccount(
      creditAccountFor(providerId, credential, { settings: creditSettings }),
      creditSettings
    );
  };
  const liveOAuthTokenResolver = (tokenKey: string) => async (): Promise<string | null> => {
    const token = nonEmptyString(await resolveCredentialValue(tokenKey, getSecret));
    if (token !== null) {
      bindCredentialAccount(token);
    }
    return token;
  };

  // Supply an owner-scoped token resolver for OAuth-backed MCP providers so
  // long-running job polls can pick up refreshed access tokens without
  // re-submitting paid work or falling back across billing credentials.
  let liveOAuthTokenKey: string | null = null;
  if (providerId === "pika") {
    liveOAuthTokenKey = "PIKA_ACCESS_TOKEN";
  } else if (providerId === "runway") {
    liveOAuthTokenKey = "RUNWAY_ACCESS_TOKEN";
  } else if (providerId === "suno") {
    liveOAuthTokenKey = "SUNO_ACCESS_TOKEN";
  } else if (
    (providerId === "krea" || providerId === "krea_account") &&
    nonEmptyString(kwargs.KREA_ACCESS_TOKEN) !== null
  ) {
    liveOAuthTokenKey = "KREA_ACCESS_TOKEN";
  }
  if (liveOAuthTokenKey) {
    kwargs._resolveAccessToken = liveOAuthTokenResolver(liveOAuthTokenKey);
  }
  provider = new ProviderClass(kwargs);
  const activeCredential = activeCredentialFromRecord(registration, kwargs);
  _BOUND_PROVIDER_META.set(provider, {
    credential: activeCredential,
    liveBearer: liveOAuthTokenKey !== null
  });
  // Test doubles registered here need not extend BaseProvider.
  if (typeof provider.bindCreditAccount === "function") {
    lastBoundCredential = activeCredential?.value;
    provider.bindCreditAccount(
      creditAccountFor(providerId, activeCredential?.value, {
        settings: creditSettings
      }),
      creditSettings
    );
  }
  if (
    liveOAuthTokenKey &&
    typeof provider.bindCreditAccountResolver === "function"
  ) {
    const tokenKey = liveOAuthTokenKey;
    provider.bindCreditAccountResolver(async () => {
      const token = nonEmptyString(
        await resolveCredentialValue(tokenKey, getSecret)
      );
      if (token === null) return null;
      lastBoundCredential = token;
      return creditAccountFor(providerId, token, { settings: creditSettings });
    });
  }
  return provider;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function activeCredentialFromRecord(
  reg: ProviderRegistration,
  values: Record<string, unknown>
): ActiveProviderCredential | null {
  const alternatives = reg.metadata.credentialAlternatives;
  if (alternatives && alternatives.length > 0) {
    for (const group of alternatives) {
      let complete = true;
      for (const key of group) {
        if (nonEmptyString(values[key]) === null) {
          complete = false;
          break;
        }
      }
      if (!complete) continue;
      const primaryKey = group.find((key) => isCredentialKeyName(key));
      if (!primaryKey) return null;
      const primaryValue = nonEmptyString(values[primaryKey]);
      if (primaryValue === null) return null;
      return { key: primaryKey, value: primaryValue };
    }
    return null;
  }

  for (const key of Object.keys(reg.kwargs)) {
    if (isCredentialKeyName(key)) {
      const value = nonEmptyString(values[key]);
      return value !== null ? { key, value } : null;
    }
  }
  return null;
}

/**
 * Required credential/configuration groups for a registered provider (OR of
 * ANDs), in declared precedence order. Returns an empty array when the
 * provider is unregistered or requires no kwargs.
 */
export function getProviderCredentialGroups(
  providerId: string
): readonly (readonly string[])[] {
  const reg = _PROVIDER_REGISTRY.get(providerId);
  if (!reg) return [];
  const alternatives = reg.metadata.credentialAlternatives;
  if (alternatives && alternatives.length > 0) {
    return alternatives;
  }
  const required = Object.entries(reg.kwargs)
    .filter(
      ([key, value]) => (value === "" || value == null) && !key.startsWith("_")
    )
    .map(([key]) => key);
  return required.length > 0 ? [required] : [];
}

/**
 * Summarize the registered authentication methods for a provider: whether it
 * accepts an OAuth sign-in, and which non-OAuth keys it accepts.
 */
export function getProviderAuthMethods(providerId: string): ProviderAuthMethods {
  const groups = getProviderCredentialGroups(providerId);
  let oauth = false;
  const apiKeys: string[] = [];
  for (const group of groups) {
    if (group.length > 0 && group.every((key) => isOAuthTokenKey(key))) {
      oauth = true;
      continue;
    }
    for (const key of group) {
      if (!isOAuthTokenKey(key) && !apiKeys.includes(key)) {
        apiKeys.push(key);
      }
    }
  }
  return { oauth, apiKeys };
}

/**
 * Resolve the winning credential key and value for a registered provider
 * across `credentialAlternatives` (in declared precedence order) or `kwargs`.
 */
export async function resolveActiveProviderCredential(
  providerId: string,
  getSecret: GetSecret
): Promise<ActiveProviderCredential | null> {
  const reg = _PROVIDER_REGISTRY.get(providerId);
  if (!reg) return null;

  const alternatives = reg.metadata.credentialAlternatives;
  if (alternatives && alternatives.length > 0) {
    for (const group of alternatives) {
      const resolved: Record<string, string> = {};
      let complete = true;
      for (const key of group) {
        const value = nonEmptyString(await resolveCredentialValue(key, getSecret));
        if (value === null) {
          complete = false;
          break;
        }
        resolved[key] = value;
      }
      if (!complete) {
        if (await isGroupBlockedByExpiredOAuth(group, getSecret)) {
          return null;
        }
        continue;
      }
      const primaryKey = group.find((key) => isCredentialKeyName(key));
      if (!primaryKey) return null;
      const primaryValue = resolved[primaryKey];
      return primaryValue ? { key: primaryKey, value: primaryValue } : null;
    }
    return null;
  }

  for (const key of Object.keys(reg.kwargs)) {
    if (isCredentialKeyName(key)) {
      const preset = nonEmptyString(reg.kwargs[key]);
      if (preset !== null) return { key, value: preset };
      const value = nonEmptyString(await resolveCredentialValue(key, getSecret));
      return value !== null ? { key, value } : null;
    }
  }
  return null;
}

/** Get the secret key name required by a provider (e.g. "OPENAI_API_KEY"), or null. */
export function getProviderSecretKey(providerId: string): string | null {
  const reg = _PROVIDER_REGISTRY.get(providerId);
  if (!reg) return null;
  for (const key of Object.keys(reg.kwargs)) {
    if (isCredentialKeyName(key)) {
      return key;
    }
  }
  for (const group of reg.metadata.credentialAlternatives ?? []) {
    for (const key of group) {
      if (isCredentialKeyName(key)) {
        return key;
      }
    }
  }
  return null;
}

/** Check if a provider's required credentials are resolvable. */
export async function isProviderConfigured(
  providerId: string,
  getSecret: GetSecret,
  userId?: string
): Promise<boolean> {
  const reg = _PROVIDER_REGISTRY.get(providerId);
  if (!reg) {
    // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log, not asserted.
    log.debug("isProviderConfigured: not registered", { providerId });
    return false;
  }

  if (reg.metadata.connection?.kind === "mcp") {
    const access = externalMcpAccessFor({ userId });
    if (!access) return false;
    try {
      const servers = await access.servers();
      const preset = getMcpOAuthPreset(reg.metadata.connection.service);
      if (!preset) return false;
      const matched = matchServerForProfile(servers, {
        resources: [preset.mcpUrl],
        legacyStdioServerIds:
          reg.metadata.connection.service === "kling" ? ["kling_ai"] : []
      });
      if (!matched) return false;
      const meta = matched as unknown as Record<string, unknown>;
      if (meta.authType === "oauth" && meta.connected !== true) return false;
      if (matched.reconnectRequired === true) return false;
      if (matched.generationEnabled === false) return false;
      return true;
    } catch {
      // A missing external connection must not hide other providers.
      return false;
    }
  }

  const alternatives = reg.metadata.credentialAlternatives;
  if (alternatives && alternatives.length > 0) {
    for (const group of alternatives) {
      let ok = true;
      for (const key of group) {
        const value = nonEmptyString(await resolveCredentialValue(key, getSecret));
        if (value === null) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
      if (await isGroupBlockedByExpiredOAuth(group, getSecret)) {
        return false;
      }
    }
    return false;
  }

  // Keys starting with "_" are runtime injections (e.g. `_bridge`, `_id` for
  // Python providers) and excluded from the credentials check.
  const required = Object.entries(reg.kwargs)
    .filter(
      ([key, value]) => (value === "" || value == null) && !key.startsWith("_")
    )
    .map(([key]) => key);

  // Stryker disable next-line ConditionalExpression: forcing this false just falls into the empty loop below, which also returns true — equivalent.
  if (required.length === 0) return true;

  for (const key of required) {
    const value = await resolveCredentialValue(key, getSecret);
    if (!value) {
      // Stryker disable next-line StringLiteral,ObjectLiteral: diagnostic log, not asserted.
      log.debug("isProviderConfigured: missing credential", {
        providerId,
        key
      });
      return false;
    }
  }
  return true;
}
