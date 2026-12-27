import { rewriteHfHubUrl } from "@nodetool-ai/config";
import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { NodeClass } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { safeFetch } from "@nodetool-ai/runtime/safe-url";
import {
  DEVICE_VALUES,
  DTYPE_VALUES,
  asString,
  extractRepoId,
  getPipeline,
  getTransformersJsHubEndpoint,
  tjsModelDefault,
  normalizeOption
} from "../transformers-base.js";
import type {
  HfModelRef
} from "../transformers-base.js";
import { defaultRepoFor } from "../recommended-models.js";
import { encodeWav } from "../wav.js";
import {
  KOKORO_VOICES,
  generateKokoroSpeech,
  getKokoro,
  isKokoroRepo,
  isSpeechT5Repo
} from "../tts-shared.js";

const TJS_TYPE = "tjs.text_to_speech";
/** Upper bound for downloaded speaker embedding tensors (SpeechT5 uses 2 KiB). */
const MAX_SPEAKER_EMBEDDINGS_BYTES = 1024 * 1024;

async function fetchSpeakerEmbeddings(
  url: string,
  signal?: AbortSignal
): Promise<Float32Array> {
  const response = await safeFetch(url, signal ? { signal } : undefined);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(
      `Failed to fetch speaker embeddings (${response.status} ${response.statusText})`
    );
  }

  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (
      Number.isFinite(contentLength) &&
      contentLength > MAX_SPEAKER_EMBEDDINGS_BYTES
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        `Speaker embeddings exceed maximum size of ${MAX_SPEAKER_EMBEDDINGS_BYTES} bytes`
      );
    }
  }

  let bytes: Uint8Array;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > MAX_SPEAKER_EMBEDDINGS_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error(
            `Speaker embeddings exceed maximum size of ${MAX_SPEAKER_EMBEDDINGS_BYTES} bytes`
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_SPEAKER_EMBEDDINGS_BYTES) {
      throw new Error(
        `Speaker embeddings exceed maximum size of ${MAX_SPEAKER_EMBEDDINGS_BYTES} bytes`
      );
    }
    bytes = new Uint8Array(buffer);
  }

  if (
    bytes.byteLength === 0 ||
    bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0
  ) {
    throw new Error(
      `Invalid speaker embeddings byte length (${bytes.byteLength}); expected a non-empty multiple of 4 bytes`
    );
  }

  return new Float32Array(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength / Float32Array.BYTES_PER_ELEMENT
  );
}

type TtsResult = {
  audio?: Float32Array | ArrayLike<number>;
  sampling_rate?: number;
};

/** Output handles TextToSpeechNode.process() emits. */
type TextToSpeechNodeOutputs = {
  output: { type: string; data: string; content_type: string };
};

export class TextToSpeechNode extends BaseNode {
  static readonly nodeType = "transformers.TextToSpeech";
  static readonly inlineFields = [];
  static readonly inputFields: string[] = ["text"];
  static readonly body = "content_card";
  static readonly title = "Text to Speech";
  static readonly description =
    "Synthesize speech from text using a Transformers.js text-to-speech pipeline.\n" +
    "audio, tts, speech, transformers, huggingface\n\n" +
    "Use cases:\n" +
    "- Add voice output to local agents\n" +
    "- Generate narration without an external API\n" +
    "- Build accessible interfaces";
  static readonly metadataOutputTypes = { output: "audio" };
  static readonly autoSaveAsset = true;

  @prop({
    type: "str",
    default: "Hello, this is a test of text to speech.",
    title: "Text",
    description: "Text to synthesize."
  })
  declare text: string;

  @prop({
    type: TJS_TYPE,
    default: tjsModelDefault(TJS_TYPE, defaultRepoFor(TJS_TYPE)),
    title: "Model",
    description: "Transformers.js model (ONNX-compatible)."
  })
  declare model: HfModelRef;

  @prop({
    type: "str",
    default:
      "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/speaker_embeddings.bin",
    title: "Speaker Embedding URL",
    description:
      "Optional speaker embedding URL (required by SpeechT5; ignored by other models)."
  })
  declare speaker_embeddings: string;

  @prop({
    type: "enum",
    default: "af_heart",
    title: "Voice",
    description:
      "Voice ID for Kokoro models (English only in kokoro-js v1.2.x). af_*=American female, am_*=American male, bf_*=British female, bm_*=British male. Ignored by other TTS models.",
    values: [...KOKORO_VOICES]
  })
  declare voice: string;

  @prop({
    type: "enum",
    default: "auto",
    title: "Quantization",
    description: "Model dtype / quantization level.",
    values: DTYPE_VALUES
  })
  declare dtype: string;

  @prop({
    type: "enum",
    default: "auto",
    title: "Device",
    description: "Inference device.",
    values: DEVICE_VALUES
  })
  declare device: string;

  async process(context?: ProcessingContext): Promise<TextToSpeechNodeOutputs> {
    const text = asString(this.text);
    if (!text) throw new Error("Text is required");

    const repoId = extractRepoId(this.model) || undefined;
    const dtype = normalizeOption(this.dtype);
    const device = normalizeOption(this.device);

    let samples: Float32Array | ArrayLike<number> | undefined;
    let samplingRate = 16000;

    if (isKokoroRepo(repoId)) {
      const tts = await getKokoro(repoId!, dtype, device);
      const voice = asString(this.voice) || "af_heart";
      const result = await generateKokoroSpeech(tts, text, {
        voice: voice as never
      });
      samples = result.audio;
      samplingRate = result.sampling_rate ?? samplingRate;
    } else {
      const pipeline = await getPipeline<
        (input: string, opts?: Record<string, unknown>) => Promise<TtsResult>
      >({
        task: "text-to-speech",
        model: repoId,
        dtype,
        device
      });

      const opts: Record<string, unknown> = {};
      if (isSpeechT5Repo(repoId)) {
        const speakerEmbeddings = asString(this.speaker_embeddings).trim();
        // The default URL is on huggingface.co. With a mirror set, it is
        // fetched from the mirror. A URL on any other host is kept, then
        // fetched here via safeFetch so Transformers.js never opens an
        // unscreened socket on a workflow-supplied URL.
        if (speakerEmbeddings) {
          const url = rewriteHfHubUrl(
            speakerEmbeddings,
            getTransformersJsHubEndpoint()
          );
          opts.speaker_embeddings = await fetchSpeakerEmbeddings(
            url,
            context?.signal
          );
        }
      }

      const result = await pipeline(text, opts);
      samples = result?.audio;
      samplingRate = result?.sampling_rate ?? samplingRate;
    }

    if (!samples) {
      throw new Error("Text-to-speech pipeline returned no audio data");
    }
    const wav = encodeWav(samples, samplingRate);

    return {
      output: {
        type: "audio",
        data: wav.toString("base64"),
        content_type: "audio/wav"
      }
    };
  }
}

export const TEXT_TO_SPEECH_NODES: readonly NodeClass[] = [TextToSpeechNode];
