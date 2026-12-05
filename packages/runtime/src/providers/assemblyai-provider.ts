/**
 * AssemblyAI provider: speech-to-text and AssemblyAI-TTS-1 text-to-speech.
 *
 * Speech-to-text is a job (https://www.assemblyai.com/docs/pre-recorded-audio/api-reference):
 *   1. `POST /v2/upload` with the raw bytes answers `{ upload_url }`.
 *   2. `POST /v2/transcript` with `{ audio_url, speech_models }` queues a
 *      transcript and answers its `id`.
 *   3. `GET /v2/transcript/{id}` until `status` is `completed` or `error`.
 *
 * Text-to-speech is `POST https://tts.us.assemblyai.com/v1/speech`, which
 * answers the audio bytes (https://www.assemblyai.com/docs/tts/api-reference/http-api/create-speech).
 *
 * Every endpoint takes the bare key in the `authorization` header.
 */

import { createLogger } from "@nodetool-ai/config";
import { isRecord } from "@nodetool-ai/protocol";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { sleep } from "./http-transport.js";
import { recordGenerationReceipt } from "../generation-receipt.js";
import {
  PROVIDER_IDS,
  type ASRModel,
  type ASRResult,
  type AudioChunk,
  type EncodedAudioResult,
  type Message,
  type ProviderStreamItem,
  type StreamingAudioChunk,
  type TextToSpeechParams,
  type TTSModel
} from "./types.js";

// Stryker disable next-line StringLiteral: logger name is diagnostic, not asserted.
const log = createLogger("nodetool.runtime.providers.assemblyai");

const ASSEMBLYAI_API_BASE = "https://api.assemblyai.com";
const ASSEMBLYAI_TTS_BASE = "https://tts.us.assemblyai.com";

const TTS_MODEL = "assemblyai-tts-1";

/** The `text` limit of `/v1/speech`, in Unicode code points. */
const TTS_MAX_CODE_POINTS = 5000;

/** Library voices, from AssemblyAI's text-to-speech docs. */
export const ASSEMBLYAI_TTS_VOICES: readonly string[] = [
  "aai-kyla",
  "aai-aaliyah",
  "aai-abdiel",
  "aai-annabelle",
  "aai-april",
  "aai-audrey",
  "aai-buford",
  "aai-carrie",
  "aai-cloyd",
  "aai-dorsey",
  "aai-ernest",
  "aai-ewald",
  "aai-gunnar",
  "aai-hailey",
  "aai-lilla",
  "aai-nancy",
  "aai-percival",
  "aai-peter",
  "aai-sara",
  "aai-steven",
  "aai-titus",
  "aai-troy",
  "aai-yasmin",
  "aai-antonioluis",
  "aai-constanza",
  "aai-malvina",
  "aai-oriol",
  "aai-gunther",
  "aai-jorg",
  "aai-magdalena",
  "aai-giada",
  "aai-donatien",
  "aai-benicio",
  "aai-nelson"
];

/** `/v1/speech` takes a language name, not a code. */
const TTS_LANGUAGES: Readonly<Record<string, string>> = {
  en: "english",
  es: "spanish",
  de: "german",
  it: "italian",
  pt: "portuguese",
  fr: "french"
};

/** How often, and how long, to poll a queued transcript. */
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 60 * 60 * 1000;

/** `/v1/speech` language for a code or name, or null when unsupported. */
export function assemblyAiTtsLanguage(
  language: string | undefined
): string | null {
  const trimmed = language?.trim().toLowerCase();
  if (!trimmed) return null;
  const code = trimmed.split(/[-_]/)[0] ?? "";
  if (TTS_LANGUAGES[code]) return TTS_LANGUAGES[code];
  return Object.values(TTS_LANGUAGES).includes(trimmed) ? trimmed : null;
}

async function assemblyAiError(
  response: Response,
  operation: string
): Promise<Error> {
  const text = await response.text().catch(() => "");
  let detail = text;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      const message = parsed.error ?? parsed.message ?? parsed.detail;
      if (typeof message === "string") detail = message;
    }
  } catch {
    // Not JSON: keep the raw body.
  }
  return new Error(
    `AssemblyAI ${operation} failed: ${response.status}${detail ? ` ${detail}` : ""}`
  );
}

/** Word timings arrive in milliseconds. ASR chunks are in seconds. */
function wordChunks(words: unknown): AudioChunk[] {
  if (!Array.isArray(words)) return [];
  return words.flatMap((word) => {
    if (
      !isRecord(word) ||
      typeof word.text !== "string" ||
      typeof word.start !== "number" ||
      typeof word.end !== "number"
    ) {
      return [];
    }
    return [
      {
        text: word.text,
        timestamp: [word.start / 1000, word.end / 1000] as [number, number]
      }
    ];
  });
}

export class AssemblyAIProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_speech", "automatic_speech_recognition"];
  }

  static override requiredSecrets(): string[] {
    return ["ASSEMBLYAI_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.ASSEMBLYAI);
    this.apiKey = (secrets["ASSEMBLYAI_API_KEY"] as string) ?? "";
  }

  override getContainerEnv() {
    return { ASSEMBLYAI_API_KEY: this.apiKey };
  }

  private authHeaders(): Record<string, string> {
    if (!this.apiKey.trim()) {
      throw new Error("ASSEMBLYAI_API_KEY is not configured");
    }
    return { authorization: this.apiKey };
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("assemblyai does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("assemblyai does not support chat generation");
  }

  // ─── Text-to-speech ─────────────────────────────────────────────────────

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    if (!this.apiKey) return [];
    return [
      {
        id: "assemblyai-tts-1",
        name: "AssemblyAI TTS 1",
        provider: PROVIDER_IDS.ASSEMBLYAI,
        voices: ASSEMBLYAI_TTS_VOICES.slice(),
        languages: Object.keys(TTS_LANGUAGES),
        capabilities: ["language_selection"]
      }
    ];
  }

  /** The buffered `/v1/speech` call answers with a whole encoded file. */
  override supportsStreamingTextToSpeech(): boolean {
    return false;
  }

  // eslint-disable-next-line require-yield
  override async *textToSpeech(
    _args: TextToSpeechParams
  ): AsyncGenerator<StreamingAudioChunk> {
    throw new Error(
      "assemblyai returns encoded audio only; use textToSpeechEncoded"
    );
  }

  /**
   * Synthesize one clip. `audioFormat` `wav` returns 16-bit PCM WAV, anything
   * else MP3. `speed` is ignored because the endpoint accepts only 1.
   */
  override async textToSpeechEncoded(
    args: TextToSpeechParams
  ): Promise<EncodedAudioResult> {
    if (!args.text?.trim()) throw new Error("text must not be empty");
    if ([...args.text].length > TTS_MAX_CODE_POINTS) {
      throw new Error(
        `AssemblyAI text-to-speech accepts at most ${TTS_MAX_CODE_POINTS} characters`
      );
    }
    const wav = args.audioFormat?.toLowerCase() === "wav";
    const body: Record<string, unknown> = {
      text: args.text,
      model_id: args.model || TTS_MODEL,
      stream: false,
      ...(wav
        ? { encoding: "pcm_s16le", container: "wav" }
        : { encoding: "mp3" })
    };
    const voice = args.voice?.trim();
    if (voice) body.voice_id = voice;
    if (args.language?.trim()) {
      const language = assemblyAiTtsLanguage(args.language);
      if (!language) {
        throw new Error(
          `AssemblyAI text-to-speech does not support language "${args.language}". Supported: ${Object.values(TTS_LANGUAGES).join(", ")}`
        );
      }
      body.language = language;
    }

    log.debug("AssemblyAI speech", { model: body.model_id, wav });
    const init: RequestInit = {
      method: "POST",
      headers: { ...this.authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body)
    };
    if (args.signal) init.signal = args.signal;
    const response = await fetch(`${ASSEMBLYAI_TTS_BASE}/v1/speech`, init);
    if (!response.ok) throw await assemblyAiError(response, "text-to-speech");

    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length === 0) {
      throw new Error("AssemblyAI text-to-speech returned no audio");
    }
    return { data, mimeType: wav ? "audio/wav" : "audio/mpeg" };
  }

  // ─── Speech-to-text ─────────────────────────────────────────────────────

  override async getAvailableASRModels(): Promise<ASRModel[]> {
    if (!this.apiKey) return [];
    return [
      {
        id: "assemblyai-stt-3-7",
        name: "AssemblyAI STT 3.7",
        provider: PROVIDER_IDS.ASSEMBLYAI
      },
      {
        id: "universal-2",
        name: "AssemblyAI Universal-2",
        provider: PROVIDER_IDS.ASSEMBLYAI
      }
    ];
  }

  /**
   * Upload, queue and poll one transcript. No language turns on AssemblyAI's
   * language detection. `prompt` and `temperature` are ignored: `prompt` is
   * accepted only by some speech models, and the call would fail on the rest.
   */
  override async automaticSpeechRecognition(args: {
    audio: Uint8Array;
    model: string;
    language?: string;
    prompt?: string;
    temperature?: number;
    word_timestamps?: boolean;
  }): Promise<ASRResult> {
    if (!args.audio || args.audio.length === 0) {
      throw new Error("audio must not be empty");
    }
    const headers = this.authHeaders();

    const upload = await fetch(`${ASSEMBLYAI_API_BASE}/v2/upload`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/octet-stream" },
      body: new Uint8Array(args.audio)
    });
    if (!upload.ok) throw await assemblyAiError(upload, "upload");
    const uploaded: unknown = await upload.json();
    const audioUrl = isRecord(uploaded) ? uploaded.upload_url : undefined;
    if (typeof audioUrl !== "string" || audioUrl.length === 0) {
      throw new Error("AssemblyAI upload returned no upload_url");
    }

    const request: Record<string, unknown> = {
      audio_url: audioUrl,
      speech_models: [args.model]
    };
    const language = args.language?.trim();
    if (language) request.language_code = language;
    else request.language_detection = true;

    log.debug("AssemblyAI transcript", { model: args.model });
    const submit = await fetch(`${ASSEMBLYAI_API_BASE}/v2/transcript`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(request)
    });
    if (!submit.ok) throw await assemblyAiError(submit, "transcript");
    const queued: unknown = await submit.json();
    const id = isRecord(queued) ? queued.id : undefined;
    if (typeof id !== "string" || id.length === 0) {
      throw new Error("AssemblyAI transcript returned no id");
    }
    recordGenerationReceipt({ provider_request_id: id });

    const transcript = await this.pollTranscript(id, headers);
    const result: ASRResult = {
      text: typeof transcript.text === "string" ? transcript.text : ""
    };
    if (args.word_timestamps) result.chunks = wordChunks(transcript.words);
    return result;
  }

  private async pollTranscript(
    id: string,
    headers: Record<string, string>
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const response = await fetch(
        `${ASSEMBLYAI_API_BASE}/v2/transcript/${encodeURIComponent(id)}`,
        { headers }
      );
      if (!response.ok)
        throw await assemblyAiError(response, "transcript poll");
      const payload: unknown = await response.json();
      if (!isRecord(payload)) {
        throw new Error("AssemblyAI transcript poll returned no object");
      }
      if (payload.status === "completed") return payload;
      if (payload.status === "error") {
        const reason =
          typeof payload.error === "string" ? payload.error : "unknown error";
        throw new Error(`AssemblyAI transcript ${id} failed: ${reason}`);
      }
      if (Date.now() + POLL_INTERVAL_MS > deadline) {
        throw new Error(`AssemblyAI transcript ${id} timed out`);
      }
      await sleep(POLL_INTERVAL_MS);
    }
  }
}
