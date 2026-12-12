/**
 * The one URL builder of the configured storage backend, shared by every
 * place that hands a browser a signed asset URL.
 *
 * Each caller used to build its own, and a builder keeps the URLs it signed
 * so that a key and version sign once per half of a URL's lifetime. Four
 * builders meant four caches: the same asset got a different URL from the
 * asset list, a chat message and the storage router, so the browser
 * downloaded the same bytes under each. The public app resolver made a new
 * builder, and a new Supabase client, for every call, so it never reused a URL.
 */
import { loadAssetStorageConfig, type StorageConfig } from "@nodetool-ai/config";
import { createAssetUrlBuilder, type AssetUrlBuilder } from "@nodetool-ai/storage";

let cachedConfig: StorageConfig | null = null;
let cachedBuilder: AssetUrlBuilder | null = null;

/**
 * The builder for the configured backend, rebuilt when the backend kind
 * changes (a test switching backends mid-process).
 */
export function sharedAssetUrlBuilder(): AssetUrlBuilder {
  const config = loadAssetStorageConfig();
  if (!cachedBuilder || cachedConfig?.kind !== config.kind) {
    cachedConfig = config;
    cachedBuilder = createAssetUrlBuilder(config);
  }
  return cachedBuilder;
}
