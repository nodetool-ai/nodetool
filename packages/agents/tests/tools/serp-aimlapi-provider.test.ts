/**
 * The AI/ML API Toolbox search backend: request shape, result mapping,
 * errors, and that the key only ever goes to tools.aimlapi.com.
 */

import { describe, it, expect, vi } from "vitest";
import {
  AimlapiSearchProvider,
  AIMLAPI_TOOLS_RUN_URL,
  AIMLAPI_WEB_SEARCH_TOOL
} from "../../src/tools/serp-providers/aimlapi-provider.js";
import {
  createSerpProvider,
  serpProviderConfigured,
  SERP_PROVIDER_SEARCH_TYPES,
  SERP_PROVIDER_SECRETS
} from "../../src/tools/serp-providers/index.js";
import { SEARCH_BACKEND_NAMES } from "../../src/capabilities/web.specs.js";

const RUN = {
  id: "run_1",
  tool: "context-dev/web-search",
  status: "completed",
  is_error: false,
  output: {
    results: [
      {
        url: "https://docs.nodetool.ai/first-workflow",
        title: "Your First Workflow",
        description: "Build a four-node workflow."
      },
      { url: "https://example.com/" }
    ]
  }
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("AimlapiSearchProvider", () => {
  it("runs the Toolbox web-search tool with the key on tools.aimlapi.com", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(json(RUN));
    const provider = new AimlapiSearchProvider("test-key", fetchFn);
    const results = await provider.search("nodetool workflow", {
      numResults: 3,
      location: "US"
    });

    expect(results).toEqual([
      {
        title: "Your First Workflow",
        url: "https://docs.nodetool.ai/first-workflow",
        snippet: "Build a four-node workflow.",
        position: 1
      },
      { title: "", url: "https://example.com/", snippet: "", position: 2 }
    ]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe(AIMLAPI_TOOLS_RUN_URL);
    expect(new URL(String(url)).host).toBe("tools.aimlapi.com");
    expect(new URL(String(url)).protocol).toBe("https:");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer test-key"
    );
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(String(init?.body))).toEqual({
      tool: AIMLAPI_WEB_SEARCH_TOOL,
      input: { query: "nodetool workflow", numResults: 3, country: "us" },
      max_cost_usd: 0.05
    });
  });

  it("clamps the result count and drops a location that is not a country code", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(json(RUN));
    const provider = new AimlapiSearchProvider("test-key", fetchFn);
    await provider.search("q", { numResults: 500, location: "Berlin" });
    expect(JSON.parse(String(fetchFn.mock.calls[0]![1]?.body)).input).toEqual({
      query: "q",
      numResults: 100
    });
  });

  it("surfaces the API's error message on HTTP failures", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      json(
        {
          error: {
            message: "You provided an empty string instead of valid API key."
          }
        },
        401
      )
    );
    const provider = new AimlapiSearchProvider("bad", fetchFn);
    await expect(provider.search("q")).rejects.toThrow(
      "AI/ML API search request failed (401): You provided an empty string"
    );
  });

  it("fails a run the Toolbox reports as an error", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json({ status: "failed", is_error: true, error: "upstream down" })
      );
    const provider = new AimlapiSearchProvider("k", fetchFn);
    await expect(provider.search("q")).rejects.toThrow(
      "AI/ML API search failed: upstream down"
    );
  });

  it("does not follow a redirect off tools.aimlapi.com", async () => {
    // Real fetch with redirect: "error" rejects on any 3xx, so the key is
    // never replayed to the Location host.
    const seen: string[] = [];
    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      seen.push(String(input));
      if (init?.redirect === "error") {
        throw new TypeError("unexpected redirect");
      }
      return json(RUN);
    });
    const provider = new AimlapiSearchProvider("k", fetchFn);
    await expect(provider.search("q")).rejects.toThrow(
      "AI/ML API search request failed: unexpected redirect"
    );
    expect(seen).toEqual([AIMLAPI_TOOLS_RUN_URL]);
  });
});

describe("aimlapi SERP backend registration", () => {
  it("reads AIMLAPI_API_KEY and answers web searches only", () => {
    expect(SERP_PROVIDER_SECRETS.aimlapi).toEqual(["AIMLAPI_API_KEY"]);
    expect(SERP_PROVIDER_SEARCH_TYPES.aimlapi).toEqual(["web"]);
  });

  it("is configured only when the key is present", async () => {
    expect(
      await serpProviderConfigured("aimlapi", {
        getSecret: async (k) => (k === "AIMLAPI_API_KEY" ? "k" : null)
      })
    ).toBe(true);
    vi.stubEnv("AIMLAPI_API_KEY", "");
    try {
      expect(
        await serpProviderConfigured("aimlapi", { getSecret: async () => null })
      ).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("creates AimlapiSearchProvider for 'aimlapi'", async () => {
    const provider = await createSerpProvider("aimlapi", {
      getSecret: async () => "test-key"
    });
    expect(provider).toBeInstanceOf(AimlapiSearchProvider);
  });

  it("routes after the existing SERP services, so their users keep them", () => {
    const order = [...SEARCH_BACKEND_NAMES];
    for (const earlier of ["serpapi", "dataforseo", "brave", "apify"]) {
      expect(order.indexOf(earlier)).toBeLessThan(order.indexOf("aimlapi"));
    }
    expect(order.indexOf("aimlapi")).toBeLessThan(order.indexOf("openai"));
  });
});
