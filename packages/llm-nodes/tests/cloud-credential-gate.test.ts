/**
 * On the cloud profile a provider key in the server's environment belongs to
 * the operator. A node run by a user who saved no key must fail as
 * unconfigured and must not call the provider with the operator's key.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmbeddingNode as OpenAIEmbedding } from "@nodetool-ai/llm-nodes/openai";
import { GroundedSearchNode } from "@nodetool-ai/llm-nodes/gemini";
import { ChatComplete as XaiChatComplete } from "@nodetool-ai/llm-nodes/xai";
import { ChatComplete as MistralChatComplete } from "@nodetool-ai/llm-nodes";

interface Case {
  name: string;
  key: string;
  message: RegExp;
  run: () => Promise<unknown>;
}

const CASES: Case[] = [
  {
    name: "openai",
    key: "OPENAI_API_KEY",
    message: /OPENAI_API_KEY/,
    run: () => {
      const node = new OpenAIEmbedding();
      node.assign({ input: "hi" });
      return node.process();
    }
  },
  {
    name: "gemini",
    key: "GEMINI_API_KEY",
    message: /GEMINI_API_KEY/,
    run: () => {
      const node = new GroundedSearchNode();
      node.assign({ query: "test" });
      return node.process();
    }
  },
  {
    name: "mistral",
    key: "MISTRAL_API_KEY",
    message: /Mistral API key/,
    run: () => {
      const node = new MistralChatComplete();
      node.assign({ prompt: "hi" });
      return node.process();
    }
  },
  {
    name: "xai",
    key: "XAI_API_KEY",
    message: /XAI_API_KEY/,
    run: () => {
      const node = new XaiChatComplete();
      node.assign({ prompt: "hi" });
      return node.process();
    }
  }
];

describe("provider nodes and the server's environment keys", () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockRejectedValue(new Error("provider reached"));
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  for (const testCase of CASES) {
    it(`${testCase.name}: withholds the operator key on the cloud profile`, async () => {
      vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");
      vi.stubEnv(testCase.key, "operator-key");
      await expect(testCase.run()).rejects.toThrow(testCase.message);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it(`${testCase.name}: uses the environment key on a full profile`, async () => {
      vi.stubEnv("NODETOOL_NODE_PROFILE", "full");
      vi.stubEnv(testCase.key, "owner-key");
      await expect(testCase.run()).rejects.toThrow(/provider reached/);
      expect(mockFetch).toHaveBeenCalled();
    });
  }
});
