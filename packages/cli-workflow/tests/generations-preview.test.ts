import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assetKind, promptOf, startGalleryServer, type GalleryGeneration } from "../src/commands/generations-preview.js";

const IMAGE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";
const VIDEO = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2";

let dir: string;
let close: (() => Promise<void>) | undefined;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "gallery-test-")); });
afterEach(async () => { await close?.(); close = undefined; await rm(dir, { recursive: true, force: true }); });

function generation(id: string, assets: GalleryGeneration["assets"], extra: Partial<GalleryGeneration> = {}): GalleryGeneration {
  return { id, status: "completed", provider: "fal_ai", model: "flux", capability: "text_to_image", cost: 0.02, prompt: "a fox",
    startedAt: null, durationSeconds: null, error: null, assets, ...extra };
}

async function serve(generations: () => GalleryGeneration[], token?: string) {
  await writeFile(join(dir, "image.png"), Buffer.from("png-bytes"));
  await writeFile(join(dir, "video.mp4"), Buffer.from("0123456789"));
  const files: Record<string, string> = { [IMAGE]: join(dir, "image.png"), [VIDEO]: join(dir, "video.mp4") };
  const started = await startGalleryServer({
    title: "Generations", host: "127.0.0.1", port: 0,
    list: async () => generations(),
    assetPath: async (id) => files[id] ?? null,
    ...(token !== undefined && { token })
  });
  close = started.close;
  return `http://127.0.0.1:${started.port}`;
}

describe("generations gallery", () => {
  it("lists generations with the total cost", async () => {
    const base = await serve(() => [
      generation("g1", [{ id: IMAGE, name: "fox.png", contentType: "image/png", kind: "image" }]),
      generation("g2", [], { status: "failed", cost: null, error: "content policy" })
    ]);
    const body = await (await fetch(`${base}/api/generations`)).json();
    expect(body.totalCost).toBeCloseTo(0.02);
    expect(body.generations.map((g: GalleryGeneration) => g.id)).toEqual(["g1", "g2"]);
    expect((await fetch(`${base}/`)).headers.get("content-type")).toMatch(/text\/html/);
  });

  it("serves only assets a listed generation produced, with byte ranges", async () => {
    let shown = [generation("g1", [{ id: VIDEO, name: "clip.mp4", contentType: "video/mp4", kind: "video" }])];
    const base = await serve(() => shown);
    const ranged = await fetch(`${base}/asset/${VIDEO}`, { headers: { Range: "bytes=2-5" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-type")).toBe("video/mp4");
    expect(await ranged.text()).toBe("2345");
    expect((await fetch(`${base}/asset/${IMAGE}`)).status).toBe(404);
    shown = [];
    await fetch(`${base}/api/generations`);
    expect((await fetch(`${base}/asset/${VIDEO}`)).status).toBe(404);
  });

  it("keeps an unexpected error's text out of the response", async () => {
    const base = await serve(() => { throw new Error("/secret/db.sqlite3 is locked"); });
    const response = await fetch(`${base}/api/generations`);
    expect(response.status).toBe(500);
    expect((await response.json()).error).not.toContain("secret");
  });

  it("requires the token, then accepts its cookie", async () => {
    const base = await serve(() => [], "secret");
    expect((await fetch(`${base}/api/generations`)).status).toBe(401);
    const opened = await fetch(`${base}/?token=secret`);
    const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect((await fetch(`${base}/api/generations`, { headers: { cookie } })).status).toBe(200);
  });

  it("reads the prompt from common parameter names and classifies media", () => {
    expect(promptOf({ prompt: "fox" })).toBe("fox");
    expect(promptOf({ input: { text: "nested" } })).toBe("nested");
    expect(promptOf({ prompt: "  " })).toBeNull();
    expect(promptOf(null)).toBeNull();
    expect(assetKind("video/mp4")).toBe("video");
    expect(assetKind("audio/wav")).toBe("audio");
    expect(assetKind("application/pdf")).toBe("other");
  });
});
