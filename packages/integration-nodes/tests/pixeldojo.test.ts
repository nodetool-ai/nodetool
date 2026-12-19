import { afterEach, expect, it, vi } from "vitest";
import { NodeRegistry } from "@nodetool-ai/node-sdk";
import { ProcessingContext } from "@nodetool-ai/runtime";
import {
  ALL_INTEGRATION_NODES,
  PIXELDOJO_NODES,
  PixelDojoImageNode,
  PixelDojoVideoNode,
  PixelDojoClipNode
} from "../src/index.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("registers the three media nodes with one secret and optional image inputs", () => {
  const registry = new NodeRegistry();
  for (const node of PIXELDOJO_NODES) {
    expect(ALL_INTEGRATION_NODES).toContain(node);
    registry.register(node);
  }
  expect(registry.list()).toHaveLength(3);
  for (const meta of registry.listMetadata()) {
    expect(meta.required_settings).toEqual(["PIXELDOJO_API_KEY"]);
    expect(meta.properties.find((p) => p.name === "prompt")).toBeDefined();
    const input = meta.properties.find((p) => p.name === "image" || p.name === "video");
    expect(input?.required).toBe(meta.node_type === "pixeldojo.video.Edit");
  }
});

function context(): ProcessingContext {
  const ctx = new ProcessingContext({ jobId: "test" });
  ctx.setSecretResolver((key) => (key === "PIXELDOJO_API_KEY" ? "test-only" : null));
  return ctx;
}

it("routes image, frame and clip inputs without forwarding credentials to downloads", async () => {
  vi.stubEnv("NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH", "1");
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const mp4 = Buffer.from("00000018667479706d703432", "hex");
  const input = "https://cdn.test/input";
  const url = "https://cdn.test/result";
  const calls: Array<{ model: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal("fetch", async (uri: string, init: RequestInit) => {
    const target = new URL(uri);
    const auth = new Headers(init.headers).get("Authorization");
    const image = calls.at(-1)?.model.startsWith("p-image");
    if (target.href === url) {
      expect(auth).toBeNull();
      return new Response(image ? png : mp4);
    }
    expect(target.host).toBe("pixeldojo.ai");
    expect(auth).toBe("Bearer test-only");
    if (target.pathname.endsWith("/upload")) {
      expect((init.body as FormData).get("file")).toBeInstanceOf(File);
      return Response.json({ url: input });
    }
    if (target.pathname.endsWith("/run")) {
      expect(new Headers(init.headers).get("Idempotency-Key")).toBeTruthy();
      calls.push({ model: target.pathname.split("/").at(-2)!, body: JSON.parse(String(init.body)) });
      return Response.json({ jobId: "job_1" });
    }
    expect(target.pathname).toBe("/api/v1/jobs/job_1");
    return Response.json({ status: "completed", output: image ? { images: [url] } : { video: url } });
  });
  const ctx = context();
  const still = Object.assign(new PixelDojoImageNode(), { prompt: "a balloon" });
  const image = (await still.process(ctx)).output;
  expect(image).toEqual({ type: "image", data: png.toString("base64") });
  await Object.assign(still, { image }).process(ctx);
  const movie = Object.assign(new PixelDojoVideoNode(), { prompt: "drift", duration: 3 });
  await movie.process(ctx);
  const video = (await Object.assign(movie, { image }).process(ctx)).output;
  expect(video).toEqual({ type: "video", data: mp4.toString("base64") });
  for (const action of ["edit", "extend", "1080p", "4k"]) {
    await Object.assign(new PixelDojoClipNode(), { video, action, prompt: "sunset", seconds: 2 }).process(
      ctx
    );
  }
  expect(calls.map((c) => c.model)).toEqual([
    "p-image",
    "p-image-edit",
    "p-video",
    "p-video",
    "p-video-edit",
    "grok-video-extend",
    "p-video-upscale",
    "p-video-upscale"
  ]);
  expect(calls[1].body.images).toEqual([input]);
  expect(calls[2].body.image).toBeUndefined();
  expect(calls[3].body.image).toBe(input);
  expect(calls[4].body.video).toBe(input);
  expect(calls[5].body).toMatchObject({ video_url: input, extension_duration: 2 });
  expect(calls.slice(-2).map((c) => c.body.target)).toEqual(["1080p", "4k"]);
});

it("rejects invalid inputs before a paid request", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  await expect(new PixelDojoImageNode().process(context())).rejects.toThrow("prompt");
  const clip = Object.assign(new PixelDojoClipNode(), { action: "4k" });
  await expect(clip.process(context())).rejects.toThrow("Connect a media asset");
  expect(send).not.toHaveBeenCalled();
});
