import { beforeEach, describe, expect, it } from "vitest";
import { Setting, initTestDb } from "@nodetool-ai/models";
import { createNodeClient, ServiceModuleError } from "@nodetool-ai/service-module";
import { TOOL_RULES_SETTING_KEY, settings, type SettingsHost } from "../src/settings-module.js";

const writes: string[] = [];
const host: SettingsHost = { cloud: false, env: () => undefined, afterWrite: (_u, key) => writes.push(key) };
const client = createNodeClient(settings, host);
const caller = { userId: "u1" };

beforeEach(() => {
  initTestDb();
  writes.length = 0;
});

describe("settings module", () => {
  it("keeps always-allow rules in one sorted JSON row", async () => {
    expect(await client.toolRules(undefined, caller)).toEqual({ alwaysAllow: [] });
    await client.setToolRule({ name: "web_fetch", rule: "always_allow" }, caller);
    const after = await client.setToolRule({ name: "execute_code", rule: "always_allow" }, caller);
    expect(after.alwaysAllow).toEqual(["execute_code", "web_fetch"]);
    const row = await Setting.find("u1", TOOL_RULES_SETTING_KEY);
    expect(JSON.parse(row?.value ?? "[]")).toEqual(["execute_code", "web_fetch"]);
    await client.setToolRule({ name: "web_fetch", rule: "ask" }, caller);
    expect((await client.toolRules(undefined, caller)).alwaysAllow).toEqual(["execute_code"]);
    expect((await client.toolRules(undefined, { userId: "u2" })).alwaysAllow).toEqual([]);
  });

  it("reads a broken rule row as no rules", async () => {
    await Setting.upsert({ userId: "u1", key: TOOL_RULES_SETTING_KEY, value: "{not json" });
    expect((await client.toolRules(undefined, caller)).alwaysAllow).toEqual([]);
  });

  it("refuses a bad rule input", async () => {
    await expect(client.setToolRule({ name: "", rule: "always_allow" }, caller)).rejects.toBeInstanceOf(ServiceModuleError);
  });

  it("writes setting rows and lists them", async () => {
    const listed = await client.list(undefined, caller);
    const plain = listed.settings.find((row) => !row.is_secret);
    if (!plain) return;
    await client.update({ settings: { [plain.env_var]: "x1" } }, caller);
    expect(writes).toEqual([plain.env_var]);
    const again = await client.list(undefined, caller);
    expect(again.settings.find((row) => row.env_var === plain.env_var)?.value).toBe("x1");
  });
});
