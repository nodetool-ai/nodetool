import {
  BaseNode,
  isNonEmptyString,
  isPositiveNumber,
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
import { readCredentialEnv } from "@nodetool-ai/runtime";

/** Extra fields carried alongside a timestamped transcript chunk. */
type TranscriptMetadata = {
  language_code?: unknown;
  words?: unknown;
};

export class RealtimeSpeechToTextNode extends BaseNode {
  static readonly nodeType = "elevenlabs.RealtimeSpeechToText";
  static readonly body = "content_card";
  static readonly title = "Realtime Speech to Text";
  static readonly description =
    "Realtime speech-to-text transcription using ElevenLabs WebSocket API.\n" +
    "Streams audio chunks in and receives transcription results in real-time.\n" +
    "audio, transcription, stt, streaming, realtime, websocket, elevenlabs\n\n" +
    "Use cases:\n" +
    "- Real-time audio transcription\n" +
    "- Live captioning\n" +
    "- Voice-driven applications\n" +
    "- Interactive transcription with speaker detection";
  static readonly metadataOutputTypes = { chunk: "chunk" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];
  static readonly requiredSettings = ["ELEVENLABS_API_KEY"];
  static readonly isStreamingInput = true;

  @prop({
    type: "chunk",
    default: "",
    title: "Chunk",
    description: "Audio chunk input stream (base64-encoded PCM16 audio)."
  })
  declare chunk: any;

  @prop({
    type: "str",
    default: "scribe_v2_realtime",
    title: "Model",
    description: "The realtime transcription model to use."
  })
  declare model_id: any;

  @prop({
    type: "str",
    default: "",
    title: "Language Code",
    description: "ISO 639-1/3 language code. Leave empty for auto-detection."
  })
  declare language_code: any;

  @prop({
    type: "enum",
    default: "vad",
    title: "Commit Strategy",
    description:
      "Strategy for committing transcriptions: manual or voice activity detection.",
    values: ["manual", "vad"]
  })
  declare commit_strategy: any;

  @prop({
    type: "bool",
    default: false,
    title: "Include Timestamps",
    description: "Include word-level timestamps in the transcription."
  })
  declare include_timestamps: any;

  @prop({
    type: "bool",
    default: false,
    title: "Include Language Detection",
    description: "Include language detection in the transcription."
  })
  declare include_language_detection: any;

  @prop({
    type: "float",
    default: 1.5,
    title: "VAD Silence Threshold",
    description: "Silence threshold in seconds for VAD mode.",
    min: 0.1,
    max: 10.0
  })
  declare vad_silence_threshold_secs: any;

  @prop({
    type: "float",
    default: 0.4,
    title: "VAD Threshold",
    description: "Threshold for voice activity detection.",
    min: 0.0,
    max: 1.0
  })
  declare vad_threshold: any;

  @prop({
    type: "int",
    default: 100,
    title: "Min Speech Duration",
    description: "Minimum speech duration in milliseconds.",
    min: 0,
    max: 5000
  })
  declare min_speech_duration_ms: any;

  @prop({
    type: "int",
    default: 100,
    title: "Min Silence Duration",
    description: "Minimum silence duration in milliseconds.",
    min: 0,
    max: 5000
  })
  declare min_silence_duration_ms: any;

  // Required by BaseNode but unused for streaming: run() emits every output.
  async process(): Promise<Record<string, never>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs,
    context?: ProcessingContext
  ): Promise<void> {
    let apiKey = (await context?.getSecret("ELEVENLABS_API_KEY")) || "";
    if (!apiKey) apiKey = readCredentialEnv("ELEVENLABS_API_KEY") || "";
    if (!apiKey) throw new Error("ELEVENLABS_API_KEY is not configured");

    const modelId = String(this.model_id ?? "scribe_v2_realtime");
    const languageCode = String(this.language_code ?? "");
    const commitStrategy = String(this.commit_strategy ?? "vad");
    const includeTimestamps = String(
      this.include_timestamps ?? false
    ).toLowerCase();
    const includeLanguageDetection = String(
      this.include_language_detection ?? false
    ).toLowerCase();
    const vadSilenceThreshold = String(this.vad_silence_threshold_secs ?? 1.5);
    const vadThreshold = String(this.vad_threshold ?? 0.4);
    const minSpeechDuration = String(this.min_speech_duration_ms ?? 100);
    const minSilenceDuration = String(this.min_silence_duration_ms ?? 100);

    // Build WebSocket URL.
    // Use pcm_44100 as default since the browser AudioContext typically
    // captures at 44100 Hz.  The per-chunk sample_rate field in the
    // input_audio_chunk message can override this if the actual rate differs.
    const params = new URLSearchParams({
      model_id: modelId,
      audio_format: "pcm_44100",
      commit_strategy: commitStrategy,
      include_timestamps: includeTimestamps,
      include_language_detection: includeLanguageDetection,
      vad_silence_threshold_secs: vadSilenceThreshold,
      vad_threshold: vadThreshold,
      min_speech_duration_ms: minSpeechDuration,
      min_silence_duration_ms: minSilenceDuration
    });
    if (languageCode) {
      params.set("language_code", languageCode);
    }
    const wsUrl = `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params}`;

    const { WebSocket } = await import("ws");
    const ws = new WebSocket(wsUrl, { headers: { "xi-api-key": apiKey } });

    let opened = false;
    let sessionStarted = false;
    let handshakeSettled = false;
    let resolveHandshake!: () => void;
    let rejectHandshake!: (err: Error) => void;
    const handshakePromise = new Promise<void>((resolve, reject) => {
      resolveHandshake = resolve;
      rejectHandshake = reject;
    });
    handshakePromise.catch(() => {});

    // Set up consumer for transcription results before open so pipelined
    // session_started frames and early errors/closes are never missed.
    let consumerDone = false;
    let consumerError: Error | null = null;
    let closingByClient = false;
    let finalizeRequested = false;
    let resolveFinalTranscript!: () => void;
    const finalTranscriptPromise = new Promise<void>((resolve) => {
      resolveFinalTranscript = resolve;
    });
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

    const settleHandshakeSuccess = (): void => {
      if (!handshakeSettled && opened && sessionStarted) {
        handshakeSettled = true;
        resolveHandshake();
      }
    };

    const failAll = (err: Error): void => {
      if (!handshakeSettled) {
        handshakeSettled = true;
        rejectHandshake(err);
      }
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

    ws.once("open", () => {
      opened = true;
      settleHandshakeSuccess();
    });

    let messageChain: Promise<void> = Promise.resolve();

    const handleMessage = async (data: Buffer | string): Promise<void> => {
      if (consumerDone) return;
      const msg: unknown = JSON.parse(data.toString());
      if (!isRecord(msg)) return;
      const msgType = String(msg.message_type ?? "");

      if (msgType === "session_started") {
        sessionStarted = true;
        settleHandshakeSuccess();
        return;
      }

      if (
        msgType === "partial_transcript" ||
        msgType === "committed_transcript"
      ) {
        const text = String(msg.text ?? "");
        if (text) {
          await outputs.emit("chunk", {
            type: "chunk",
            content: text,
            done: false,
            content_type: "text"
          });
        }
        if (finalizeRequested && msgType === "committed_transcript") {
          resolveFinalTranscript();
        }
      } else if (msgType === "committed_transcript_with_timestamps") {
        const text = String(msg.text ?? "");
        if (text) {
          const metadata: TranscriptMetadata = {};
          if (msg.language_code) metadata.language_code = msg.language_code;
          if (msg.words) metadata.words = msg.words;
          await outputs.emit("chunk", {
            type: "chunk",
            content: text,
            done: false,
            content_type: "text",
            content_metadata: metadata
          });
        }
        if (finalizeRequested) {
          resolveFinalTranscript();
        }
      } else if (msgType.includes("error") || isNonEmptyString(msg.error)) {
        const detail = isNonEmptyString(msg.error)
          ? msg.error
          : isNonEmptyString(msg.message)
            ? msg.message
            : msgType;
        throw new Error(`Transcription error: ${detail}`);
      }
    };

    ws.on("message", (data: Buffer | string) => {
      messageChain = messageChain.then(async () => {
        try {
          await handleMessage(data);
        } catch (err) {
          failAll(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });

    ws.on("error", (err: Error) => {
      failAll(err);
    });

    ws.on("close", (code: number, reason?: Buffer) => {
      const reasonText = reason?.toString() ?? "";
      const detail = reasonText ? `: ${reasonText}` : "";
      void messageChain.then(() => {
        if (!handshakeSettled) {
          failAll(
            new Error(
              `ElevenLabs STT WebSocket closed before session started (code ${code}${detail})`
            )
          );
          return;
        }
        if (consumerDone) return;
        if (!closingByClient && code !== 1000) {
          failAll(
            new Error(
              `ElevenLabs STT WebSocket closed abnormally (code ${code}${detail})`
            )
          );
          return;
        }
        finishConsumer();
      });
    });

    try {
      await handshakePromise;

      // Producer: read streaming audio input and forward to WebSocket.
      // Detect sample rate from the first chunk's content_metadata, falling
      // back to the WS URL parameter value (pcm_16000 → 16000).
      let detectedSampleRate = 16000;
      let sampleRateDetected = false;
      const inputIter = inputs.any()[Symbol.asyncIterator]();
      try {
        while (!consumerDone) {
          const next = await Promise.race([
            inputIter.next(),
            consumerSettledPromise.then(() => null)
          ]);
          if (next === null || next.done) break;
          const [handle, item] = next.value;
          if (handle === "__control__") continue;

          let audioB64: string;
          let done = false;

          if (isString(item)) {
            audioB64 = item;
          } else if (isRecord(item)) {
            const metadata = item.content_metadata;
            if (!sampleRateDetected && metadata) {
              if (isRecord(metadata) && isPositiveNumber(metadata.sample_rate)) {
                detectedSampleRate = metadata.sample_rate;
              }
              sampleRateDetected = true;
            }

            if (item.content_type && item.content_type !== "audio") {
              continue;
            }
            audioB64 = String(item.content ?? "");
            done = Boolean(item.done ?? false);
          } else {
            continue;
          }

          if (done) {
            break;
          }
          if (!audioB64) {
            continue;
          }

          if (consumerDone || ws.readyState !== WebSocket.OPEN) {
            break;
          }

          ws.send(
            JSON.stringify({
              message_type: "input_audio_chunk",
              audio_base_64: audioB64,
              commit: false,
              sample_rate: detectedSampleRate
            })
          );
        }
      } finally {
        void Promise.resolve(inputIter.return?.(undefined)).catch(() => {});
      }

      if (consumerError) {
        throw consumerError;
      }

      // Flush the final segment before closing so the last transcript is delivered.
      finalizeRequested = true;
      if (!consumerDone && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            message_type: "input_audio_chunk",
            audio_base_64: "",
            commit: true,
            sample_rate: detectedSampleRate
          })
        );

        // Wait briefly for the final committed transcript, then close cleanly.
        let flushTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            consumerPromise,
            finalTranscriptPromise,
            new Promise<void>((resolve) => {
              flushTimer = setTimeout(resolve, 1000);
            })
          ]);
        } finally {
          if (flushTimer !== undefined) {
            clearTimeout(flushTimer);
          }
        }
      }

      closingByClient = true;
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      }

      await consumerPromise;

      await outputs.emit("chunk", {
        type: "chunk",
        content: "",
        done: true,
        content_type: "text"
      });
    } finally {
      closingByClient = true;
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      } else if (ws.readyState !== WebSocket.CLOSED) {
        ws.terminate?.();
      }
    }
  }
}

export const REALTIME_STT_NODES: readonly NodeClass[] = [
  RealtimeSpeechToTextNode
];
