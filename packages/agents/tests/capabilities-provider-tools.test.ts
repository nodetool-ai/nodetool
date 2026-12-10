// The provider tools a mount with no database serves (the sidecar's MCP
// endpoint): the registry's own capabilities, run through the same gate.
import { describe, expect, it, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";

import { capabilityForName, capabilitySpec } from "../src/capabilities/registry.js";
import {
  PROVIDER_MCP_TOOLS,
  providerToolRun
} from "../src/capabilities/provider-tools.js";
import { withGenerationSeam } from "./_helpers/generation-seam.js";

function context(predict: ReturnType<typeof vi.fn>): ProcessingContext {
  return withGenerationSeam({
    userId: "user-1",
    runProviderPrediction: predict
  }) as unknown as ProcessingContext;
}

describe("the provider tools", () => {
  it("are the registry's specs and implementations, not copies", async () => {
    expect(PROVIDER_MCP_TOOLS.map((entry) => entry.spec.name)).toEqual([
      "find_model",
      "list_providers",
      "list_models",
      "generate_text",
      "transcribe_audio"
    ]);
    for (const entry of PROVIDER_MCP_TOOLS) {
      expect(capabilitySpec(entry.spec.name)).toBe(entry.spec);
    }
    const viaRegistry = await capabilityForName("generate_text").impl(
      providerToolRun({ context: context(vi.fn()), providers: {}, host: "test" }),
      { provider: "fake" }
    );
    const direct = await PROVIDER_MCP_TOOLS[3].impl(
      providerToolRun({ context: context(vi.fn()), providers: {}, host: "test" }),
      { provider: "fake" }
    );
    expect(direct).toEqual(viaRegistry);
  });

  it("run generate_text through the gate on the call's context", async () => {
    const predict = vi.fn(async () => ({ role: "assistant", content: "Blue" }));
    const run = providerToolRun({ context: context(predict), providers: {}, host: "test" });
    const result = await run.invoke("generate_text", {
      provider: "fake",
      model: "fake-model-v1",
      prompt: "Name a color."
    });
    expect(result).toEqual({ type: "text", provider: "fake", model: "fake-model-v1", text: "Blue" });
    expect(predict).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "fake", capability: "generate_message" })
    );
  });

  it("reach no other capability", async () => {
    const run = providerToolRun({ context: context(vi.fn()), providers: {}, host: "test" });
    expect(await run.invoke("generate_image", { prompt: "a fox" })).toEqual({
      error: "Unknown tool: generate_image"
    });
  });

  it("refuse a call the run's signal already stopped", async () => {
    const stopped = new AbortController();
    stopped.abort();
    const run = providerToolRun({
      context: context(vi.fn()),
      providers: {},
      host: "test",
      signal: stopped.signal
    });
    await expect(run.invoke("list_providers", {})).rejects.toThrow();
  });
});
