import {
  createLogger,
  mayUseServerCredential,
  registerUserCredentialKey
} from "@nodetool-ai/config";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { externalMcpAccessFor } from "../external-mcp-access.js";
import type { BaseProvider } from "./base-provider.js";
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

const _PROVIDER_REGISTRY = new Map<string, ProviderRegistration>();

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
  _PROVIDER_REGISTRY.set(providerId, {
    cls,
    kwargs,
    optionalKwargs,
    metadata: {
      access: metadata.access ?? "remote_api",
      displayName: metadata.displayName ?? providerId
    }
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
  _PROVIDER_REGISTRY.set(providerId, {
    load,
    kwargs,
    optionalKwargs,
    metadata: {
      access: metadata.access ?? "remote_api",
      displayName: metadata.displayName ?? providerId
    }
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
  return stored || readCredentialEnv(key);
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

  // A kwarg is "needs resolution" when the registration declares the key with
  // an empty-string / null / undefined value. Valid falsy defaults like `0`
  // or `false` on numeric/boolean kwargs are preserved.
  const kwargs = { ...registration.kwargs };
  for (const [key, value] of Object.entries(kwargs)) {
    if (value === "" || value == null) {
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

  const ProviderClass = await loadProviderClass(providerId);
  // Only host callers supply the owner. Never read it from a model or workflow.
  if (providerId === PROVIDER_IDS.KLING_MCP) kwargs._userId = userId;
  const provider = new ProviderClass(kwargs);
  const secretKey = getProviderSecretKey(providerId);
  const credential = secretKey ? kwargs[secretKey] : undefined;
  // Test doubles registered here need not extend BaseProvider.
  if (typeof provider.bindCreditAccount === "function") {
    const settings: Record<string, string> = {};
    for (const key of Object.keys(registration.optionalKwargs)) {
      const value = kwargs[key];
      if (typeof value === "string") settings[key] = value;
    }
    provider.bindCreditAccount(
      creditAccountFor(providerId, typeof credential === "string" ? credential : undefined, {
        settings
      })
    );
  }
  return provider;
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

  if (providerId === PROVIDER_IDS.KLING_MCP) {
    const access = externalMcpAccessFor({ userId });
    if (!access) return false;
    try {
      return (await access.servers()).some((server) => server.id === "kling_ai");
    } catch {
      // A missing external connection must not hide other providers.
      return false;
    }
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
