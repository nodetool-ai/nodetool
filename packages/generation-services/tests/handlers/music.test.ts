/**
 * The music mode path decodes each candidate. Only a 48 kHz stereo float WAV
 * skips the native media module, so where that module is a stub, as in the
 * provider sidecar's bundle, a model with any other output is refused before
 * the provider call bills it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ present: true }));

// The provider sidecar's bundle replaces node-av with a stub: the media
// module loads, and `hasNativeMedia` answers false.
vi.mock("@nodetool-ai/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/runtime")>();
  return {
    ...actual,
    loadMediaModule: async () => {
      const media = await actual.loadMediaModule();
      return native.present ? media : { ...media, hasNativeMedia: () => false };
    }
  };
});

import type { MusicGenerationRequest } from "@nodetool-ai/protocol";
import {
  ACESTEP_PROVIDER_ID,
  BaseProvider,
  type EncodedAudioResult,
  type MusicModel,
  type ProviderCapability
} from "@nodetool-ai/runtime";
import { encodeAudioToMp3WithFfmpeg, hasFfmpeg, resetFfmpegCache } from "@nodetool-ai/runtime/ffmpeg-codecs";
import { encodeWav, sineSamples } from "@nodetool-ai/runtime/media/testing";

import {
  DirectGenerationService,
  encodeFloatWav,
  readFloatWav,
  type DirectGenerationHost
} from "../../src/index.js";
import { createMemoryPort, type MemoryPort } from "./memory-port.js";

const MODEL = "music-model";
/** 10 s at 48 kHz: the shortest music window. */
const FRAMES = 480_000;

const MUSIC: MusicGenerationRequest = {
  task: "text2music",
  bpm: 120,
  beats_per_bar: 4,
  beat_unit: 4,
  candidates: 1,
  request_frames: FRAMES,
  segments: [{ start_frame: 0, end_frame: FRAMES }]
};

/** A text-to-music provider that answers fixed bytes and records each call. */
class FixedMusicProvider extends BaseProvider {
  readonly calls: string[] = [];

  constructor(
    private readonly providerId: string,
    private readonly answer: EncodedAudioResult
  ) {
    super(providerId);
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_music"];
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return [{ id: MODEL, name: MODEL, provider: this.providerId, supportedTasks: ["text_to_music"] }];
  }

  override async textToMusic(): Promise<EncodedAudioResult> {
    this.calls.push("textToMusic");
    return this.answer;
  }

  async generateMessage(args: Parameters<BaseProvider["generateMessage"]>[0]): Promise<never> {
    throw new Error(`${args.model}: not a chat provider`);
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(args: Parameters<BaseProvider["generateMessages"]>[0]): AsyncGenerator<never> {
    throw new Error(`${args.model}: not a chat provider`);
  }
}

function host(memory: MemoryPort, provider: BaseProvider): DirectGenerationHost {
  return {
    store: memory.port,
    requireUserId: () => "u1",
    resolveProvider: async () => provider,
    registerAbort: () => () => {},
    logError: () => {}
  };
}

function run(memory: MemoryPort, provider: FixedMusicProvider, providerId: string) {
  return new DirectGenerationService(host(memory, provider)).runDirectMediaGeneration({
    mode: "music",
    provider: providerId,
    model: MODEL,
    prompt: "Calm piano",
    requestId: "music-1",
    music: MUSIC
  });
}

/** 11 s of a 220 Hz tone, interleaved stereo at `sampleRate`. */
function tone(sampleRate: number): Float32Array {
  return sineSamples({ sampleRate, channels: 2, durationSec: 11, frequency: 220 });
}

const savedFfmpegPath = process.env.NODETOOL_FFMPEG_PATH;

beforeEach(() => {
  native.present = true;
});

afterEach(() => {
  if (savedFfmpegPath === undefined) delete process.env.NODETOOL_FFMPEG_PATH;
  else process.env.NODETOOL_FFMPEG_PATH = savedFfmpegPath;
  resetFfmpegCache();
});

describe("music mode without any decoder backend", () => {
  it("refuses a model whose output needs a decode before the provider call", async () => {
    native.present = false;
    process.env.NODETOOL_FFMPEG_PATH = "none";
    resetFfmpegCache();
    const memory = createMemoryPort();
    const provider = new FixedMusicProvider("fal", {
      data: encodeWav(tone(44_100), 44_100, 2),
      mimeType: "audio/wav"
    });

    const refusal = run(memory, provider, "fal");
    await expect(refusal).rejects.toThrow(
      `Local mode cannot decode the output of the music model ${MODEL} yet. ` +
        "A NodeTool server can: connect a server to use this model."
    );
    // A permanent refusal: NOT_IMPLEMENTED is not retried, as INTERNAL_ERROR would be.
    await expect(refusal).rejects.toMatchObject({ code: "NOT_IMPLEMENTED" });
    expect(provider.calls).toEqual([]);
    expect(memory.rows.size).toBe(0);
  });

  it("stores the takes of ACE-Step, whose float WAV needs no decode", async () => {
    native.present = false;
    process.env.NODETOOL_FFMPEG_PATH = "none";
    resetFfmpegCache();
    const memory = createMemoryPort();
    const provider = new FixedMusicProvider(ACESTEP_PROVIDER_ID, {
      data: encodeFloatWav(tone(48_000), 48_000, 2),
      mimeType: "audio/wav"
    });

    const result = await run(memory, provider, ACESTEP_PROVIDER_ID);

    expect(provider.calls).toEqual(["textToMusic"]);
    expect(result.music_takes).toEqual([expect.objectContaining({ candidate: 0, segment: 0 })]);
    const [take] = result.asset_ids;
    const stored = memory.assets.get(take ?? "")?.bytes;
    expect(stored && readFloatWav(stored, 48_000, 2)?.length).toBe(FRAMES * 2);
  });
});

describe.runIf(hasFfmpeg())("music mode with the ffmpeg helper and no native media module", () => {
  it("decodes and resamples cloud MP3 output to 48 kHz stereo float WAV", async () => {
    native.present = false;
    const wav = encodeWav(tone(44_100), 44_100, 2);
    const mp3 = await encodeAudioToMp3WithFfmpeg(wav, {
      sampleRate: 44_100,
      channels: 2,
      bitrateKbps: 128
    });
    const memory = createMemoryPort();
    const provider = new FixedMusicProvider("fal", {
      data: mp3,
      mimeType: "audio/mpeg"
    });

    const result = await run(memory, provider, "fal");

    expect(provider.calls).toEqual(["textToMusic"]);
    const [take] = result.asset_ids;
    const stored = memory.assets.get(take ?? "")?.bytes;
    expect(stored && readFloatWav(stored, 48_000, 2)?.length).toBe(FRAMES * 2);
  });
});

describe("music mode with the native media module", () => {
  it("decodes and resamples another format after the provider call", async () => {
    const memory = createMemoryPort();
    const provider = new FixedMusicProvider("fal", {
      data: encodeWav(tone(44_100), 44_100, 2),
      mimeType: "audio/wav"
    });

    const result = await run(memory, provider, "fal");

    expect(provider.calls).toEqual(["textToMusic"]);
    const [take] = result.asset_ids;
    const stored = memory.assets.get(take ?? "")?.bytes;
    expect(stored && readFloatWav(stored, 48_000, 2)?.length).toBe(FRAMES * 2);
  });
});
