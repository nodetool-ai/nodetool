/**
 * The `settings` service module (service-modules.md S7): the user's setting
 * rows and saved tool rules. The server's `settings` and
 * `settings.toolPermissions` routers call it through `createNodeClient`, and
 * the Host's write instance bundles it (H:D29). Secret values are not in
 * this module: the server keeps them in its routers, the Host in its key
 * store (H:D21).
 */

import { z } from "zod";
import {
  Setting,
  hostSettingsRefusalMessage,
  refusedHostSettingKeys,
  userSettingCatalog
} from "@nodetool-ai/models/documents";
import { defineModule, type Caller, type NodeClient } from "@nodetool-ai/service-module";
import {
  listOutput,
  toolPermissionsSetInput,
  type ToolPermissionRule
} from "@nodetool-ai/protocol/api-schemas/settings.js";

/** One JSON array of rule keys in this settings row. */
export const TOOL_RULES_SETTING_KEY = "tool_permissions.always_allow";

/** Rule keys are tool names, or `tool:target` for a narrowed approval. */
const MAX_RULE_KEY_LENGTH = 256;

function parseRuleKeys(value: string | undefined | null): string[] {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (key): key is string =>
        typeof key === "string" && key.length > 0 && key.length <= MAX_RULE_KEY_LENGTH
    );
  } catch {
    // A hand-edited or truncated row reads as "no saved rules", which is the
    // safe reading: every tool asks again.
    return [];
  }
}

async function loadRuleKeys(userId: string): Promise<Set<string>> {
  const row = await Setting.find(userId, TOOL_RULES_SETTING_KEY);
  return new Set(parseRuleKeys(row?.value));
}

/** What the caller's process adds to the module. */
export interface SettingsHost {
  /** The cloud profile hides host settings and the environment fallback. */
  cloud: boolean;
  /** The process environment, for settings with no row. */
  env(name: string): string | undefined;
  /**
   * The names of the stored secrets. Defaults to empty when omitted (e.g. in
   * the native Host, which keeps keys outside SQLite per H:D21). On Node,
   * pass `createNodeSettingsHooks()` to read from the `Secret` table.
   */
  secretKeys?(userId: string): Promise<Iterable<string>>;
  /**
   * Invalidate any cached secret/setting value for `(userId, key)` after a
   * setting write. On Node, pass `createNodeSettingsHooks()` (`clearSecretCache`).
   */
  clearSecretCache?(userId: string, key: string): void;
  /** After a setting row changed, for caches outside the module. */
  afterWrite?(userId: string, key: string): void;
}

/** The setting rows to write. Values become strings. */
export const settingsUpdateInput = z.object({
  settings: z.record(z.string(), z.unknown())
});
export type SettingsUpdateInput = z.infer<typeof settingsUpdateInput>;

/** The setting keys to read or delete. */
export const settingsKeysInput = z.object({
  keys: z.array(z.string())
});
export type SettingsKeysInput = z.infer<typeof settingsKeysInput>;

const noInput = z.object({}).optional();
type NoInput = z.infer<typeof noInput>;

/** The rule keys set to "Always allow", sorted. */
export interface ToolRules {
  alwaysAllow: string[];
}

/** A refusal the router maps to FORBIDDEN. */
export class SettingsRefusal extends Error {
  readonly status = 403;
  constructor(
    message: string,
    /** The refused setting key. */
    readonly key?: string
  ) {
    super(message);
  }
}

export const settings = defineModule({
  name: "settings",
  version: 1,
  hostApi: 1,
  concurrency: "serial",
  needs: { db: "write" },
  procedures: {
    list: {
      shape: "call",
      effect: "read",
      input: noInput,
      output: listOutput,
      async run(_input: NoInput, ctx, host: SettingsHost) {
        const userId = ctx.caller.userId;
        const settingsMap = new Map(
          (await Setting.listForUser(userId)).map((s) => [s.key, s.value])
        );
        // Presence only: the values are never read here.
        const secretKeys = new Set(
          host.secretKeys ? await host.secretKeys(userId) : []
        );
        const env = (name: string) => (host.cloud ? undefined : host.env(name));
        const catalog = userSettingCatalog();
        const rows = [];
        for (const def of catalog) {
          if (def.isSecret) continue;
          rows.push({
            package_name: def.packageName,
            env_var: def.envVar,
            group: def.group,
            description: def.description,
            enum: def.enum ?? null,
            value: settingsMap.get(def.envVar) ?? env(def.envVar) ?? null,
            is_secret: false
          });
        }
        // A secret shows "****" when configured, in a row or the environment.
        for (const def of catalog) {
          if (!def.isSecret) continue;
          const configured = secretKeys.has(def.envVar) || Boolean(host.env(def.envVar));
          rows.push({
            package_name: def.packageName,
            env_var: def.envVar,
            group: def.group,
            description: def.description,
            enum: null,
            value: configured ? "****" : null,
            is_secret: true
          });
        }
        return { settings: rows };
      }
    },
    update: {
      shape: "call",
      effect: "write",
      input: settingsUpdateInput,
      output: { trusted: true },
      async run(input: SettingsUpdateInput, ctx, host: SettingsHost) {
        const userId = ctx.caller.userId;
        const hidden = refusedHostSettingKeys(Object.keys(input.settings));
        if (hidden.length > 0) {
          throw new SettingsRefusal(hostSettingsRefusalMessage(hidden), hidden[0]);
        }
        for (const [key, value] of Object.entries(input.settings)) {
          await Setting.upsert({ userId, key, value: String(value ?? "") });
          host.clearSecretCache?.(userId, key);
          host.afterWrite?.(userId, key);
        }
        return { message: "Settings updated successfully" };
      }
    },
    /**
     * The values of named keys, catalog or not: an app reads back the keys it
     * wrote. A key with no row answers its environment value when the catalog
     * has it, as `list` does, else null. A secret key always answers null:
     * secret values are not in this module.
     */
    get: {
      shape: "call",
      effect: "read",
      input: settingsKeysInput,
      output: { trusted: true },
      async run(input: SettingsKeysInput, ctx, host: SettingsHost) {
        const userId = ctx.caller.userId;
        const env = (name: string) => (host.cloud ? undefined : host.env(name));
        // Every definition, whatever the host hides from `list`.
        const catalog = new Map(userSettingCatalog({}).map((def) => [def.envVar, def]));
        const values: Array<[string, string | null]> = [];
        for (const key of input.keys) {
          const def = catalog.get(key);
          if (def?.isSecret) {
            values.push([key, null]);
            continue;
          }
          const stored = (await Setting.find(userId, key))?.value;
          values.push([key, stored ?? (def ? env(key) : undefined) ?? null]);
        }
        return { settings: Object.fromEntries(values) };
      }
    },
    delete: {
      shape: "call",
      effect: "write",
      input: settingsKeysInput,
      output: { trusted: true },
      async run(input: SettingsKeysInput, ctx, host: SettingsHost) {
        const userId = ctx.caller.userId;
        const hidden = refusedHostSettingKeys(input.keys);
        if (hidden.length > 0) {
          throw new SettingsRefusal(hostSettingsRefusalMessage(hidden), hidden[0]);
        }
        for (const key of new Set(input.keys)) {
          await Setting.deleteSetting(userId, key);
          host.clearSecretCache?.(userId, key);
          host.afterWrite?.(userId, key);
        }
        return { message: "Settings deleted successfully" };
      }
    },
    toolRules: {
      shape: "call",
      effect: "read",
      input: noInput,
      output: { trusted: true },
      async run(_input: NoInput, ctx): Promise<ToolRules> {
        return { alwaysAllow: [...(await loadRuleKeys(ctx.caller.userId))].sort() };
      }
    },
    /** Sets one rule. Writing "ask" for a key that has no rule writes nothing. */
    setToolRule: {
      shape: "call",
      effect: "write",
      input: toolPermissionsSetInput,
      output: { trusted: true },
      async run(
        input: { name: string; rule: ToolPermissionRule },
        ctx
      ): Promise<ToolRules> {
        const userId = ctx.caller.userId;
        const keys = await loadRuleKeys(userId);
        const had = keys.has(input.name);
        if (input.rule === "always_allow") {
          keys.add(input.name);
        } else {
          keys.delete(input.name);
        }
        const alwaysAllow = [...keys].sort();
        if (had !== keys.has(input.name)) {
          await Setting.upsert({
            userId,
            key: TOOL_RULES_SETTING_KEY,
            value: JSON.stringify(alwaysAllow),
            description: "Tools that run in chat without asking"
          });
        }
        return { alwaysAllow };
      }
    }
  },
  errorOf(error) {
    if (!(error instanceof SettingsRefusal)) return undefined;
    return {
      code: "Unauthorized",
      message: error.message,
      status: 403,
      ...(error.key !== undefined && { data: { key: error.key } })
    };
  }
});

export type SettingsClient = NodeClient<typeof settings.procedures>;

/** The always-allow rule keys of a caller, as a set. */
export async function alwaysAllowedTools(
  client: SettingsClient,
  caller: Caller
): Promise<Set<string>> {
  return new Set((await client.toolRules(undefined, caller)).alwaysAllow);
}
