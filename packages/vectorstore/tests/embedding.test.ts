import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { clearAllSecretCache } from "@nodetool-ai/models";
import {
  OpenAIEmbeddingFunction,
  OllamaEmbeddingFunction,
  GeminiEmbeddingFunction,
  MistralEmbeddingFunction,
  CohereEmbeddingFunction,
  VoyageEmbeddingFunction,
  JinaEmbeddingFunction,
  ProviderEmbeddingFunction,
  getProviderEmbeddingFunction
} from "../src/embedding.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockFetch(response: unknown, ok = true, status = 200) {
  return vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => response,
    text: async () => JSON.stringify(response)
  });
}

// ---------------------------------------------------------------------------
// getProviderEmbeddingFunction factory
// ---------------------------------------------------------------------------

describe("getProviderEmbeddingFunction", () => {
  afterEach(() => {
    delete process.env.OLLAMA_API_URL;
  });

  it("returns OpenAIEmbeddingFunction for text-embedding-* models", () => {
    const ef = getProviderEmbeddingFunction("text-embedding-3-small");
    expect(ef).toBeInstanceOf(OpenAIEmbeddingFunction);
  });

  it("returns OpenAIEmbeddingFunction for text-embedding-ada-002", () => {
    const ef = getProviderEmbeddingFunction("text-embedding-ada-002");
    expect(ef).toBeInstanceOf(OpenAIEmbeddingFunction);
  });

  it("returns MistralEmbeddingFunction for mistral-embed models", () => {
    const ef = getProviderEmbeddingFunction("mistral-embed");
    expect(ef).toBeInstanceOf(MistralEmbeddingFunction);
  });

  it("routes the legacy text-embedding-004 model to Gemini", () => {
    const ef = getProviderEmbeddingFunction("text-embedding-004");
    expect(ef).toBeInstanceOf(GeminiEmbeddingFunction);
  });

  it("routes legacy text-embedding-004 variants to Gemini", () => {
    const ef = getProviderEmbeddingFunction("text-embedding-004-preview");
    expect(ef).toBeInstanceOf(GeminiEmbeddingFunction);
  });

  it("returns GeminiEmbeddingFunction for gemini-embedding-* models", () => {
    const ef = getProviderEmbeddingFunction("gemini-embedding-2");
    expect(ef).toBeInstanceOf(GeminiEmbeddingFunction);
  });

  it("returns OllamaEmbeddingFunction when OLLAMA_API_URL is set", () => {
    process.env.OLLAMA_API_URL = "http://localhost:11434";
    const ef = getProviderEmbeddingFunction("nomic-embed-text");
    expect(ef).toBeInstanceOf(OllamaEmbeddingFunction);
  });

  it("defaults a local model to Ollama without OLLAMA_API_URL in the environment", () => {
    // The URL resolves at call time from Settings, the environment or the
    // localhost default, like every other Ollama path.
    const ef = getProviderEmbeddingFunction("unknown-model");
    expect(ef).toBeInstanceOf(OllamaEmbeddingFunction);
  });

  it("returns CohereEmbeddingFunction for embed-* models", () => {
    const ef = getProviderEmbeddingFunction("embed-v4.0");
    expect(ef).toBeInstanceOf(CohereEmbeddingFunction);
  });

  it("returns VoyageEmbeddingFunction for voyage-* models", () => {
    const ef = getProviderEmbeddingFunction("voyage-3.5");
    expect(ef).toBeInstanceOf(VoyageEmbeddingFunction);
  });

  it("returns JinaEmbeddingFunction for jina-* models", () => {
    const ef = getProviderEmbeddingFunction("jina-embeddings-v3");
    expect(ef).toBeInstanceOf(JinaEmbeddingFunction);
  });

  it("uses explicit provider when supplied", () => {
    const ef = getProviderEmbeddingFunction("my-model", "openai");
    expect(ef).toBeInstanceOf(ProviderEmbeddingFunction);
  });

  it("returns empty array for empty text input without API call", async () => {
    const mockFetchFn = vi.fn();
    vi.stubGlobal("fetch", mockFetchFn);

    const ef = getProviderEmbeddingFunction("text-embedding-3-small")!;
    const result = await ef.generate([]);
    expect(result).toEqual([]);
    // Should short-circuit before making any network call
    expect(mockFetchFn).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});

// ---------------------------------------------------------------------------
// OpenAIEmbeddingFunction
// ---------------------------------------------------------------------------

describe("OpenAIEmbeddingFunction", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.OPENAI_API_KEY;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.OPENAI_API_KEY;
  });

  it("calls OpenAI API and returns embeddings", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    const ef = new OpenAIEmbeddingFunction();

    const mockData = {
      data: [
        { index: 0, embedding: [0.1, 0.2, 0.3] },
        { index: 1, embedding: [0.4, 0.5, 0.6] }
      ]
    };
    vi.stubGlobal("fetch", mockFetch(mockData));

    const result = await ef.generate(["hello", "world"]);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual([0.1, 0.2, 0.3]);
    expect(result[1]).toEqual([0.4, 0.5, 0.6]);
  });

  it("throws when API key is not configured", async () => {
    // Ensure no key is set and fetch is not callable
    const ef = new OpenAIEmbeddingFunction();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("fetch should not be called"))
    );

    await expect(ef.generate(["test"])).rejects.toThrow(
      "OPENAI_API_KEY not configured"
    );
  });

  it("throws on HTTP error", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    const ef = new OpenAIEmbeddingFunction();

    vi.stubGlobal("fetch", mockFetch("Unauthorized", false, 401));

    await expect(ef.generate(["test"])).rejects.toThrow(
      "OpenAI embedding failed (401)"
    );
  });

  it("uses custom model and dimensions", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    const ef = new OpenAIEmbeddingFunction("text-embedding-3-large", 256);

    let capturedBody: Record<string, unknown> = {};
    const mockFetchFn = vi
      .fn()
      .mockImplementation(async (_url: string, opts: RequestInit) => {
        capturedBody = JSON.parse(opts.body as string);
        return {
          ok: true,
          json: async () => ({ data: [{ index: 0, embedding: [1, 2] }] }),
          text: async () => ""
        };
      });
    vi.stubGlobal("fetch", mockFetchFn);

    await ef.generate(["test"]);
    expect(capturedBody.model).toBe("text-embedding-3-large");
    expect(capturedBody.dimensions).toBe(256);
  });
});

// ---------------------------------------------------------------------------
// OllamaEmbeddingFunction
// ---------------------------------------------------------------------------

describe("OllamaEmbeddingFunction", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.OLLAMA_API_URL;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.OLLAMA_API_URL;
  });

  it("calls Ollama API and returns embeddings", async () => {
    process.env.OLLAMA_API_URL = "http://localhost:11434";
    const ef = new OllamaEmbeddingFunction();

    vi.stubGlobal(
      "fetch",
      mockFetch({
        embeddings: [
          [0.1, 0.2],
          [0.3, 0.4]
        ]
      })
    );

    const result = await ef.generate(["a", "b"]);
    expect(result).toEqual([
      [0.1, 0.2],
      [0.3, 0.4]
    ]);
  });

  it("throws on HTTP error", async () => {
    process.env.OLLAMA_API_URL = "http://localhost:11434";
    const ef = new OllamaEmbeddingFunction();

    vi.stubGlobal("fetch", mockFetch("Server Error", false, 500));

    await expect(ef.generate(["test"])).rejects.toThrow(
      "Ollama embedding failed (500)"
    );
  });

  it("uses explicit baseUrl option without consulting secrets or env", async () => {
    const fetchMock = mockFetch({ embeddings: [[1, 2]] });
    vi.stubGlobal("fetch", fetchMock);

    const ef = new OllamaEmbeddingFunction("nomic-embed-text", {
      baseUrl: "http://custom-ollama:11434"
    });
    await ef.generate(["hello"]);

    expect(fetchMock).toHaveBeenCalledWith(
      "http://custom-ollama:11434/api/embed",
      expect.anything()
    );
  });

  it("uses injected secretResolver instead of @nodetool-ai/models", async () => {
    const fetchMock = mockFetch({ embeddings: [[0.5, 0.6]] });
    vi.stubGlobal("fetch", fetchMock);
    const resolver = vi.fn(async (key: string) =>
      key === "OLLAMA_API_URL" ? "http://resolver-ollama:11434" : null
    );

    const ef = new OllamaEmbeddingFunction("nomic-embed-text", {
      secretResolver: resolver
    });
    await ef.generate(["hello"]);

    expect(resolver).toHaveBeenCalledWith("OLLAMA_API_URL", "1");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://resolver-ollama:11434/api/embed",
      expect.anything()
    );
  });

  it("falls back to OLLAMA_HOST when OLLAMA_API_URL is unset", async () => {
    const prevHost = process.env.OLLAMA_HOST;
    process.env.OLLAMA_HOST = "http://host-ollama:11434";
    try {
      const fetchMock = mockFetch({ embeddings: [[0.9]] });
      vi.stubGlobal("fetch", fetchMock);

      const ef = new OllamaEmbeddingFunction("nomic-embed-text");
      await ef.generate(["hello"]);

      expect(fetchMock).toHaveBeenCalledWith(
        "http://host-ollama:11434/api/embed",
        expect.anything()
      );
    } finally {
      if (prevHost === undefined) delete process.env.OLLAMA_HOST;
      else process.env.OLLAMA_HOST = prevHost;
    }
  });
});

// ---------------------------------------------------------------------------
// GeminiEmbeddingFunction
// ---------------------------------------------------------------------------

describe("GeminiEmbeddingFunction", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.GEMINI_API_KEY;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.GEMINI_API_KEY;
  });

  it("calls Gemini API once per text and returns embeddings", async () => {
    process.env.GEMINI_API_KEY = "gemini-key";
    const ef = new GeminiEmbeddingFunction();

    let callCount = 0;
    const fetchFn = vi.fn().mockImplementation(async () => {
      callCount++;
      return {
        ok: true,
        json: async () => ({ embedding: { values: [0.1, 0.2, 0.3] } }),
        text: async () => ""
      };
    });
    vi.stubGlobal("fetch", fetchFn);

    const result = await ef.generate(["text1", "text2"]);
    // Gemini makes one call per text
    expect(callCount).toBe(2);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual([0.1, 0.2, 0.3]);
    expect(fetchFn.mock.calls[0][0]).toContain(
      "/models/gemini-embedding-2:embedContent"
    );
  });

  it("throws when API key is not configured", async () => {
    const ef = new GeminiEmbeddingFunction();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("fetch should not be called"))
    );

    await expect(ef.generate(["test"])).rejects.toThrow(
      "GEMINI_API_KEY not configured"
    );
  });
});

// ---------------------------------------------------------------------------
// MistralEmbeddingFunction
// ---------------------------------------------------------------------------

describe("MistralEmbeddingFunction", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.MISTRAL_API_KEY;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.MISTRAL_API_KEY;
  });

  it("calls Mistral API and returns embeddings", async () => {
    process.env.MISTRAL_API_KEY = "mistral-key";
    const ef = new MistralEmbeddingFunction();

    vi.stubGlobal(
      "fetch",
      mockFetch({
        data: [
          { index: 0, embedding: [0.5, 0.6] },
          { index: 1, embedding: [0.7, 0.8] }
        ]
      })
    );

    const result = await ef.generate(["a", "b"]);
    expect(result).toEqual([
      [0.5, 0.6],
      [0.7, 0.8]
    ]);
  });

  it("throws on HTTP error", async () => {
    process.env.MISTRAL_API_KEY = "mistral-key";
    const ef = new MistralEmbeddingFunction();

    vi.stubGlobal("fetch", mockFetch("Error", false, 429));

    await expect(ef.generate(["test"])).rejects.toThrow(
      "Mistral embedding failed (429)"
    );
  });
});

// ---------------------------------------------------------------------------
// CohereEmbeddingFunction
// ---------------------------------------------------------------------------

describe("CohereEmbeddingFunction", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.COHERE_API_KEY;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.COHERE_API_KEY;
  });

  it("calls Cohere v2 embed and returns float embeddings", async () => {
    process.env.COHERE_API_KEY = "cohere-key";
    const ef = new CohereEmbeddingFunction();

    let captured: { url?: string; body?: Record<string, unknown> } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, opts: RequestInit) => {
        captured = { url, body: JSON.parse(opts.body as string) };
        return {
          ok: true,
          json: async () => ({
            embeddings: { float: [[0.1, 0.2], [0.3, 0.4]] }
          }),
          text: async () => ""
        };
      })
    );

    const result = await ef.generate(["one", "two"]);
    expect(result).toEqual([
      [0.1, 0.2],
      [0.3, 0.4]
    ]);
    expect(captured.url).toBe("https://api.cohere.com/v2/embed");
    expect(captured.body).toMatchObject({
      texts: ["one", "two"],
      input_type: "search_document",
      embedding_types: ["float"]
    });
  });

  it("throws when API key is not configured", async () => {
    const ef = new CohereEmbeddingFunction();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("fetch should not be called"))
    );
    await expect(ef.generate(["test"])).rejects.toThrow(
      "COHERE_API_KEY not configured"
    );
  });

  it("throws on HTTP error", async () => {
    process.env.COHERE_API_KEY = "cohere-key";
    const ef = new CohereEmbeddingFunction();
    vi.stubGlobal("fetch", mockFetch("Error", false, 429));
    await expect(ef.generate(["test"])).rejects.toThrow(
      "Cohere embedding failed (429)"
    );
  });
});

// ---------------------------------------------------------------------------
// VoyageEmbeddingFunction
// ---------------------------------------------------------------------------

describe("VoyageEmbeddingFunction", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.VOYAGE_API_KEY;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.VOYAGE_API_KEY;
  });

  it("calls Voyage embeddings endpoint and orders by index", async () => {
    process.env.VOYAGE_API_KEY = "voyage-key";
    const ef = new VoyageEmbeddingFunction();

    vi.stubGlobal(
      "fetch",
      mockFetch({
        data: [
          { index: 1, embedding: [0.3, 0.4] },
          { index: 0, embedding: [0.1, 0.2] }
        ]
      })
    );

    const result = await ef.generate(["a", "b"]);
    expect(result).toEqual([
      [0.1, 0.2],
      [0.3, 0.4]
    ]);
  });

  it("throws when API key is not configured", async () => {
    const ef = new VoyageEmbeddingFunction();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("fetch should not be called"))
    );
    await expect(ef.generate(["test"])).rejects.toThrow(
      "VOYAGE_API_KEY not configured"
    );
  });
});

// ---------------------------------------------------------------------------
// JinaEmbeddingFunction
// ---------------------------------------------------------------------------

describe("JinaEmbeddingFunction", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.JINA_API_KEY;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAllSecretCache();
    delete process.env.JINA_API_KEY;
  });

  it("sets task=retrieval.passage for v3 models", async () => {
    process.env.JINA_API_KEY = "jina-key";
    const ef = new JinaEmbeddingFunction();

    let body: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_url: string, opts: RequestInit) => {
        body = JSON.parse(opts.body as string);
        return {
          ok: true,
          json: async () => ({
            data: [{ index: 0, embedding: [0.1, 0.2] }]
          }),
          text: async () => ""
        };
      })
    );

    await ef.generate(["x"]);
    expect(body.task).toBe("retrieval.passage");
  });

  it("omits task for v2 models", async () => {
    process.env.JINA_API_KEY = "jina-key";
    const ef = new JinaEmbeddingFunction("jina-embeddings-v2-base-en");

    let body: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_url: string, opts: RequestInit) => {
        body = JSON.parse(opts.body as string);
        return {
          ok: true,
          json: async () => ({
            data: [{ index: 0, embedding: [0.1] }]
          }),
          text: async () => ""
        };
      })
    );

    await ef.generate(["x"]);
    expect(body.task).toBeUndefined();
  });

  it("throws when API key is not configured", async () => {
    const ef = new JinaEmbeddingFunction();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("fetch should not be called"))
    );
    await expect(ef.generate(["test"])).rejects.toThrow(
      "JINA_API_KEY not configured"
    );
  });
});

// ---------------------------------------------------------------------------
// Per-user secret resolution
// ---------------------------------------------------------------------------

describe("ProviderEmbeddingFunction per-user secret resolution", () => {
  beforeEach(() => {
    clearAllSecretCache();
    delete process.env.OPENAI_API_KEY;
  });

  afterEach(() => {
    clearAllSecretCache();
    delete process.env.OPENAI_API_KEY;
    vi.restoreAllMocks();
  });

  it("uses the supplied userId — not the legacy '1' scope — when looking up the API key", async () => {
    // The embedding function is constructed for "real-user". A secret stored
    // only for "real-user" must reach the API call; a secret stored only
    // for "1" must NOT — otherwise one user's key could power another
    // user's embeddings.
    const models = await import("@nodetool-ai/models");
    const getSecretSpy = vi
      .spyOn(models, "getSecret")
      .mockImplementation(async (key, userId) => {
        if (key === "OPENAI_API_KEY" && userId === "real-user") {
          return "sk" + "-real-user-key";
        }
        return null;
      });

    const seenAuth: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_url: string, opts: RequestInit) => {
        seenAuth.push(String((opts.headers as Record<string, string>).Authorization));
        return {
          ok: true,
          json: async () => ({
            data: [{ index: 0, embedding: [0.1, 0.2] }]
          }),
          text: async () => ""
        };
      })
    );

    const ef = getProviderEmbeddingFunction(
      "text-embedding-3-small",
      undefined,
      { userId: "real-user" }
    );
    expect(ef).toBeInstanceOf(OpenAIEmbeddingFunction);
    await ef!.generate(["hello"]);

    expect(getSecretSpy).toHaveBeenCalledWith("OPENAI_API_KEY", "real-user");
    expect(seenAuth).toEqual(["Bearer " + "sk" + "-real-user-key"]);
  });

  it("does NOT fall back to a different user's secret when the requested user has none", async () => {
    const models = await import("@nodetool-ai/models");
    vi.spyOn(models, "getSecret").mockImplementation(async (key, userId) => {
      // Only user "1" has the legacy key; the requested user has nothing.
      if (key === "OPENAI_API_KEY" && userId === "1") return "sk" + "-legacy";
      return null;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("fetch should not be called"))
    );

    const ef = new OpenAIEmbeddingFunction(
      "text-embedding-3-small",
      undefined,
      "real-user"
    );
    await expect(ef.generate(["hello"])).rejects.toThrow(
      "OPENAI_API_KEY not configured"
    );
  });

  it("shares a single in-flight resolveApiKey promise across concurrent generate() calls", async () => {
    let resolveSecret!: (value: string) => void;
    const secretResolver = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveSecret = resolve;
        })
    );

    const seenAuth: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_url: string, opts: RequestInit) => {
        seenAuth.push(
          String((opts.headers as Record<string, string>).Authorization)
        );
        return {
          ok: true,
          json: async () => ({
            data: [{ index: 0, embedding: [0.1, 0.2] }]
          }),
          text: async () => ""
        };
      })
    );

    const ef = new ProviderEmbeddingFunction({
      provider: "openai",
      model: "text-embedding-3-small",
      userId: "user-race",
      secretResolver
    });

    const first = ef.generate(["one"]);
    const second = ef.generate(["two"]);

    // Wait a tick so both calls enter resolveApiKey() before resolution completes.
    await Promise.resolve();
    resolveSecret("sk" + "-concurrent-key");

    const [res1, res2] = await Promise.all([first, second]);
    expect(res1).toEqual([[0.1, 0.2]]);
    expect(res2).toEqual([[0.1, 0.2]]);
    expect(secretResolver).toHaveBeenCalledTimes(1);
    expect(seenAuth).toEqual([
      "Bearer " + "sk" + "-concurrent-key",
      "Bearer " + "sk" + "-concurrent-key"
    ]);
  });

  it("uses resolved Ollama URL for all concurrent generate() calls", async () => {
    let resolveUrl!: (value: string) => void;
    const secretResolver = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveUrl = resolve;
        })
    );

    const seenUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        seenUrls.push(url);
        return {
          ok: true,
          json: async () => ({ embeddings: [[0.5, 0.6]] }),
          text: async () => ""
        };
      })
    );

    const ef = new OllamaEmbeddingFunction("nomic-embed-text", {
      secretResolver
    });

    const first = ef.generate(["a"]);
    const second = ef.generate(["b"]);

    await Promise.resolve();
    resolveUrl("http://remote-ollama:11434");

    await Promise.all([first, second]);
    expect(secretResolver).toHaveBeenCalledTimes(1);
    expect(seenUrls).toEqual([
      "http://remote-ollama:11434/api/embed",
      "http://remote-ollama:11434/api/embed"
    ]);
  });
});
