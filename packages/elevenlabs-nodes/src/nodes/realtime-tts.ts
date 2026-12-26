import {
  BaseNode,
  isNonEmptyString,
  isRecord,
  isString,
  prop
} from "@nodetool-ai/node-sdk";
import type {
  NodeClass,
  StreamingInputs,
  StreamingOutputs
} from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { readCredentialEnv, resolveElevenLabsVoiceId } from "@nodetool-ai/runtime";
import { DEFAULT_VOICE_ID } from "../elevenlabs-base.js";

export class RealtimeTextToSpeechNode extends BaseNode {
  static readonly nodeType = "elevenlabs.RealtimeTextToSpeech";
  static readonly body = "content_card";
  static readonly title = "Realtime Text to Speech";
  static readonly description =
    "Stream text-to-speech using ElevenLabs WebSocket API.\n" +
    "Consumes text chunks and outputs audio chunks in real-time.\n" +
    "audio, tts, speech, streaming, realtime, websocket, elevenlabs\n\n" +
    "Use cases:\n" +
    "- Real-time voice generation from streaming text\n" +
    "- Interactive voice applications\n" +
    "- Low-latency text-to-speech conversion\n" +
    "- Streaming dialogue generation";
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk", "voice_id"];
  static readonly requiredSettings = ["ELEVENLABS_API_KEY"];
  static readonly isStreamingInput = true;

  @prop({
    type: "str",
    default: DEFAULT_VOICE_ID,
    title: "Voice ID",
    description:
      "ElevenLabs voice ID to use for generation. Connect a Standard Voice node or provide a custom voice ID."
  })
  declare voice_id: any;

  @prop({
    type: "chunk",
    default: "",
    title: "Chunk",
    description: "Text chunk input stream."
  })
  declare chunk: any;

  @prop({
    type: "enum",
    default: "eleven_turbo_v2_5",
    title: "Model",
    description: "The TTS model to use.",
    values: [
      "eleven_multilingual_v2",
      "eleven_turbo_v2_5",
      "eleven_flash_v2_5",
      "eleven_turbo_v2",
      "eleven_flash_v2"
    ]
  })
  declare model_id: any;

  @prop({
    type: "enum",
    default: "none",
    title: "Language",
    description: "Language code to enforce (works with Turbo v2.5+).",
    values: [
      "none",
      "en",
      "ja",
      "zh",
      "de",
      "hi",
      "fr",
      "ko",
      "pt",
      "it",
      "es",
      "ru",
      "id",
      "nl",
      "tr",
      "fil",
      "pl",
      "sv",
      "bg",
      "ro",
      "ar",
      "cs",
      "el",
      "fi",
      "hr",
      "ms",
      "sk",
      "da",
      "ta",
      "uk",
      "vi",
      "no",
      "hu"
    ]
  })
  declare language_code: any;

  @prop({
    type: "enum",
    default: "mp3_44100_128",
    title: "Output Format",
    description: "Audio output format for streaming.",
    values: [
      "mp3_22050_32",
      "mp3_44100_32",
      "mp3_44100_64",
      "mp3_44100_96",
      "mp3_44100_128",
      "mp3_44100_192",
      "pcm_8000",
      "pcm_16000",
      "pcm_22050",
      "pcm_24000",
      "pcm_44100",
      "ulaw_8000",
      "alaw_8000",
      "opus_48000_32",
      "opus_48000_64",
      "opus_48000_96",
      "opus_48000_128",
      "opus_48000_192"
    ]
  })
  declare output_format: any;

  @prop({
    type: "float",
    default: 0.5,
    title: "Stability",
    description: "Voice stability (0-1).",
    min: 0.0,
    max: 1.0
  })
  declare stability: any;

  @prop({
    type: "float",
    default: 0.75,
    title: "Similarity Boost",
    description: "Similarity to original voice (0-1).",
    min: 0.0,
    max: 1.0
  })
  declare similarity_boost: any;

  @prop({
    type: "float",
    default: 0.0,
    title: "Style",
    description: "Speaking style emphasis (0-1).",
    min: 0.0,
    max: 1.0
  })
  declare style: any;

  @prop({
    type: "bool",
    default: true,
    title: "Speaker Boost",
    description: "Use speaker boost for clearer output."
  })
  declare use_speaker_boost: any;

  @prop({
    type: "float",
    default: 1.0,
    title: "Speed",
    description: "Speed of generated speech (0.7-1.2).",
    min: 0.7,
    max: 1.2
  })
  declare speed: any;

  @prop({
    type: "bool",
    default: false,
    title: "Enable SSML",
    description: "Enable SSML parsing in text input."
  })
  declare enable_ssml_parsing: any;

  // Required by BaseNode but unused for streaming - run() handles everything
  async process(): Promise<Record<string, never>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs,
    context?: ProcessingContext
  ): Promise<void> {
    // Inject secrets manually since run() bypasses _injectSecrets
    let apiKey = (await context?.getSecret("ELEVENLABS_API_KEY")) || "";
    if (!apiKey) apiKey = readCredentialEnv("ELEVENLABS_API_KEY") || "";
    if (!apiKey) throw new Error("ELEVENLABS_API_KEY is not configured");

    const streamedVoiceId = await inputs.first("voice_id");
    const rawVoiceId = String(
      streamedVoiceId ?? this.voice_id ?? DEFAULT_VOICE_ID
    );
    if (!rawVoiceId) throw new Error("voice_id is required");
    // Saved graphs still hold retired Default voice ids.
    const voiceId = resolveElevenLabsVoiceId(rawVoiceId);
    if (voiceId === "." || voiceId === "..") {
      throw new Error("Invalid voice_id");
    }

    const modelId = String(this.model_id ?? "eleven_turbo_v2_5");
    const languageCode = String(this.language_code ?? "none");
    const outputFormat = String(this.output_format ?? "mp3_44100_128");
    const enableSsml = String(this.enable_ssml_parsing ?? false).toLowerCase();

    const params = new URLSearchParams({
      model_id: modelId,
      output_format: outputFormat,
      enable_ssml_parsing: enableSsml
    });
    if (languageCode !== "none") {
      params.set("language_code", languageCode);
    }
    const wsUrl = `wss://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream-input?${params}`;

    const formatParts = outputFormat.split("_");
    const encoding = formatParts[0];
    const sampleRate = parseInt(formatParts[1], 10) || 44100;
    const audioMetadata = {
      sample_rate: sampleRate,
      channels: 1,
      encoding,
      format: outputFormat
    };

    // Dynamic import of ws for WebSocket support in Node.js
    const { WebSocket } = await import("ws");
    const ws = new WebSocket(wsUrl, { headers: { "xi-api-key": apiKey } });

    const openPromise = new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        ws.removeListener("open", onOpen);
        ws.removeListener("error", onError);
        ws.removeListener("close", onClose);
      };
      const onOpen = (): void => {
        cleanup();
        resolve();
      };
      const onError = (err: Error): void => {
        cleanup();
        reject(err);
      };
      const onClose = (code: number, reason?: Buffer): void => {
        cleanup();
        const reasonText = reason?.toString() ?? "";
        const detail = reasonText ? `: ${reasonText}` : "";
        reject(
          new Error(
            `ElevenLabs TTS WebSocket closed before opening (code ${code}${detail})`
          )
        );
      };
      ws.on("open", onOpen);
      ws.on("error", onError);
      ws.on("close", onClose);
    });
    openPromise.catch(() => {});

    // Set up consumer: serialize WebSocket messages and emit audio chunks in order
    let consumerDone = false;
    let consumerError: Error | null = null;
    let resolveConsumerSettled!: () => void;
    const consumerSettledPromise = new Promise<void>((resolve) => {
      resolveConsumerSettled = resolve;
    });
    let resolveConsumer!: () => void;
    let rejectConsumer!: (err: Error) => void;
    const consumerPromise = new Promise<void>((resolve, reject) => {
      resolveConsumer = resolve;
      rejectConsumer = reject;
    });
    // Prevent unhandledRejection if WS fails while the producer awaits inputs.
    consumerPromise.catch(() => {});

    const failConsumer = (err: Error): void => {
      if (!consumerDone) {
        consumerDone = true;
        consumerError = err;
        rejectConsumer(err);
        resolveConsumerSettled();
      }
    };

    const finishConsumer = (): void => {
      if (!consumerDone) {
        consumerDone = true;
        resolveConsumer();
        resolveConsumerSettled();
      }
    };

    let messageChain: Promise<void> = Promise.resolve();

    const handleMessage = async (data: Buffer | string): Promise<void> => {
      if (consumerDone) return;
      const msg: unknown = JSON.parse(data.toString());
      if (!isRecord(msg)) return;

      if (
        msg.error !== undefined &&
        msg.error !== null &&
        msg.error !== false &&
        msg.error !== ""
      ) {
        const errorText = isNonEmptyString(msg.error)
          ? isNonEmptyString(msg.message) && msg.message !== msg.error
            ? `${msg.error}: ${msg.message}`
            : msg.error
          : isNonEmptyString(msg.message)
            ? msg.message
            : JSON.stringify(msg.error);
        throw new Error(`ElevenLabs TTS error: ${errorText}`);
      }

      if (isNonEmptyString(msg.audio)) {
        await outputs.emit("chunk", {
          type: "chunk",
          content: msg.audio,
          done: false,
          content_type: "audio",
          content_metadata: audioMetadata
        });
      }

      if (msg.isFinal && !consumerDone) {
        await outputs.emit("chunk", {
          type: "chunk",
          content: "",
          done: true,
          content_type: "audio",
          content_metadata: audioMetadata
        });
        finishConsumer();
      }
    };

    ws.on("message", (data: Buffer | string) => {
      messageChain = messageChain.then(async () => {
        try {
          await handleMessage(data);
        } catch (err) {
          failConsumer(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });

    ws.on("error", (err: Error) => {
      failConsumer(err);
    });

    ws.on("close", (code: number, reason?: Buffer) => {
      const reasonText = reason?.toString() ?? "";
      const detail = reasonText ? `: ${reasonText}` : "";
      void messageChain.then(() => {
        if (consumerDone) return;
        if (code !== 1000) {
          failConsumer(
            new Error(
              `ElevenLabs TTS WebSocket closed abnormally (code ${code}${detail})`
            )
          );
          return;
        }
        finishConsumer();
      });
    });

    try {
      await openPromise;

      if (consumerError) {
        throw consumerError;
      }

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            text: " ",
            voice_settings: {
              stability: Number(this.stability ?? 0.5),
              similarity_boost: Number(this.similarity_boost ?? 0.75),
              style: Number(this.style ?? 0.0),
              use_speaker_boost: Boolean(this.use_speaker_boost ?? true),
              speed: Number(this.speed ?? 1.0)
            }
          })
        );
      }

      // Producer: read streaming text input and forward to WebSocket
      const inputIter = inputs.any()[Symbol.asyncIterator]();
      try {
        while (!consumerDone) {
          const next = await Promise.race([
            inputIter.next(),
            consumerSettledPromise.then(() => null)
          ]);
          if (next === null || next.done) break;
          const [handle, item] = next.value;
          if (handle !== "chunk") continue;

          let content: string;
          let done = false;

          if (isString(item)) {
            content = item;
          } else if (isRecord(item)) {
            content = String(item.content ?? "");
            done = Boolean(item.done ?? false);
          } else {
            continue;
          }

          if (content && !done) {
            if (consumerDone || ws.readyState !== WebSocket.OPEN) break;
            ws.send(JSON.stringify({ text: content + " " }));
          }

          if (done) break;
        }
      } finally {
        void Promise.resolve(inputIter.return?.(undefined)).catch(() => {});
      }

      // Send empty string to close the ElevenLabs stream
      if (!consumerDone && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ text: "" }));
      }

      await consumerPromise;
    } finally {
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      } else if (ws.readyState !== WebSocket.CLOSED) {
        ws.terminate?.();
      }
    }
  }
}

export const REALTIME_TTS_NODES: readonly NodeClass[] = [
  RealtimeTextToSpeechNode
];
