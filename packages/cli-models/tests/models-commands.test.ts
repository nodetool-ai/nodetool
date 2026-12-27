import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  listAllModels,
  listConfiguredProviderInfo,
  listOllamaModels,
  listProviderModels,
  closePythonProviders,
  setupLocalDb,
  closeLocalDb,
  readCachedHfModels,
  searchCachedHfModels,
  searchHfHub,
  listAllHfModels,
  startDownload,
  resolveStoredHfEndpoint,
  rpcQuery
} = vi.hoisted(() => ({
  listAllModels: vi.fn(),
  listConfiguredProviderInfo: vi.fn(),
  listOllamaModels: vi.fn(),
  listProviderModels: vi.fn(),
  closePythonProviders: vi.fn(),
  setupLocalDb: vi.fn(async () => undefined),
  closeLocalDb: vi.fn(async () => undefined),
  readCachedHfModels: vi.fn(),
  searchCachedHfModels: vi.fn(),
  searchHfHub: vi.fn(),
  listAllHfModels: vi.fn(),
  startDownload: vi.fn(),
  resolveStoredHfEndpoint: vi.fn(async () => "https://huggingface.co"),
  rpcQuery: vi.fn()
}));

vi.mock("@nodetool-ai/cli-providers", () => ({
  listAllModels,
  listConfiguredProviderInfo,
  listOllamaModels,
  listProviderModels,
  closePythonProviders
}));

vi.mock("@nodetool-ai/cli-local/local-db", () => ({
  setupLocalDb,
  closeLocalDb
}));

vi.mock("@nodetool-ai/cli-local/local-secrets", () => ({
  resolveLocalSecret: vi.fn(async () => null)
}));

vi.mock("@nodetool-ai/cli-common/rpc-client", () => ({
  createRpcClient: () => ({ query: rpcQuery })
}));

vi.mock("@nodetool-ai/huggingface", () => ({
  readCachedHfModels,
  searchCachedHfModels,
  searchHfHub,
  listAllHfModels,
  resolveStoredHfEndpoint,
  DownloadManager: class {
    startDownload = startDownload;
  },
  SUPPORTED_MODEL_TYPES: ["qwen2", "hf.flux"] as const,
  GENERIC_HF_TYPES: new Set(["hf.model"])
}));

import { createProgram } from "../src/index.js";

async function runCli(
  args: string[]
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = null;
  const origLog = console.log;
  const origErr = console.error;
  const origExit = process.exit;
  console.log = (...values: unknown[]) => {
    stdout += values.map(String).join(" ") + "\n";
  };
  console.error = (...values: unknown[]) => {
    stderr += values.map(String).join(" ") + "\n";
  };
  process.exit = ((code?: number) => {
    exitCode = code ?? 0;
    throw new Error(`__EXIT__${code ?? 0}`);
  }) as typeof process.exit;
  try {
    const program = createProgram();
    program.exitOverride();
    await program.parseAsync(args, { from: "user" });
  } catch (e) {
    if (!(e instanceof Error) || !e.message.startsWith("__EXIT__")) {
      throw e;
    }
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exit = origExit;
  }
  return { stdout, stderr, exitCode };
}

beforeEach(() => {
  listAllModels.mockReset();
  listConfiguredProviderInfo.mockReset();
  listOllamaModels.mockReset();
  listProviderModels.mockReset();
  closePythonProviders.mockReset();
  setupLocalDb.mockReset().mockResolvedValue(undefined);
  closeLocalDb.mockReset().mockResolvedValue(undefined);
  readCachedHfModels.mockReset();
  searchCachedHfModels.mockReset();
  searchHfHub.mockReset();
  listAllHfModels.mockReset();
  startDownload.mockReset();
  rpcQuery.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("cli-models commands", () => {
  it("accepts -p short flag on models list", async () => {
    listAllModels.mockResolvedValueOnce([
      { id: "fal-1", name: "Fal 1", provider: "fal" },
      { id: "openai-1", name: "OpenAI 1", provider: "openai" }
    ]);
    const { exitCode, stdout } = await runCli(["models", "list", "-p", "fal", "--json"]);
    expect(exitCode).toBeNull();
    expect(JSON.parse(stdout.trim())).toEqual([
      { id: "fal-1", name: "Fal 1", provider: "fal" }
    ]);
  });

  it("queries remote models.ollama without failing Zod validation on OllamaModel shape", async () => {
    const ollamaRow = {
      type: "llama_model",
      name: "llama3.2:latest",
      repo_id: "llama3.2:latest",
      modified_at: "",
      size: 0,
      digest: "",
      details: {}
    };
    rpcQuery.mockResolvedValueOnce([ollamaRow]);
    const { exitCode, stdout } = await runCli([
      "models",
      "ollama",
      "--api-url",
      "http://localhost:7777",
      "--json"
    ]);
    expect(exitCode).toBeNull();
    expect(rpcQuery).toHaveBeenCalledWith("models.ollama");
    expect(JSON.parse(stdout.trim())).toEqual([ollamaRow]);
  });

  it("filters local models huggingface --type by model type without passing type as filenamePatterns", async () => {
    readCachedHfModels.mockResolvedValueOnce([
      { id: "org/flux-1", name: "org/flux-1", type: "hf.flux", repo_id: "org/flux-1" },
      { id: "org/sd-1", name: "org/sd-1", type: "hf.stable_diffusion", repo_id: "org/sd-1" }
    ]);
    const { exitCode, stdout } = await runCli([
      "models",
      "huggingface",
      "--type",
      "hf.flux",
      "--json"
    ]);
    expect(exitCode).toBeNull();
    expect(readCachedHfModels).toHaveBeenCalledTimes(1);
    expect(searchCachedHfModels).not.toHaveBeenCalled();
    expect(JSON.parse(stdout.trim())).toEqual([
      { id: "org/flux-1", name: "org/flux-1", type: "hf.flux", repo_id: "org/flux-1" }
    ]);
  });

  it("combines local models huggingface --query and --type without passing type as filenamePatterns", async () => {
    searchCachedHfModels.mockResolvedValueOnce([
      { id: "org/flux-dev", name: "org/flux-dev", type: "hf.flux", repo_id: "org/flux-dev" },
      { id: "org/flux-lora", name: "org/flux-lora", type: "hf.lora", repo_id: "org/flux-lora" }
    ]);
    const { exitCode, stdout } = await runCli([
      "models",
      "huggingface",
      "--query",
      "flux",
      "--type",
      "hf.flux",
      "--json"
    ]);
    expect(exitCode).toBeNull();
    expect(searchCachedHfModels).toHaveBeenCalledWith(["*flux*"]);
    expect(JSON.parse(stdout.trim())).toEqual([
      { id: "org/flux-dev", name: "org/flux-dev", type: "hf.flux", repo_id: "org/flux-dev" }
    ]);
  });

  it("filters remote models huggingface --type results by model type", async () => {
    rpcQuery.mockResolvedValueOnce([
      { id: "org/flux-dev", name: "org/flux-dev", type: "hf.flux", repo_id: "org/flux-dev" },
      { id: "org/sd-1", name: "org/sd-1", type: "hf.stable_diffusion", repo_id: "org/sd-1" }
    ]);
    const { exitCode, stdout } = await runCli([
      "models",
      "huggingface",
      "--api-url",
      "http://localhost:7777",
      "--type",
      "hf.flux",
      "--json"
    ]);
    expect(exitCode).toBeNull();
    expect(JSON.parse(stdout.trim())).toEqual([
      { id: "org/flux-dev", name: "org/flux-dev", type: "hf.flux", repo_id: "org/flux-dev" }
    ]);
  });

  it("closes Python providers and local DB and emits JSON error when models list fails", async () => {
    listAllModels.mockRejectedValueOnce(new Error("provider boom"));
    const { exitCode, stdout, stderr } = await runCli(["models", "list", "--json"]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("provider boom");
    expect(JSON.parse(stdout.trim())).toEqual({ error: "provider boom" });
    expect(closePythonProviders).toHaveBeenCalledTimes(1);
    expect(closeLocalDb).toHaveBeenCalledTimes(1);
  });

  it("closes Python providers and local DB and emits JSON error on invalid models by-provider --kind", async () => {
    const { exitCode, stdout, stderr } = await runCli([
      "models",
      "by-provider",
      "openai",
      "--kind",
      "bogus",
      "--json"
    ]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Invalid --kind 'bogus'");
    expect(JSON.parse(stdout.trim()).error).toContain("Invalid --kind 'bogus'");
    expect(closePythonProviders).toHaveBeenCalledTimes(1);
    expect(closeLocalDb).toHaveBeenCalledTimes(1);
  });

  it("closes Python providers and local DB and emits JSON error when models providers setupLocalDb fails", async () => {
    setupLocalDb.mockRejectedValueOnce(new Error("db unavailable"));
    const { exitCode, stdout, stderr } = await runCli(["models", "providers", "--json"]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("db unavailable");
    expect(JSON.parse(stdout.trim())).toEqual({ error: "db unavailable" });
    expect(closePythonProviders).toHaveBeenCalledTimes(1);
    expect(closeLocalDb).toHaveBeenCalledTimes(1);
  });

  it("closes Python providers and local DB and emits JSON error when models list-hf fails via createProgram", async () => {
    searchHfHub.mockRejectedValueOnce(new Error("hub unreachable"));
    const { exitCode, stdout, stderr } = await runCli([
      "models",
      "list-hf",
      "qwen2",
      "--json"
    ]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("hub unreachable");
    expect(JSON.parse(stdout.trim())).toEqual({ error: "hub unreachable" });
    expect(closePythonProviders).toHaveBeenCalledTimes(1);
    expect(closeLocalDb).toHaveBeenCalledTimes(1);
  });

  it("closes Python providers and local DB when models download-hf reports an error status", async () => {
    startDownload.mockImplementationOnce(async (_repoId, opts: { onProgress?: (u: Record<string, unknown>) => void }) => {
      opts.onProgress?.({
        status: "error",
        repo_id: "org/missing",
        downloaded_files: 0,
        total_files: 1,
        downloaded_bytes: 0,
        total_bytes: 0,
        error: "404 Not Found"
      });
    });
    const { exitCode, stderr } = await runCli([
      "models",
      "download-hf",
      "--repo-id",
      "org/missing"
    ]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("404 Not Found");
    expect(closePythonProviders).toHaveBeenCalledTimes(1);
    expect(closeLocalDb).toHaveBeenCalledTimes(1);
  });

  it("closes Python providers and local DB and emits JSON error when models recommended fails via createProgram", async () => {
    const { exitCode, stdout, stderr } = await runCli([
      "models",
      "recommended",
      "--category",
      "bogus",
      "--json"
    ]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("Invalid --category 'bogus'");
    expect(JSON.parse(stdout.trim()).error).toContain("Invalid --category 'bogus'");
    expect(closePythonProviders).toHaveBeenCalledTimes(1);
    expect(closeLocalDb).toHaveBeenCalledTimes(1);
  });
});
