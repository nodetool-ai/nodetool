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

/** Maximum wait for the ElevenLabs TTS WebSocket handshake to open. */
export const TTS_CONNECT_TIMEOUT_MS = 15_000;
/** Maximum idle wait for final audio / `isFinal` after sending EOS. */
export const TTS_FINALIZE_TIMEOUT_MS = 30_000;

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("ElevenLabs TTS cancelled");
}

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
    const signal = context?.signal;
    if (signal?.aborted) throw abortError(signal);

    // Inject secrets manually since run() bypasses _injectSecrets
    let apiKey = (await context?.getSecret?.("ELEVENLABS_API_KEY")) || "";
    if (!apiKey) apiKey = readCredentialEnv("ELEVENLABS_API_KEY") || "";
    if (!apiKey) throw new Error("ELEVENLABS_API_KEY is not configured");

    const streamedVoiceId = await inputs.first("voice_id");
    if (signal?.aborted) throw abortError(signal);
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

    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    let finalizeTimer: ReturnType<typeof setTimeout> | undefined;
    let finalizeRequested = false;

    const clearTimers = (): void => {
      if (connectTimer !== undefined) {
        clearTimeout(connectTimer);
        connectTimer = undefined;
      }
      if (finalizeTimer !== undefined) {
        clearTimeout(finalizeTimer);
        finalizeTimer = undefined;
      }
    };

    const openPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = (): void => {
        if (connectTimer !== undefined) {
          clearTimeout(connectTimer);
          connectTimer = undefined;
        }
        ws.removeListener("open", onOpen);
        ws.removeListener("error", onError);
        ws.removeListener("close", onClose);
        signal?.removeEventListener("abort", onOpenAbort);
      };
      const settleResolve = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const settleReject = (err: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onOpen = (): void => settleResolve();
      const onError = (err: Error): void => settleReject(err);
      const onClose = (code: number, reason?: Buffer): void => {
        const reasonText = reason?.toString() ?? "";
        const detail = reasonText ? `: ${reasonText}` : "";
        settleReject(
          new Error(
            `ElevenLabs TTS WebSocket closed before opening (code ${code}${detail})`
          )
        );
      };
      const onOpenAbort = (): void => {
        settleReject(abortError(signal!));
      };
      connectTimer = setTimeout(() => {
        settleReject(
          new Error("ElevenLabs TTS WebSocket timed out while connecting")
        );
      }, TTS_CONNECT_TIMEOUT_MS);
      ws.on("open", onOpen);
      ws.on("error", onError);
      ws.on("close", onClose);
      signal?.addEventListener("abort", onOpenAbort, { once: true });
    });
    openPromise.catch(() => {});

    // Set up consumer: serialize WebSocket messages and emit audio chunks in order
    let consumerDone = false;
    let finalEmitted = false;
    let consumerError: Error | null = null;
    let consumerStopped = false;
    const stopListeners = new Set<() => void>();
    const notifyConsumerStopped = (): void => {
      if (consumerStopped) return;
      consumerStopped = true;
      for (const listener of stopListeners) {
        listener();
      }
      stopListeners.clear();
    };
    const nextInputOrStop = <T>(
      iter: AsyncIterator<T>
    ): Promise<IteratorResult<T> | null> => {
      if (consumerStopped) return Promise.resolve(null);
      const nextPromise = iter.next();
      return new Promise<IteratorResult<T> | null>((resolve, reject) => {
        let settled = false;
        const onStop = (): void => {
          if (settled) return;
          settled = true;
          nextPromise.catch(() => {});
          resolve(null);
        };
        stopListeners.add(onStop);
        nextPromise.then(
          (value) => {
            if (settled) return;
            settled = true;
            stopListeners.delete(onStop);
            resolve(value);
          },
          (err) => {
            if (settled) return;
            settled = true;
            stopListeners.delete(onStop);
            reject(err);
          }
        );
      });
    };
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
        clearTimers();
        rejectConsumer(err);
        notifyConsumerStopped();
      }
    };

    const finishConsumer = (): void => {
      if (!consumerDone) {
        consumerDone = true;
        clearTimers();
        resolveConsumer();
        notifyConsumerStopped();
      }
    };

    const armFinalizeTimer = (): void => {
      if (finalizeTimer !== undefined) {
        clearTimeout(finalizeTimer);
      }
      if (consumerDone) return;
      finalizeTimer = setTimeout(() => {
        failConsumer(
          new Error("ElevenLabs TTS timed out waiting for final audio")
        );
      }, TTS_FINALIZE_TIMEOUT_MS);
    };

    const onAbort = (): void => {
      failConsumer(abortError(signal!));
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      } else if (ws.readyState !== WebSocket.CLOSED) {
        ws.terminate?.();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    let messageChain: Promise<void> = Promise.resolve();

    const handleMessage = async (data: Buffer | string): Promise<void> => {
      if (consumerDone) return;
      if (finalizeRequested) {
        armFinalizeTimer();
      }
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
        finalEmitted = true;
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
        if (!finalEmitted) {
          failConsumer(
            new Error(
              `ElevenLabs TTS WebSocket closed before final audio chunk was received (code ${code}${detail})`
            )
          );
          return;
        }
        finishConsumer();
      });
    });

    try {
      await openPromise;

      if (signal?.aborted) {
        throw abortError(signal);
      }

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
        while (!consumerDone && !signal?.aborted) {
          const next = await nextInputOrStop(inputIter);
          if (next === null) {
            break;
          }
          if (next.done) break;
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
            if (consumerDone || signal?.aborted || ws.readyState !== WebSocket.OPEN) {
              break;
            }
            ws.send(JSON.stringify({ text: content + " " }));
          }

          if (done) break;
        }
      } finally {
        void Promise.resolve(inputIter.return?.(undefined)).catch(() => {});
      }

      if (signal?.aborted) {
        throw abortError(signal);
      }

      // Send empty string to close the ElevenLabs stream and bound finalization
      finalizeRequested = true;
      if (!consumerDone && ws.readyState === WebSocket.OPEN) {
        armFinalizeTimer();
        ws.send(JSON.stringify({ text: "" }));
      } else if (!consumerDone) {
        armFinalizeTimer();
      }

      await consumerPromise;
    } finally {
      clearTimers();
      signal?.removeEventListener("abort", onAbort);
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
