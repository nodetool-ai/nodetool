/**
 * Tests for src/providers.ts
 * Provider factory: availableProviders, DEFAULT_MODELS, KNOWN_PROVIDERS, createProvider, WebSocketProvider.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const executionHost = vi.hoisted(() => ({ initialize: vi.fn(async (_entryUrl: string): Promise<void> => {}) }));
vi.mock("@nodetool-ai/pack-manager", () => ({ initializeInstalledExecutionHost: executionHost.initialize }));

// ─── Mocks ────────────────────────────────────────────────────────────────────

vi.mock("@nodetool-ai/node-catalog", () => ({
  importPack: vi.fn(async (pack: string) => pack === "whisper-cpp"
    ? { registerWhisperCppProviders: vi.fn() }
    : { registerTransformersJsProvider: vi.fn() }),
  MissingPackError: class extends Error {}
}));

const settingFind = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<{ getValue: () => unknown } | null>>(async () => null));

vi.mock("@nodetool-ai/models", () => ({
  getSecret: vi.fn(async (key: string) => process.env[key] ?? null),
  Setting: { find: settingFind }
}));

// The CLI provider factory delegates construction and credential wiring to the
// runtime provider registry. The mock below stands in for that registry: a
// fixed set of registered ids, their secret-key names, and a FakeProvider that
// records the id it was built for.
vi.mock("@nodetool-ai/runtime", () => {
  class FakeProvider {
    constructor(public readonly id: string = "fake") {}
    getCapabilities() {
      return ["text_generation", "image_generation"];
    }
    async getAvailableLanguageModels() {
      return [{ id: `${this.id}-chat`, name: "Chat", provider: this.id }];
    }
    async getAvailableImageModels() {
      return [
        {
          id: `${this.id}-image`,
          name: "Image",
          provider: this.id,
          supportedTasks: ["text_to_image"],
          aspectRatios: ["1:1"]
        }
      ];
    }
    async getAvailableTTSModels() {
      return [];
    }
    async getAvailableASRModels() {
      return [];
    }
    async getAvailableVideoModels() {
      return [];
    }
    async getAvailableEmbeddingModels() {
      return [];
    }
    async hasToolSupport() {
      return true;
    }
    async generateMessage() {
      return { role: "assistant", content: "" };
    }
    async *generateMessages() {
      yield { type: "chunk", content: "hello" };
    }
  }

  const SECRET_KEYS: Record<string, string | null> = {
    anthropic: "ANTHROPIC_API_KEY",
    openai: "OPENAI_API_KEY",
    gemini: "GEMINI_API_KEY",
    xai: "XAI_API_KEY",
    groq: "GROQ_API_KEY",
    mistral: "MISTRAL_API_KEY",
    deepseek: "DEEPSEEK_API_KEY",
    moonshot: "KIMI_API_KEY",
    sarvam: "SARVAM_API_KEY",
    minimax: "MINIMAX_API_KEY",
    zai: "ZAI_API_KEY",
    cerebras: "CEREBRAS_API_KEY",
    gmi: "GMI_API_KEY",
    alibaba: "DASHSCOPE_API_KEY",
    together: "TOGETHER_API_KEY",
    openrouter: "OPENROUTER_API_KEY",
    requesty: "REQUESTY_API_KEY",
    opper: "OPPER_API_KEY",
    cheaperinference: "CHEAPER_INFERENCE_API_KEY",
    api_route: "API_ROUTE_API_KEY",
    runcrate: "RUNCRATE_API_KEY",
    standardcompute: "STANDARDCOMPUTE_API_KEY",
    uberllm: "UBERLLM_API_KEY",
    morse: "MORSE_API_KEY",
    atlara: "ATLARA_API_KEY",
    bf16: "BF16_API_KEY",
    kunavo: "KUNAVO_API_KEY",
    trustedrouter: "TRUSTEDROUTER_API_KEY",
    aigrow: "AIGROW_API_KEY",
    sidehop: "SIDEHOP_API_KEY",
    quicksilverpro: "QUICKSILVERPRO_API_KEY",
    huggingface: "HF_TOKEN",
    replicate: "REPLICATE_API_TOKEN",
    kie: "KIE_API_KEY",
    aki: "AKI_API_KEY",
    ollama: null,
    lmstudio: null
  };
  // Mutable so registerProvider() (used by the lazy Python-bridge path for mlx)
  // can add ids at runtime, mirroring the real registry.
  const REGISTERED = new Set(Object.keys(SECRET_KEYS));

  class FakePythonBridge {
    close = vi.fn();
    async connect() {}
    async listProviders() {
      return [{ id: "mlx" }];
    }
  }

  return {
    BaseProvider: FakeProvider,
    FakeProvider,
    PythonProvider: class FakePythonProvider extends FakeProvider {
      constructor(opts: { _id: string }) {
        super(opts._id);
      }
    },
    createPythonBridge: vi.fn(() => new FakePythonBridge()),
    registerProvider: vi.fn((id: string) => {
      REGISTERED.add(id);
      if (!(id in SECRET_KEYS)) SECRET_KEYS[id] = null;
    }),
    unregisterProvider: vi.fn((id: string) => REGISTERED.delete(id)),
    syncCustomProviders: vi.fn(),
    listRegisteredProviderIds: vi.fn(() => Array.from(REGISTERED)),
    getProviderSecretKey: vi.fn((id: string) => SECRET_KEYS[id] ?? null),
    isProviderConfigured: vi.fn(async (id: string) => {
      const key = SECRET_KEYS[id];
      return key == null ? true : Boolean(process.env[key]);
    }),
    getProvider: vi.fn(async (id: string) => {
      if (!REGISTERED.has(id)) {
        throw new Error(`No provider registered for "${id}"`);
      }
      // Mirror the real providers that enforce their key in the constructor
      // (e.g. OpenRouter throws "OPENROUTER_API_KEY is required").
      const key = SECRET_KEYS[id];
      if (key != null && !process.env[key]) {
        throw new Error(`${key} is required`);
      }
      return new FakeProvider(id);
    })
  };
});

// MLX is gated on Apple Silicon. Pin the platform per test so assertions about
// the local-provider list are deterministic regardless of the host machine.
function stubPlatform(platform: NodeJS.Platform, arch: string) {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  Object.defineProperty(process, "arch", { value: arch, configurable: true });
}
const REAL_PLATFORM = process.platform;
const REAL_ARCH = process.arch;
function restorePlatform() {
  Object.defineProperty(process, "platform", { value: REAL_PLATFORM, configurable: true });
  Object.defineProperty(process, "arch", { value: REAL_ARCH, configurable: true });
}

// ─── availableProviders ───────────────────────────────────────────────────────

// Every hosted-provider secret key the CLI knows about. Cleared before each
// test so the host environment can't leak a key (e.g. XAI_API_KEY) into the
// deterministic assertions.
const ALL_HOSTED_KEYS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "XAI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "DEEPSEEK_API_KEY",
  "KIMI_API_KEY",
  "MINIMAX_API_KEY",
  "ZAI_API_KEY",
  "CEREBRAS_API_KEY",
  "DASHSCOPE_API_KEY",
  "TOGETHER_API_KEY",
  "OPENROUTER_API_KEY",
  "REQUESTY_API_KEY",
  "OPPER_API_KEY",
  "CHEAPER_INFERENCE_API_KEY",
  "RUNCRATE_API_KEY",
  "STANDARDCOMPUTE_API_KEY",
  "UBERLLM_API_KEY",
  "MORSE_API_KEY",
  "ATLARA_API_KEY",
  "BF16_API_KEY",
  "KUNAVO_API_KEY",
  "TRUSTEDROUTER_API_KEY",
  "AIGROW_API_KEY",
  "SIDEHOP_API_KEY",
  "QUICKSILVERPRO_API_KEY",
  "HF_TOKEN",
  "REPLICATE_API_TOKEN",
  "KIE_API_KEY",
  "AKI_API_KEY"
];

describe("availableProviders", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    for (const key of ALL_HOSTED_KEYS) vi.stubEnv(key, "");
    // Default to a non-Apple-Silicon host so mlx is excluded; the mlx-specific
    // assertions below opt into Apple Silicon explicitly.
    stubPlatform("linux", "x64");
  });
  afterEach(restorePlatform);

  it("returns only local providers when no API keys are set", async () => {
    const { availableProviders } = await import("../src/index.js");
    expect(availableProviders()).toEqual([
      "claude_agent_sdk",
      "lmstudio",
      "ollama"
    ]);
  });

  it("includes anthropic when ANTHROPIC_API_KEY is set", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const { availableProviders } = await import("../src/index.js");
    const providers = availableProviders();
    expect(providers).toContain("anthropic");
    expect(providers).toContain("ollama");
  });

  it("includes openai when OPENAI_API_KEY is set", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    const { availableProviders } = await import("../src/index.js");
    const providers = availableProviders();
    expect(providers).toContain("openai");
  });

  it("includes newly-added providers when their keys are set", async () => {
    vi.stubEnv("XAI_API_KEY", "x");
    vi.stubEnv("DEEPSEEK_API_KEY", "d");
    vi.stubEnv("CEREBRAS_API_KEY", "c");
    vi.stubEnv("TOGETHER_API_KEY", "t");
    vi.stubEnv("OPENROUTER_API_KEY", "o");
    const { availableProviders } = await import("../src/index.js");
    const providers = availableProviders();
    expect(providers).toContain("xai");
    expect(providers).toContain("deepseek");
    expect(providers).toContain("cerebras");
    expect(providers).toContain("together");
    expect(providers).toContain("openrouter");
  });

  it("ollama is always last in the list", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "a");
    vi.stubEnv("OPENAI_API_KEY", "b");
    const { availableProviders } = await import("../src/index.js");
    const providers = availableProviders();
    expect(providers[providers.length - 1]).toBe("ollama");
  });

  it("always includes local providers and any configured env-backed providers", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-anthropic");
    vi.stubEnv("GEMINI_API_KEY", "test-gemini");
    const { availableProviders } = await import("../src/index.js");
    expect(availableProviders()).toEqual([
      "anthropic",
      "gemini",
      "claude_agent_sdk",
      "lmstudio",
      "ollama"
    ]);
  });

  it("includes mlx on Apple Silicon", async () => {
    stubPlatform("darwin", "arm64");
    const { availableProviders } = await import("../src/index.js");
    expect(availableProviders()).toContain("mlx");
  });

  it("excludes mlx on non-Apple-Silicon hosts", async () => {
    stubPlatform("darwin", "x64");
    const { availableProviders } = await import("../src/index.js");
    expect(availableProviders()).not.toContain("mlx");
  });
});

// ─── KNOWN_PROVIDERS ──────────────────────────────────────────────────────────

describe("KNOWN_PROVIDERS", () => {
  it("includes all expected provider names", async () => {
    vi.resetModules();
    const { KNOWN_PROVIDERS } = await import("../src/index.js");
    const expected = [
      "anthropic",
      "openai",
      "ollama",
      "gemini",
      "mistral",
      "groq",
      "moonshot",
      "sarvam",
      "xai",
      "deepseek",
      "minimax",
      "cerebras",
      "gmi",
      "alibaba",
      "together",
      "openrouter",
      "requesty",
      "opper",
      "cheaperinference",
      "api_route",
      "runcrate",
      "standardcompute",
      "uberllm",
      "morse",
      "atlara",
      "bf16",
      "kunavo",
      "trustedrouter",
      "aigrow",
      "sidehop",
      "quicksilverpro",
      "huggingface",
      "replicate",
      "kie",
      "aki",
      "lmstudio"
    ];
    for (const p of expected) {
      expect(KNOWN_PROVIDERS).toContain(p);
    }
  });
});

// ─── DEFAULT_MODELS ───────────────────────────────────────────────────────────

describe("DEFAULT_MODELS", () => {
  it("maps each known provider to a model string", async () => {
    vi.resetModules();
    const { DEFAULT_MODELS, KNOWN_PROVIDERS } =
      await import("../src/index.js");
    for (const p of KNOWN_PROVIDERS) {
      expect(typeof DEFAULT_MODELS[p]).toBe("string");
      expect(DEFAULT_MODELS[p]!.length).toBeGreaterThan(0);
    }
  });

  it("uses gpt-4o for openai", async () => {
    vi.resetModules();
    const { DEFAULT_MODELS } = await import("../src/index.js");
    expect(DEFAULT_MODELS["openai"]).toBe("gpt-5.4");
  });

  it("uses a claude model for anthropic", async () => {
    vi.resetModules();
    const { DEFAULT_MODELS } = await import("../src/index.js");
    expect(DEFAULT_MODELS["anthropic"]).toMatch(/claude/);
  });

  it("defaultModelFor matches provider ids case-insensitively", async () => {
    vi.resetModules();
    const { defaultModelFor } = await import("../src/index.js");
    expect(defaultModelFor("OPENAI")).toBe("gpt-5.4");
    expect(defaultModelFor("Anthropic")).toBe("claude-sonnet-4-6");
    expect(defaultModelFor("unknown-provider")).toBeUndefined();
  });
});

// ─── createProvider ───────────────────────────────────────────────────────────

describe("createProvider", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });

  it("creates an AnthropicProvider for 'anthropic'", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-anthropic");
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("anthropic");
    // The fake provider sets id in constructor
    expect((provider as unknown as { id: string }).id).toBe("anthropic");
  });

  it("creates an OpenAIProvider for 'openai'", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-openai");
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("openai");
    expect((provider as unknown as { id: string }).id).toBe("openai");
  });

  it("creates an OllamaProvider for 'ollama'", async () => {
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("ollama");
    expect((provider as unknown as { id: string }).id).toBe("ollama");
  });

  it("creates a GeminiProvider for 'gemini'", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-gemini");
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("gemini");
    expect((provider as unknown as { id: string }).id).toBe("gemini");
  });

  it("creates a MistralProvider for 'mistral'", async () => {
    vi.stubEnv("MISTRAL_API_KEY", "test-mistral");
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("mistral");
    expect((provider as unknown as { id: string }).id).toBe("mistral");
  });

  it("creates a GroqProvider for 'groq'", async () => {
    vi.stubEnv("GROQ_API_KEY", "test-groq");
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("groq");
    expect((provider as unknown as { id: string }).id).toBe("groq");
  });

  it("creates a MoonshotProvider for 'moonshot'", async () => {
    vi.stubEnv("KIMI_API_KEY", "test-moonshot");
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("moonshot");
    expect((provider as unknown as { id: string }).id).toBe("moonshot");
  });

  it("falls back to OllamaProvider for an unknown provider id", async () => {
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("unknown-provider");
    expect((provider as unknown as { id: string }).id).toBe("ollama");
  });

  it("rejects unknown ids when strict provider resolution is requested", async () => {
    const { createProviderStrict } = await import("../src/index.js");
    await expect(createProviderStrict("unknown-provider")).rejects.toThrow(
      'Unknown provider "unknown-provider"'
    );
  });

  it("is case-insensitive for provider id", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-openai");
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("OPENAI");
    expect((provider as unknown as { id: string }).id).toBe("openai");
  });

  it("surfaces construction errors for a registered provider instead of silently using ollama", async () => {
    // No OPENROUTER_API_KEY → the (registered) provider's constructor throws.
    // The CLI must propagate that, NOT fall back to ollama and list ollama's
    // models under the openrouter label.
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const { createProvider } = await import("../src/index.js");
    await expect(createProvider("openrouter")).rejects.toThrow(
      /OPENROUTER_API_KEY/
    );
  });

  it("builds a registered provider once its key is configured", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-test");
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("openrouter");
    expect((provider as unknown as { id: string }).id).toBe("openrouter");
  });

  it("registers mlx via the Python bridge on demand", async () => {
    const { createProvider } = await import("../src/index.js");
    const provider = await createProvider("mlx");
    expect((provider as unknown as { id: string }).id).toBe("mlx");
  });
});

describe("direct provider model commands", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    for (const key of ALL_HOSTED_KEYS) vi.stubEnv(key, "");
  });

  it("lists configured providers without an API client", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-gemini");
    const { listConfiguredProviderInfo } = await import("../src/index.js");

    const providers = await listConfiguredProviderInfo();

    expect(providers).toContainEqual({
      provider: "gemini",
      capabilities: ["text_generation", "image_generation"]
    });
  });

  it("lists language models across every configured provider", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-gemini");
    vi.stubEnv("OPENAI_API_KEY", "test-openai");
    const { listConfiguredLanguageModels } = await import(
      "../src/index.js"
    );

    const catalog = await listConfiguredLanguageModels();

    expect(catalog.providers).toEqual(
      expect.arrayContaining(["gemini", "openai", "ollama"])
    );
    expect(catalog.models).toEqual(
      expect.arrayContaining([
        { id: "gemini-chat", name: "Chat", provider: "gemini" },
        { id: "openai-chat", name: "Chat", provider: "openai" },
        { id: "ollama-chat", name: "Chat", provider: "ollama" }
      ])
    );
  });

  it("lists language models directly with tool support metadata", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-gemini");
    const { listProviderModels } = await import("../src/index.js");

    const models = await listProviderModels("gemini", "llm");

    expect(models).toEqual([
      expect.objectContaining({
        id: "gemini-chat",
        provider: "gemini",
        type: "language_model",
        supports_tools: true
      })
    ]);
  });

  it("preserves media capability metadata", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-gemini");
    const { listProviderModels } = await import("../src/index.js");

    const models = await listProviderModels("gemini", "image");

    expect(models).toEqual([
      expect.objectContaining({
        id: "gemini-image",
        type: "image_model",
        supported_tasks: ["text_to_image"],
        aspect_ratios: ["1:1"]
      })
    ]);
  });

  it("listProviderModels accepts uppercase 'FAKE' for llm discovery", async () => {
    const { listProviderModels } = await import("../src/index.js");

    const models = await listProviderModels("FAKE", "llm");

    expect(models).toEqual([
      expect.objectContaining({
        id: "fake-chat",
        provider: "fake",
        type: "language_model"
      })
    ]);
  });
});

// ─── providerSecretKey ─────────────────────────────────────────────────────────

describe("configuredProviderIds", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    for (const key of ALL_HOSTED_KEYS) vi.stubEnv(key, "");
    stubPlatform("linux", "x64");
  });
  afterEach(restorePlatform);

  it("includes only local providers when no keys are set", async () => {
    const { configuredProviderIds } = await import("../src/index.js");
    const ids = await configuredProviderIds();
    expect(ids.has("ollama")).toBe(true);
    expect(ids.has("lmstudio")).toBe(true);
    expect(ids.has("openrouter")).toBe(false);
    expect(ids.has("anthropic")).toBe(false);
    expect(ids.has("mlx")).toBe(false);
  });

  it("includes mlx on Apple Silicon without connecting the bridge", async () => {
    stubPlatform("darwin", "arm64");
    const { configuredProviderIds } = await import("../src/index.js");
    const ids = await configuredProviderIds();
    expect(ids.has("mlx")).toBe(true);
  });

  it("includes a hosted provider once its key is set", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-test");
    const { configuredProviderIds } = await import("../src/index.js");
    const ids = await configuredProviderIds();
    expect(ids.has("openrouter")).toBe(true);
    expect(ids.has("ollama")).toBe(true);
    expect(ids.has("anthropic")).toBe(false);
  });
});

describe("providerSecretKey", () => {
  it("returns the secret key for a hosted provider", async () => {
    vi.resetModules();
    const { providerSecretKey } = await import("../src/index.js");
    expect(providerSecretKey("openrouter")).toBe("OPENROUTER_API_KEY");
    expect(providerSecretKey("XAI")).toBe("XAI_API_KEY");
  });

  it("returns null for local/keyless providers", async () => {
    vi.resetModules();
    const { providerSecretKey } = await import("../src/index.js");
    expect(providerSecretKey("ollama")).toBeNull();
    expect(providerSecretKey("lmstudio")).toBeNull();
  });
});

// ─── WebSocketProvider ─────────────────────────────────────────────────────────

describe("WebSocketProvider", () => {
  it("generateMessage concatenates chunk content from generateMessages", async () => {
    vi.resetModules();
    const { WebSocketProvider } = await import("../src/index.js");

    const fakeClient = {
      inference: vi.fn(async function* () {
        yield { type: "chunk", content: "Hello" };
        yield { type: "chunk", content: ", world" };
        yield { type: "done" };
      })
    };

    const provider = new WebSocketProvider(
      fakeClient as never,
      "gpt-4o",
      "openai"
    );
    const msg = await provider.generateMessage({
      messages: [],
      model: "gpt-4o"
    });
    expect(msg.role).toBe("assistant");
    expect(msg.content).toBe("Hello, world");
  });

  it("generateMessage returns empty content when no chunk events are yielded", async () => {
    vi.resetModules();
    const { WebSocketProvider } = await import("../src/index.js");

    const fakeClient = {
      inference: vi.fn(async function* () {
        yield { type: "done" };
      })
    };

    const provider = new WebSocketProvider(
      fakeClient as never,
      "gpt-4o",
      "openai"
    );
    const msg = await provider.generateMessage({
      messages: [],
      model: "gpt-4o"
    });
    expect(msg.content).toBe("");
  });

  it("generateMessages throws when an error event is received", async () => {
    vi.resetModules();
    const { WebSocketProvider } = await import("../src/index.js");

    const fakeClient = {
      inference: vi.fn(async function* () {
        yield { type: "error", message: "server error" };
      })
    };

    const provider = new WebSocketProvider(
      fakeClient as never,
      "gpt-4o",
      "openai"
    );
    const gen = provider.generateMessages({ messages: [], model: "gpt-4o" });
    await expect(async () => {
      for await (const _ of gen) {
        /* consume */
      }
    }).rejects.toThrow("server error");
  });

  it("generateMessages forwards tool_call events", async () => {
    vi.resetModules();
    const { WebSocketProvider } = await import("../src/index.js");

    const toolCall = {
      type: "tool_call",
      id: "tc1",
      name: "read_file",
      args: { path: "a.txt" }
    };
    const fakeClient = {
      inference: vi.fn(async function* () {
        yield toolCall;
        yield { type: "done" };
      })
    };

    const provider = new WebSocketProvider(
      fakeClient as never,
      "gpt-4o",
      "openai"
    );
    const items: unknown[] = [];
    for await (const item of provider.generateMessages({
      messages: [],
      model: "gpt-4o"
    })) {
      items.push(item);
    }
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "tc1", name: "read_file" });
  });

  it("uses defaultModel when model arg is empty", async () => {
    vi.resetModules();
    const { WebSocketProvider } = await import("../src/index.js");

    let capturedModel = "";
    const fakeClient = {
      inference: vi.fn(async function* (_msgs: unknown, model: string) {
        capturedModel = model;
        yield { type: "done" };
      })
    };

    const provider = new WebSocketProvider(
      fakeClient as never,
      "my-default-model",
      "openai"
    );
    await provider.generateMessage({ messages: [], model: "" });
    expect(capturedModel).toBe("my-default-model");
  });

  it("generateMessage preserves tool_call events alongside chunk content", async () => {
    vi.resetModules();
    const { WebSocketProvider } = await import("../src/index.js");

    const fakeClient = {
      inference: vi.fn(async function* () {
        yield { type: "chunk", content: "Checking file..." };
        yield {
          type: "tool_call",
          id: "tc1",
          name: "read_file",
          args: { path: "a.txt" }
        };
        yield {
          type: "tool_call",
          id: "tc2",
          name: "list_dir",
          args: { path: "." }
        };
        yield { type: "done" };
      })
    };

    const provider = new WebSocketProvider(
      fakeClient as never,
      "gpt-4o",
      "openai"
    );
    const msg = await provider.generateMessage({
      messages: [],
      model: "gpt-4o"
    });
    expect(msg).toEqual({
      role: "assistant",
      content: "Checking file...",
      toolCalls: [
        { id: "tc1", name: "read_file", args: { path: "a.txt" } },
        { id: "tc2", name: "list_dir", args: { path: "." } }
      ]
    });
  });
});

describe("the Python worker in CLI listings", () => {
  async function freshModules() {
    const runtime = await import("@nodetool-ai/runtime");
    const providers = await import("../src/index.js");
    providers.closePythonProviders();
    runtime.unregisterProvider("mlx");
    vi.mocked(runtime.createPythonBridge).mockClear();
    return { runtime, providers };
  }

  it("awaits admitted execution-host initialization before creating the Python bridge", async () => {
    const { runtime, providers } = await freshModules();
    let release: () => void = () => {};
    const initialization = new Promise<void>((resolve) => { release = resolve; });
    executionHost.initialize.mockClear();
    executionHost.initialize.mockImplementationOnce(async () => { await initialization; });
    const listing = providers.listConfiguredProviderInfo();
    try {
      await vi.waitFor(() => { expect(executionHost.initialize).toHaveBeenCalledOnce(); });
      expect(executionHost.initialize).toHaveBeenCalledWith(expect.stringContaining("cli-providers/"));
      expect(runtime.createPythonBridge).not.toHaveBeenCalled();
    } finally {
      release();
      await listing;
      providers.closePythonProviders();
    }
    expect(runtime.createPythonBridge).toHaveBeenCalledOnce();
  });

  it("propagates a configured execution-host failure when listing providers", async () => {
    const { runtime, providers } = await freshModules();
    const failure = new Error("configured fixture execution host failed");
    executionHost.initialize.mockRejectedValueOnce(failure);
    const warning = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(providers.listConfiguredProviderInfo()).rejects.toBe(failure);
      expect(runtime.createPythonBridge).not.toHaveBeenCalled();
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it.each(["createProvider", "createProviderStrict"] as const)("preserves the configured host failure from %s", async (factory) => {
    const { runtime, providers } = await freshModules();
    const failure = new Error("configured fixture execution host failed");
    executionHost.initialize.mockRejectedValueOnce(failure);
    await expect(providers[factory]("mlx")).rejects.toBe(failure);
    expect(runtime.createPythonBridge).not.toHaveBeenCalled();
  });

  it("starts the worker so `models providers` lists mlx, and stops it on close", async () => {
    const { runtime, providers } = await freshModules();
    const ids = (await providers.listConfiguredProviderInfo()).map((p) => p.provider);
    expect(ids).toContain("mlx");
    const bridge = vi.mocked(runtime.createPythonBridge).mock.results[0]!.value as {
      close: ReturnType<typeof vi.fn>;
    };
    expect(bridge.close).not.toHaveBeenCalled();
    providers.closePythonProviders();
    expect(bridge.close).toHaveBeenCalledTimes(1);
  });

  it("lists the other providers when the worker cannot start", async () => {
    const { runtime, providers } = await freshModules();
    vi.mocked(runtime.createPythonBridge).mockReturnValueOnce({
      connect: async () => {
        throw new Error("no Python environment");
      },
      close: vi.fn()
    } as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ids = (await providers.listConfiguredProviderInfo()).map((p) => p.provider);
    expect(ids).toContain("ollama");
    expect(ids).not.toContain("mlx");
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/Python providers skipped.*no Python environment/));
    error.mockRestore();
  });

  it("unregisters Python-registered providers on close so a later call starts a fresh bridge", async () => {
    vi.resetModules();
    const runtime = await import("@nodetool-ai/runtime");
    const providers = await import("../src/index.js");
    providers.closePythonProviders();
    vi.mocked(runtime.createPythonBridge).mockClear();
    vi.mocked(runtime.unregisterProvider).mockClear();

    const firstBridge = {
      connect: vi.fn(async () => undefined),
      listProviders: vi.fn(async () => [{ id: "mlx" }, { id: "huggingface" }]),
      close: vi.fn()
    };
    const secondBridge = {
      connect: vi.fn(async () => undefined),
      listProviders: vi.fn(async () => [{ id: "mlx" }]),
      close: vi.fn()
    };
    vi.mocked(runtime.createPythonBridge)
      .mockReturnValueOnce(firstBridge as never)
      .mockReturnValueOnce(secondBridge as never);

    await providers.createProviderStrict("mlx");
    expect(runtime.listRegisteredProviderIds()).toContain("mlx");
    expect(runtime.listRegisteredProviderIds()).toContain("huggingface");

    providers.closePythonProviders();
    expect(firstBridge.close).toHaveBeenCalledTimes(1);
    expect(runtime.listRegisteredProviderIds()).not.toContain("mlx");
    // Built-in TS providers that Python also advertised must stay registered.
    expect(runtime.listRegisteredProviderIds()).toContain("huggingface");

    await providers.createProviderStrict("mlx");
    expect(runtime.createPythonBridge).toHaveBeenCalledTimes(2);
    expect(secondBridge.connect).toHaveBeenCalledTimes(1);
    expect(runtime.listRegisteredProviderIds()).toContain("mlx");
    providers.closePythonProviders();
    expect(secondBridge.close).toHaveBeenCalledTimes(1);
  });

  it("does not spawn a bridge when closed while execution-host initialization is pending", async () => {
    vi.resetModules();
    const runtime = await import("@nodetool-ai/runtime");
    const providers = await import("../src/index.js");
    providers.closePythonProviders();
    vi.mocked(runtime.createPythonBridge).mockClear();

    let releaseInit!: () => void;
    const initGate = new Promise<void>((resolve) => { releaseInit = resolve; });
    executionHost.initialize.mockClear();
    // First call is the pre-flight check in createProviderStrict; second is inside ensurePythonProvidersRegistered.
    executionHost.initialize
      .mockImplementationOnce(async () => undefined)
      .mockImplementationOnce(async () => { await initGate; });

    const pending = providers.createProviderStrict("mlx");
    await vi.waitFor(() => {
      expect(executionHost.initialize).toHaveBeenCalledTimes(2);
    });
    providers.closePythonProviders();
    releaseInit();

    await expect(pending).rejects.toThrow(/closed during startup/i);
    expect(runtime.createPythonBridge).not.toHaveBeenCalled();
    expect(runtime.listRegisteredProviderIds()).not.toContain("mlx");
  });

  it("prevents a stale startup from registering providers or clobbering a newer bridge after close", async () => {
    vi.resetModules();
    const runtime = await import("@nodetool-ai/runtime");
    const providers = await import("../src/index.js");
    providers.closePythonProviders();
    vi.mocked(runtime.createPythonBridge).mockClear();

    let resolveConnect1!: () => void;
    const bridge1 = {
      connect: vi.fn(() => new Promise<void>((resolve) => { resolveConnect1 = resolve; })),
      listProviders: vi.fn(async () => [{ id: "mlx" }]),
      close: vi.fn()
    };
    const bridge2 = {
      connect: vi.fn(async () => undefined),
      listProviders: vi.fn(async () => [{ id: "mlx" }]),
      close: vi.fn()
    };
    vi.mocked(runtime.createPythonBridge)
      .mockReturnValueOnce(bridge1 as never)
      .mockReturnValueOnce(bridge2 as never);

    const staleCall = providers.createProviderStrict("mlx");
    await vi.waitFor(() => {
      expect(bridge1.connect).toHaveBeenCalledOnce();
    });

    providers.closePythonProviders();
    expect(bridge1.close).toHaveBeenCalledTimes(1);

    // Start a fresh bridge before bridge1's connect settles.
    await providers.createProviderStrict("mlx");
    expect(bridge2.connect).toHaveBeenCalledOnce();

    // Settling bridge1 must fail the stale call without closing or unregistering bridge2.
    resolveConnect1();
    await expect(staleCall).rejects.toThrow(/closed during startup/i);
    expect(bridge1.listProviders).not.toHaveBeenCalled();
    expect(bridge2.close).not.toHaveBeenCalled();
    expect(runtime.listRegisteredProviderIds()).toContain("mlx");

    providers.closePythonProviders();
    expect(bridge2.close).toHaveBeenCalledTimes(1);
  });
});

describe("ensureCustomProvidersRegistered", () => {
  beforeEach(() => {
    vi.resetModules();
    settingFind.mockReset();
    settingFind.mockResolvedValue(null);
  });

  it("retries loading custom providers after a transient DB error", async () => {
    const runtime = await import("@nodetool-ai/runtime");
    const { ensureCustomProvidersRegistered } = await import("../src/index.js");
    vi.mocked(runtime.syncCustomProviders).mockClear();

    settingFind
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockResolvedValueOnce({
        getValue: () => [
          {
            id: "my_custom",
            name: "My Custom",
            base_url: "https://example.invalid/v1",
            api_key_secret: "MY_CUSTOM_KEY"
          }
        ]
      });

    await expect(ensureCustomProvidersRegistered()).resolves.toBeUndefined();
    expect(runtime.syncCustomProviders).not.toHaveBeenCalled();

    await expect(ensureCustomProvidersRegistered()).resolves.toBeUndefined();
    expect(settingFind).toHaveBeenCalledTimes(2);
    expect(runtime.syncCustomProviders).toHaveBeenCalledTimes(1);

    // Subsequent calls reuse the cached successful load.
    await ensureCustomProvidersRegistered();
    expect(settingFind).toHaveBeenCalledTimes(2);
  });
});
