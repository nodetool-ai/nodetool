import { describe, expect, it, vi } from "vitest";
import { createServerHost } from "../src/index.js";

const request = {
  mode: "image",
  prompt: "A mountain landscape",
  projectId: "personal:creator"
} as const;
const baseUrl = "https://editor.example";

describe("server host optional capabilities", () => {
  it("only exposes generation and models when a connection is supplied", () => {
    const host = createServerHost({ baseUrl });
    expect(host.generation).toBeUndefined();
    expect(host.models).toBeUndefined();
    host.dispose();
  });

  it("passes the project to the shared RPC and publishes the resulting asset IDs", async () => {
    const reply = Promise.withResolvers<{ asset_ids: string[] }>();
    const rpcRequest = vi.fn(() => reply.promise);
    const host = createServerHost({
      baseUrl,
      generationConnection: { rpcRequest, estimate: async () => 0.3 }
    });
    expect(await host.generation!.estimate(request)).toBe(0.3);
    const job = await host.generation!.start(request);
    expect(rpcRequest).toHaveBeenCalledWith(
      "generate_media",
      {
        mode: request.mode,
        prompt: request.prompt,
        project_id: request.projectId
      },
      undefined,
      expect.any(AbortSignal)
    );
    const progress = vi.fn();
    const removed = vi.fn();
    job.subscribe(progress);
    job.subscribe(removed)();
    const assetId = "0123456789abcdef0123456789abcdef";
    reply.resolve({ asset_ids: [assetId] });
    await expect(job.result).resolves.toEqual([assetId]);
    expect(progress.mock.calls).toEqual([[0], [1]]);
    expect(removed.mock.calls).toEqual([[0]]);
    host.dispose();
  });

  it("cancels only the requested job and releases remaining work on disposal", async () => {
    const host = createServerHost({
      baseUrl,
      generationConnection: {
        rpcRequest(_command, _data, _timeout, signal) {
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason));
          });
        }
      }
    });
    const first = await host.generation!.start(request);
    const second = await host.generation!.start(request);
    const progress = vi.fn();
    second.subscribe(progress);
    await host.generation!.cancel(first.id);
    await expect(first.result).rejects.toMatchObject({ name: "AbortError" });
    host.dispose();
    await expect(second.result).rejects.toMatchObject({ name: "AbortError" });
    expect(progress.mock.calls).toEqual([[0]]);
    await expect(host.generation!.start(request)).rejects.toMatchObject({
      name: "AbortError"
    });
  });

  it("lists available models and scopes remembered choices to one host", async () => {
    const options = {
      baseUrl,
      generationConnection: { rpcRequest: async () => ({ asset_ids: [] }) },
      fetch: vi.fn(async () =>
        Response.json([{ result: { data: [{ id: "m", name: "M" }] } }])
      )
    };
    const first = createServerHost(options);
    const second = createServerHost(options);
    expect(await first.models!.list("text_to_image")).toEqual([
      { id: "m", name: "M" }
    ]);
    expect(options.fetch).toHaveBeenCalledWith(
      baseUrl + "/trpc/models.availableForKind?batch=1",
      expect.objectContaining({
        body: JSON.stringify({ 0: { kind: "text_to_image" } })
      })
    );
    first.models!.remember("text_to_image", "m");
    expect(first.models!.defaultFor("text_to_image")).toBe("m");
    expect(second.models!.defaultFor("text_to_image")).toBeUndefined();
    first.dispose();
    second.dispose();
  });
});
