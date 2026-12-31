/**
 * Settings router — migrated from REST `/api/settings*`.
 *
 * - `settings.list` / `settings.update` replace GET/PUT /api/settings.
 * - `settings.secrets.list|get|upsert|delete` replace /api/settings/secrets[/:key].
 *
 * The setting definitions come from `settingCatalog()` in `@nodetool-ai/config`,
 * which its own module load populates; values come from the database.
 */

import { z } from "zod";
import {
  Secret,
  Setting,
  cleanupStorage,
  compactStorage,
  getStorageStatus,
  clearSecretCache,
  isOnePasswordReference,
  resolveUserSecretValue,
  getSecret,
  getSecrets,
  hostSettingsRefusalMessage,
  refusedHostSettingKeys
} from "@nodetool-ai/models";
import type { Secret as SecretModel } from "@nodetool-ai/models";
import {
  clearProviderCache,
  checkCredential,
  readCredentialEnv,
  getProvider,
  getRegisteredProvider,
  isAccountSpendNoticeProvider,
  listRegisteredProviderIds,
  isProviderConfigured,
  getProviderCredentialGroups,
  getProviderSecretKey,
  isOAuthTokenKey,
  resolveActiveProviderCredential,
  creditAccountFor,
  hasCreditEndpoint,
  readProviderCredit
} from "@nodetool-ai/runtime";
import { ApiErrorCode } from "../../error-codes.js";
import { GAME_PLAY_SIGNING_SECRET_NAME } from "../../lib/game-play-token.js";
import { onePasswordRouter } from "./onepassword.js";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import { throwApiError } from "../error-formatter.js";
import { mayUseServerCredential, settingCatalog } from "@nodetool-ai/config";
import { isCloudProvider, isCloudSettingGroup, isCustomProviderId } from "@nodetool-ai/protocol";
import { isCloudProfile } from "../../lib/cloud-profile.js";
import {
  listOutput,
  updateInput,
  updateOutput,
  secretsListOutput,
  secretGetInput,
  secretResponse,
  secretUpsertInput,
  secretDeleteInput,
  secretDeleteOutput,
  secretValidateInput,
  secretValidateOutput,
  storageHistoryOutput,
  updateStorageHistoryInput,
  cleanupStorageHistoryOutput,
  compactStorageHistoryOutput,
  providerCreditsInput,
  providerCreditsOutput,
  type ProviderCreditsOutput,
  toolPermissionsListOutput,
  toolPermissionsSetInput,
  type SecretResponse
} from "@nodetool-ai/protocol/api-schemas/settings.js";
import {
  getStorageRetentionSettings,
  recordStorageCleanup,
  saveStorageRetentionPolicy
} from "../../storage-retention.js";
import { requirePermission } from "../../lib/permissions.js";
import {
  loadAlwaysAllowedTools,
  setToolRule,
  toolPermissionCatalog
} from "../../tool-permission-rules.js";
import { settingsClient } from "../../lib/settings-client.js";

// ── Secret response helpers ────────────────────────────────────────

/** Build a SecretResponse from a Secret model instance. */
async function toSecretResponse(
  secret: SecretModel,
  options: { includeValue?: boolean } = {}
): Promise<SecretResponse> {
  let isUnreadable = false;
  let value: string | undefined;
  try {
    const plain = await secret.getDecryptedValue();
    if (options.includeValue) {
      value = plain;
    }
  } catch {
    isUnreadable = true;
  }
  const safe = secret.toSafeObject();
  const response: z.infer<typeof secretResponse> = {
    id: safe.id as string | undefined,
    user_id: safe.user_id as string | undefined,
    key: safe.key as string,
    description: safe.description as string | undefined,
    created_at: safe.created_at as string | undefined,
    updated_at: safe.updated_at as string | undefined,
    is_configured: true,
    source: "user",
    is_unreadable: isUnreadable
  };
  if (value !== undefined) {
    response.value = value;
  }
  return response;
}

// ── Secrets sub-router ─────────────────────────────────────────────

const secretsRouter = router({
  list: protectedProcedure.output(secretsListOutput).query(async ({ ctx }) => {
    const [configuredSecrets] = await Secret.listForUser(ctx.userId, 1000);
    const configuredMap = new Map(configuredSecrets.map((s) => [s.key, s]));

    // Registry secrets: mark configured if in map, else placeholder. A key
    // set only in the process environment counts as configured because
    // getSecret falls back to process.env, except where the cloud profile
    // withholds a provider credential from users.
    const registrySecrets = settingCatalog().filter((d) => d.isSecret);
    const normalizedResults: SecretResponse[] = await Promise.all(
      registrySecrets.map(async (def) => {
        const configured = configuredMap.get(def.envVar);
        if (configured) {
          return toSecretResponse(configured);
        }
        const fromServer =
          process.env[def.envVar] !== undefined &&
          mayUseServerCredential(def.envVar);
        const placeholder: SecretResponse = {
          key: def.envVar,
          user_id: ctx.userId,
          description: def.description ?? "",
          is_configured: fromServer,
          is_unreadable: false
        };
        if (fromServer) {
          placeholder.source = "server";
        }
        return placeholder;
      })
    );

    // DB secrets not in the registry (excluding internal server-managed keys).
    const registrySecretKeys = new Set(registrySecrets.map((d) => d.envVar));
    const extraSecrets = configuredSecrets.filter(
      (s) => !registrySecretKeys.has(s.key) && s.key !== GAME_PLAY_SIGNING_SECRET_NAME
    );
    const extraResponses = await Promise.all(extraSecrets.map((s) => toSecretResponse(s)));
    normalizedResults.push(...extraResponses);

    return { secrets: normalizedResults, next_key: null };
  }),

  get: protectedProcedure
    .input(secretGetInput)
    .output(secretResponse)
    .query(async ({ ctx, input }) => {
      if (input.key === GAME_PLAY_SIGNING_SECRET_NAME) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Secret not found");
      }
      const secret = await Secret.find(ctx.userId, input.key);
      if (!secret) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Secret not found");
      }
      return toSecretResponse(secret, { includeValue: input.decrypt });
    }),

  upsert: protectedProcedure
    .input(secretUpsertInput)
    .output(secretResponse)
    .mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.userId, "manage_own_keys");
      if (input.key === GAME_PLAY_SIGNING_SECRET_NAME) {
        throwApiError(ApiErrorCode.FORBIDDEN, "Internal signing secret cannot be modified");
      }
      const refused = refusedHostSettingKeys([input.key]);
      if (refused.length > 0) {
        throwApiError(ApiErrorCode.FORBIDDEN, hostSettingsRefusalMessage(refused));
      }
      const upsertInput: Parameters<typeof Secret.upsert>[0] = {
        userId: ctx.userId,
        key: input.key,
        value: input.value.trim()
      };
      if (input.description !== undefined) {
        upsertInput.description = input.description;
      }
      const secret = await Secret.upsert(upsertInput);
      clearSecretCache(ctx.userId, input.key);
      clearProviderCache();
      return toSecretResponse(secret);
    }),

  delete: protectedProcedure
    .input(secretDeleteInput)
    .output(secretDeleteOutput)
    .mutation(async ({ ctx, input }) => {
      await requirePermission(ctx.userId, "manage_own_keys");
      if (input.key === GAME_PLAY_SIGNING_SECRET_NAME) {
        throwApiError(ApiErrorCode.FORBIDDEN, "Internal signing secret cannot be deleted");
      }
      const deleted = await Secret.deleteSecret(ctx.userId, input.key);
      if (!deleted) {
        throwApiError(ApiErrorCode.NOT_FOUND, "Secret not found");
      }
      clearSecretCache(ctx.userId, input.key);
      clearProviderCache();
      return { message: "Secret deleted successfully" };
    }),

  /**
   * Spend one small request against the provider to find out whether a
   * credential works. With no `value`, the stored key (or the process env
   * fallback the runtime would use) is checked instead — that's the "Test
   * connection" case. Never throws on a bad key: an unusable credential is a
   * result, not a server error.
   */
  validate: protectedProcedure
    .input(secretValidateInput)
    .output(secretValidateOutput)
    .mutation(async ({ ctx, input }) => {
      let value = input.value?.trim();
      if (value && isOnePasswordReference(value)) {
        value =
          (await resolveUserSecretValue(input.key, value, ctx.userId)) ??
          undefined;
        if (!value) {
          return {
            status: "invalid" as const,
            valid: false,
            message:
              "The 1Password reference could not be read on this server."
          };
        }
      } else if (!value) {
        const secret = await Secret.find(ctx.userId, input.key);
        if (secret) {
          try {
            value = (await secret.getResolvedValue()) ?? undefined;
          } catch {
            // An undecryptable secret is unusable, and saying so is more
            // useful than a decryption stack trace.
            return {
              status: "invalid" as const,
              valid: false,
              message:
                "The stored key could not be decrypted. Enter it again to replace it."
            };
          }
        }
        value = value || readCredentialEnv(input.key);
      }
      if (!value) {
        return {
          status: "invalid" as const,
          valid: false,
          message: `No key is stored for ${input.key}.`
        };
      }

      // Region and base-URL settings pick the host the key is checked on.
      const result = await checkCredential(input.key, value, {
        getSetting: (key) => getSecret(key, ctx.userId)
      });
      const output: z.infer<typeof secretValidateOutput> = {
        status: result.status,
        valid: result.status === "valid",
        message: result.message
      };
      if (result.account) output.account = result.account;
      if (result.region) {
        // The key belongs to another regional host. Save that region so the
        // provider calls the host the key was issued for.
        await Setting.upsert({
          userId: ctx.userId,
          key: result.region.setting,
          value: result.region.value
        });
        clearSecretCache(ctx.userId, result.region.setting);
        clearProviderCache();
        output.region = result.region;
      }
      return output;
    })
});

const historyRouter = router({
  get: protectedProcedure
    .output(storageHistoryOutput)
    .query(async ({ ctx }) => {
      const settings = await getStorageRetentionSettings(ctx.userId);
      return {
        policy: settings.policy,
        status: await getStorageStatus(ctx.userId, settings.policy),
        lastCleanupAt: settings.lastCleanupAt
      };
    }),

  update: protectedProcedure
    .input(updateStorageHistoryInput)
    .output(storageHistoryOutput)
    .mutation(async ({ ctx, input }) => {
      await saveStorageRetentionPolicy(ctx.userId, input);
      const settings = await getStorageRetentionSettings(ctx.userId);
      return {
        policy: settings.policy,
        status: await getStorageStatus(ctx.userId, settings.policy),
        lastCleanupAt: settings.lastCleanupAt
      };
    }),

  cleanup: protectedProcedure
    .output(cleanupStorageHistoryOutput)
    .mutation(async ({ ctx }) => {
      const { policy } = await getStorageRetentionSettings(ctx.userId);
      const deleted = await cleanupStorage(ctx.userId, policy);
      await recordStorageCleanup(ctx.userId, deleted.completedAt);
      return {
        deleted,
        status: await getStorageStatus(ctx.userId, policy)
      };
    }),

  compact: protectedProcedure
    .output(compactStorageHistoryOutput)
    .mutation(async ({ ctx }) => {
      const { policy } = await getStorageRetentionSettings(ctx.userId);
      await compactStorage();
      return { status: await getStorageStatus(ctx.userId, policy) };
    })
});

/**
 * Saved tool rules: the Settings page lists every tool that can ask, grouped,
 * with "Always allow" or "Ask" each. The chat card's "Always allow" writes the
 * same row over the WebSocket, so both surfaces read one store.
 */
const toolPermissionsRouter = router({
  list: protectedProcedure
    .output(toolPermissionsListOutput)
    .query(async ({ ctx }) => ({
      groups: toolPermissionCatalog(await loadAlwaysAllowedTools(ctx.userId))
    })),

  set: protectedProcedure
    .input(toolPermissionsSetInput)
    .output(toolPermissionsListOutput)
    .mutation(async ({ ctx, input }) => ({
      groups: toolPermissionCatalog(
        await setToolRule(ctx.userId, input.name, input.rule)
      )
    }))
});

// ── Root settings router ───────────────────────────────────────────

export const settingsRouter = router({
  /** Configuration keys accepted by each registered provider, never their values. */
  providerCatalog: protectedProcedure
    .output(z.array(
      z.object({
        provider: z.string(),
        name: z.string(),
        configured: z.boolean(),
        keys: z.array(z.string())
      })
    ))
    .query(async ({ ctx }) => {
      const cloud = isCloudProfile();
      const visibleKeys = new Set(
        settingCatalog()
          .filter((definition) => !cloud || isCloudSettingGroup(definition.group))
          .map((definition) => definition.envVar)
      );
      const registrations = listRegisteredProviderIds().flatMap((provider) => {
        const registration = getRegisteredProvider(provider);
        return !registration || isCustomProviderId(provider) || (cloud && !isCloudProvider(provider))
          ? [] : [{ provider, registration }];
      });
      const requiredKeys = registrations.flatMap(({ provider }) => {
        const groupKeys = getProviderCredentialGroups(provider).flat();
        const reauthKeys = groupKeys
          .filter((key) => isOAuthTokenKey(key))
          .map((key) => `${key}__REAUTH_REQUIRED`);
        return [...groupKeys, ...reauthKeys];
      });
      const credentials = await getSecrets(requiredKeys, ctx.userId);
      const providers = [];
      for (const { provider, registration } of registrations) {
        const keys = [...new Set([
          ...Object.keys(registration.kwargs),
          ...Object.keys(registration.optionalKwargs),
          ...(registration.metadata.credentialAlternatives?.flat() ?? [])
        ])].filter((key) => visibleKeys.has(key));
        providers.push({
          provider,
          name: registration.metadata.displayName,
          configured: await isProviderConfigured(provider, (key) =>
            credentials.get(key), ctx.userId),
          keys
        });
      }
      return providers;
    }),

  /**
   * Remaining credit for each provider the user holds a key for. Providers
   * with a balance endpoint are asked (cached for ten minutes unless
   * `refresh`). Others report only a payment refusal the runtime recorded.
   */
  providerCredits: protectedProcedure
    .input(providerCreditsInput)
    .output(providerCreditsOutput)
    .query(async ({ ctx, input }) => {
      const cloud = isCloudProfile();
      const mcpTargets: string[] = [];
      const targets = listRegisteredProviderIds().flatMap((provider) => {
        if (input?.provider && provider !== input.provider) return [];
        if (isCustomProviderId(provider) || (cloud && !isCloudProvider(provider))) return [];
        const registration = getRegisteredProvider(provider);
        if (registration?.metadata.connection?.kind === "mcp") {
          mcpTargets.push(provider);
          return [];
        }
        const secretKey = getProviderSecretKey(provider);
        const groupKeys = getProviderCredentialGroups(provider).flat();
        const reauthKeys = groupKeys
          .filter((key) => isOAuthTokenKey(key))
          .map((key) => `${key}__REAUTH_REQUIRED`);
        const credentialKeys = [...groupKeys, ...reauthKeys];
        const settingKeys = registration && hasCreditEndpoint(provider)
          ? Object.keys(registration.optionalKwargs)
          : [];
        return secretKey
          ? [{ provider, credentialKeys: credentialKeys.length > 0 ? credentialKeys : [secretKey], settingKeys }]
          : [];
      });
      const credentials = await getSecrets(
        [...new Set(targets.flatMap((t) => t.credentialKeys))],
        ctx.userId
      );
      const keyRows = await Promise.all(
        targets.map(async ({ provider, settingKeys }) => {
          const active = await resolveActiveProviderCredential(provider, (key) =>
            credentials.get(key));
          if (!active) return null;
          // Region settings such as KIMI_REGION pick the balance host.
          const settings: Record<string, string> = {};
          for (const key of settingKeys) {
            const setting = (await getSecret(key, ctx.userId))?.trim();
            if (setting) settings[key] = setting;
          }
          const credit = await readProviderCredit(
            creditAccountFor(provider, active.value, { settings }),
            { refresh: input?.refresh === true }
          );
          return { provider, supported: hasCreditEndpoint(provider), credit };
        })
      );
      const mcpRows = await Promise.all(
        mcpTargets.map(async (provider): Promise<ProviderCreditsOutput[number] | null> => {
          const configured = await isProviderConfigured(
            provider,
            (key) => getSecret(key, ctx.userId),
            ctx.userId
          );
          if (!configured) return null;
          try {
            const instance = await getProvider(
              provider,
              (key) => getSecret(key, ctx.userId),
              ctx.userId
            );
            const notice = isAccountSpendNoticeProvider(instance)
              ? await instance.getAccountSpendNotice({
                  requestCount: 1,
                  userId: ctx.userId
                })
              : null;
            if (notice?.balance) {
              const unit =
                notice.balance.unit === "characters" ? "characters" : "credits";
              return {
                provider,
                supported: true,
                credit: {
                  state: notice.balance.amount <= 0 ? "exhausted" : "available",
                  remaining: notice.balance.amount,
                  unit,
                  source: "balance_endpoint",
                  summary: `${notice.balance.amount} ${notice.balance.unit}`,
                  checkedAt: Date.now()
                }
              };
            }
            return { provider, supported: false, credit: null };
          } catch {
            return { provider, supported: false, credit: null };
          }
        })
      );
      return [...keyRows, ...mcpRows].filter(
        (row): row is ProviderCreditsOutput[number] => row !== null
      );
    }),

  list: protectedProcedure
    .output(listOutput)
    .query(async ({ ctx }) => settingsClient.list(undefined, { userId: ctx.userId })),

  update: protectedProcedure
    .input(updateInput)
    .output(updateOutput)
    .mutation(async ({ ctx, input }) => {
      const requestedKeys = [
        ...Object.keys(input.settings ?? {}),
        ...Object.keys(input.secrets ?? {})
      ];
      if (requestedKeys.includes(GAME_PLAY_SIGNING_SECRET_NAME)) {
        throwApiError(ApiErrorCode.FORBIDDEN, "Internal signing secret cannot be modified");
      }
      const hidden = refusedHostSettingKeys(requestedKeys);
      if (hidden.length > 0) {
        throwApiError(ApiErrorCode.FORBIDDEN, hostSettingsRefusalMessage(hidden));
      }

      // Non-secret settings: the `settings` module.
      if (input.settings) {
        await settingsClient.update({ settings: input.settings }, { userId: ctx.userId });
      }

      // Secrets: skip the unchanged-display placeholder, upsert the rest,
      // invalidate caches. settings.list emits the fixed literal "****" for a
      // configured secret, so match that exact string — treating ANY all-
      // asterisk value as the mask silently dropped legitimate secrets that
      // happen to be asterisks (e.g. an 8-char "********").
      const SECRET_MASK = "****";
      if (
        input.secrets &&
        Object.values(input.secrets).some((value) => value !== SECRET_MASK)
      ) {
        await requirePermission(ctx.userId, "manage_own_keys");
      }
      if (input.secrets) {
        for (const [key, value] of Object.entries(input.secrets)) {
          if (value === SECRET_MASK) {
            continue;
          }
          await Secret.upsert({
            userId: ctx.userId,
            key,
            value: String(value ?? "").trim(),
            description: `Secret for ${key}`
          });
          clearSecretCache(ctx.userId, key);
          clearProviderCache();
        }
      }

      return { message: "Settings updated successfully" };
    }),

  secrets: secretsRouter,
  history: historyRouter,
  toolPermissions: toolPermissionsRouter,
  onepassword: onePasswordRouter
});
