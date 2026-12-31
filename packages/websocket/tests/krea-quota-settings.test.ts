import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMasterKey } from "@nodetool-ai/security";
import {
  DEFAULT_QUOTA_SUBJECT,
  OAuthCredential,
  Prediction,
  Secret,
  clearAllSecretCache,
  getSecret,
  initTestDb,
  providerKeySource,
  setProviderCredentialKeyResolver,
  setQuota
} from "@nodetool-ai/models";
import {
  ProcessingContext,
  clearProviderCredit,
  getProvider,
  getRegisteredProvider,
  registerProvider,
  setAtomicSecretWithSourceLookup,
  setCredentialSourceLookup,
  setExternalMcpResolver,
  unregisterProvider,
  FakeProvider
} from "@nodetool-ai/runtime";
import {
  admitQuota,
  forgetQuota,
  installQuotaLedger
} from "../src/quota-gate.js";
import { toolPermissionCatalog } from "../src/tool-permission-rules.js";
import { settingsRouter } from "../src/trpc/routers/settings.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

const USER_A = "a".repeat(32);
const USER_B = "b".repeat(32);
const USER_C = "c".repeat(32);

const createSettingsCaller = createCallerFactory(settingsRouter);
const settingsFor = (userId: string) =>
  createSettingsCaller({ userId } as unknown as Context);

async function saveKreaOAuth(userId: string, token: string): Promise<void> {
  const now = new Date();
  const future = new Date(now.getTime() + 60 * 60_000).toISOString();
  await OAuthCredential.upsert({
    user_id: userId,
    provider: "krea",
    account_id: `client-${userId.slice(0, 8)}`,
    access_token: token,
    refresh_token: `refresh-${token}`,
    token_type: "Bearer",
    scope: "profile email",
    received_at: now.toISOString(),
    expires_at: future
  });
}

describe("Krea / Krea-account quota attribution, settings catalog, credit isolation, and MCP spend rules", () => {
  beforeEach(() => {
    initTestDb();
    setMasterKey("dGVzdC1tYXN0ZXIta2V5LWZvci11bml0LXRlc3Rz");
    clearAllSecretCache();
    clearProviderCredit();
    vi.stubEnv("NODETOOL_NODE_PROFILE", "full");
    vi.stubEnv("KREA_API_KEY", "");
    vi.stubEnv("KREA_ACCESS_TOKEN", "");
    installQuotaLedger();
    forgetQuota();
  });

  afterEach(() => {
    setProviderCredentialKeyResolver(null);
    setCredentialSourceLookup(null);
    setAtomicSecretWithSourceLookup(null);
    setExternalMcpResolver(null);
    clearAllSecretCache();
    clearProviderCredit();
    forgetQuota();
    vi.unstubAllEnvs();
  });

  describe("F2: Krea and Krea-account quota and ledger billing attribution", () => {
    it("attributes krea_account OAuth runs to user even when a server env API key exists", async () => {
      vi.stubEnv("KREA_API_KEY", "server-krea-key");
      await saveKreaOAuth(USER_A, "user-a-krea-oauth");

      expect(await providerKeySource(USER_A, "krea_account")).toBe("user");
      // Separate API-key provider `krea` still attributes to server env key.
      expect(await providerKeySource(USER_A, "krea")).toBe("server");

      await setQuota(DEFAULT_QUOTA_SUBJECT, { period: "day", mediaUsdLimit: 0.5 }, null);
      await Prediction.create({
        user_id: USER_A,
        provider: "fal_ai",
        model: "flux",
        status: "completed",
        cost: 0.5
      });
      const accountRow = await Prediction.create<Prediction>({
        user_id: USER_A,
        provider: "krea_account",
        model: "krea/krea-3",
        status: "completed",
        cost: 1.0
      });
      expect(accountRow.key_source).toBe("user");
      expect(
        await admitQuota(USER_A, [
          { kind: "media", provider: "krea_account", estimatedUsd: 2.0 }
        ])
      ).toEqual({ allowed: true });
    });

    it("attributes user-stored KREA_API_KEY runs to user", async () => {
      await Secret.upsert({
        userId: USER_A,
        key: "KREA_API_KEY",
        value: "user-a-krea-api-key"
      });

      expect(await providerKeySource(USER_A, "krea")).toBe("user");

      await setQuota(DEFAULT_QUOTA_SUBJECT, { period: "day", mediaUsdLimit: 0.25 }, null);
      const row = await Prediction.create<Prediction>({
        user_id: USER_A,
        provider: "krea",
        model: "krea/krea-3",
        status: "completed",
        cost: 5.0
      });
      expect(row.key_source).toBe("user");
      expect(
        await admitQuota(USER_A, [{ kind: "media", provider: "krea", estimatedUsd: 5.0 }])
      ).toEqual({ allowed: true });
    });

    it("attributes server-env KREA_API_KEY runs to server and enforces media quota", async () => {
      vi.stubEnv("KREA_API_KEY", "server-krea-key");

      expect(await providerKeySource(USER_B, "krea")).toBe("server");

      await setQuota(DEFAULT_QUOTA_SUBJECT, { period: "day", mediaUsdLimit: 1.0 }, null);
      const row = await Prediction.create<Prediction>({
        user_id: USER_B,
        provider: "krea",
        model: "krea/krea-3",
        status: "completed",
        cost: 0.8
      });
      expect(row.key_source).toBe("server");

      const decision = await admitQuota(USER_B, [
        { kind: "media", provider: "krea", estimatedUsd: 0.5 }
      ]);
      expect(decision).toMatchObject({ allowed: false, kind: "media" });
    });

    it("attributes env-only KREA_ACCESS_TOKEN runs to server when no user OAuth row exists (F2)", async () => {
      vi.stubEnv("KREA_ACCESS_TOKEN", "server-env-krea-oauth-token");

      expect(await providerKeySource(USER_B, "krea_account")).toBe("server");

      await setQuota(DEFAULT_QUOTA_SUBJECT, { period: "day", mediaUsdLimit: 1.0 }, null);
      const row = await Prediction.create<Prediction>({
        user_id: USER_B,
        provider: "krea_account",
        model: "krea/krea-3",
        status: "completed",
        cost: 0.8
      });
      expect(row.key_source).toBe("server");

      const decision = await admitQuota(USER_B, [
        { kind: "media", provider: "krea_account", estimatedUsd: 0.5 }
      ]);
      expect(decision).toMatchObject({ allowed: false, kind: "media" });
    });

    it("does not fall back to env KREA_ACCESS_TOKEN when stored Krea OAuth is expired and unrefreshable (F2/F5)", async () => {
      vi.stubEnv("KREA_ACCESS_TOKEN", "server-env-krea-oauth-token");
      const past = new Date(Date.now() - 60 * 60_000).toISOString();
      await OAuthCredential.upsert({
        user_id: USER_A,
        provider: "krea",
        account_id: "expired-env-test",
        access_token: "expired-user-oauth",
        refresh_token: null,
        token_type: "Bearer",
        scope: "profile email",
        received_at: past,
        expires_at: past
      });

      expect(await providerKeySource(USER_A, "krea_account")).toBe("server");
      const catalog = await settingsFor(USER_A).providerCatalog();
      expect(
        catalog.find((entry) => entry.provider === "krea_account")?.configured
      ).toBe(false);
    });

    it("binds Prediction.key_source and provider construction to the same credential snapshot in runGenerationWith (F2)", async () => {
      vi.stubEnv("DUAL_PIN_API_KEY", "server-dual-api-key");
      class PinCapturingProvider extends FakeProvider {
        readonly opts: Record<string, unknown>;
        constructor(opts: Record<string, unknown> = {}) {
          super();
          this.opts = opts;
        }
      }
      registerProvider(
        "dual_pin_test",
        PinCapturingProvider as never,
        {},
        {},
        {
          displayName: "DualPin",
          credentialAlternatives: [["KREA_ACCESS_TOKEN"], ["DUAL_PIN_API_KEY"]]
        }
      );
      try {
        await saveKreaOAuth(USER_A, "user-a-pinned-oauth");
        const ctx = new ProcessingContext({
          jobId: "f2-prediction-pin",
          userId: USER_A,
          secretResolver: (key) => getSecret(key, USER_A)
        });

        let createdRow: Prediction | undefined;
        let usedToken: unknown;

        await ctx.runGenerationWith(
          {
            provider: "dual_pin_test",
            model: "demo",
            capability: "text_to_image",
            params: { prompt: "test" }
          },
          async (provider) => {
            usedToken = (provider as PinCapturingProvider).opts.KREA_ACCESS_TOKEN;
            return new Uint8Array([1, 2, 3]);
          },
          {
            onGenerationAccepted: async () => {
              // Remove OAuth row between snapshot and Prediction.create / getProvider.
              const rows = await OAuthCredential.listForUserAndProvider(
                USER_A,
                "krea"
              );
              for (const row of rows) {
                await row.delete();
              }
              clearAllSecretCache();
              // Even though live OAuth disappeared, the pinned generation scope
              // must keep provider construction on the exact snapshotted token.
              createdRow = await Prediction.create<Prediction>({
                user_id: USER_A,
                provider: "dual_pin_test",
                model: "demo",
                status: "running",
                cost: 0
              });
              return undefined;
            }
          }
        );

        expect(usedToken).toBe("user-a-pinned-oauth");
        expect(createdRow?.provider).toBe("dual_pin_test");
      } finally {
        unregisterProvider("dual_pin_test");
      }
    });

    it("keeps Prediction.key_source as server when user saves KREA_API_KEY after server-key generation snapshot (F2)", async () => {
      vi.stubEnv("KREA_API_KEY", "server-env-krea-key");
      const existingKrea = getRegisteredProvider("krea");
      class KeyCaptureProvider extends FakeProvider {
        readonly opts: Record<string, unknown>;
        constructor(opts: Record<string, unknown> = {}) {
          super();
          this.opts = opts;
        }
      }
      registerProvider(
        "krea",
        KeyCaptureProvider as never,
        existingKrea?.kwargs ?? { KREA_API_KEY: "" },
        existingKrea?.optionalKwargs ?? {},
        existingKrea?.metadata ?? {}
      );
      try {
        const ctx = new ProcessingContext({
          jobId: "f2-server-to-user-race",
          userId: USER_B,
          secretResolver: (key) => getSecret(key, USER_B)
        });
        let createdRow: Prediction | undefined;
        let usedKey: unknown;
        await ctx.runGenerationWith(
          {
            provider: "krea",
            model: "krea/krea-3",
            capability: "text_to_image",
            params: { prompt: "race test" }
          },
          async (provider) => {
            usedKey = (provider as KeyCaptureProvider).opts.KREA_API_KEY;
            return new Uint8Array([1, 2, 3]);
          },
          {
            onGenerationAccepted: async () => {
              // User saves their own KREA_API_KEY AFTER generation started on server key!
              await Secret.upsert({
                userId: USER_B,
                key: "KREA_API_KEY",
                value: "user-b-late-key"
              });
              clearAllSecretCache();
              createdRow = await Prediction.create<Prediction>({
                user_id: USER_B,
                provider: "krea",
                model: "krea/krea-3",
                status: "running",
                cost: 0
              });
              return undefined;
            }
          }
        );
        expect(usedKey).toBe("server-env-krea-key");
        expect(createdRow?.key_source).toBe("server");
      } finally {
        if (existingKrea?.load) {
          const { registerLazyProvider } = await import("@nodetool-ai/runtime");
          registerLazyProvider(
            "krea",
            existingKrea.load,
            existingKrea.kwargs,
            existingKrea.optionalKwargs,
            existingKrea.metadata
          );
        }
      }
    });
  });

  describe("F12: settings.providerCatalog for krea and krea_account", () => {
    it("exposes krea (API key) and krea_account (OAuth) separately", async () => {
      const catalog = await settingsFor(USER_A).providerCatalog();
      const krea = catalog.find((entry) => entry.provider === "krea");
      const kreaAccount = catalog.find(
        (entry) => entry.provider === "krea_account"
      );

      expect(krea).toEqual({
        provider: "krea",
        name: "Krea (API key)",
        configured: false,
        keys: ["KREA_API_KEY"]
      });
      expect(kreaAccount).toEqual({
        provider: "krea_account",
        name: "Krea (your account)",
        configured: false,
        keys: []
      });
    });

    it("reports krea_account configured for OAuth-only without marking krea configured", async () => {
      await saveKreaOAuth(USER_A, "user-a-oauth-only");

      const catalog = await settingsFor(USER_A).providerCatalog();
      expect(catalog.find((entry) => entry.provider === "krea_account")).toEqual({
        provider: "krea_account",
        name: "Krea (your account)",
        configured: true,
        keys: []
      });
      expect(catalog.find((entry) => entry.provider === "krea")).toEqual({
        provider: "krea",
        name: "Krea (API key)",
        configured: false,
        keys: ["KREA_API_KEY"]
      });
    });

    it("reports krea configured for API-key-only without marking krea_account configured", async () => {
      await Secret.upsert({
        userId: USER_B,
        key: "KREA_API_KEY",
        value: "user-b-api-key"
      });

      const catalog = await settingsFor(USER_B).providerCatalog();
      expect(catalog.find((entry) => entry.provider === "krea")).toEqual({
        provider: "krea",
        name: "Krea (API key)",
        configured: true,
        keys: ["KREA_API_KEY"]
      });
      expect(catalog.find((entry) => entry.provider === "krea_account")).toEqual({
        provider: "krea_account",
        name: "Krea (your account)",
        configured: false,
        keys: []
      });
    });

    it("does not double-refresh krea_account after an invalid refresh payload (F5)", async () => {
      const past = new Date(Date.now() - 60 * 60_000).toISOString();
      await OAuthCredential.upsert({
        user_id: USER_A,
        provider: "krea",
        account_id: "invalid-refresh-client",
        access_token: "expired-krea-token",
        refresh_token: "krea-refresh-token",
        token_type: "Bearer",
        scope: "profile email",
        received_at: past,
        expires_at: past
      });

      let tokenRequests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (url.includes("/.well-known/")) {
            return new Response(null, { status: 404 });
          }
          tokenRequests += 1;
          return new Response(
            JSON.stringify({
              access_token: "already-expired-token",
              token_type: "Bearer",
              expires_in: 0
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        })
      );

      try {
        const catalog = await settingsFor(USER_A).providerCatalog();
        expect(
          catalog.find((entry) => entry.provider === "krea_account")?.configured
        ).toBe(false);
        expect(tokenRequests).toBe(1);

        const credits = await settingsFor(USER_A).providerCredits({
          provider: "krea_account"
        });
        expect(credits).toEqual([]);
        expect(tokenRequests).toBe(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe("F1: settings.providerCredits account isolation for krea and krea_account", () => {
    it("reads credential-specific credit accounts so exhausting account A does not affect B or OAuth account C", async () => {
      await Secret.upsert({
        userId: USER_A,
        key: "KREA_API_KEY",
        value: "krea-key-user-a"
      });
      await Secret.upsert({
        userId: USER_B,
        key: "KREA_API_KEY",
        value: "krea-key-user-b"
      });
      await saveKreaOAuth(USER_C, "krea-oauth-user-c");

      const providerA = await getProvider("krea", async (key) =>
        key === "KREA_API_KEY" ? "krea-key-user-a" : null
      );
      providerA.recordCallFailure({
        model: "krea/krea-3",
        operation: "textToImage",
        nodetoolArgs: [],
        error: Object.assign(new Error("Insufficient credits"), { status: 402 }),
        startedAt: Date.now()
      });

      const [creditsA, creditsB, creditsC] = await Promise.all([
        settingsFor(USER_A).providerCredits({ provider: "krea" }),
        settingsFor(USER_B).providerCredits({ provider: "krea" }),
        settingsFor(USER_C).providerCredits({ provider: "krea_account" })
      ]);

      expect(creditsA).toHaveLength(1);
      expect(creditsA[0]?.credit).toMatchObject({
        state: "exhausted",
        source: "call_failure"
      });

      expect(creditsB).toHaveLength(1);
      expect(creditsB[0]?.credit).toBeNull();

      expect(creditsC).toHaveLength(1);
      expect(creditsC[0]?.credit).toBeNull();
    });
  });

  describe("D7: mcp_generation:<server_id> saved tool permission rule", () => {
    it("formats mcp_generation:<server_id> rules cleanly in toolPermissionCatalog", () => {
      const groups = toolPermissionCatalog(new Set(["mcp_generation:kling_ai"]));
      const mediaGroup = groups.find((g) => g.title === "Media generation");
      expect(mediaGroup).toBeDefined();
      expect(mediaGroup?.tools).toContainEqual({
        name: "mcp_generation:kling_ai",
        description:
          'Allow account-billed MCP generation on "kling_ai" without asking in chat.',
        category: "external",
        rule: "always_allow"
      });
      expect(getRegisteredProvider("kling_mcp")?.metadata.connection).toEqual({
        kind: "mcp",
        service: "kling"
      });
    });
  });

  describe("F75: settings.providerCredits includes MCP connection providers", () => {
    it("surfaces kling_mcp account balance in service-native credits without USD currency", async () => {
      const existingKling = getRegisteredProvider("kling_mcp");
      class BalanceKlingProvider extends FakeProvider {
        async getAccountSpendNotice() {
          return {
            service: "Kling AI (your account)",
            accountLabel: "alice@kling.ai",
            requestCount: 1,
            estimate: null,
            balance: { amount: 120, unit: "credits" }
          };
        }
      }
      setExternalMcpResolver((uid) => ({
        servers: async () =>
          uid === USER_A
            ? [
                {
                  id: "kling_ai",
                  name: "Kling AI",
                  transport: "http",
                  url: "https://kling.ai/mcp",
                  authType: "oauth",
                  connected: true,
                  generationEnabled: true
                }
              ]
            : [],
        tools: async () => [],
        call: async () => ({ text: "", isError: false, images: [], links: [] })
      }));
      registerProvider(
        "kling_mcp",
        BalanceKlingProvider as never,
        {},
        {},
        existingKling?.metadata ?? {
          displayName: "Kling AI (your account)",
          connection: { kind: "mcp", service: "kling" }
        }
      );
      try {
        const credits = await settingsFor(USER_A).providerCredits({
          provider: "kling_mcp"
        });
        expect(credits).toEqual([
          {
            provider: "kling_mcp",
            supported: true,
            credit: expect.objectContaining({
              state: "available",
              remaining: 120,
              unit: "credits",
              source: "balance_endpoint",
              summary: "120 credits"
            })
          }
        ]);
        expect(credits[0]?.credit?.currency).toBeUndefined();
      } finally {
        if (existingKling?.load) {
          const { registerLazyProvider } = await import("@nodetool-ai/runtime");
          registerLazyProvider(
            "kling_mcp",
            existingKling.load,
            existingKling.kwargs,
            existingKling.optionalKwargs,
            existingKling.metadata
          );
        }
      }
    });
  });
});
