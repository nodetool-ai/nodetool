import { describe, expect, it, vi } from "vitest";
const query = vi.hoisted(() => vi.fn());
vi.mock("@nodetool-ai/cli-common/rpc-client", () => ({ createRpcClient: () => ({ query }) }));
import { createApiClient } from "../src/api-client.js";

describe("model command remote records", () => {
  it("uses the existing model route and validates records", async () => {
    query.mockResolvedValueOnce([{ id: "fixture", name: "Fixture", provider: "fal" }]);
    expect(await createApiClient("http://localhost:7777").models.all.query()).toEqual([{ id: "fixture", name: "Fixture", provider: "fal" }]);
    expect(query).toHaveBeenLastCalledWith("models.all");
    query.mockResolvedValueOnce([{ id: "fixture", name: 42 }]);
    await expect(createApiClient("http://localhost:7777").models.all.query()).rejects.toThrow();
  });

  it("validates models.ollama records against the OllamaModel wire shape", async () => {
    const ollamaModel = {
      type: "llama_model",
      name: "llama3.2:latest",
      repo_id: "llama3.2:latest",
      modified_at: "2026-01-01T00:00:00Z",
      size: 123456,
      digest: "sha256:abc",
      details: { family: "llama" }
    };
    query.mockResolvedValueOnce([ollamaModel]);
    expect(await createApiClient("http://localhost:7777").models.ollama.query()).toEqual([ollamaModel]);
    expect(query).toHaveBeenLastCalledWith("models.ollama");
    query.mockResolvedValueOnce([{ name: "missing-fields" }]);
    await expect(createApiClient("http://localhost:7777").models.ollama.query()).rejects.toThrow();
  });

  it("preserves recommended modality and task for command filters", async () => {
    const model = { id: "fixture", name: "Fixture", provider: "openai", modality: "language", task: "text_generation", supported_systems: ["linux"] };
    query.mockResolvedValueOnce([model]);
    expect(await createApiClient("http://localhost:7777").models.recommended.query({ check_servers: true })).toEqual([model]);
  });

  it("accepts server models.recommended UnifiedModel records without modality", async () => {
    const model = { id: "gpt-4o-mini", name: "GPT-4o mini", type: "language_model", provider: "openai", repo_id: null, path: null, downloaded: false };
    query.mockResolvedValueOnce([model]);
    expect(await createApiClient("http://localhost:7777").models.recommended.query({ check_servers: true })).toEqual([model]);
    expect(query).toHaveBeenLastCalledWith("models.recommended", { check_servers: true });
  });
});
