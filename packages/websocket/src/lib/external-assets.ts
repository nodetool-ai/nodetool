/**
 * When an import references a local file in place instead of copying it.
 *
 * Only the local desktop/dev server does this: the asset store must be the
 * local file backend, and `NODETOOL_ENV=production` refuses it the same way
 * it refuses the local file browser. A stored path is a read capability on
 * the host, so it is never offered where the host is shared.
 */
import { loadAssetStorageConfig } from "@nodetool-ai/config";
import { getDbType } from "@nodetool-ai/models";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { getSetting } from "../settings-registry.js";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { LOCAL_DAEMON_OWNER_ID } from "./local-daemon-mode.js";

/** Setting (and env var) holding the size, in bytes, at which imports stay in place. */
export const EXTERNAL_ASSET_THRESHOLD_SETTING =
  "NODETOOL_EXTERNAL_ASSET_THRESHOLD_BYTES";

/** Default threshold: 1 GiB. */
export const DEFAULT_EXTERNAL_ASSET_THRESHOLD_BYTES = 1024 * 1024 * 1024;

let singleUserLocalOverride: boolean | null = null;

/**
 * Record the server's explicit single-user local deployment decision (derived
 * from `isSingleUserLocalDeployment` at startup, `TS-2` / R8). Pass `null` on
 * shutdown or in tests to restore automatic environment inspection.
 */
export function setExternalAssetsSingleUserLocal(
  enabled: boolean | null
): void {
  singleUserLocalOverride = enabled;
}

function isMultiTenantDeployment(): boolean {
  if (singleUserLocalOverride !== null) {
    return !singleUserLocalOverride;
  }
  if (process.env["ENFORCE_AUTH"] === "true") return true;
  if (process.env["SUPABASE_URL"] && process.env["SUPABASE_KEY"]) return true;
  if (process.env["OIDC_ISSUER"] && process.env["OIDC_CLIENT_ID"]) return true;
  try {
    if (getDbType() === "postgres") return true;
  } catch {
    // Database may not be initialized yet.
  }
  return false;
}

/**
 * Whether this server may create/read external local-file asset references (R8, `TS-2`).
 *
 * Requires non-production mode, local file storage, a single-user local
 * deployment, and — when `userId` is provided — the local owner ID (`"1"`).
 */
export function externalAssetsAvailable(userId?: string): boolean {
  if (process.env["NODETOOL_ENV"] === "production") return false;
  if (loadAssetStorageConfig().kind !== "file") return false;
  if (!(getAssetAdapter() instanceof FileStorageAdapter)) return false;
  if (isMultiTenantDeployment()) return false;
  if (userId !== undefined && userId !== LOCAL_DAEMON_OWNER_ID) return false;
  return true;
}

/**
 * The import size at or above which the desktop app references a file in
 * place. Read from the settings table, then the environment. A missing,
 * non-numeric, or non-positive value falls back to the default.
 */
export async function getExternalAssetThresholdBytes(): Promise<number> {
  let raw: string | null;
  try {
    raw = await getSetting(EXTERNAL_ASSET_THRESHOLD_SETTING);
  } catch {
    raw = process.env[EXTERNAL_ASSET_THRESHOLD_SETTING] ?? null;
  }
  if (raw === null || raw.trim() === "") {
    return DEFAULT_EXTERNAL_ASSET_THRESHOLD_BYTES;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : DEFAULT_EXTERNAL_ASSET_THRESHOLD_BYTES;
}
