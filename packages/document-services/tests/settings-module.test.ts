import { mkdtemp, readFile, rm, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Secret, Setting, initTestDb } from "@nodetool-ai/models";
import { createNodeClient, ServiceModuleError } from "@nodetool-ai/service-module";
import { SettingsRefusal, TOOL_RULES_SETTING_KEY, settings, type SettingsHost } from "../src/settings-module.js";
import {
  createNodeFolderLockOps,
  createNodeSaveHost,
  createNodeSettingsHost
} from "../src/node-host.js";

const writes: string[] = [];
const cleared: Array<[string, string]> = [];
const host: SettingsHost = {
  cloud: false,
  env: () => undefined,
  clearSecretCache: (userId, key) => cleared.push([userId, key]),
  afterWrite: (_u, key) => writes.push(key)
};
const client = createNodeClient(settings, host);
const caller = { userId: "u1" };

// Secret.upsert encrypts with the master key. A fixed key keeps the test off
// the system keychain, which a headless CI runner has no D-Bus session for.
process.env["SECRETS_MASTER_KEY"] = "dGVzdC1tYXN0ZXIta2V5LWZvci11bml0LXRlc3Rz";

beforeEach(() => {
  initTestDb();
  writes.length = 0;
  cleared.length = 0;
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

  it("names the refused key in the data of a host-setting refusal", () => {
    const refusal = new SettingsRefusal("No", "SECRET_KEY");
    expect(settings.errorOf?.(refusal)).toEqual({
      code: "Unauthorized",
      message: "No",
      status: 403,
      data: { key: "SECRET_KEY" }
    });
  });

  it("writes setting rows, invokes clearSecretCache and afterWrite, and lists them", async () => {
    const listed = await client.list(undefined, caller);
    const plain = listed.settings.find((row) => !row.is_secret);
    if (!plain) return;
    await client.update({ settings: { [plain.env_var]: "x1" } }, caller);
    expect(cleared).toEqual([["u1", plain.env_var]]);
    expect(writes).toEqual([plain.env_var]);
    const again = await client.list(undefined, caller);
    expect(again.settings.find((row) => row.env_var === plain.env_var)?.value).toBe("x1");
  });

  it("reads secret presence from host.secretKeys without querying Secret when omitted", async () => {
    const listed = await client.list(undefined, caller);
    const secretRow = listed.settings.find((row) => row.is_secret);
    if (!secretRow) return;
    expect(secretRow.value).toBeNull();

    const withSecretHost = createNodeClient(settings, {
      cloud: false,
      env: () => undefined,
      secretKeys: async () => [secretRow.env_var]
    });
    const withSecret = await withSecretHost.list(undefined, caller);
    expect(withSecret.settings.find((row) => row.env_var === secretRow.env_var)?.value).toBe("****");
  });

  it("hides operator environment secret fallback when host.cloud is true", async () => {
    const listed = await client.list(undefined, caller);
    const secretRow = listed.settings.find((row) => row.is_secret);
    if (!secretRow) return;

    const localEnvClient = createNodeClient(settings, {
      cloud: false,
      env: (name) => (name === secretRow.env_var ? "sk-operator" : undefined)
    });
    expect(
      (await localEnvClient.list(undefined, caller)).settings.find(
        (row) => row.env_var === secretRow.env_var
      )?.value
    ).toBe("****");

    const cloudEnvClient = createNodeClient(settings, {
      cloud: true,
      env: (name) => (name === secretRow.env_var ? "sk-operator" : undefined)
    });
    expect(
      (await cloudEnvClient.list(undefined, caller)).settings.find(
        (row) => row.env_var === secretRow.env_var
      )?.value
    ).toBeNull();

    const cloudUserSecretClient = createNodeClient(settings, {
      cloud: true,
      env: (name) => (name === secretRow.env_var ? "sk-operator" : undefined),
      secretKeys: async () => [secretRow.env_var]
    });
    expect(
      (await cloudUserSecretClient.list(undefined, caller)).settings.find(
        (row) => row.env_var === secretRow.env_var
      )?.value
    ).toBe("****");
  });

  it("provides Node settings host hooks preserving getters and querying Secret", async () => {
    let cloud = false;
    const nodeHost = createNodeSettingsHost({
      get cloud() {
        return cloud;
      },
      env: (name) => (name === "TEST_KEY" ? "from-env" : undefined)
    });
    expect(nodeHost.cloud).toBe(false);
    cloud = true;
    expect(nodeHost.cloud).toBe(true);

    const listed = await client.list(undefined, caller);
    const secretRow = listed.settings.find((row) => row.is_secret);
    if (!secretRow) return;
    await Secret.upsert({ userId: "u1", key: secretRow.env_var, value: "super-secret" });
    const nodeClient = createNodeClient(settings, nodeHost);
    const res = await nodeClient.list(undefined, caller);
    expect(res.settings.find((row) => row.env_var === secretRow.env_var)?.value).toBe("****");
  });

  it("provides Node FolderLockOps for openExclusive, link, readlink, and rmdir", async () => {
    const dir = await mkdtemp(join(tmpdir(), "node-folder-lock-ops-"));
    try {
      const ops = createNodeFolderLockOps();
      const saveHost = createNodeSaveHost();
      expect(saveHost.folderLockOps).toBeDefined();

      const filePath = join(dir, "lock.txt");
      const handle = await ops.openExclusive(filePath);
      await handle.writeFile("owner-1");
      await handle.sync();
      await handle.utimes(new Date(), new Date());
      await handle.close();

      await expect(ops.openExclusive(filePath)).rejects.toMatchObject({ code: "EEXIST" });

      const linkedPath = join(dir, "lock-link.txt");
      await ops.link(filePath, linkedPath);
      expect(await readFile(linkedPath, "utf8")).toBe("owner-1");

      const symPath = join(dir, "sym");
      await symlink(filePath, symPath);
      expect(await ops.readlink(symPath)).toBe(filePath);

      const subDir = join(dir, "legacy-guard");
      await mkdir(subDir);
      await ops.rmdir(subDir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("preserves ES class prototype methods and this binding in createNodeSaveHost and createNodeSettingsHost", async () => {
    class ClassSaveHost {
      #allowed: boolean;
      constructor(allowed: boolean) {
        this.#allowed = allowed;
      }
      allowPublic(): boolean {
        return this.#allowed;
      }
    }

    class ClassSettingsHost {
      #values: Record<string, string>;
      #cloud = false;
      constructor(values: Record<string, string>) {
        this.#values = values;
      }
      get cloud(): boolean {
        return this.#cloud;
      }
      setCloud(next: boolean): void {
        this.#cloud = next;
      }
      env(name: string): string | undefined {
        return this.#values[name];
      }
    }

    const rawSaveHost = new ClassSaveHost(true);
    const saveHost = createNodeSaveHost(rawSaveHost);
    expect(typeof saveHost.allowPublic).toBe("function");
    expect(saveHost.allowPublic?.()).toBe(true);
    expect(saveHost.folderLockOps).toBeDefined();

    const rawSettingsHost = new ClassSettingsHost({ CUSTOM_ENV: "from-class" });
    const settingsHost = createNodeSettingsHost(rawSettingsHost);
    expect(typeof settingsHost.env).toBe("function");
    expect(settingsHost.env("CUSTOM_ENV")).toBe("from-class");
    expect(settingsHost.cloud).toBe(false);
    rawSettingsHost.setCloud(true);
    expect(settingsHost.cloud).toBe(true);
    expect(typeof settingsHost.secretKeys).toBe("function");
    expect(typeof settingsHost.clearSecretCache).toBe("function");
  });
});
