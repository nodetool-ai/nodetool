/**
 * Provider model listings, cached per provider instance and model kind.
 *
 * `find_model` and `list_models` asked every configured provider for its
 * models on every call, one provider after another, and most providers answer
 * from a live `GET /models`. One slow provider held the whole answer, and a
 * session that searched three times paid three times.
 *
 * The cache is keyed on the provider instance, because the instance carries
 * the user's credentials. Hosts reuse a user's instances across sessions for
 * a minute (`ConfiguredProviderCache` in the server), so repeated searches in
 * that window, from any session, share one listing.
 *
 * An entry lives {@link MODEL_CATALOG_TTL_MS}. An empty listing, which is also
 * what a failed `GET /models` returns, lives {@link EMPTY_CATALOG_TTL_MS}, so
 * a provider that was briefly down comes back soon. A credential write bumps
 * the runtime's provider cache version, which drops every entry. A listing
 * that takes longer than {@link MODEL_CATALOG_TIMEOUT_MS} fails and is not
 * cached.
 */

import { getProviderCacheVersion } from "@nodetool-ai/runtime";

export const MODEL_CATALOG_TTL_MS = 10 * 60_000;
export const EMPTY_CATALOG_TTL_MS = 30_000;
export const MODEL_CATALOG_TIMEOUT_MS = 8_000;

interface Entry {
  version: number;
  expiresAt: number;
  models: readonly unknown[];
}

/** What the cache keys on: the provider instance that holds the credentials. */
export interface ListingProvider {
  readonly provider: string;
}

const entries = new WeakMap<ListingProvider, Map<string, Entry>>();
const inFlight = new WeakMap<
  ListingProvider,
  Map<string, Promise<readonly unknown[]>>
>();

export interface ModelCatalogOptions {
  now?: () => number;
  timeoutMs?: number;
}

function mapFor<V>(
  store: WeakMap<ListingProvider, Map<string, V>>,
  owner: ListingProvider
): Map<string, V> {
  let map = store.get(owner);
  if (!map) {
    map = new Map();
    store.set(owner, map);
  }
  return map;
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not answer within ${ms} ms`)),
      ms
    );
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The `kind` listing of `provider`, from the cache or from `fetch`. Callers
 * that miss together share one fetch. A fetch that throws or times out
 * rejects and leaves nothing cached.
 */
export async function cachedModelListing<T>(
  provider: ListingProvider,
  kind: string,
  fetch: () => Promise<T[]>,
  options: ModelCatalogOptions = {}
): Promise<T[]> {
  const now = options.now ?? Date.now;
  const version = getProviderCacheVersion();
  const cachedByKind = mapFor(entries, provider);
  const cached = cachedByKind.get(kind);
  if (cached && cached.version === version && cached.expiresAt > now()) {
    return cached.models as T[];
  }
  const pendingByKind = mapFor(inFlight, provider);
  const pending = pendingByKind.get(kind);
  if (pending) return (await pending) as T[];
  const loading = withTimeout(
    fetch(),
    options.timeoutMs ?? MODEL_CATALOG_TIMEOUT_MS,
    `${provider.provider} model listing`
  )
    .then((models) => {
      cachedByKind.set(kind, {
        version,
        expiresAt:
          now() +
          (models.length > 0 ? MODEL_CATALOG_TTL_MS : EMPTY_CATALOG_TTL_MS),
        models
      });
      return models as readonly unknown[];
    })
    .finally(() => {
      pendingByKind.delete(kind);
    });
  pendingByKind.set(kind, loading);
  return (await loading) as T[];
}
