/**
 * The Drizzle side of the store port methods that the checks of a chat turn
 * read: credits, spend limits, permissions, saved tool rules and stored
 * secrets (docs/plans/native-apps/sidecar.md, section 5). Each method's
 * contract and its daemon mapping are on the port, in
 * `@nodetool-ai/runtime-core`. The full server serves many users, so it
 * leaves `isLocal` unset.
 */
import {
  Secret,
  checkCredits,
  getEffectiveQuota,
  providerKeySource,
  quotaUsage
} from "@nodetool-ai/models";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";
import { isAdmin } from "../lib/admin.js";
import { permissionsFor } from "../lib/permissions.js";
import { settingsClient } from "../lib/settings-client.js";

type GateModelInterfaces = Required<
  Pick<
    ProcessingContextModelInterfaces,
    | "checkCredits"
    | "getSpendPermissions"
    | "getSpendQuota"
    | "getSpendUsage"
    | "getProviderKeySource"
    | "isAdmin"
    | "listToolRules"
    | "setToolRule"
    | "getStoredSecret"
  >
>;

export function gateModelInterfaces(): GateModelInterfaces {
  return {
    checkCredits: async ({ userId, estimatedUsd, models }) => {
      const decision = await checkCredits(userId, estimatedUsd, models);
      return decision.allowed
        ? { allowed: true }
        : { allowed: false, refusal: decision.refusal, reason: decision.reason };
    },
    getSpendPermissions: async ({ userId }) => {
      const flags = await permissionsFor(userId);
      return {
        use_llm: flags.use_llm,
        generate_media: flags.generate_media,
        use_server_keys: flags.use_server_keys
      };
    },
    getSpendQuota: async ({ userId }) => {
      const { quota } = await getEffectiveQuota(userId);
      return quota
        ? {
            period: quota.period,
            tokenLimit: quota.tokenLimit,
            mediaUsdLimit: quota.mediaUsdLimit
          }
        : null;
    },
    getSpendUsage: async ({ userId, period, now }) => {
      const usage = await quotaUsage(userId, period, now);
      return { tokens: usage.tokens, mediaUsd: usage.mediaUsd };
    },
    getProviderKeySource: ({ userId, provider }) =>
      providerKeySource(userId, provider),
    isAdmin: ({ userId }) => isAdmin(userId),
    listToolRules: async ({ userId }) =>
      (await settingsClient.toolRules(undefined, { userId })).alwaysAllow,
    setToolRule: async ({ userId, name, rule }) =>
      (await settingsClient.setToolRule({ name, rule }, { userId })).alwaysAllow,
    getStoredSecret: async ({ userId, key }) => {
      const row = await Secret.find(userId, key);
      if (!row) return null;
      try {
        return await row.getResolvedValue();
      } catch {
        // An undecryptable secret reads as unset: the user re-enters it.
        return null;
      }
    }
  };
}
