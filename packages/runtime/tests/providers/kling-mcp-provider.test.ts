import { ProcessingContext } from "../../src/context.js";
import { getProvider, isProviderConfigured } from "../../src/providers/builtin-registry.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setExternalMcpResolver, type ExternalMcpAccess } from "../../src/external-mcp-access.js";
import { KlingMcpProvider, klingResult } from "../../src/providers/kling-mcp-provider.js";
import { safeFetch } from "../../src/providers/safe-url.js";
import { recordGenerationReceiptAsync } from "../../src/generation-receipt.js";

vi.mock("../../src/providers/safe-url.js", () => ({ safeFetch: vi.fn() }));
vi.mock("../../src/generation-receipt.js", () => ({ recordGenerationReceiptAsync: vi.fn() }));

const model = { provider: "kling_mcp", id: "kling-video-v4_0", name: "Kling" };
const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const catalog = {
  availableModels: {
    image_to_video: {
      models: [
        {
          model: model.id,
          inputs: [{ name: "first_image", required: true }],
          arguments: [
            { name: "prompt", required: true },
            { name: "duration", allowedValues: ["5", "10"] }
          ]
        }
      ]
    }
  }
};

function setup(enabled = true) {
  const call = vi.fn<ExternalMcpAccess["call"]>();
  const api: ExternalMcpAccess = {
    servers: async () => (enabled ? [{ id: "kling_ai", name: "Kling" }] : []),
    tools: async () => [],
    call
  };
  setExternalMcpResolver((id) => (id === "alice" ? api : null));
  const provider = new KlingMcpProvider({ _userId: "alice" });
  return { call, provider };
}
const reply = (value: unknown) => ({
  text: JSON.stringify(value),
  isError: false,
  images: [],
  links: []
});
afterEach(() => {
  setExternalMcpResolver(null);
  vi.resetAllMocks();
});

describe("Kling AI MCP", () => {
  it("scopes access to an enabled server owned by the current user", async () => {
    const { call, provider } = setup(false);
    await expect(provider.getAvailableVideoModels()).rejects.toThrow("Enable kling_ai");
    await expect(new KlingMcpProvider({ _userId: "bob" }).getAvailableVideoModels()).rejects.toThrow(
      "connected"
    );
    await expect(new KlingMcpProvider().getAvailableVideoModels()).rejects.toThrow("connected");
    expect(call).not.toHaveBeenCalled();
  });
  it("discovers only advertised tasks without submitting a job", async () => {
    const { call, provider } = setup();
    call.mockResolvedValue(reply(catalog));
    expect(await provider.getAvailableVideoModels()).toMatchObject([
      { id: model.id, durations: [5, 10], supportedTasks: ["image_to_video"] }
    ]);
    expect(await provider.getAvailableImageModels()).toEqual([]);
    await expect(provider.textToVideo({ model, prompt: "pan" })).rejects.toThrow("does not offer");
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("uploads a frame, submits once and imports the result instead of its cover", async () => {
    const { call, provider } = setup();
    call
      .mockResolvedValueOnce(reply(catalog))
      .mockResolvedValueOnce(reply({ ticket: "test", upload_url: "https://example.com/upload" }))
      .mockResolvedValueOnce(reply({ generation_id: "job" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [
            {
              status: "succeeded",
              coverUrl: "https://example.com/cover",
              resources: [{ url: "https://example.com/clip" }]
            }
          ]
        })
      );
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(Response.json({ url: "https://example.com/frame" }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2])));
    expect(
      await provider.imageToVideo(image, { model, prompt: "pan", durationSeconds: 5 })
    ).toEqual(new Uint8Array([1, 2]));
    expect(call.mock.calls.map((c) => c[1])).toEqual([
      "who_am_i",
      "file_upload",
      "image_to_video",
      "query_tasks"
    ]);
    expect(call.mock.calls[2][2]).toEqual({
      model: model.id,
      arguments: [
        { name: "prompt", value: "pan" },
        { name: "duration", value: "5" }
      ],
      inputs: [{ inputType: "URL", name: "first_image", url: "https://example.com/frame" }]
    });
    expect(recordGenerationReceiptAsync).toHaveBeenCalledWith({ provider_request_id: "job" });
    expect(vi.mocked(safeFetch).mock.calls[1][0]).toBe("https://example.com/clip");
  });
  it("retries transient result download errors without resubmitting the job", async () => {
    const { call, provider } = setup();
    call
      .mockResolvedValueOnce(reply(catalog))
      .mockResolvedValueOnce(reply({ ticket: "test", upload_url: "https://example.com/upload" }))
      .mockResolvedValueOnce(reply({ generation_id: "job" }))
      .mockResolvedValueOnce(
        reply({
          tasks: [{ status: "succeeded", resources: [{ url: "https://example.com/clip" }] }]
        })
      );
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(Response.json({ url: "https://example.com/frame" }))
      .mockResolvedValueOnce(
        new Response("busy", { status: 503, headers: { "Retry-After": "0" } })
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([3, 4])));
    expect(
      await provider.imageToVideo(image, { model, prompt: "pan", durationSeconds: 5 })
    ).toEqual(new Uint8Array([3, 4]));
    expect(call.mock.calls.filter((c) => c[1] === "image_to_video")).toHaveLength(1);
    expect(vi.mocked(safeFetch)).toHaveBeenCalledTimes(3);
  });
  it("rejects unsupported options before sending references", async () => {
    const { call, provider } = setup();
    call.mockResolvedValue(reply(catalog));
    await expect(
      provider.imageToVideo(image, { model, prompt: "pan", durationSeconds: 7 })
    ).rejects.toThrow("Unsupported Kling duration");
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("does not consume covers or failed results", () => {
    expect(
      klingResult({ status: "running", url: "https://example.com/cover" }, true)
    ).toBeUndefined();
    expect(() => klingResult({ tasks: [{ status: "failed" }] }, true)).toThrow("failed");
  });
  it("registers kling_mcp per user without reading the API key", async () => {
    const { call } = setup();
    call.mockResolvedValue(reply(catalog));
    const secret = vi.fn(async () => null);
    expect(await isProviderConfigured("kling_mcp", secret, "alice")).toBe(true);
    expect(await isProviderConfigured("kling_mcp", secret, "bob")).toBe(false);
    expect(await isProviderConfigured("kling_mcp", secret)).toBe(false);
    const aliceCtx = new ProcessingContext({ userId: "alice" });
    const bobCtx = new ProcessingContext({ userId: "bob" });
    expect(await aliceCtx.isProviderConfigured("kling_mcp")).toBe(true);
    expect(await bobCtx.isProviderConfigured("kling_mcp")).toBe(false);
    const p = await getProvider("kling_mcp", secret, "alice");
    expect(await p.getAvailableVideoModels()).toMatchObject([
      { id: model.id, provider: "kling_mcp" }
    ]);
    expect(secret).not.toHaveBeenCalled();
  });
});
