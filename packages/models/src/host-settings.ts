/**
 * The cloud profile's host-setting boundary, shared by every writer and reader
 * of user settings: the tRPC settings router, the secrets router and the
 * agent `settings` capability.
 *
 * The groups in `CLOUD_HIDDEN_SETTING_GROUPS` configure the machine the server
 * runs on. On the cloud profile the operator sets them in the environment, so
 * they are neither listed to users nor stored for them, and a listed value
 * never falls back to the server's environment.
 *
 * A setting that names a program the host starts is the operator's on every
 * shared server, also a self-hosted one with a remote identity provider
 * (`isServerEnvOnlySetting`). It is hidden and refused there too.
 */

import {
  isCloudProfileEnv,
  isServerEnvOnlySetting,
  settingCatalog,
  settingDefinition,
  type SettingCatalogEntry
} from "@nodetool-ai/config";
import { isCloudSettingGroup } from "@nodetool-ai/protocol";

/**
 * The catalog entries users may see and change on this server: every entry
 * on a single-user install, the non-host groups on the cloud profile, and
 * everything but the host's program paths on any other shared server.
 */
export function userSettingCatalog(
  env: Record<string, string | undefined> = process.env
): SettingCatalogEntry[] {
  const cloud = isCloudProfileEnv(env);
  return settingCatalog().filter(
    (def) =>
      !isServerEnvOnlySetting(def.envVar, env) &&
      (!cloud || isCloudSettingGroup(def.group))
  );
}

/**
 * The keys in `keys` that configure the server host and so cannot be stored
 * for a user on this server: the host groups on the cloud profile, and the
 * host's program paths on every shared server. Empty on a single-user
 * install. A key the catalog does not declare is a user's own and is never
 * refused here.
 */
export function refusedHostSettingKeys(
  keys: Iterable<string>,
  env: Record<string, string | undefined> = process.env
): string[] {
  const cloud = isCloudProfileEnv(env);
  const refused: string[] = [];
  for (const key of keys) {
    const def = settingDefinition(key);
    if (
      isServerEnvOnlySetting(key, env) ||
      (cloud && def !== undefined && !isCloudSettingGroup(def.group))
    ) {
      refused.push(key);
    }
  }
  return refused;
}

/** The message every writer returns for {@link refusedHostSettingKeys}. */
export function hostSettingsRefusalMessage(keys: readonly string[]): string {
  return (
    "These settings configure the server host and cannot be changed on this " +
    `deployment: ${keys.join(", ")}`
  );
}

