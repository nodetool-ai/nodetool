import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProcessingContext } from "../../src/context.js";
import {
  setExternalMcpResolver,
  type ExternalMcpServerInfo
} from "../../src/external-mcp-access.js";
import {
  currentBoundProviderCredential,
  getProvider,
  getProviderCredentialGroups,
  getRegisteredProvider,
  hasLiveBearerResolver,
  registerLazyProvider,
  registerProvider,
  resolveActiveProviderCredential,
  resolveCredentialValue,
  unregisterProvider
} from "../../src/providers/builtin-registry.js";
import {
  cachedProviderCredit,
  clearProviderCredit,
  creditAccountKey
} from "../../src/providers/provider-credits.js";
import { setErrorBillingCredential } from "../../src/providers/provider-error.js";
import { isProviderConfigured } from "../../src/providers/provider-registry.js";
import { FakeProvider } from "../../src/providers/fake-provider.js";

class CapturingProvider extends FakeProvider {
  readonly receivedOptions: Record<string, unknown>;
  constructor(options: Record<string, unknown> = {}) {
    super();
    this.receivedOptions = options;
  }
}

describe("Krea / Krea-account registry isolation, MCP connection metadata, F57 and F2", () => {
  const originalRegistrations = new Map<
    string,
    NonNullable<ReturnType<typeof getRegisteredProvider>>
  >();
  const addedProviders = new Set<string>();

  beforeEach(() => {
    clearProviderCredit();
    setExternalMcpResolver(null);
    vi.stubEnv("KREA_ACCESS_TOKEN", "");
    vi.stubEnv("KREA_API_KEY", "");
    vi.stubEnv("PIKA_ACCESS_TOKEN", "");
    vi.stubEnv("RUNWAY_ACCESS_TOKEN", "");
    vi.stubEnv("CODEX_ACCESS_TOKEN", "");
  });

  afterEach(() => {
    setExternalMcpResolver(null);
    for (const id of addedProviders) {
      unregisterProvider(id);
    }
    addedProviders.clear();
    for (const [id, reg] of originalRegistrations.entries()) {
      if (reg.load) {
        registerLazyProvider(
          id,
          reg.load,
          reg.kwargs,
          reg.optionalKwargs,
          reg.metadata
        );
      } else if (reg.cls) {
        registerProvider(
          id,
          reg.cls,
          reg.kwargs,
          reg.optionalKwargs,
          reg.metadata
        );
      }
    }
    originalRegistrations.clear();
    clearProviderCredit();
    vi.unstubAllEnvs();
  });

  function stubProviderClass(providerId: string): void {
    const existing = getRegisteredProvider(providerId);
    if (!existing) {
      throw new Error(`Expected builtin provider "${providerId}" to be registered`);
    }
    if (!originalRegistrations.has(providerId)) {
      originalRegistrations.set(providerId, existing);
    }
    registerProvider(
      providerId,
      CapturingProvider as never,
      existing.kwargs,
      existing.optionalKwargs,
      existing.metadata
    );
  }

  function registerDualTestProvider(providerId = "test_dual_auth"): string {
    addedProviders.add(providerId);
    registerProvider(
      providerId,
      CapturingProvider as never,
      {},
      {},
      {
        displayName: "DualTest",
        credentialAlternatives: [["DUAL_ACCESS_TOKEN"], ["DUAL_API_KEY"]]
      }
    );
    return providerId;
  }

  it("separates krea (API key) and krea_account (OAuth) credential groups and declares MCP connection metadata", () => {
    expect(getProviderCredentialGroups("krea")).toEqual([["KREA_API_KEY"]]);
    expect(getProviderCredentialGroups("krea_account")).toEqual([
      ["KREA_ACCESS_TOKEN"]
    ]);
    expect(getProviderCredentialGroups("openai")).toEqual([["OPENAI_API_KEY"]]);
    expect(getProviderCredentialGroups("pika")).toEqual([["PIKA_ACCESS_TOKEN"]]);
    expect(getProviderCredentialGroups("runway")).toEqual([["RUNWAY_ACCESS_TOKEN"]]);

    expect(getRegisteredProvider("krea")?.metadata.displayName).toBe(
      "Krea (API key)"
    );
    expect(getRegisteredProvider("krea_account")?.metadata.displayName).toBe(
      "Krea (your account)"
    );
    expect(getRegisteredProvider("kling_mcp")?.metadata.connection).toEqual({
      kind: "mcp",
      service: "kling"
    });
    expect(getRegisteredProvider("elevenlabs_mcp")?.metadata.connection).toEqual({
      kind: "mcp",
      service: "elevenlabs"
    });
  });

  it("matches MCP connection providers by exact URL and honors generationEnabled / reconnectRequired", async () => {
    let servers: ExternalMcpServerInfo[] = [
      { id: "kling_ai", name: "Spoofed Kling", transport: "http", url: "https://evil.example/mcp" }
    ];
    setExternalMcpResolver(() => ({
      servers: async () => servers,
      tools: async () => [],
      call: async () => ({ text: "", isError: false, images: [], links: [] })
    }));

    // Spoofed server with matching id but wrong URL must NOT configure kling_mcp.
    expect(await isProviderConfigured("kling_mcp", () => null, "u1")).toBe(false);

    // Exact URL configures kling_mcp.
    servers = [
      {
        id: "my_kling",
        name: "Kling AI",
        transport: "http",
        url: "https://kling.ai/mcp",
        generationEnabled: true,
        reconnectRequired: false
      }
    ];
    expect(await isProviderConfigured("kling_mcp", () => null, "u1")).toBe(true);
    expect(await isProviderConfigured("elevenlabs_mcp", () => null, "u1")).toBe(false);

    // generationEnabled: false hides models while keeping MCP tools connected.
    servers = [{ ...servers[0]!, generationEnabled: false }];
    expect(await isProviderConfigured("kling_mcp", () => null, "u1")).toBe(false);

    // reconnectRequired: true disables generation until reconnected.
    servers = [{ ...servers[0]!, generationEnabled: true, reconnectRequired: true }];
    expect(await isProviderConfigured("kling_mcp", () => null, "u1")).toBe(false);

    // Exact ElevenLabs URL configures elevenlabs_mcp.
    servers = [
      {
        id: "elevenlabs",
        name: "ElevenLabs",
        transport: "http",
        url: "https://api.elevenlabs.io/v1/mcp",
        generationEnabled: true
      }
    ];
    expect(await isProviderConfigured("elevenlabs_mcp", () => null, "u1")).toBe(true);
  });

  it("resolves credentials across krea, krea_account, and credentialAlternatives providers", async () => {
    await expect(
      resolveActiveProviderCredential("krea", async (key) => {
        if (key === "KREA_ACCESS_TOKEN") return "oauth-tok-ignored-for-krea";
        if (key === "KREA_API_KEY") return "api-key-1";
        return null;
      })
    ).resolves.toEqual({ key: "KREA_API_KEY", value: "api-key-1" });

    await expect(
      resolveActiveProviderCredential("krea_account", async (key) => {
        if (key === "KREA_ACCESS_TOKEN") return "oauth-tok-1";
        if (key === "KREA_API_KEY") return "api-key-ignored-for-account";
        return null;
      })
    ).resolves.toEqual({ key: "KREA_ACCESS_TOKEN", value: "oauth-tok-1" });

    const dualId = registerDualTestProvider();
    await expect(
      resolveActiveProviderCredential(dualId, async (key) => {
        if (key === "DUAL_ACCESS_TOKEN") return "dual-oauth";
        if (key === "DUAL_API_KEY") return "dual-key";
        return null;
      })
    ).resolves.toEqual({ key: "DUAL_ACCESS_TOKEN", value: "dual-oauth" });

    await expect(
      resolveActiveProviderCredential(dualId, async (key) =>
        key === "DUAL_API_KEY" ? "dual-key-only" : null
      )
    ).resolves.toEqual({ key: "DUAL_API_KEY", value: "dual-key-only" });
  });

  it("isolates Krea credit exhaustion between distinct API key accounts and krea_account", async () => {
    const providerA = await getProvider("krea", async (key) =>
      key === "KREA_API_KEY" ? "krea-key-account-a" : null
    );
    const providerB = await getProvider("krea", async (key) =>
      key === "KREA_API_KEY" ? "krea-key-account-b" : null
    );
    const oauthProvider = await getProvider("krea_account", async (key) =>
      key === "KREA_ACCESS_TOKEN" ? "krea-oauth-token-a" : null
    );

    const paymentError = Object.assign(new Error("Insufficient credits"), {
      status: 402
    });
    providerA.recordCallFailure({
      model: "krea/krea-3",
      operation: "textToImage",
      nodetoolArgs: [],
      error: paymentError,
      startedAt: Date.now()
    });

    expect(await providerA.creditStatus()).toMatchObject({
      state: "exhausted",
      source: "call_failure"
    });
    expect(await providerB.creditStatus()).toBeNull();
    expect(await oauthProvider.creditStatus()).toBeNull();
    expect(creditAccountKey("krea", "krea-key-account-a")).not.toBe(
      creditAccountKey("krea", "krea-key-account-b")
    );
  });

  it("wires live _resolveAccessToken for Pika, Runway, and krea_account only (never krea API key)", async () => {
    stubProviderClass("pika");
    stubProviderClass("runway");
    stubProviderClass("krea_account");
    stubProviderClass("krea");

    let pikaToken: string | null = "pika-initial";
    const pika = (await getProvider("pika", async (key) =>
      key === "PIKA_ACCESS_TOKEN" ? pikaToken : null
    )) as CapturingProvider;
    expect(hasLiveBearerResolver(pika)).toBe(true);
    const resolvePika = pika.receivedOptions._resolveAccessToken as
      | (() => Promise<string | null>)
      | undefined;
    expect(typeof resolvePika).toBe("function");
    pikaToken = "pika-refreshed";
    await expect(resolvePika?.()).resolves.toBe("pika-refreshed");

    let runwayToken: string | null = "runway-initial";
    const runway = (await getProvider("runway", async (key) =>
      key === "RUNWAY_ACCESS_TOKEN" ? runwayToken : null
    )) as CapturingProvider;
    expect(hasLiveBearerResolver(runway)).toBe(true);
    const resolveRunway = runway.receivedOptions._resolveAccessToken as
      | (() => Promise<string | null>)
      | undefined;
    runwayToken = "runway-refreshed";
    await expect(resolveRunway?.()).resolves.toBe("runway-refreshed");

    let kreaOAuth: string | null = "krea-oauth-1";
    const kreaAccount = (await getProvider("krea_account", async (key) => {
      if (key === "KREA_ACCESS_TOKEN") return kreaOAuth;
      if (key === "KREA_API_KEY") return "krea-api-key-must-never-leak";
      return null;
    })) as CapturingProvider;
    expect(hasLiveBearerResolver(kreaAccount)).toBe(true);
    const resolveKrea = kreaAccount.receivedOptions._resolveAccessToken as
      | (() => Promise<string | null>)
      | undefined;
    kreaOAuth = "krea-oauth-2";
    await expect(resolveKrea?.()).resolves.toBe("krea-oauth-2");
    kreaOAuth = null;
    await expect(resolveKrea?.()).resolves.toBeNull();

    const kreaApiKey = (await getProvider("krea", async (key) =>
      key === "KREA_API_KEY" ? "krea-api-key-only" : null
    )) as CapturingProvider;
    expect(hasLiveBearerResolver(kreaApiKey)).toBe(false);
    expect(kreaApiKey.receivedOptions._resolveAccessToken).toBeUndefined();
  });

  it("rebuilds static-bearer OAuth providers like CodexProvider in ProcessingContext when the bearer rotates (F57)", async () => {
    stubProviderClass("codex");
    stubProviderClass("krea_account");

    let codexToken = "codex-token-v1";
    let kreaToken = "krea-token-v1";
    const ctx = new ProcessingContext({
      jobId: "f57-bearer-rotation",
      userId: "u1",
      secretResolver: async (key) => {
        if (key === "CODEX_ACCESS_TOKEN") return codexToken;
        if (key === "KREA_ACCESS_TOKEN") return kreaToken;
        return null;
      }
    });

    const codex1 = (await ctx.getProvider("codex")) as CapturingProvider;
    expect(hasLiveBearerResolver(codex1)).toBe(false);
    expect(codex1.receivedOptions.CODEX_ACCESS_TOKEN).toBe("codex-token-v1");

    // Same token reuses cached instance.
    expect(await ctx.getProvider("codex")).toBe(codex1);

    // Rotated bearer MUST rebuild CodexProvider because it holds a static bearer snapshot.
    codexToken = "codex-token-v2";
    const codex2 = (await ctx.getProvider("codex")) as CapturingProvider;
    expect(codex2).not.toBe(codex1);
    expect(codex2.receivedOptions.CODEX_ACCESS_TOKEN).toBe("codex-token-v2");

    // Contrast: krea_account has a live _resolveAccessToken resolver and reuses its instance on refresh.
    const krea1 = (await ctx.getProvider("krea_account")) as CapturingProvider;
    expect(hasLiveBearerResolver(krea1)).toBe(true);
    kreaToken = "krea-token-v2";
    const krea2 = (await ctx.getProvider("krea_account")) as CapturingProvider;
    expect(krea2).toBe(krea1);
  });

  it("pins the resolved credential across runGenerationWith accept and getProvider (F2)", async () => {
    stubProviderClass("krea");

    let liveKey = "krea-key-before-flip";
    const ctx = new ProcessingContext({
      jobId: "f2-pin-generation",
      userId: "u1",
      secretResolver: async (key) => (key === "KREA_API_KEY" ? liveKey : null)
    });

    let boundDuringAccept: { key: string; value: string } | undefined;
    let constructedKey: unknown;

    await ctx.runGenerationWith(
      {
        provider: "krea",
        model: "krea/krea-3",
        capability: "text_to_image",
        params: { prompt: "pinned" }
      },
      async (provider) => {
        constructedKey = (provider as CapturingProvider).receivedOptions
          .KREA_API_KEY;
        return new Uint8Array([1, 2, 3]);
      },
      {
        onGenerationAccepted: async () => {
          boundDuringAccept = currentBoundProviderCredential("krea");
          // Flip live secret between acceptance and provider construction!
          liveKey = "krea-key-after-flip";
          return undefined;
        }
      }
    );

    expect(boundDuringAccept).toEqual({
      key: "KREA_API_KEY",
      value: "krea-key-before-flip",
      keySource: "user"
    });
    expect(constructedKey).toBe("krea-key-before-flip");
  });

  it("rebinds the credit account when krea_account OAuth token rotates to a new account on an existing provider (F1)", async () => {
    const tokenA = "krea-oauth-account-a";
    const tokenB = "krea-oauth-account-b";
    let currentToken = tokenA;

    const provider = await getProvider("krea_account", async (key) =>
      key === "KREA_ACCESS_TOKEN" ? currentToken : null
    );

    currentToken = tokenB;

    const seenAuthHeaders: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seenAuthHeaders.push(headers.get("authorization") ?? "");
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          id?: number;
          method?: string;
        };
        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { protocolVersion: "2025-03-26", capabilities: {} }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return new Response(
          JSON.stringify({ error: "Insufficient credits" }),
          { status: 402, headers: { "content-type": "application/json" } }
        );
      })
    );

    try {
      await expect(
        provider.textToImage({
          model: { id: "krea/krea-3", name: "Krea 3", provider: "krea_account" },
          prompt: "a lighthouse"
        })
      ).rejects.toThrow(/402|credit/i);
    } finally {
      vi.unstubAllGlobals();
    }

    expect(seenAuthHeaders.every((header) => header === `Bearer ${tokenB}`)).toBe(
      true
    );
    expect(
      cachedProviderCredit(creditAccountKey("krea_account", tokenB))
    ).toMatchObject({
      state: "exhausted",
      source: "call_failure"
    });
    expect(
      cachedProviderCredit(creditAccountKey("krea_account", tokenA))
    ).toBeUndefined();
  });

  it("blocks fallback in credentialAlternatives and env fallback when stored OAuth requires reauth (F2/F5)", async () => {
    vi.stubEnv("KREA_ACCESS_TOKEN", "server-env-krea-oauth-token");

    const expiredOAuth = async (key: string): Promise<string | null> => {
      if (key === "KREA_ACCESS_TOKEN") return null;
      if (key === "KREA_ACCESS_TOKEN__REAUTH_REQUIRED") return "1";
      return null;
    };

    expect(
      await resolveCredentialValue("KREA_ACCESS_TOKEN", expiredOAuth)
    ).toBeUndefined();
    expect(await isProviderConfigured("krea_account", expiredOAuth)).toBe(false);
    expect(
      await resolveActiveProviderCredential("krea_account", expiredOAuth)
    ).toBeNull();

    // Also verify credentialAlternatives reauth barrier on a dual-auth provider.
    const dualId = registerDualTestProvider();
    const expiredDual = async (key: string): Promise<string | null> => {
      if (key === "DUAL_ACCESS_TOKEN") return null;
      if (key === "DUAL_ACCESS_TOKEN__REAUTH_REQUIRED") return "1";
      if (key === "DUAL_API_KEY") return "dual-api-key-should-not-win";
      return null;
    };
    expect(await isProviderConfigured(dualId, expiredDual)).toBe(false);
    expect(await resolveActiveProviderCredential(dualId, expiredDual)).toBeNull();
    await expect(getProvider(dualId, expiredDual)).rejects.toThrow(
      /sign-in expired/i
    );
  });

  it("attributes a delayed HTTP 402 under account A to A even after overlapping request B completes (F1)", async () => {
    const tokenA = "krea-overlap-account-a";
    const tokenB = "krea-overlap-account-b";
    let currentToken = tokenA;

    const provider = await getProvider("krea_account", async (key) =>
      key === "KREA_ACCESS_TOKEN" ? currentToken : null
    );

    let releaseA402!: () => void;
    let enteredA!: () => void;
    const aStarted = new Promise<void>((resolve) => {
      enteredA = resolve;
    });
    const aGate = new Promise<void>((resolve) => {
      releaseA402 = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          id?: number;
          method?: string;
          params?: { name?: string };
        };
        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { protocolVersion: "2025-03-26", capabilities: {} }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (body.method === "tools/call" && body.params?.name === "generate_image") {
          expect(auth).toBe(`Bearer ${tokenA}`);
          enteredA();
          await aGate;
          return new Response(
            JSON.stringify({ error: "Insufficient credits" }),
            { status: 402, headers: { "content-type": "application/json" } }
          );
        }
        if (body.method === "tools/call" && body.params?.name === "list_models") {
          expect(auth).toBe(`Bearer ${tokenB}`);
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      models: [{ id: "krea/krea-3", name: "Krea 3" }]
                    })
                  }
                ]
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ error: "unexpected" }), {
          status: 500
        });
      })
    );

    try {
      const pendingA = provider.textToImage({
        model: { id: "krea/krea-3", name: "Krea 3", provider: "krea_account" },
        prompt: "delayed call under account A"
      });
      const settledA = pendingA.then(
        () => null,
        (err: unknown) => err
      );
      await aStarted;

      currentToken = tokenB;
      const modelsB = await provider.getAvailableImageModels();
      expect(modelsB.length).toBeGreaterThan(0);

      releaseA402();
      const errA = await settledA;
      expect(errA).toBeInstanceOf(Error);
    } finally {
      vi.unstubAllGlobals();
    }

    expect(
      cachedProviderCredit(creditAccountKey("krea_account", tokenA))
    ).toMatchObject({
      state: "exhausted",
      source: "call_failure"
    });
    expect(
      cachedProviderCredit(creditAccountKey("krea_account", tokenB))
    ).toBeUndefined();
  });

  it("honors setErrorBillingCredential in BaseProvider.recordCallFailure even when the instance was rebound (F1)", async () => {
    const provider = await getProvider("krea", async (key) =>
      key === "KREA_API_KEY" ? "krea-key-b" : null
    );
    const err = Object.assign(new Error("Insufficient credits"), { status: 402 });
    setErrorBillingCredential(err, "krea-key-a");
    provider.recordCallFailure({
      model: "krea/krea-3",
      operation: "textToImage",
      nodetoolArgs: [],
      error: err,
      startedAt: Date.now()
    });
    expect(
      cachedProviderCredit(creditAccountKey("krea", "krea-key-a"))
    ).toMatchObject({
      state: "exhausted",
      source: "call_failure"
    });
    expect(
      cachedProviderCredit(creditAccountKey("krea", "krea-key-b"))
    ).toBeUndefined();
  });

  it("resolves host.io.fetch provider:krea and provider:krea_account auth cleanly (F46)", async () => {
    const seenHeaders: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        seenHeaders.push(new Headers(init?.headers).get("authorization") ?? "");
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      })
    );

    try {
      const apiKeyCtx = new ProcessingContext({
        jobId: "f46-api-key",
        userId: "u1",
        secretResolver: async (key) =>
          key === "KREA_API_KEY" ? "krea-api-only-key" : null
      });
      const res = await apiKeyCtx.host.io.fetch("https://api.krea.ai/v1/test", {
        auth: "provider:krea"
      });
      expect(res.status).toBe(200);
      expect(seenHeaders).toEqual(["Bearer krea-api-only-key"]);

      const expiredOAuthCtx = new ProcessingContext({
        jobId: "f46-expired-oauth",
        userId: "u1",
        secretResolver: async (key) => {
          if (key === "KREA_ACCESS_TOKEN") return null;
          if (key === "KREA_ACCESS_TOKEN__REAUTH_REQUIRED") return "1";
          if (key === "KREA_API_KEY") return "krea-api-key-should-not-win";
          return null;
        }
      });
      await expect(
        expiredOAuthCtx.host.io.fetch("https://api.krea.ai/v1/test", {
          auth: "provider:krea_account"
        })
      ).rejects.toThrow(/no configured credential/i);
      expect(seenHeaders).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reads the new account's creditStatus immediately after switching krea_account OAuth accounts (F1)", async () => {
    const tokenA = "krea-credit-status-account-a";
    const tokenB = "krea-credit-status-account-b";
    let currentToken = tokenA;

    const ctx = new ProcessingContext({
      jobId: "f1-credit-status-switch",
      userId: "u1",
      secretResolver: async (key) =>
        key === "KREA_ACCESS_TOKEN" ? currentToken : null
    });

    const providerA = await ctx.getProvider("krea_account");
    providerA.recordCallFailure({
      model: "krea/krea-3",
      operation: "textToImage",
      nodetoolArgs: [],
      error: Object.assign(new Error("Insufficient credits"), { status: 402 }),
      startedAt: Date.now()
    });

    expect(await providerA.creditStatus()).toMatchObject({
      state: "exhausted",
      source: "call_failure"
    });

    currentToken = tokenB;
    const providerB = await ctx.getProvider("krea_account");
    expect(await providerB.creditStatus()).toBeNull();
    expect(await providerA.creditStatus()).toBeNull();
    expect(
      cachedProviderCredit(creditAccountKey("krea_account", tokenA))
    ).toMatchObject({
      state: "exhausted",
      source: "call_failure"
    });
    expect(
      cachedProviderCredit(creditAccountKey("krea_account", tokenB))
    ).toBeUndefined();
  });
});
