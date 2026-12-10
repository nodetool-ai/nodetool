/**
 * Reading a setting's value — the half of settings handling that needs the
 * database.
 *
 * The *definitions* live in `@nodetool-ai/config` (`setting-catalog.ts`) so the
 * `settings` capability module can read the same table without importing the
 * server. Callers that need the definitions call `settingCatalog()` there.
 */

import { Setting } from "@nodetool-ai/models";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

export interface SettingWithValue {
  package_name: string;
  env_var: string;
  group: string;
  description: string;
  enum: string[] | null;
  value: unknown;
  is_secret: boolean;
}

/** The user whose setting rows hold the operator's settings. */
const OPERATOR_USER_ID = "1";

/**
 * Get a single operator setting: the stored row, then the environment. With
 * `store`, the row comes from that store, and a store without `getSetting`
 * answers from the environment alone.
 */
export async function getSetting(
  key: string,
  store?: Pick<ProcessingContextModelInterfaces, "getSetting">
): Promise<string | null> {
  const stored = store
    ? ((await store.getSetting?.({ userId: OPERATOR_USER_ID, key })) ?? null)
    : ((await Setting.find(OPERATOR_USER_ID, key))?.value ?? null);
  if (stored !== null && stored.length > 0) return stored;
  const envVal = process.env[key];
  if (envVal !== undefined && envVal.length > 0) return envVal;
  return null;
}
