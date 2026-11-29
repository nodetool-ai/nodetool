/**
 * The music editing tasks (cover, extend, inpaint, stem separation) on the
 * providers that implement them: request shapes, model listings and the
 * guards that refuse a task a model cannot do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zipSync } from "fflate";
import { AceStepProvider } from "../../src/providers/ace-step-provider.js";
import { ElevenLabsProvider } from "../../src/providers/elevenlabs-provider.js";
import { FalProvider } from "../../src/providers/fal-provider.js";
import { encodeWav, sineSamples } from "../../src/media/testing.js";
import { dispatchCapability } from "../../src/node-context/provider-dispatch.js";
import type { ProviderCallHost } from "../../src/node-context/context-host.js";
import type { BaseProvider } from "../../src/providers/base-provider.js";

vi.mock("@fal-ai/client", () => ({
  createFalClient: vi.fn(() => ({ subscribe: vi.fn(), storage: { upload: vi.fn() } }))
}));

const MP3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);

/** A real WAV of `seconds` length, so duration probing has something to read. */
function wav(seconds: number): Uint8Array {
  return encodeWav(
    sineSamples({ sampleRate: 8000, channels: 1, durationSec: seconds, frequency: 440 }),
    8000,
    1
  );
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

function audioResponse(bytes: Uint8Array): Response {
  return new Response(new Uint8Array(bytes), { status: 200 });
}

describe("AceStepProvider", () => {
  const model = { id: "acestep-v15-base", name: "base", provider: "ace_step" as const };

  /** A server that queues one task, finishes it on the first poll, serves mp3. */
  function server() {
    const forms: FormData[] = [];
    const urls: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/release_task")) {
        forms.push(init?.body as FormData);
        return jsonResponse({ data: { task_id: "t1", status: "queued" }, code: 200, error: null });
      }
      if (url.endsWith("/query_result")) {
        return jsonResponse({
          data: [
            {
              task_id: "t1",
              status: 1,
              result: JSON.stringify([{ file: "/v1/audio?path=%2Ftmp%2Fa.mp3", status: 1 }])
            }
          ],
          code: 200,
          error: null
        });
      }
      if (url.includes("/v1/audio")) return audioResponse(MP3);
      if (url.endsWith("/v1/models")) {
        return jsonResponse({
          data: { models: [{ name: "acestep-v15-turbo" }, { name: "acestep-v15-base" }] },
          code: 200
        });
      }
      throw new Error(`unexpected ${url}`);
    });
    const provider = new AceStepProvider(
      { ACE_STEP_API_URL: "http://127.0.0.1:8001/", ACE_STEP_API_KEY: "secret" },
      { fetchFn: fetchFn as unknown as typeof fetch, pollIntervalMs: 1 }
    );
    return { provider, forms, urls, fetchFn };
  }

  it("lists the server's models with the music tasks it runs", async () => {
    const { provider } = server();
    const models = await provider.getAvailableMusicModels();
    expect(models.map((m) => m.id)).toEqual(["acestep-v15-turbo", "acestep-v15-base"]);
    expect(models[0].supportedTasks).toEqual([
      "text_to_music",
      "music_cover",
      "music_inpaint"
    ]);
    expect(provider.getCapabilities()).toEqual(
      expect.arrayContaining(["text_to_music", "music_cover", "music_inpaint"])
    );
  });

  it("lists no models when the server is unreachable", async () => {
    const provider = new AceStepProvider(
      { ACE_STEP_API_URL: "http://127.0.0.1:1" },
      { fetchFn: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch }
    );
    expect(await provider.getAvailableMusicModels()).toEqual([]);
  });

  it("submits text2music with one result, polls and downloads from the server", async () => {
    const { provider, forms, urls, fetchFn } = server();
    const out = await provider.textToMusic({
      model,
      prompt: "upbeat pop",
      lyrics: "[Verse]\nhello",
      durationSeconds: 30,
      seed: 7
    });
    expect(out.data).toEqual(MP3);
    expect(out.mimeType).toBe("audio/mpeg");
    const form = forms[0];
    expect(form.get("task_type")).toBe("text2music");
    expect(form.get("model")).toBe("acestep-v15-base");
    expect(form.get("batch_size")).toBe("1");
    expect(form.get("prompt")).toBe("upbeat pop");
    expect(form.get("lyrics")).toBe("[Verse]\nhello");
    expect(form.get("audio_duration")).toBe("30");
    expect(form.get("use_random_seed")).toBe("false");
    expect(form.get("seed")).toBe("7");
    expect(urls.at(-1)).toBe("http://127.0.0.1:8001/v1/audio?path=%2Ftmp%2Fa.mp3");
    const headers = (fetchFn.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer secret");
  });

  it("sends a cover with source and reference audio as files", async () => {
    const { provider, forms } = server();
    await provider.musicCover(MP3, {
      model,
      prompt: "jazz",
      strength: 0.3,
      styleReference: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])
    });
    const form = forms[0];
    expect(form.get("task_type")).toBe("cover");
    expect(form.get("audio_cover_strength")).toBe("0.3");
    expect((form.get("src_audio") as File).name).toBe("src_audio.mp3");
    expect((form.get("reference_audio") as File).name).toBe("reference_audio.wav");
  });

  it("maps inpaint modes to repaint, lego and extract", async () => {
    const { provider, forms } = server();
    await provider.musicInpaint(MP3, { model, startSeconds: 10, endSeconds: 20, prompt: "new chorus" });
    expect(forms[0].get("task_type")).toBe("repaint");
    expect(forms[0].get("repainting_start")).toBe("10");
    expect(forms[0].get("repainting_end")).toBe("20");
    expect(forms[0].get("chunk_mask_mode")).toBe("explicit");

    await provider.musicInpaint(MP3, { model, mode: "layer", track: "drums" });
    expect(forms[1].get("task_type")).toBe("lego");
    expect(forms[1].get("track_name")).toBe("drums");
    expect(forms[1].get("repainting_start")).toBeNull();

    await provider.musicInpaint(MP3, { model, mode: "extract", track: "vocals" });
    expect(forms[2].get("task_type")).toBe("extract");
  });

  it("refuses layer and extract on a turbo model or an unknown track", async () => {
    const { provider } = server();
    await expect(
      provider.musicInpaint(MP3, {
        model: { ...model, id: "acestep-v15-turbo" },
        mode: "layer",
        track: "drums"
      })
    ).rejects.toThrow("needs a base model");
    await expect(
      provider.musicInpaint(MP3, { model, mode: "extract", track: "kazoo" })
    ).rejects.toThrow("track set to one of");
  });

  it("refuses a result file on another origin", async () => {
    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/release_task")) return jsonResponse({ data: { task_id: "t1" } });
      return jsonResponse({
        data: [{ task_id: "t1", status: 1, result: [{ file: "http://169.254.169.254/x" }] }]
      });
    });
    const provider = new AceStepProvider(
      { ACE_STEP_API_URL: "http://127.0.0.1:8001" },
      { fetchFn: fetchFn as unknown as typeof fetch, pollIntervalMs: 1 }
    );
    await expect(provider.textToMusic({ model, prompt: "x" })).rejects.toThrow(
      "not on the server"
    );
  });

  it("surfaces a failed task", async () => {
    const fetchFn = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith("/release_task")) return jsonResponse({ data: { task_id: "t1" } });
      return jsonResponse({ data: [{ task_id: "t1", status: 2, result: "OOM" }] });
    });
    const provider = new AceStepProvider(
      { ACE_STEP_API_URL: "http://127.0.0.1:8001" },
      { fetchFn: fetchFn as unknown as typeof fetch, pollIntervalMs: 1 }
    );
    await expect(provider.textToMusic({ model, prompt: "x" })).rejects.toThrow("failed");
  });
});

describe("ElevenLabsProvider music", () => {
  function provider(responses: Array<(url: string, init: RequestInit) => Response>) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = responses.shift();
      if (!next) throw new Error(`unexpected ${url}`);
      return next(url, init);
    });
    return {
      p: new ElevenLabsProvider(
        { ELEVENLABS_API_KEY: "k" },
        { fetchFn: fetchFn as unknown as typeof fetch }
      ),
      calls
    };
  }
  const v2 = { id: "music_v2", name: "v2", provider: "elevenlabs" as const };

  it("lists music models by task and keeps the stem model out of text_to_music", async () => {
    const { p } = provider([]);
    const models = await p.getAvailableMusicModels();
    expect(models.find((m) => m.id === "music_v1")?.supportedTasks).toEqual(["text_to_music"]);
    expect(models.find((m) => m.id === "music_v2_5")?.supportedTasks).toContain("music_inpaint");
    const stems = models.find((m) => m.id === "music_stem_separation");
    expect(stems?.supportedTasks).toEqual(["stem_separation"]);
    expect(p.getCapabilities()).toEqual(
      expect.arrayContaining(["text_to_music", "music_extend", "music_inpaint", "stem_separation"])
    );
  });

  it("composes from a prompt with a clamped length and folded lyrics", async () => {
    const { p, calls } = provider([() => audioResponse(MP3)]);
    const out = await p.textToMusic({
      model: { id: "music_v1", name: "v1", provider: "elevenlabs" },
      prompt: "lofi",
      lyrics: "la la",
      durationSeconds: 1,
      audioFormat: "wav",
      seed: 3
    });
    expect(out.data).toEqual(MP3);
    expect(calls[0].url).toBe("https://api.elevenlabs.io/v1/music?output_format=pcm_44100");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toEqual({
      prompt: "lofi\n\nLyrics:\nla la",
      model_id: "music_v1",
      music_length_ms: 3000
    });
  });

  it("inpaints by uploading the source and composing reference and generation chunks", async () => {
    const { p, calls } = provider([
      () => jsonResponse({ song_id: "song-1" }),
      () => audioResponse(MP3)
    ]);
    await p.musicInpaint(wav(10), {
      model: v2,
      startSeconds: 2,
      endSeconds: 6,
      prompt: "guitar solo",
      seed: 9
    });
    expect(calls[0].url).toBe("https://api.elevenlabs.io/v1/music/upload");
    expect((calls[0].init.body as FormData).get("file")).toBeInstanceOf(Blob);
    const body = JSON.parse(String(calls[1].init.body));
    expect(body.model_id).toBe("music_v2");
    expect(body.seed).toBe(9);
    expect(body.composition_plan.chunks).toEqual([
      { song_id: "song-1", range: { start_ms: 0, end_ms: 2000 } },
      { text: "{guitar solo}", duration_ms: 4000, positive_styles: ["guitar solo"] },
      { song_id: "song-1", range: { start_ms: 6000, end_ms: 10000 } }
    ]);
  });

  it("extends after the end, splitting long generations into valid chunks", async () => {
    const { p, calls } = provider([
      () => jsonResponse({ song_id: "s" }),
      () => audioResponse(MP3)
    ]);
    await p.musicExtend(wav(4), { model: v2, extendAfterSeconds: 121, prompt: "outro" });
    const chunks = JSON.parse(String(calls[1].init.body)).composition_plan.chunks;
    expect(chunks[0]).toEqual({ song_id: "s", range: { start_ms: 0, end_ms: 4000 } });
    expect(chunks.slice(1).map((c: { duration_ms: number }) => c.duration_ms)).toEqual([
      118000, 3000
    ]);
  });

  it("refuses plan edits on music_v1 and non-replace modes", async () => {
    const { p } = provider([]);
    await expect(
      p.musicInpaint(wav(5), { model: { ...v2, id: "music_v1" }, endSeconds: 4 })
    ).rejects.toThrow("needs music_v2");
    await expect(p.musicInpaint(wav(5), { model: v2, mode: "extract" })).rejects.toThrow(
      '"replace" only'
    );
  });

  it("separates stems and unpacks the zip", async () => {
    const zip = zipSync({ "vocals.mp3": MP3, "drums.mp3": MP3 });
    const { p, calls } = provider([() => audioResponse(zip)]);
    const out = await p.separateStems(MP3, {
      model: { id: "music_stem_separation", name: "s", provider: "elevenlabs" }
    });
    expect(calls[0].url).toBe("https://api.elevenlabs.io/v1/music/stem-separation");
    expect(out.stems.map((s) => s.name).sort()).toEqual(["drums", "vocals"]);
    expect(out.stems[0].mimeType).toBe("audio/mpeg");
  });
});

describe("FalProvider music editing", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => audioResponse(MP3))));
  afterEach(() => vi.unstubAllGlobals());

  function provider() {
    const p = new FalProvider({ FAL_API_KEY: "k" });
    const inputs: Array<{ id: string; input: Record<string, unknown> }> = [];
    (p as unknown as { _client: unknown })._client = {
      subscribe: vi.fn(async (id: string, opts: { input: Record<string, unknown> }) => {
        inputs.push({ id, input: opts.input });
        return { data: { audio: { url: "https://v3.fal.media/out.mp3" } } };
      }),
      storage: { upload: vi.fn(async () => "https://v3.fal.media/src.mp3") }
    };
    return { p, inputs };
  }

  it("lists edit endpoints under their task, not under text_to_music", async () => {
    const models = await new FalProvider({ FAL_API_KEY: "k" }).getAvailableMusicModels();
    const byId = new Map(models.map((m) => [m.id, m]));
    expect(byId.get("fal-ai/ace-step/audio-to-audio")?.supportedTasks).toEqual(["music_cover"]);
    expect(byId.get("fal-ai/ace-step/audio-outpaint")?.supportedTasks).toEqual(["music_extend"]);
    expect(byId.get("fal-ai/stable-audio-25/inpaint")?.supportedTasks).toEqual(["music_inpaint"]);
    expect(models.filter((m) => m.id === "fal-ai/ace-step/audio-inpaint")).toHaveLength(1);
  });

  it("covers with ACE-Step remix, defaulting the source tags to the target", async () => {
    const { p, inputs } = provider();
    await p.musicCover(MP3, {
      model: { id: "fal-ai/ace-step/audio-to-audio", name: "r", provider: "fal_ai" },
      prompt: "synthwave",
      lyrics: "new words"
    });
    expect(inputs[0].input).toMatchObject({
      audio_url: "https://v3.fal.media/src.mp3",
      edit_mode: "remix",
      tags: "synthwave",
      original_tags: "synthwave",
      lyrics: "new words"
    });
  });

  it("extends with ACE-Step outpaint", async () => {
    const { p, inputs } = provider();
    await p.musicExtend(MP3, {
      model: { id: "fal-ai/ace-step/audio-outpaint", name: "o", provider: "fal_ai" },
      prompt: "rock",
      extendAfterSeconds: 20,
      extendBeforeSeconds: 5
    });
    expect(inputs[0].input).toMatchObject({
      tags: "rock",
      extend_after_duration: 20,
      extend_before_duration: 5
    });
  });

  it("inpaints with the field names each endpoint declares", async () => {
    const { p, inputs } = provider();
    await p.musicInpaint(MP3, {
      model: { id: "fal-ai/ace-step/audio-inpaint", name: "i", provider: "fal_ai" },
      prompt: "piano",
      startSeconds: 5,
      endSeconds: 15
    });
    expect(inputs[0].input).toMatchObject({ tags: "piano", start_time: 5, end_time: 15 });

    await p.musicInpaint(MP3, {
      model: { id: "fal-ai/stable-audio-3/medium/audio-inpainting", name: "s", provider: "fal_ai" },
      prompt: "piano",
      startSeconds: 5,
      endSeconds: 15
    });
    expect(inputs[1].input).toMatchObject({
      prompt: "piano",
      mask_start_seconds: 5,
      mask_end_seconds: 15
    });
    expect(inputs[1].input.tags).toBeUndefined();
  });

  it("refuses an endpoint that does not do the task", async () => {
    const { p } = provider();
    await expect(
      p.musicExtend(MP3, {
        model: { id: "fal-ai/ace-step/audio-inpaint", name: "i", provider: "fal_ai" },
        prompt: "x"
      })
    ).rejects.toThrow("does not support music_extend");
  });
});

describe("dispatchCapability music tasks", () => {
  function host(): ProviderCallHost {
    return { signal: undefined } as unknown as ProviderCallHost;
  }

  it("routes music_inpaint params to musicInpaint", async () => {
    const musicInpaint = vi.fn(async () => ({ data: MP3, mimeType: "audio/mpeg" }));
    const provider = { musicInpaint } as unknown as BaseProvider;
    await dispatchCapability(host(), provider, {
      provider: "ace_step",
      capability: "music_inpaint",
      model: "acestep-v15-base",
      params: {
        audio: MP3,
        prompt: "new verse",
        start_seconds: 1,
        end_seconds: 4,
        mode: "layer",
        track: "bass"
      }
    });
    expect(musicInpaint).toHaveBeenCalledWith(
      MP3,
      expect.objectContaining({
        prompt: "new verse",
        startSeconds: 1,
        endSeconds: 4,
        mode: "layer",
        track: "bass",
        model: { id: "acestep-v15-base", name: "acestep-v15-base", provider: "ace_step" }
      })
    );
  });

  it("rejects an unknown inpaint mode", async () => {
    const provider = { musicInpaint: vi.fn() } as unknown as BaseProvider;
    await expect(
      dispatchCapability(host(), provider, {
        provider: "ace_step",
        capability: "music_inpaint",
        model: "m",
        params: { audio: MP3, mode: "erase" }
      })
    ).rejects.toThrow('"replace", "layer" or "extract"');
  });

  it("routes music_cover, music_extend and stem_separation", async () => {
    const result = { data: MP3, mimeType: "audio/mpeg" };
    const provider = {
      musicCover: vi.fn(async () => result),
      musicExtend: vi.fn(async () => result),
      separateStems: vi.fn(async () => ({ stems: [] }))
    };
    const p = provider as unknown as BaseProvider;
    await dispatchCapability(host(), p, {
      provider: "minimax",
      capability: "music_cover",
      model: "music-cover",
      params: { audio: MP3, prompt: "folk", strength: 0.5, instrumental: true }
    });
    expect(provider.musicCover).toHaveBeenCalledWith(
      MP3,
      expect.objectContaining({ prompt: "folk", strength: 0.5, instrumental: true })
    );
    await dispatchCapability(host(), p, {
      provider: "fal_ai",
      capability: "music_extend",
      model: "fal-ai/ace-step/audio-outpaint",
      params: { audio: MP3, extend_after_seconds: 12, continue_at_seconds: 3 }
    });
    expect(provider.musicExtend).toHaveBeenCalledWith(
      MP3,
      expect.objectContaining({ extendAfterSeconds: 12, continueAtSeconds: 3 })
    );
    await dispatchCapability(host(), p, {
      provider: "elevenlabs",
      capability: "stem_separation",
      model: "music_stem_separation",
      params: { audio: MP3 }
    });
    expect(provider.separateStems).toHaveBeenCalledWith(MP3, expect.any(Object));
  });
});
