import { describe, it, expect, vi } from "vitest";
import { fetchComfyServerStatus } from "../src/nodes/comfy-server-status.js";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });

describe("fetchComfyServerStatus", () => {
  it("reports version, device and the model folders", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      if (url.endsWith("/system_stats")) {
        return json({
          system: { comfyui_version: "0.3.68" },
          devices: [{ name: "cuda:0 NVIDIA GeForce RTX 4070" }]
        });
      }
      if (url.endsWith("/models/checkpoints")) {
        return json(["sd_xl_base_1.0.safetensors", "dreamshaper_8.safetensors"]);
      }
      if (url.endsWith("/models/loras")) {
        return json(["detail.safetensors"]);
      }
      return json({ error: "not found" }, 404);
    }) as typeof fetch;

    const status = await fetchComfyServerStatus("127.0.0.1:8188/", { fetchImpl });

    expect(status).toEqual({
      url: "http://127.0.0.1:8188",
      version: "0.3.68",
      device: "cuda:0 NVIDIA GeForce RTX 4070",
      models: {
        checkpoints: ["sd_xl_base_1.0.safetensors", "dreamshaper_8.safetensors"],
        diffusion_models: null,
        loras: ["detail.safetensors"]
      }
    });
    expect(seen).toContain("http://127.0.0.1:8188/system_stats");
  });

  it("says nothing answered when the connection fails", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(
      fetchComfyServerStatus("http://127.0.0.1:8188", { fetchImpl })
    ).rejects.toThrow(/Nothing answered at http:\/\/127\.0\.0\.1:8188\. Start ComfyUI/);
  });

  it("says the address may not be ComfyUI on an HTTP error", async () => {
    const fetchImpl = (async () => json({}, 404)) as typeof fetch;
    await expect(
      fetchComfyServerStatus("http://127.0.0.1:8188", { fetchImpl })
    ).rejects.toThrow(/HTTP 404\. It may not be a ComfyUI server/);
  });

  it("builds endpoint URLs safely with query/fragment and sanitizes returned url and errors", async () => {
    const seen: string[] = [];
    const folderCancel = vi.fn(async () => undefined);
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      if (url.includes("/system_stats")) {
        return json({
          system: { comfyui_version: "0.3.70" },
          devices: [{ name: "cuda:0" }]
        });
      }
      return {
        ok: false,
        status: 404,
        body: { cancel: folderCancel }
      } as unknown as Response;
    }) as typeof fetch;

    const rawUrl = "https://alice:s3cr3t@comfy.example.com:8188/sub/?token=tok123#frag";
    const status = await fetchComfyServerStatus(rawUrl, { fetchImpl });

    expect(status.url).toBe("https://comfy.example.com:8188/sub");
    expect(seen).toContain(
      "https://alice:s3cr3t@comfy.example.com:8188/sub/system_stats?token=tok123"
    );
    expect(seen).toContain(
      "https://alice:s3cr3t@comfy.example.com:8188/sub/models/checkpoints?token=tok123"
    );
    expect(folderCancel).toHaveBeenCalledTimes(3);

    const statsCancel = vi.fn(async () => undefined);
    const httpErr = await fetchComfyServerStatus(rawUrl, {
      fetchImpl: (async () => ({
        ok: false,
        status: 500,
        body: { cancel: statsCancel }
      })) as unknown as typeof fetch
    }).catch((err: unknown) => err as Error);
    expect(httpErr.message).toContain("https://comfy.example.com:8188/sub");
    expect(httpErr.message).not.toContain("s3cr3t");
    expect(httpErr.message).not.toContain("tok123");
    expect(statsCancel).toHaveBeenCalledTimes(1);

    const netErr = await fetchComfyServerStatus(rawUrl, {
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch
    }).catch((err: unknown) => err as Error);
    expect(netErr.message).toContain("https://comfy.example.com:8188/sub");
    expect(netErr.message).not.toContain("s3cr3t");
    expect(netErr.message).not.toContain("tok123");

    const badJsonErr = await fetchComfyServerStatus(rawUrl, {
      fetchImpl: (async () =>
        new Response("not-json", { status: 200 })) as typeof fetch
    }).catch((err: unknown) => err as Error);
    expect(badJsonErr.message).toContain("https://comfy.example.com:8188/sub");
    expect(badJsonErr.message).not.toContain("s3cr3t");
    expect(badJsonErr.message).not.toContain("tok123");
  });
});
