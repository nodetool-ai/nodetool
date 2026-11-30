/**
 * The music editing tasks (cover, extend, inpaint, stem separation) on the
 * providers that implement them: request shapes, model listings and the
 * guards that refuse a task a model cannot do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zipSync } from "fflate";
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

  it("passes the caller's abort signal to the queue job and the download", async () => {
    const calls = [
      (p: FalProvider, signal: AbortSignal) =>
        p.musicCover(MP3, {
          model: { id: "fal-ai/ace-step/audio-to-audio", name: "r", provider: "fal_ai" },
          prompt: "x",
          signal
        }),
      (p: FalProvider, signal: AbortSignal) =>
        p.musicExtend(MP3, {
          model: { id: "fal-ai/ace-step/audio-outpaint", name: "o", provider: "fal_ai" },
          prompt: "x",
          extendAfterSeconds: 5,
          signal
        }),
      (p: FalProvider, signal: AbortSignal) =>
        p.musicInpaint(MP3, {
          model: { id: "fal-ai/ace-step/audio-inpaint", name: "i", provider: "fal_ai" },
          prompt: "x",
          startSeconds: 1,
          endSeconds: 2,
          signal
        })
    ];
    for (const call of calls) {
      const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => audioResponse(MP3));
      vi.stubGlobal("fetch", fetchMock);
      const { p } = provider();
      const subscribe = (p as unknown as { _client: { subscribe: ReturnType<typeof vi.fn> } })._client
        .subscribe;
      const controller = new AbortController();
      await call(p, controller.signal);
      const jobSignal = subscribe.mock.calls[0]![1].abortSignal as AbortSignal | undefined;
      const downloadSignal = fetchMock.mock.calls.at(-1)![1]?.signal;
      controller.abort();
      expect(jobSignal?.aborted).toBe(true);
      expect(downloadSignal?.aborted).toBe(true);
    }
  });

  it("does not submit a queue job for a run that is already cancelled", async () => {
    const { p, inputs } = provider();
    const controller = new AbortController();
    controller.abort();
    await expect(
      p.musicCover(MP3, {
        model: { id: "fal-ai/ace-step/audio-to-audio", name: "r", provider: "fal_ai" },
        prompt: "x",
        signal: controller.signal
      })
    ).rejects.toThrow();
    expect(inputs).toEqual([]);
  });

  it("passes the caller's abort signal through audioToAudio, and stops when already cancelled", async () => {
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => audioResponse(MP3));
    vi.stubGlobal("fetch", fetchMock);
    const { p, inputs } = provider();
    const subscribe = (p as unknown as { _client: { subscribe: ReturnType<typeof vi.fn> } })._client
      .subscribe;
    const model = { id: "fal-ai/ace-step/audio-to-audio", name: "r", provider: "fal_ai" as const };
    const controller = new AbortController();
    await p.audioToAudio(MP3, { model, prompt: "x", signal: controller.signal });
    const jobSignal = subscribe.mock.calls[0]![1].abortSignal as AbortSignal | undefined;
    const downloadSignal = fetchMock.mock.calls.at(-1)![1]?.signal;
    controller.abort();
    expect(jobSignal?.aborted).toBe(true);
    expect(downloadSignal?.aborted).toBe(true);

    await expect(p.audioToAudio(MP3, { model, prompt: "x", signal: controller.signal })).rejects.toThrow();
    expect(inputs).toHaveLength(1);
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
      provider: "fal_ai",
      capability: "music_inpaint",
      model: "fal-ai/ace-step/audio-inpaint",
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
        model: { id: "fal-ai/ace-step/audio-inpaint", name: "fal-ai/ace-step/audio-inpaint", provider: "fal_ai" }
      })
    );
  });

  it("rejects an unknown inpaint mode", async () => {
    const provider = { musicInpaint: vi.fn() } as unknown as BaseProvider;
    await expect(
      dispatchCapability(host(), provider, {
        provider: "fal_ai",
        capability: "music_inpaint",
        model: "m",
        params: { audio: MP3, mode: "erase" }
      })
    ).rejects.toThrow('"replace", "layer" or "extract"');
  });

  it("hands the run's abort signal to audioToAudio", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const provider = {
      audioToAudio: async (_audio: Uint8Array, params: Record<string, unknown>) => {
        calls.push(params);
        return { data: MP3, mimeType: "audio/mpeg" };
      }
    } as unknown as BaseProvider;
    const controller = new AbortController();
    await dispatchCapability(
      { signal: controller.signal } as unknown as ProviderCallHost,
      provider,
      { provider: "fal_ai", capability: "audio_to_audio", model: "m", params: { audio: MP3 } } as never
    );
    expect(calls[0]!.signal).toBe(controller.signal);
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
