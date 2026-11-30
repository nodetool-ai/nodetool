/**
 * Agent tools must not use a provider key from the server's environment on
 * the cloud profile, where that key belongs to the operator.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  openAiSearchConfigured,
  openAiWebSearch
} from "../src/tools/openai-tools.js";
import {
  geminiSearchConfigured,
  googleGroundedSearch
} from "../src/tools/google-tools.js";
import {
  dataForSeoConfigured,
  dataForSeoSearch
} from "../src/tools/dataseo-tools.js";
import type { ProcessingContext } from "@nodetool-ai/runtime";

const noSecrets = {
  getSecret: async () => null
} as unknown as ProcessingContext;

describe("agent tools and the server's environment keys", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reports the model search backends unconfigured on the cloud profile", async () => {
    vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");
    vi.stubEnv("OPENAI_API_KEY", "operator-key");
    vi.stubEnv("GEMINI_API_KEY", "operator-key");
    expect(await openAiSearchConfigured(noSecrets)).toBe(false);
    expect(await geminiSearchConfigured(noSecrets)).toBe(false);
    expect(await openAiWebSearch(noSecrets, { query: "q" })).toEqual({
      error: "OPENAI_API_KEY is not set"
    });
    expect(await googleGroundedSearch(noSecrets, { query: "q" })).toEqual({
      error: "GEMINI_API_KEY is not set"
    });
  });

  it("keeps the environment fallback on a full profile", async () => {
    vi.stubEnv("NODETOOL_NODE_PROFILE", "full");
    vi.stubEnv("OPENAI_API_KEY", "owner-key");
    vi.stubEnv("GEMINI_API_KEY", "owner-key");
    expect(await openAiSearchConfigured(noSecrets)).toBe(true);
    expect(await geminiSearchConfigured(noSecrets)).toBe(true);
  });

  it("withholds the DataForSEO login on the cloud profile", async () => {
    vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");
    vi.stubEnv("DATA_FOR_SEO_LOGIN", "operator");
    vi.stubEnv("DATA_FOR_SEO_PASSWORD", "operator-password");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await dataForSeoConfigured(noSecrets)).toBe(false);
    const result = await dataForSeoSearch(noSecrets, { keyword: "q" });
    expect(result.error).toMatch(/credentials .* not found/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
