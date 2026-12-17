import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (orig) => ({
  ...(await orig<typeof import("node:child_process")>()),
  execFile: execFileMock
}));
import { setMasterKey } from "@nodetool-ai/security";
import { isCloudProfileActive } from "@nodetool-ai/protocol";
import { isCloudProfileEnv, registerUserCredentialKey } from "@nodetool-ai/config";
import { initTestDb } from "../src/db.js";
import { Secret } from "../src/secret.js";
import { Setting } from "../src/setting.js";
import {
  getSecret,
  getSecretRequired,
  hasSecret,
  getSecretSync,
  clearSecretCache,
  clearAllSecretCache
} from "../src/secret-helper.js";

const TEST_MASTER_KEY = "dGVzdC1tYXN0ZXIta2V5LWZvci11bml0LXRlc3Rz";

function setup() {
  initTestDb();
  setMasterKey(TEST_MASTER_KEY);
  clearAllSecretCache();
}

describe("secret-helper", () => {
  beforeEach(setup);
  afterEach(() => {
    delete process.env.TEST_ENV_SECRET;
    delete process.env.SUPABASE_URL;
    clearAllSecretCache();
  });

  describe("getSecret", () => {
    it("returns env value when DB has no row", async () => {
      process.env.TEST_ENV_SECRET = "from-env";
      expect(await getSecret("TEST_ENV_SECRET", "user-1")).toBe("from-env");
    });

    describe("provider credentials on the cloud profile", () => {
      const KEY = "LEAK_TEST_PROVIDER_API_KEY";
      beforeEach(() => {
        registerUserCredentialKey(KEY);
        process.env[KEY] = "server-key";
      });
      afterEach(() => {
        delete process.env[KEY];
        delete process.env.NODETOOL_NODE_PROFILE;
      });

      it("withholds the server's key from a user who saved none", async () => {
        process.env.NODETOOL_NODE_PROFILE = "cloud";
        expect(await getSecret(KEY, "user-1")).toBeNull();
        expect(await hasSecret(KEY, "user-1")).toBe(false);
      });

      it("still serves the user's own saved key", async () => {
        process.env.NODETOOL_NODE_PROFILE = "cloud";
        await Secret.upsert({ userId: "user-1", key: KEY, value: "user-key" });
        expect(await getSecret(KEY, "user-1")).toBe("user-key");
      });

      it("falls back to the server's key off the cloud profile", async () => {
        process.env.NODETOOL_NODE_PROFILE = "full";
        expect(await getSecret(KEY, "user-1")).toBe("server-key");
      });

      it("keeps the environment fallback for keys nothing registered", async () => {
        process.env.NODETOOL_NODE_PROFILE = "cloud";
        process.env.TEST_ENV_SECRET = "from-env";
        expect(await getSecret("TEST_ENV_SECRET", "user-1")).toBe("from-env");
      });

      it("detects the cloud profile exactly as the protocol does", () => {
        for (const [profile, env] of [
          [undefined, undefined],
          [undefined, "production"],
          ["cloud", undefined],
          ["full", "production"],
          ["", "production"],
          ["other", undefined]
        ] as const) {
          expect(
            isCloudProfileEnv({ NODETOOL_NODE_PROFILE: profile, NODETOOL_ENV: env })
          ).toBe(isCloudProfileActive(profile, env));
        }
      });
    });

    describe("program paths on a shared server", () => {
      const KEY = "CLAUDE_CLI_PATH";
      const DEPLOYMENT = [
        "NODETOOL_NODE_PROFILE",
        "NODETOOL_ENV",
        "OIDC_ISSUER",
        "OIDC_CLIENT_ID",
        "SUPABASE_KEY",
        KEY
      ];
      const saved: Record<string, string | undefined> = {};
      beforeEach(async () => {
        for (const name of DEPLOYMENT) {
          saved[name] = process.env[name];
          delete process.env[name];
        }
        process.env.NODETOOL_NODE_PROFILE = "full";
        await Setting.upsert({ userId: "user-1", key: KEY, value: "/home/u/claude" });
      });
      afterEach(() => {
        for (const name of DEPLOYMENT) {
          if (saved[name] === undefined) delete process.env[name];
          else process.env[name] = saved[name];
        }
      });

      it("serves the user's own path on a single-user install", async () => {
        expect(await getSecret(KEY, "user-1")).toBe("/home/u/claude");
        expect(await hasSecret(KEY, "user-1")).toBe(true);
      });

      it("reads only the environment on the cloud profile", async () => {
        process.env.NODETOOL_NODE_PROFILE = "cloud";
        await Secret.upsert({ userId: "user-1", key: KEY, value: "/home/u/other" });
        expect(await getSecret(KEY, "user-1")).toBeNull();
        expect(await hasSecret(KEY, "user-1")).toBe(false);
        process.env[KEY] = "/usr/local/bin/claude";
        expect(await getSecret(KEY, "user-1")).toBe("/usr/local/bin/claude");
      });

      it("reads only the environment when auth is enforced", async () => {
        process.env.OIDC_ISSUER = "https://sso.example";
        process.env.OIDC_CLIENT_ID = "nodetool";
        expect(await getSecret(KEY, "user-1")).toBeNull();
        process.env[KEY] = "/usr/local/bin/claude";
        expect(await getSecret(KEY, "user-1")).toBe("/usr/local/bin/claude");
      });

      it("keeps the user's value for a setting that names no program", async () => {
        process.env.NODETOOL_NODE_PROFILE = "cloud";
        await Setting.upsert({
          userId: "user-1",
          key: "AUTOSAVE_INTERVAL_MINUTES",
          value: "3"
        });
        expect(await getSecret("AUTOSAVE_INTERVAL_MINUTES", "user-1")).toBe("3");
      });
    });

    describe("local service addresses on the cloud profile", () => {
      const KEYS = ["COMFY_SERVER_URL", "COMFY_TARGET", "OLLAMA_API_URL"];
      const saved: Record<string, string | undefined> = {};
      beforeEach(async () => {
        for (const name of ["NODETOOL_NODE_PROFILE", "NODETOOL_ENV", ...KEYS]) {
          saved[name] = process.env[name];
          delete process.env[name];
        }
        await Setting.upsert({ userId: "user-1", key: "COMFY_SERVER_URL", value: "http://10.0.0.5:8188" });
        await Setting.upsert({ userId: "user-1", key: "COMFY_TARGET", value: "server" });
        await Setting.upsert({ userId: "user-1", key: "OLLAMA_API_URL", value: "http://10.0.0.5:11434" });
      });
      afterEach(() => {
        for (const [name, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      });

      it("serves the user's address on a single-user install", async () => {
        process.env.NODETOOL_NODE_PROFILE = "full";
        expect(await getSecret("COMFY_SERVER_URL", "user-1")).toBe("http://10.0.0.5:8188");
        expect(await getSecret("COMFY_TARGET", "user-1")).toBe("server");
      });

      it("never reads a saved address on the cloud profile", async () => {
        process.env.NODETOOL_NODE_PROFILE = "cloud";
        for (const key of KEYS) {
          expect(await getSecret(key, "user-1")).toBeNull();
          expect(await hasSecret(key, "user-1")).toBe(false);
        }
        process.env.COMFY_TARGET = "cloud";
        expect(await getSecret("COMFY_TARGET", "user-1")).toBe("cloud");
      });
    });

    it("returns default when neither DB nor env has it", async () => {
      expect(await getSecret("MISSING_KEY", "user-1", "fallback")).toBe(
        "fallback"
      );
    });

    it("returns null when absent everywhere", async () => {
      expect(await getSecret("MISSING_KEY", "user-1")).toBeNull();
    });

    it("reads from DB when row exists for userId", async () => {
      await Secret.upsert({
        userId: "user-1",
        key: "DB_KEY",
        value: "db-value"
      });
      expect(await getSecret("DB_KEY", "user-1")).toBe("db-value");
    });

    it("reads a non-secret setting saved by the Settings UI (LLAMA_CPP_URL)", async () => {
      await Setting.upsert({
        userId: "user-1",
        key: "LLAMA_CPP_URL",
        value: "http://127.0.0.1:8080"
      });
      expect(await getSecret("LLAMA_CPP_URL", "user-1")).toBe(
        "http://127.0.0.1:8080"
      );
    });

    it("setting takes precedence over env var; secret over setting", async () => {
      process.env.TEST_ENV_SECRET = "from-env";
      await Setting.upsert({
        userId: "user-1",
        key: "TEST_ENV_SECRET",
        value: "from-setting"
      });
      expect(await getSecret("TEST_ENV_SECRET", "user-1")).toBe("from-setting");
      clearAllSecretCache();
      await Secret.upsert({
        userId: "user-1",
        key: "TEST_ENV_SECRET",
        value: "from-secret"
      });
      expect(await getSecret("TEST_ENV_SECRET", "user-1")).toBe("from-secret");
    });

    it("DB row takes precedence over env var", async () => {
      process.env.DB_KEY = "env-wins-not";
      await Secret.upsert({
        userId: "user-1",
        key: "DB_KEY",
        value: "db-wins"
      });
      expect(await getSecret("DB_KEY", "user-1")).toBe("db-wins");
      delete process.env.DB_KEY;
    });

    it("caches DB lookups", async () => {
      await Secret.upsert({
        userId: "user-1",
        key: "CACHED",
        value: "v1"
      });
      expect(await getSecret("CACHED", "user-1")).toBe("v1");
      await Secret.deleteSecret("user-1", "CACHED");
      // still cached
      expect(await getSecret("CACHED", "user-1")).toBe("v1");
      clearSecretCache("user-1", "CACHED");
      expect(await getSecret("CACHED", "user-1")).toBeNull();
    });

    it("forces env priority for Supabase keys", async () => {
      process.env.SUPABASE_URL = "https://env.supabase.co";
      await Secret.upsert({
        userId: "user-1",
        key: "SUPABASE_URL",
        value: "https://db.supabase.co"
      });
      expect(await getSecret("SUPABASE_URL", "user-1")).toBe(
        "https://env.supabase.co"
      );
    });

    it("skips DB lookup when userId is not provided", async () => {
      await Secret.upsert({
        userId: "user-1",
        key: "DB_ONLY",
        value: "db-value"
      });
      expect(await getSecret("DB_ONLY")).toBeNull();
    });
  });

  describe("getSecretRequired", () => {
    it("returns value when found", async () => {
      process.env.REQ_KEY = "present";
      expect(await getSecretRequired("REQ_KEY", "user-1")).toBe("present");
      delete process.env.REQ_KEY;
    });

    it("throws when missing", async () => {
      await expect(getSecretRequired("NOPE", "user-1")).rejects.toThrow(
        /Required secret 'NOPE'/
      );
    });
  });

  describe("hasSecret", () => {
    it("returns true for env value", async () => {
      process.env.HAS_ENV = "x";
      expect(await hasSecret("HAS_ENV", "user-1")).toBe(true);
      delete process.env.HAS_ENV;
    });

    it("returns true for DB value", async () => {
      await Secret.upsert({
        userId: "user-1",
        key: "HAS_DB",
        value: "x"
      });
      expect(await hasSecret("HAS_DB", "user-1")).toBe(true);
    });

    it("returns false when absent", async () => {
      expect(await hasSecret("NOPE", "user-1")).toBe(false);
    });
  });

  describe("getSecretSync", () => {
    it("reads env only", () => {
      process.env.SYNC_KEY = "sync-val";
      expect(getSecretSync("SYNC_KEY")).toBe("sync-val");
      delete process.env.SYNC_KEY;
    });

    it("returns default when env missing", () => {
      expect(getSecretSync("MISSING", "d")).toBe("d");
      expect(getSecretSync("MISSING")).toBeNull();
    });
  });

  describe("1Password references", () => {
    const REF = "op://Dev/OpenAI/credential";

    beforeEach(() => {
      execFileMock.mockReset();
      execFileMock.mockImplementation(
        (
          _bin: string,
          args: string[],
          _opts: unknown,
          cb: (e: Error | null, out: string, err: string) => void
        ) => {
          cb(null, `resolved:${args[2]}`, "");
        }
      );
    });
    afterEach(() => {
      delete process.env.SUPABASE_KEY;
      delete process.env.NODETOOL_1PASSWORD_USER_REFERENCES;
    });

    function sharedDeployment(): void {
      process.env.SUPABASE_URL = "https://x.supabase.co";
      process.env.SUPABASE_KEY = "anon";
    }

    it("resolves a reference in the environment", async () => {
      process.env.TEST_ENV_SECRET = REF;
      expect(await getSecret("TEST_ENV_SECRET", "user-1")).toBe(
        `resolved:${REF}`
      );
    });

    it("resolves an environment reference on a shared deployment", async () => {
      sharedDeployment();
      process.env.TEST_ENV_SECRET = REF;
      expect(await getSecret("TEST_ENV_SECRET", "user-1")).toBe(
        `resolved:${REF}`
      );
    });

    it("resolves a stored reference on a local install", async () => {
      await Secret.upsert({ userId: "user-1", key: "DB_KEY", value: REF });
      expect(await getSecret("DB_KEY", "user-1")).toBe(`resolved:${REF}`);
      // A cache hit resolves again through the 1Password cache.
      expect(await getSecret("DB_KEY", "user-1")).toBe(`resolved:${REF}`);
      expect(execFileMock).toHaveBeenCalledTimes(1);
    });

    it("resolves a reference saved as a setting", async () => {
      await Setting.upsert({ userId: "user-1", key: "LLAMA_CPP_URL", value: REF });
      expect(await getSecret("LLAMA_CPP_URL", "user-1")).toBe(
        `resolved:${REF}`
      );
    });

    it("refuses a stored reference on a shared deployment", async () => {
      sharedDeployment();
      await Secret.upsert({ userId: "user-1", key: "DB_KEY", value: REF });
      expect(await hasSecret("DB_KEY", "user-1")).toBe(false);
      expect(await getSecret("DB_KEY", "user-1")).toBeNull();
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it("resolves stored references on a shared deployment when the operator opts in", async () => {
      sharedDeployment();
      process.env.NODETOOL_1PASSWORD_USER_REFERENCES = "true";
      await Secret.upsert({ userId: "user-1", key: "DB_KEY", value: REF });
      expect(await getSecret("DB_KEY", "user-1")).toBe(`resolved:${REF}`);
    });

    it("Secret.getResolvedValue resolves while getDecryptedValue keeps the reference", async () => {
      await Secret.upsert({ userId: "user-1", key: "DB_KEY", value: REF });
      const row = await Secret.find("user-1", "DB_KEY");
      expect(await row?.getDecryptedValue()).toBe(REF);
      expect(await row?.getResolvedValue()).toBe(`resolved:${REF}`);
    });

    it("reads as null when 1Password cannot be read", async () => {
      execFileMock.mockImplementation(
        (
          _bin: string,
          _args: string[],
          _opts: unknown,
          cb: (e: Error | null, out: string, err: string) => void
        ) => {
          cb(new Error("exit 1"), "", "not signed in");
        }
      );
      process.env.TEST_ENV_SECRET = REF;
      expect(await getSecret("TEST_ENV_SECRET", "user-1")).toBeNull();
    });
  });
});
