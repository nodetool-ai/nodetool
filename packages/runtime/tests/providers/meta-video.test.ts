import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { probeMedia } from "../../src/media/probe.js";
import { generateMedia } from "../../src/media/testing.js";
import { MetaProvider } from "../../src/providers/meta-provider.js";
import { closestMuseRatio, conditionMuseVideo } from "../../src/providers/meta-video.js";
import { appendContinuation } from "../../src/providers/video-continuation.js";

const VIDEO_MODEL = { id: "muse-video-2.0", name: "Muse Video 2.0", provider: "meta" as const };

let dir: string;
/** 5 s, 320x240 at 30 fps with sound: a clip Meta would refuse as is. */
let odd: Uint8Array;
/** 4 s, 1280x720 at 24 fps with sound: a clip at a Meta output size. */
let native: Uint8Array;

async function clip(name: string, size: string, rate: number, seconds: number): Promise<Uint8Array> {
  const outPath = path.join(dir, name);
  await generateMedia({
    outPath,
    video: { source: `testsrc2=size=${size}:rate=${rate}:duration=${seconds}` },
    audio: { source: `sine=frequency=440:duration=${seconds}` }
  });
  return new Uint8Array(await readFile(outPath));
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "meta-video-test-"));
  odd = await clip("odd.mp4", "320x240", 30, 5);
  native = await clip("native.mp4", "1280x720", 24, 4);
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

/** Fetch mock for one job: create, one in-progress poll, completed, content. */
function videoJobFetch(result: Uint8Array, seconds = "8") {
  let polls = 0;
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/videos") && init?.method === "POST") {
      return json({ id: "video_1", object: "video", status: "queued", progress: 0 });
    }
    if (url.endsWith("/v1/videos/video_1")) {
      polls += 1;
      return json(
        polls === 1
          ? { id: "video_1", status: "in_progress", progress: 0 }
          : { id: "video_1", status: "completed", progress: 100, seconds }
      );
    }
    if (url.endsWith("/v1/videos/video_1/content")) {
      return new Response(Buffer.from(result), { status: 200 });
    }
    throw new Error(`unexpected ${url}`);
  });
}

function provider(fetchMock: ReturnType<typeof vi.fn>): MetaProvider {
  const p = new MetaProvider(
    { META_API_KEY: "k" },
    { client: {} as never, fetchFn: fetchMock as unknown as typeof fetch }
  );
  // Polls wait 10 s between attempts in production.
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => {
    fn();
    return 0;
  }) as unknown as typeof setTimeout);
  return p;
}

function createBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/v1/videos") && init?.method === "POST");
  return JSON.parse(String(call![1].body)) as Record<string, unknown>;
}

describe("Meta Muse 2 models", () => {
  it("lists Muse Image 2 first and Muse Video 2 with its tasks and options", async () => {
    const p = new MetaProvider({ META_API_KEY: "k" }, { client: {} as never });
    const images = await p.getAvailableImageModels();
    expect(images[0]).toMatchObject({ id: "muse-image-2.0", supportedTasks: ["text_to_image", "image_to_image"] });
    const [video] = await p.getAvailableVideoModels();
    expect(video).toMatchObject({
      id: "muse-video-2.0",
      supportedTasks: [
        "text_to_video",
        "image_to_video",
        "reference_to_video",
        "video_to_video",
        "extend_video",
        "extend_video_end"
      ],
      resolutions: ["720p"],
      aspectRatios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
      endFrame: "none"
    });
    expect(video!.durations![0]).toBe(4);
    expect(video!.durations!.at(-1)).toBe(30);
    expect(p.getCapabilities()).toEqual(
      expect.arrayContaining(["text_to_video", "image_to_video", "reference_to_video", "video_to_video", "extend_video"])
    );
  });

  it("keeps Muse Video out of the language model list", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ data: [{ id: "muse-spark-1.3" }, { id: "muse-video-2.0" }] }));
    const p = new MetaProvider({ META_API_KEY: "k" }, { client: {} as never, fetchFn: fetchMock as never });
    expect((await p.getAvailableLanguageModels()).map((m) => m.id)).toEqual(["muse-spark-1.3"]);
  });
});

describe("Meta Muse Video 2 jobs", () => {
  it("creates, polls and downloads a text-to-video job and bills its seconds", async () => {
    const fetchMock = videoJobFetch(native);
    const p = provider(fetchMock);
    const out = await p.textToVideo({
      model: VIDEO_MODEL,
      prompt: "A diner at night",
      aspectRatio: "21:9",
      durationSeconds: 8.4,
      resolution: "720p"
    });
    expect(Buffer.from(out).equals(Buffer.from(native))).toBe(true);
    expect(createBody(fetchMock)).toEqual({
      model: "muse-video-2.0",
      prompt: "A diner at night",
      ratio: "21:9",
      duration: 8
    });
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ Authorization: "Bearer k" });
    expect(p.getTotalCost()).toBeCloseTo(8 * 0.08);
  });

  it("names the start image as the first frame", async () => {
    const fetchMock = videoJobFetch(native);
    const image = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).png().toBuffer());
    await provider(fetchMock).imageToVideo(image, { model: VIDEO_MODEL, prompt: "She turns around" });
    const body = createBody(fetchMock);
    expect(body.prompt).toBe("@Image1 is the first frame of the video. She turns around");
    expect(body.reference_images).toEqual([{ image_url: expect.stringMatching(/^data:image\/png;base64,/) }]);
  });

  it("sends reference images and audio clips by data URL", async () => {
    const fetchMock = videoJobFetch(native);
    const image = new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: "blue" } }).png().toBuffer());
    const wav = new Uint8Array(Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVEfmt "), Buffer.alloc(32)]));
    await provider(fetchMock).referenceToVideo(
      { images: [image], videos: [], audios: [wav] },
      { model: VIDEO_MODEL, prompt: "@Image1 says hello in the voice of @Audio1" }
    );
    const body = createBody(fetchMock);
    expect(body.reference_images).toHaveLength(1);
    expect(body.reference_audios).toEqual([{ audio_url: expect.stringMatching(/^data:audio\/(wav|x-wav);base64,/) }]);
    expect(body).not.toHaveProperty("reference_videos");
  });

  it("refuses unsupported ratios, resolutions and end frames before spending", async () => {
    const fetchMock = vi.fn();
    const p = provider(fetchMock);
    await expect(p.textToVideo({ model: VIDEO_MODEL, prompt: "x", aspectRatio: "2:3" })).rejects.toThrow(/aspect ratios/);
    await expect(p.textToVideo({ model: VIDEO_MODEL, prompt: "x", resolution: "1080p" })).rejects.toThrow(/720p only/);
    await expect(
      p.imageToVideo(new Uint8Array([1]), { model: VIDEO_MODEL, prompt: "x", endImage: new Uint8Array([1]) })
    ).rejects.toThrow(/end frame/);
    await expect(
      p.extendVideo(native, { model: VIDEO_MODEL, prompt: "x", mode: "start", durationSeconds: 5 })
    ).rejects.toThrow(/end only/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a content policy failure with its code", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? json({ id: "video_1", status: "queued" })
        : json({ id: "video_1", status: "failed", error: { code: "content_policy_violation", message: "Refused" } })
    );
    await expect(provider(fetchMock).textToVideo({ model: VIDEO_MODEL, prompt: "x" })).rejects.toThrow(
      "Refused (content_policy_violation)"
    );
  });

  it("conditions an edit source to a Meta size at 24 fps and bills input seconds", async () => {
    const fetchMock = videoJobFetch(native, "5");
    const p = provider(fetchMock);
    await p.videoToVideo(odd, { model: VIDEO_MODEL, prompt: "Make it snow on @Video1" });
    const body = createBody(fetchMock);
    expect(body.ratio).toBe("4:3");
    expect(body.duration).toBe(5);
    const [ref] = body.reference_videos as { video_url: string }[];
    const sent = Buffer.from(ref!.video_url.replace(/^data:video\/mp4;base64,/, ""), "base64");
    const probe = await probeMedia(new Uint8Array(sent));
    expect([probe.video!.width, probe.video!.height]).toEqual([960, 720]);
    expect(probe.video!.nominalFps).toBe(24);
    expect(probe.audio).not.toBeNull();
    expect(p.getTotalCost()).toBeCloseTo(10 * 0.08, 1);
  }, 60_000);

  it("continues a clip and returns the source followed by the new footage", async () => {
    const fetchMock = videoJobFetch(native, "4");
    const out = await provider(fetchMock).extendVideo(native, {
      model: VIDEO_MODEL,
      prompt: "He walks out",
      mode: "end",
      durationSeconds: 4
    });
    const body = createBody(fetchMock);
    expect(body).toMatchObject({ ratio: "16:9", duration: 4, previous_video: { video_url: expect.stringMatching(/^data:video\/mp4;base64,/) } });
    const probe = await probeMedia(out);
    expect(probe.durationSec).toBeGreaterThan(7.8);
    expect(probe.durationSec).toBeLessThan(8.3);
    expect([probe.video!.width, probe.video!.height]).toEqual([1280, 720]);
  }, 60_000);
});

describe("Muse video helpers", () => {
  it("passes a clip that already fits through unchanged", async () => {
    const result = await conditionMuseVideo(native, { window: "first" });
    expect(result.bytes).toBe(native);
    expect(result.ratio).toBe("16:9");
  });

  it("refuses clips shorter than 4 seconds", async () => {
    const short = await clip("short.mp4", "1280x720", 24, 2);
    await expect(conditionMuseVideo(short, { window: "first" })).rejects.toThrow(/at least 4 seconds/);
  }, 30_000);

  it("picks the closest served ratio", () => {
    expect(closestMuseRatio(1920, 1080)).toBe("16:9");
    expect(closestMuseRatio(1080, 1920)).toBe("9:16");
    expect(closestMuseRatio(2560, 1080)).toBe("21:9");
    expect(closestMuseRatio(500, 500)).toBe("1:1");
  });

  it("joins a source to a continuation at the continuation's size", async () => {
    const out = await appendContinuation(odd, native);
    const probe = await probeMedia(out);
    expect([probe.video!.width, probe.video!.height]).toEqual([1280, 720]);
    expect(probe.durationSec).toBeGreaterThan(8.8);
    expect(probe.durationSec).toBeLessThan(9.3);
    expect(probe.audio).not.toBeNull();
  }, 60_000);
});
