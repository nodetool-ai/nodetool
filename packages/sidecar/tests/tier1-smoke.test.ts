// The tier 1 commands on the sidecar's own bundle. The test bundles the
// sidecar's composition the way `npm run bundle` does, with the stubs of
// scripts/guard.mjs: every native addon is a module that throws at its first
// use (sidecar.md R4). Then it runs each `generate_media` mode and each other
// tier 1 command through `Tier1Commands`, with fake providers and the daemon
// store on the in-memory daemon of packages/daemon-store.
//
// Each command answers, or fails before it calls a provider. A provider call
// followed by a failure is a paid call that gives the user nothing: the music
// decode after the provider call (F24) was such a path, and so is any later
// code that reaches a stub after a provider call.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type * as DaemonStore from "@nodetool-ai/daemon-store";
import type * as GenerationServices from "@nodetool-ai/generation-services";
import type * as Runtime from "@nodetool-ai/runtime";
import { hasFfmpeg } from "@nodetool-ai/runtime/ffmpeg-codecs";
import { generateMedia, sineSamples } from "@nodetool-ai/runtime/media/testing";

import { FakeDaemon, OWNER } from "../../daemon-store/tests/fake-daemon.js";
import { nativeAddonStubs } from "../scripts/guard.mjs";
import type * as Sidecar from "../src/index.js";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));

/** The part of the sidecar the test drives, from the stubbed bundle. */
interface SmokeBundle {
  COMMAND_DEFAULTS: typeof Sidecar.COMMAND_DEFAULTS;
  Tier1Commands: typeof Sidecar.Tier1Commands;
  generationHost: typeof Sidecar.generationHost;
  DirectGenerationService: typeof GenerationServices.DirectGenerationService;
  encodeFloatWav: typeof GenerationServices.encodeFloatWav;
  BaseProvider: typeof Runtime.BaseProvider;
  ACESTEP_PROVIDER_ID: typeof Runtime.ACESTEP_PROVIDER_ID;
  createDaemonStore: typeof DaemonStore.createDaemonStore;
}

const ENTRY = `
export { COMMAND_DEFAULTS, Tier1Commands, generationHost } from "../src/index.js";
export { DirectGenerationService, encodeFloatWav } from "@nodetool-ai/generation-services";
export { ACESTEP_PROVIDER_ID, BaseProvider } from "@nodetool-ai/runtime";
export { createDaemonStore } from "@nodetool-ai/daemon-store";
`;

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
);
const IMAGE_MODEL = "smoke-image";
const VIDEO_MODEL = "smoke-video";
const MUSIC_MODEL = "smoke-music";
const ACESTEP_MODEL = "acestep-v15-turbo";
/** 10 s at 48 kHz: the shortest music window. */
const MUSIC_FRAMES = 480_000;
/** The length of the clip fixture. */
const CLIP_MS = 2000;

const VIDEO_TASKS = ["text_to_video", "image_to_video", "reference_to_video", "video_to_video", "extend_video", "lip_sync"] as const;

let scratch = "";
let bundle: SmokeBundle;
let mp3 = new Uint8Array();
let mp4 = new Uint8Array();
let floatWav: Uint8Array = new Uint8Array();

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "sidecar-tier1-smoke-"));
  const out = join(scratch, "smoke.mjs");
  await build({
    stdin: { contents: ENTRY, resolveDir: TESTS_DIR, sourcefile: "tier1-smoke-entry.ts", loader: "ts" },
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    // The options of scripts/bundle.mjs: workspace packages from their sources.
    conditions: ["nodetool-dev", "import", "default"],
    mainFields: ["module", "main"],
    banner: { js: 'import { createRequire as __smokeRequire } from "node:module"; const require = __smokeRequire(import.meta.url);' },
    logLevel: "warning",
    plugins: [nativeAddonStubs()]
  });
  bundle = (await import(pathToFileURL(out).href)) as SmokeBundle;

  // Fixtures come from the full media module of this test process, not the bundle.
  await generateMedia({
    outPath: join(scratch, "tone.mp3"),
    audio: { source: "sine=frequency=440:sample_rate=44100:duration=11", codec: "libmp3lame" }
  });
  mp3 = new Uint8Array(await readFile(join(scratch, "tone.mp3")));
  await generateMedia({
    outPath: join(scratch, "clip.mp4"),
    video: { source: "testsrc2=size=64x48:rate=24:duration=2" },
    muxerOptions: { movflags: "+faststart" }
  });
  mp4 = new Uint8Array(await readFile(join(scratch, "clip.mp4")));
  // 48 kHz stereo 32-bit float: what ace-server answers.
  floatWav = bundle.encodeFloatWav(sineSamples({ sampleRate: 48_000, channels: 2, durationSec: 11, frequency: 220 }), 48_000, 2);
}, 60_000);

afterAll(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

/** A provider that answers every tier 1 call with fixture bytes and records the calls. */
interface FakeProvider extends Runtime.BaseProvider {
  readonly calls: string[];
}

interface FakeOptions {
  /** The bytes and type of a music answer. Default the MP3 fixture. */
  music?: { data: Uint8Array; mimeType: string };
  /** Hold a video call until its signal aborts. */
  holdVideo?: boolean;
}

function fakeProvider(providerId: string, options: FakeOptions = {}): FakeProvider {
  const Base = bundle.BaseProvider;
  const video = async (name: string, calls: string[], signal?: AbortSignal): Promise<Uint8Array> => {
    calls.push(name);
    if (options.holdVideo) {
      await new Promise<never>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted")), { once: true });
      });
    }
    return mp4;
  };
  class Fake extends Base {
    readonly calls: string[] = [];

    constructor() {
      super(providerId);
    }

    protected override declaredCapabilities(): readonly Runtime.ProviderCapability[] {
      return [
        "generate_message",
        "text_to_image",
        "image_to_image",
        "inpainting",
        "outpaint_image",
        "upscale_image",
        ...VIDEO_TASKS,
        "text_to_speech",
        "text_to_music",
        "automatic_speech_recognition"
      ];
    }

    override async getAvailableVideoModels(): Promise<Runtime.VideoModel[]> {
      return [{ id: VIDEO_MODEL, name: VIDEO_MODEL, provider: providerId, supportedTasks: [...VIDEO_TASKS] }];
    }

    override async getAvailableMusicModels(): Promise<Runtime.MusicModel[]> {
      return [MUSIC_MODEL, ACESTEP_MODEL].map((id) => ({ id, name: id, provider: providerId, supportedTasks: ["text_to_music"] }));
    }

    async generateMessage(args: Parameters<Runtime.BaseProvider["generateMessage"]>[0]): Promise<Runtime.Message> {
      this.calls.push("generateMessage");
      return { role: "assistant", content: `A short answer from ${args.model}` };
    }

    // eslint-disable-next-line require-yield
    async *generateMessages(args: Parameters<Runtime.BaseProvider["generateMessages"]>[0]): AsyncGenerator<Runtime.ProviderStreamItem> {
      throw new Error(`${args.model} is not streamed in this test`);
    }

    override async textToImages(_params: Runtime.TextToImageParams, count: number): Promise<Uint8Array[]> {
      this.calls.push("textToImages");
      return Array.from({ length: count }, () => PNG);
    }

    override async imageToImages(_images: Uint8Array[], _params: Runtime.ImageToImageParams, count: number): Promise<Uint8Array[]> {
      this.calls.push("imageToImages");
      return Array.from({ length: count }, () => PNG);
    }

    override async inpaintImages(_images: Uint8Array[], _params: Runtime.InpaintingParams, count: number): Promise<Uint8Array[]> {
      this.calls.push("inpaintImages");
      return Array.from({ length: count }, () => PNG);
    }

    override async upscaleImage(): Promise<Uint8Array> {
      this.calls.push("upscaleImage");
      return PNG;
    }

    override async outpaintImage(): Promise<Uint8Array> {
      this.calls.push("outpaintImage");
      return PNG;
    }

    override async textToVideo(params: Runtime.TextToVideoParams): Promise<Uint8Array> {
      return video("textToVideo", this.calls, params.signal);
    }

    override async imageToVideo(_image: Uint8Array, params: Runtime.ImageToVideoParams): Promise<Uint8Array> {
      return video("imageToVideo", this.calls, params.signal);
    }

    override async referenceToVideo(_inputs: Runtime.ReferenceToVideoInputs, params: Runtime.ReferenceToVideoParams): Promise<Uint8Array> {
      return video("referenceToVideo", this.calls, params.signal);
    }

    override async videoToVideo(_source: Uint8Array, params: Parameters<Runtime.BaseProvider["videoToVideo"]>[1]): Promise<Uint8Array> {
      return video("videoToVideo", this.calls, params.signal);
    }

    override async extendVideo(_source: Uint8Array, params: Parameters<Runtime.BaseProvider["extendVideo"]>[1]): Promise<Uint8Array> {
      return video("extendVideo", this.calls, params.signal);
    }

    override async lipSync(): Promise<Uint8Array> {
      return video("lipSync", this.calls);
    }

    override async textToSpeechEncoded(): Promise<Runtime.EncodedAudioResult> {
      this.calls.push("textToSpeechEncoded");
      return { data: mp3, mimeType: "audio/mpeg" };
    }

    override async textToMusic(): Promise<Runtime.EncodedAudioResult> {
      this.calls.push("textToMusic");
      return options.music ?? { data: mp3, mimeType: "audio/mpeg" };
    }

    override async automaticSpeechRecognition(): Promise<Runtime.ASRResult> {
      this.calls.push("automaticSpeechRecognition");
      return { text: "hello there", chunks: [{ text: "hello", timestamp: [0, 0.5] }, { text: "there", timestamp: [0.6, 1.2] }] };
    }
  }
  return new Fake();
}

type Reply = { result?: Record<string, unknown>; error?: { code: string; message: string; retryable: boolean } };

/** The sidecar's commands on one connection, on a fresh in-memory daemon. */
class Connection {
  readonly daemon = new FakeDaemon();
  readonly store: Runtime.ProcessingContextModelInterfaces;
  readonly providers = new Map<string, FakeProvider>();
  private readonly files = new Map<string, Uint8Array>();
  private readonly commands: Sidecar.Tier1Commands;
  private readonly replies = new Map<string, Reply>();
  private sequence = 0;

  constructor() {
    this.store = bundle.createDaemonStore(this.daemon.call, OWNER, {
      files: {
        copyFile: async (source, target) => {
          this.files.set(target, this.bytesAt(source));
        },
        writeStream: async (target, stream) => {
          const parts: Uint8Array[] = [];
          for await (const part of stream) parts.push(part);
          this.files.set(target, new Uint8Array(Buffer.concat(parts)));
        },
        readFile: async (path) => this.bytesAt(path)
      },
      // The staging file of an imported asset is its file.
      localPath: async (assetId) => {
        for (const [handle, staged] of this.daemon.staged) {
          if (staged.assetId === assetId && staged.asset) return `/staging/${handle}`;
        }
        return null;
      }
    });
    const generations = new bundle.DirectGenerationService(
      bundle.generationHost(
        this.store,
        OWNER,
        async (providerId) => {
          const provider = this.providers.get(providerId);
          if (!provider) throw new Error(`no fake provider ${providerId}`);
          return provider;
        },
        () => () => {}
      )
    );
    this.commands = new bundle.Tier1Commands({
      store: this.store,
      userId: OWNER,
      generations,
      defaults: bundle.COMMAND_DEFAULTS,
      send: async (message) => {
        if (message.type === "rpc_response") this.replies.set(String(message.request_id), message as Reply);
      },
      setMode: () => {},
      logError: () => {}
    });
  }

  provider(providerId: string, options?: FakeOptions): FakeProvider {
    const provider = fakeProvider(providerId, options);
    this.providers.set(providerId, provider);
    return provider;
  }

  private bytesAt(path: string): Uint8Array {
    const bytes = this.files.get(path);
    if (!bytes) throw new Error(`no file ${path}`);
    return bytes;
  }

  /** An owned asset, written through the store as the sidecar writes a take. */
  async asset(name: string, contentType: string, bytes: Uint8Array): Promise<string> {
    if (!this.store.createAssetFromStream) throw new Error("the store cannot create assets");
    const created = await this.store.createAssetFromStream({
      userId: OWNER,
      name,
      contentType,
      parentId: OWNER,
      stream: (async function* () {
        yield bytes;
      })()
    });
    return created.id;
  }

  /** Send one command and wait for its `rpc_response`. */
  async rpc(command: string, data: Record<string, unknown>, requestId = `request-${++this.sequence}`): Promise<Reply> {
    await this.send(command, data, requestId);
    await this.commands.settled();
    return this.reply(requestId);
  }

  async send(command: string, data: Record<string, unknown>, requestId: string): Promise<void> {
    const immediate = await this.commands.handle(command, data, requestId);
    if (immediate) throw new Error(`${command} answered without an rpc_response: ${JSON.stringify(immediate)}`);
  }

  settled(): Promise<void> {
    return this.commands.settled();
  }

  reply(requestId: string): Reply {
    const reply = this.replies.get(requestId);
    if (!reply) throw new Error(`no rpc_response for ${requestId}`);
    return reply;
  }
}

/**
 * The rule of this file: a command answers, or it fails before any provider
 * call. A failure after a provider call is a paid call with no result.
 */
function expectAnsweredOrRefusedBeforeCall(reply: Reply, provider: FakeProvider): void {
  if (reply.error) {
    expect({ error: reply.error.message, providerCalls: provider.calls }).toEqual({ error: reply.error.message, providerCalls: [] });
  }
}

function assetIdsOf(reply: Reply): string[] {
  expect(reply.error).toBeUndefined();
  const ids = reply.result?.asset_ids;
  expect(Array.isArray(ids)).toBe(true);
  return ids as string[];
}

describe("generate_media on the stubbed sidecar bundle", () => {
  it("answers every image mode with stored takes", async () => {
    const connection = new Connection();
    const provider = connection.provider("smoke");
    const source = await connection.asset("source.png", "image/png", PNG);
    const mask = await connection.asset("mask.png", "image/png", PNG);
    const base = { provider: "smoke", model: IMAGE_MODEL, prompt: "A red fox in snow" };
    const requests: Array<Record<string, unknown>> = [
      { ...base, mode: "image", variations: 2 },
      { ...base, mode: "image_edit", source_asset_id: source },
      { ...base, mode: "inpaint", source_asset_id: source, mask_asset_id: mask },
      { ...base, mode: "upscale", source_asset_id: source, scale: 2 },
      { ...base, mode: "outpaint", source_asset_id: source, padding: { left: 8, right: 8 } }
    ];
    for (const request of requests) {
      const reply = await connection.rpc("generate_media", request);
      expectAnsweredOrRefusedBeforeCall(reply, provider);
      expect(assetIdsOf(reply).length).toBeGreaterThan(0);
    }
    expect(provider.calls).toEqual(["textToImages", "imageToImages", "inpaintImages", "upscaleImage", "outpaintImage"]);
  });

  it("answers every video mode with stored takes", async () => {
    const connection = new Connection();
    const provider = connection.provider("smoke");
    const image = await connection.asset("frame.png", "image/png", PNG);
    const voice = await connection.asset("voice.mp3", "audio/mpeg", mp3);
    const clip = await connection.asset("clip.mp4", "video/mp4", mp4);
    const base = { provider: "smoke", model: VIDEO_MODEL, prompt: "A slow push in", duration: 2 };
    const requests: Array<Record<string, unknown>> = [
      { ...base, mode: "video" },
      { ...base, mode: "video", source_asset_id: image },
      { ...base, mode: "video", capability: "reference_to_video", reference_images: [{ type: "image", asset_id: image }] },
      { ...base, mode: "audio_to_video", source_asset_id: image, audio_asset_id: voice },
      {
        ...base,
        mode: "video_edit",
        source_asset_id: clip,
        source_context: {
          sequence_id: "timeline-1",
          clip_id: "clip-1",
          source_asset_id: clip,
          source_start_ms: 0,
          source_end_ms: CLIP_MS,
          timeline_start_ms: 0,
          timeline_duration_ms: CLIP_MS,
          speed_multiplier: 1
        }
      },
      { ...base, mode: "video_extend", source_asset_id: clip, extension_mode: "end", duration: 2, variations: 1 }
    ];
    for (const request of requests) {
      const reply = await connection.rpc("generate_media", request);
      expectAnsweredOrRefusedBeforeCall(reply, provider);
      expect(assetIdsOf(reply)).toHaveLength(1);
    }
    expect(provider.calls).toEqual(["textToVideo", "imageToVideo", "referenceToVideo", "lipSync", "videoToVideo", "extendVideo"]);
  });

  it("refuses an edit of part of a clip before the provider call when no ffmpeg helper is available", async () => {
    const saved = process.env.NODETOOL_FFMPEG_PATH;
    process.env.NODETOOL_FFMPEG_PATH = "none";
    try {
      const connection = new Connection();
      const provider = connection.provider("smoke");
      const clip = await connection.asset("clip.mp4", "video/mp4", mp4);
      const reply = await connection.rpc("generate_media", {
        provider: "smoke",
        model: VIDEO_MODEL,
        prompt: "Make it night",
        mode: "video_edit",
        source_asset_id: clip,
        source_context: {
          sequence_id: "timeline-1",
          clip_id: "clip-1",
          source_asset_id: clip,
          source_start_ms: 500,
          source_end_ms: 1500,
          timeline_start_ms: 0,
          timeline_duration_ms: 1000,
          speed_multiplier: 1
        }
      });
      expectAnsweredOrRefusedBeforeCall(reply, provider);
      expect(reply.error?.message).toMatch(/needs a NodeTool server/);
      // A permanent refusal, which a client does not retry.
      expect(reply.error).toMatchObject({ code: "NOT_IMPLEMENTED", retryable: false });
    } finally {
      if (saved === undefined) delete process.env.NODETOOL_FFMPEG_PATH;
      else process.env.NODETOOL_FFMPEG_PATH = saved;
    }
  });

  it.runIf(hasFfmpeg())("trims and edits part of a clip through the ffmpeg helper", async () => {
    const connection = new Connection();
    const provider = connection.provider("smoke");
    const clip = await connection.asset("clip.mp4", "video/mp4", mp4);
    const reply = await connection.rpc("generate_media", {
      provider: "smoke",
      model: VIDEO_MODEL,
      prompt: "Make it night",
      mode: "video_edit",
      source_asset_id: clip,
      source_context: {
        sequence_id: "timeline-1",
        clip_id: "clip-1",
        source_asset_id: clip,
        source_start_ms: 500,
        source_end_ms: 1500,
        timeline_start_ms: 0,
        timeline_duration_ms: 1000,
        speed_multiplier: 1
      }
    });
    expectAnsweredOrRefusedBeforeCall(reply, provider);
    expect(assetIdsOf(reply)).toHaveLength(1);
    expect(provider.calls).toEqual(["videoToVideo"]);
  });

  it("answers speech and plain text-to-music with the provider's bytes", async () => {
    const connection = new Connection();
    const provider = connection.provider("smoke");
    for (const request of [
      { mode: "audio", provider: "smoke", model: "smoke-voice", prompt: "Hello there" },
      // A timeline music clip without a music object: the bytes are stored as they are.
      { mode: "music", provider: "smoke", model: MUSIC_MODEL, prompt: "Calm piano", duration: 10 }
    ]) {
      const reply = await connection.rpc("generate_media", request);
      expectAnsweredOrRefusedBeforeCall(reply, provider);
      expect(assetIdsOf(reply)).toHaveLength(1);
    }
    expect(provider.calls).toEqual(["textToSpeechEncoded", "textToMusic"]);
  });
});

describe("the music command on the stubbed sidecar bundle", () => {
  const music = {
    task: "text2music",
    bpm: 120,
    beats_per_bar: 4,
    beat_unit: 4,
    candidates: 1,
    request_frames: MUSIC_FRAMES,
    segments: [{ start_frame: 0, end_frame: MUSIC_FRAMES }]
  };

  it("refuses a model whose output needs a decoder before the provider call when no ffmpeg helper is available", async () => {
    const saved = process.env.NODETOOL_FFMPEG_PATH;
    process.env.NODETOOL_FFMPEG_PATH = "none";
    try {
      const connection = new Connection();
      const provider = connection.provider("smoke");
      const reply = await connection.rpc("generate_media", { mode: "music", provider: "smoke", model: MUSIC_MODEL, prompt: "Calm piano", music });
      expectAnsweredOrRefusedBeforeCall(reply, provider);
      expect(reply.error?.message).toBe(
        `Local mode cannot decode the output of the music model ${MUSIC_MODEL} yet. A NodeTool server can: connect a server to use this model.`
      );
      // A permanent refusal, which a client does not retry.
      expect(reply.error).toMatchObject({ code: "NOT_IMPLEMENTED", retryable: false });
    } finally {
      if (saved === undefined) delete process.env.NODETOOL_FFMPEG_PATH;
      else process.env.NODETOOL_FFMPEG_PATH = saved;
    }
  });

  it.runIf(hasFfmpeg())("decodes a cloud model returning MP3 through the ffmpeg helper", async () => {
    const connection = new Connection();
    const provider = connection.provider("smoke");
    const reply = await connection.rpc("generate_media", { mode: "music", provider: "smoke", model: MUSIC_MODEL, prompt: "Calm piano", music });
    expectAnsweredOrRefusedBeforeCall(reply, provider);
    expect(assetIdsOf(reply)).toHaveLength(1);
    expect(reply.result?.music_takes).toEqual([expect.objectContaining({ candidate: 0, segment: 0 })]);
    expect(provider.calls).toEqual(["textToMusic"]);
  });

  it("stores the takes of a model that returns 48 kHz stereo float WAV", async () => {
    const connection = new Connection();
    const provider = connection.provider(bundle.ACESTEP_PROVIDER_ID, { music: { data: floatWav, mimeType: "audio/wav" } });
    const reply = await connection.rpc("generate_media", {
      mode: "music",
      provider: bundle.ACESTEP_PROVIDER_ID,
      model: ACESTEP_MODEL,
      prompt: "Calm piano",
      music
    });
    expectAnsweredOrRefusedBeforeCall(reply, provider);
    expect(assetIdsOf(reply)).toHaveLength(1);
    expect(reply.result?.music_takes).toEqual([expect.objectContaining({ candidate: 0, segment: 0 })]);
    expect(provider.calls).toEqual(["textToMusic"]);
  });
});

describe("the other tier 1 commands on the stubbed sidecar bundle", () => {
  it("answers generate_text and transcribe_audio", async () => {
    const connection = new Connection();
    const provider = connection.provider("smoke");
    const voice = await connection.asset("voice.mp3", "audio/mpeg", mp3);

    const text = await connection.rpc("generate_text", {
      provider: "smoke",
      model: "smoke-text",
      messages: [{ role: "user", content: "Say something" }]
    });
    expectAnsweredOrRefusedBeforeCall(text, provider);
    expect(text.result).toEqual({ text: "A short answer from smoke-text", data: null });

    const transcript = await connection.rpc("transcribe_audio", { provider: "smoke", model: "smoke-asr", asset_id: voice });
    expectAnsweredOrRefusedBeforeCall(transcript, provider);
    expect(transcript.result?.text).toBe("hello there");
    expect(provider.calls).toEqual(["generateMessage", "automaticSpeechRecognition"]);
  });

  it("answers lookup_generations and attach_generation for a stored take", async () => {
    const connection = new Connection();
    const provider = connection.provider("smoke");
    const take = await connection.rpc(
      "generate_media",
      { mode: "image", provider: "smoke", model: IMAGE_MODEL, prompt: "A red fox" },
      "take-1"
    );
    expectAnsweredOrRefusedBeforeCall(take, provider);
    const [assetId] = assetIdsOf(take);

    const lookup = await connection.rpc("lookup_generations", { request_ids: ["take-1"] });
    expect(lookup.error).toBeUndefined();
    expect(lookup.result?.generations).toEqual([expect.objectContaining({ request_id: "take-1", status: "completed", asset_ids: [assetId] })]);

    const attach = await connection.rpc("attach_generation", {
      target_type: "timeline_clip",
      target_id: "clip-1",
      request_id: "take-1",
      selected: true
    });
    expect(attach.error).toBeUndefined();
    expect(attach.result?.attachments).toEqual([expect.objectContaining({ status: "attached", selected: true })]);
  });

  it("answers cancel_generation and stops the running call", async () => {
    const connection = new Connection();
    const provider = connection.provider("smoke", { holdVideo: true });
    await connection.send("generate_media", { mode: "video", provider: "smoke", model: VIDEO_MODEL, prompt: "A long shot" }, "held-1");
    while (provider.calls.length === 0) await new Promise((resolve) => setImmediate(resolve));

    const cancel = await connection.rpc("cancel_generation", { request_ids: ["held-1"] });
    expect(cancel.error).toBeUndefined();
    expect(cancel.result?.aborted).toEqual(["held-1"]);
    await connection.settled();
    // The user stopped it: a failure after the call is the expected answer here.
    expect(connection.reply("held-1").error?.message).toMatch(/cancel/i);
  });
});
