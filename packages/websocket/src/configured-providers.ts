/**
 * The set of providers a user holds credentials for, cached per user for the
 * chat agent's toolbelt (`find_model`, media generation).
 *
 * Building it costs one credential resolution per registered provider, so a
 * cache is worth having — but a cache that never expires is worse than none:
 * a provider connected after the first chat turn stays invisible until the
 * process restarts, which on a dev machine is every file save and on the
 * production server is never. That is how a Codex sign-in could complete and
 * leave the agent with no Codex.
 *
 * So an entry is good for {@link DEFAULT_TTL_MS} and no longer, and
 * {@link clearProviderCache} from `@nodetool-ai/runtime` drops it immediately —
 * credential writes call that, so a sign-in takes effect on the next turn
 * rather than a minute later.
 *
 * The TTL is not belt-and-braces on top of that signal. A cached provider is
 * built around the bearer it was handed, and the Codex bearer is a
 * short-lived OAuth access token: the credential row is refreshed in place
 * with no write this process sees, so only expiry rebuilds the instance.
 */

import { getProviderCacheVersion } from "@nodetool-ai/runtime";
import type { BaseProvider } from "@nodetool-ai/runtime";
import { createLogger } from "@nodetool-ai/config";

const log = createLogger("nodetool.websocket.configured-providers");

/** How long a built provider set is reused. Bounds a stale OAuth bearer. */
export const DEFAULT_TTL_MS = 60_000;

export type ProviderSet = Record<string, BaseProvider>;

interface CacheEntry {
  providers: ProviderSet;
  /** Registry credential version the entry was built against. */
  version: number;
  builtAt: number;
}

/**
 * Build the provider set for one user: every registered provider the user
 * holds credentials for, keyed by id.
 *
 * A provider whose construction throws is absent from the result rather than
 * fatal — one broken credential must not cost the caller every other provider.
 */
export async function loadConfiguredProviders(
  userId: string
): Promise<ProviderSet> {
  const providersMod = await import("@nodetool-ai/runtime");
  const { getSecrets } = await import("@nodetool-ai/models");
  const getSecretFor = batchedSecretResolver((keys) =>
    getSecrets(keys, userId)
  );
  const providers: ProviderSet = {};
  await Promise.all(
    providersMod.listRegisteredProviderIds().map(async (id) => {
      try {
        if (await providersMod.isProviderConfigured(id, getSecretFor, userId)) {
          providers[id] = await providersMod.getProvider(id, getSecretFor, userId);
        }
      } catch (err) {
        log.debug("Skipping provider without usable credentials", {
          provider: id,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    })
  );
  return providers;
}

/**
 * A secret resolver that collects the keys asked for in one turn of the event
 * loop and reads them in one batch. Checking every registered provider asks
 * for about 60 keys at once, and one by one each unset key cost two queries.
 */
export function batchedSecretResolver(
  readMany: (keys: string[]) => Promise<Map<string, string | null>>
): (key: string) => Promise<string | undefined> {
  let pending: Map<string, Array<(value: string | undefined) => void>> | null =
    null;
  let failures: Array<(error: unknown) => void> = [];
  const flush = (): void => {
    const batch = pending!;
    const rejects = failures;
    pending = null;
    failures = [];
    readMany([...batch.keys()]).then(
      (values) => {
        for (const [key, waiters] of batch) {
          const value = values.get(key) ?? undefined;
          for (const resolve of waiters) resolve(value);
        }
      },
      (error: unknown) => {
        for (const reject of rejects) reject(error);
      }
    );
  };
  return (key) =>
    new Promise((resolve, reject) => {
      if (!pending) {
        pending = new Map();
        queueMicrotask(flush);
      }
      const waiters = pending.get(key);
      if (waiters) waiters.push(resolve);
      else pending.set(key, [resolve]);
      failures.push(reject);
    });
}

export interface ConfiguredProviderCacheOptions {
  /** Builds the provider set for a user. Injected so tests need no registry. */
  load?: (userId: string) => Promise<ProviderSet>;
  ttlMs?: number;
  now?: () => number;
  /** Credential-version reader. Injected only by tests. */
  version?: () => number;
}

export class ConfiguredProviderCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly loading = new Map<string, Promise<ProviderSet>>();
  private readonly load: (userId: string) => Promise<ProviderSet>;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly version: () => number;

  constructor(options: ConfiguredProviderCacheOptions) {
    this.load = options.load ?? loadConfiguredProviders;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.now = options.now ?? Date.now;
    this.version = options.version ?? getProviderCacheVersion;
  }

  async get(userId: string): Promise<ProviderSet> {
    const cached = this.entries.get(userId);
    if (cached && this.isFresh(cached)) {
      return cached.providers;
    }
    // Callers that miss together share one build.
    const inFlight = this.loading.get(userId);
    if (inFlight) return inFlight;
    const version = this.version();
    const loading = this.load(userId)
      .then((providers) => {
        this.entries.set(userId, {
          providers,
          version,
          builtAt: this.now()
        });
        return providers;
      })
      .finally(() => {
        this.loading.delete(userId);
      });
    this.loading.set(userId, loading);
    return loading;
  }

  private isFresh(entry: CacheEntry): boolean {
    if (entry.version !== this.version()) return false;
    return this.now() - entry.builtAt < this.ttlMs;
  }
}

/**
 * The process's provider sets, shared by chat sessions and MCP sessions so a
 * user's providers are built once per TTL, not once per connection.
 */
export const sharedConfiguredProviderCache = new ConfiguredProviderCache({});
