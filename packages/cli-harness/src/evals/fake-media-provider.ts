/**
 * A no-cost media provider for the graph evals (`--fake-media`).
 *
 * Most `graph-examples` cases generate images, video, speech or music. On a
 * machine without those keys every such run stops on a missing provider, so
 * the suite cannot tell a graph that would work from one that would not. This
 * provider serves every media capability with tiny valid files (the runtime's
 * `FakeProvider`), so a graph authored against it runs end to end through the
 * real media nodes: concat, overlay, add audio, extract frame.
 *
 * Text stays real. The provider lists no language model, so `find_model`
 * still picks the run's own model for Agent steps.
 *
 * It answers under its own id, not `fake`. `find_model` never offers the
 * `fake` provider unless asked by name, because a user who has it
 * registered must not get a test model by default. Under another id the
 * agent finds these models the way it finds a real provider's, and the id is
 * registered so `validate_workflow` accepts a graph that selects one.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateMedia } from "@nodetool-ai/runtime/media/testing";
import {
  FakeProvider,
  listRegisteredProviderIds,
  registerProvider
} from "@nodetool-ai/runtime";
import type {
  ASRModel,
  BaseProvider,
  EmbeddingModel,
  ImageModel,
  MusicModel,
  ProviderCapability,
  TTSModel,
  VideoModel
} from "@nodetool-ai/runtime";

/** Provider id the fake media models carry. */
export const FAKE_MEDIA_PROVIDER_ID = "eval_media";

/**
 * A transcript that reads like a short meeting, so an Agent step downstream
 * of speech recognition has something to work on.
 */
const FAKE_TRANSCRIPT =
  "Thanks everyone for joining. Maria will send the revised budget by Friday. " +
  "Tom owns the launch checklist and will share it on Monday. We still need " +
  "someone to book the venue. Next meeting is Thursday at ten.";

/**
 * The real model that answers a language call the fake receives. A graph may
 * pick a provider this machine cannot reach for an Agent step (a local Ollama
 * model for a private assistant); the runner serves that provider from the
 * fake, and the fake hands the text work to the run's own model so the judge
 * reads real text.
 */
export interface LanguageDelegate {
  provider: BaseProvider;
  model: string;
}

/**
 * A 2-second, 24 fps clip with sound, made once per process. The runtime
 * fake's clip has a few frames and no audio, so a graph that takes the last
 * frame (`duration - 0.1`) or extracts the soundtrack got nothing back and a
 * sound design failed on the fake.
 */
let fakeClip: Promise<Uint8Array> | null = null;

function clip(): Promise<Uint8Array> {
  fakeClip ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), "eval-fake-clip-"));
    try {
      const outPath = join(dir, "clip.mp4");
      await generateMedia({
        outPath,
        video: { source: "testsrc2=size=64x64:rate=24:duration=2" },
        audio: { source: "sine=frequency=440:duration=2" }
      });
      return new Uint8Array(await readFile(outPath));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })();
  return fakeClip;
}

class FakeMediaProvider extends FakeProvider {
  private readonly languageDelegate: LanguageDelegate | undefined;

  constructor(languageDelegate?: LanguageDelegate) {
    super({ includeLanguageModels: false });
    Object.defineProperty(this, "provider", { value: FAKE_MEDIA_PROVIDER_ID });
    this.languageDelegate = languageDelegate;
  }

  override generateMessage(
    args: Parameters<FakeProvider["generateMessage"]>[0]
  ): ReturnType<FakeProvider["generateMessage"]> {
    const d = this.languageDelegate;
    return d
      ? d.provider.generateMessage({ ...args, model: d.model })
      : super.generateMessage(args);
  }

  override generateMessages(
    args: Parameters<FakeProvider["generateMessages"]>[0]
  ): ReturnType<FakeProvider["generateMessages"]> {
    const d = this.languageDelegate;
    return d
      ? d.provider.generateMessages({ ...args, model: d.model })
      : super.generateMessages(args);
  }

  override generateLoop(
    args: Parameters<FakeProvider["generateLoop"]>[0]
  ): ReturnType<FakeProvider["generateLoop"]> {
    const d = this.languageDelegate;
    return d
      ? d.provider.generateLoop({ ...args, model: d.model })
      : super.generateLoop(args);
  }

  override async textToVideo(
    params: Parameters<FakeProvider["textToVideo"]>[0]
  ): Promise<Uint8Array> {
    await super.textToVideo(params);
    return clip();
  }

  override async imageToVideo(
    ...args: Parameters<FakeProvider["imageToVideo"]>
  ): Promise<Uint8Array> {
    await super.imageToVideo(...args);
    return clip();
  }

  override async referenceToVideo(
    ...args: Parameters<FakeProvider["referenceToVideo"]>
  ): Promise<Uint8Array> {
    await super.referenceToVideo(...args);
    return clip();
  }

  override async videoToVideo(
    ...args: Parameters<FakeProvider["videoToVideo"]>
  ): Promise<Uint8Array> {
    await super.videoToVideo(...args);
    return clip();
  }

  override async lipSync(
    ...args: Parameters<FakeProvider["lipSync"]>
  ): Promise<Uint8Array> {
    await super.lipSync(...args);
    return clip();
  }

  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return (await super.getAvailableImageModels()).map((m) => ({
      ...m,
      provider: FAKE_MEDIA_PROVIDER_ID
    }));
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return (await super.getAvailableVideoModels()).map((m) => ({
      ...m,
      provider: FAKE_MEDIA_PROVIDER_ID
    }));
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      ...super.declaredCapabilities(),
      "text_to_speech",
      "text_to_music",
      "automatic_speech_recognition",
      "generate_embedding"
    ];
  }

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return [
      {
        id: "fake-tts",
        name: "Fake TTS (no-cost test WAV)",
        provider: FAKE_MEDIA_PROVIDER_ID,
        voices: ["narrator"]
      }
    ];
  }

  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return [
      {
        id: "fake-music",
        name: "Fake Music (no-cost test WAV)",
        provider: FAKE_MEDIA_PROVIDER_ID,
        supportedTasks: ["text_to_music"]
      }
    ];
  }

  override async getAvailableASRModels(): Promise<ASRModel[]> {
    return [
      { id: "fake-asr", name: "Fake ASR", provider: FAKE_MEDIA_PROVIDER_ID }
    ];
  }

  override async getAvailableEmbeddingModels(): Promise<EmbeddingModel[]> {
    return [
      {
        id: "fake-embedding",
        name: "Fake Embedding",
        provider: FAKE_MEDIA_PROVIDER_ID,
        dimensions: 8
      }
    ];
  }

  override async automaticSpeechRecognition(
    args: Parameters<FakeProvider["automaticSpeechRecognition"]>[0]
  ): ReturnType<FakeProvider["automaticSpeechRecognition"]> {
    await super.automaticSpeechRecognition(args);
    return { text: FAKE_TRANSCRIPT, chunks: [] };
  }
}

/**
 * One shared instance: authoring lists its models, runs call it. Registers
 * the provider id on first use so graph validation knows it.
 */
export function createFakeMediaProvider(
  languageDelegate?: LanguageDelegate
): BaseProvider {
  if (!listRegisteredProviderIds().includes(FAKE_MEDIA_PROVIDER_ID)) {
    // The registry builds providers from kwargs; the registered one has no
    // delegate, which only the eval runner's own instances carry.
    registerProvider(
      FAKE_MEDIA_PROVIDER_ID,
      class extends FakeMediaProvider {
        constructor() {
          super();
        }
      }
    );
  }
  return new FakeMediaProvider(languageDelegate);
}
