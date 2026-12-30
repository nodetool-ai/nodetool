import { describe, it, expect } from "vitest";
import {
  annotateProviderError,
  httpStatusFromError,
  providerFailureDetail
} from "../../src/providers/provider-error.js";
import "../../src/providers/builtin-registry.js";
import { registerProvider, unregisterProvider } from "../../src/providers/provider-registry.js";
import { BaseProvider } from "../../src/providers/base-provider.js";
import type { Message, ProviderStreamItem } from "../../src/providers/types.js";

class FailingProvider extends BaseProvider {
  constructor(private readonly failure: Error) {
    super("gemini");
  }

  async generateMessage(): Promise<Message> {
    throw this.failure;
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(): AsyncGenerator<ProviderStreamItem> {
    throw this.failure;
  }
}

function httpError(status: number, message: string): Error {
  const error = new Error(`${status} ${message}`) as Error & {
    status: number;
  };
  error.status = status;
  return error;
}

describe("httpStatusFromError", () => {
  it("reads a numeric status field", () => {
    expect(
      httpStatusFromError(httpError(403, "Your request was blocked."))
    ).toBe(403);
  });

  it("reads a leading status token when there is no status field", () => {
    expect(httpStatusFromError(new Error("429 Rate limit reached"))).toBe(429);
  });

  it("reads a labelled status", () => {
    expect(httpStatusFromError(new Error("request failed, HTTP 503"))).toBe(
      503
    );
  });

  it("ignores three-digit numbers that are not statuses", () => {
    expect(httpStatusFromError(new Error("model gpt-4-0403 not found"))).toBe(
      null
    );
    expect(httpStatusFromError("403")).toBe(null);
  });
});

describe("annotateProviderError", () => {
  it("names a free-tier quota failure instead of a rate limit", () => {
    const error = httpError(
      429,
      "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0"
    );
    annotateProviderError(error, { provider: "gemini", model: "veo-3.1-generate-preview" });
    expect(error.message).toContain("has no quota left on this key");
    expect(error.message).toContain("enable billing with gemini");
  });

  it("names an empty account behind a 400", () => {
    const error = httpError(400, "Your credit balance is too low to access the Anthropic API.");
    annotateProviderError(error, { provider: "anthropic", model: "claude-sonnet-4-6" });
    expect(error.message).toContain("no credit or billing");
  });

  it("says a burst 429 is a rate limit, without mentioning quota", () => {
    const error = httpError(429, "Rate limit reached for requests");
    annotateProviderError(error, { provider: "openai", model: "gpt-5.4-mini" });
    expect(error.message).toContain("limiting how fast requests arrive");
    expect(error.message).not.toMatch(/quota/i);
  });

  it("explains a 403 and names the provider and model", () => {
    const error = httpError(403, "Your request was blocked.");
    annotateProviderError(error, { provider: "gemini", model: "gemini-3-pro" });
    expect(error.message).toContain("403 Your request was blocked.");
    expect(error.message).toContain("gemini/gemini-3-pro");
    expect(error.message).toContain("Settings → Models & Providers");
  });

  it("keeps the original text first so message matching still works", () => {
    const error = httpError(429, "Rate limit reached");
    annotateProviderError(error, { provider: "openai", model: "gpt-5.4-mini" });
    expect(error.message.startsWith("429 Rate limit reached")).toBe(true);
    expect(new FailingProvider(error).isRateLimitError(error)).toBe(true);
  });

  it("annotates once, however many layers rethrow", () => {
    const error = httpError(401, "Incorrect API key");
    annotateProviderError(error, { provider: "openai", model: "gpt-5.4-mini" });
    const once = error.message;
    annotateProviderError(error, { provider: "openai", model: "gpt-5.4-mini" });
    expect(error.message).toBe(once);
  });

  it("explains an unreachable endpoint", () => {
    const error = new Error("fetch failed");
    annotateProviderError(error, { provider: "ollama", model: "qwen-3.5:4b" });
    expect(error.message).toContain("Could not reach ollama/qwen-3.5:4b");
  });

  it("leaves aborts and unclassified errors alone", () => {
    const abort = new Error("403 blocked");
    abort.name = "AbortError";
    annotateProviderError(abort, { provider: "gemini" });
    expect(abort.message).toBe("403 blocked");

    const plain = new Error("model returned no items");
    annotateProviderError(plain, { provider: "gemini" });
    expect(plain.message).toBe("model returned no items");
  });

  it("omits the model when it is the unknown placeholder", () => {
    const error = httpError(500, "internal error");
    annotateProviderError(error, { provider: "fal_ai", model: "unknown" });
    expect(error.message).not.toContain("unknown");
  });
});

describe("BaseProvider traced wrappers", () => {
  it("annotates streaming failures", async () => {
    const provider = new FailingProvider(
      httpError(403, "Your request was blocked.")
    );
    await expect(async () => {
      for await (const item of provider.generateMessagesTraced({
        messages: [{ role: "user", content: "hi" }],
        model: "gemini-3-pro"
      })) {
        expect(item).toBeDefined();
      }
    }).rejects.toThrow(/gemini\/gemini-3-pro/);
  });

  it("annotates non-streaming failures", async () => {
    const provider = new FailingProvider(
      httpError(403, "Your request was blocked.")
    );
    await expect(
      provider.generateMessageTraced({
        messages: [{ role: "user", content: "hi" }],
        model: "gemini-3-pro"
      })
    ).rejects.toThrow(/refused the request \(403\)/);
  });
});

describe("providerFailureDetail", () => {
  it("names the provider and its secret key on a credential failure", () => {
    registerProvider("test-openai", FailingProvider as never, {
      TEST_OPENAI_API_KEY: ""
    });
    try {
      for (const status of [401, 403]) {
        const error = httpError(status, "nope");
        annotateProviderError(error, { provider: "test-openai" });
        expect(providerFailureDetail(error)).toEqual({
          code: "provider_auth",
          provider: "test-openai",
          secretKey: "TEST_OPENAI_API_KEY"
        });
      }
    } finally {
      unregisterProvider("test-openai");
    }
  });

  it("attaches nothing to failures that are not about credentials", () => {
    const error = httpError(429, "Rate limit reached");
    annotateProviderError(error, { provider: "openai" });
    expect(providerFailureDetail(error)).toBeNull();
    expect(providerFailureDetail(new Error("plain"))).toBeNull();
    expect(providerFailureDetail(undefined)).toBeNull();
  });

  it("derives OAuth-only sign-in hints for Pika, Runway, and Krea (your account) without API-key instructions (F40)", () => {
    for (const provider of ["pika", "runway", "krea_account"] as const) {
      const err401 = httpError(401, "Unauthorized");
      annotateProviderError(err401, { provider, model: "demo-model" });
      expect(err401.message).toMatch(/sign in/i);
      expect(err401.message).not.toMatch(/API key/i);
      expect(err401.message).not.toContain("_ACCESS_TOKEN");
      expect(providerFailureDetail(err401)).toEqual({
        code: "provider_auth",
        provider,
        secretKey: null
      });

      const err403 = httpError(403, "Forbidden");
      annotateProviderError(err403, { provider, model: "demo-model" });
      expect(err403.message).not.toMatch(/API key/i);
      expect(err403.message).toContain("Settings → Models & Providers");
      expect(providerFailureDetail(err403)).toEqual({
        code: "provider_auth",
        provider,
        secretKey: null
      });
    }
  });

  it("reports API-key hint for krea and dual-auth hints for credentialAlternatives providers (F40)", () => {
    const krea401 = httpError(401, "Unauthorized");
    annotateProviderError(krea401, { provider: "krea", model: "krea/krea-3" });
    expect(krea401.message).toMatch(/API key for krea/i);
    expect(krea401.message).not.toContain("KREA_ACCESS_TOKEN");
    expect(providerFailureDetail(krea401)).toEqual({
      code: "provider_auth",
      provider: "krea",
      secretKey: "KREA_API_KEY"
    });

    registerProvider(
      "test-dual-auth",
      FailingProvider as never,
      {},
      {},
      {
        displayName: "DualAuth",
        credentialAlternatives: [["KREA_ACCESS_TOKEN"], ["DUAL_API_KEY"]]
      }
    );
    try {
      const err401 = httpError(401, "Unauthorized");
      annotateProviderError(err401, { provider: "test-dual-auth", model: "m1" });
      expect(err401.message).toMatch(/sign in to DualAuth/i);
      expect(err401.message).toContain("DUAL_API_KEY");
      expect(err401.message).not.toContain("KREA_ACCESS_TOKEN");
      expect(providerFailureDetail(err401)).toEqual({
        code: "provider_auth",
        provider: "test-dual-auth",
        secretKey: "DUAL_API_KEY"
      });

      const err403 = httpError(403, "Forbidden");
      annotateProviderError(err403, { provider: "test-dual-auth", model: "m1" });
      expect(err403.message).toContain("DUAL_API_KEY");
      expect(err403.message).toMatch(/sign-in/i);
      expect(providerFailureDetail(err403)).toEqual({
        code: "provider_auth",
        provider: "test-dual-auth",
        secretKey: "DUAL_API_KEY"
      });
    } finally {
      unregisterProvider("test-dual-auth");
    }
  });
});
