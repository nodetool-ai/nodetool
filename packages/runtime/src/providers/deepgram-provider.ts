/**
 * Deepgram provider: Nova speech-to-text and Aura text-to-speech.
 *
 * - Speech-to-text is `POST https://api.deepgram.com/v1/listen` with the raw
 *   audio bytes as the body and the options in the query string
 *   (https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded).
 * - Text-to-speech is `POST https://api.deepgram.com/v1/speak` with a JSON
 *   `{ text }` body. The response body is the encoded audio file
 *   (https://developers.deepgram.com/reference/text-to-speech/speak-request).
 *
 * Both take the key as `Authorization: Token <key>`.
 *
 * Deepgram names a TTS voice and its model with one id, such as
 * `aura-2-thalia-en`. NodeTool lists the two Aura generations as models and
 * their voices as `voices`, then sends the chosen voice as Deepgram's `model`.
 */

import { createLogger } from "@nodetool-ai/config";
import { isRecord } from "@nodetool-ai/protocol";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { sniffAudioMimeOrNull } from "./audio-mime.js";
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
const log = createLogger("nodetool.runtime.providers.deepgram");

const DEEPGRAM_API_BASE = "https://api.deepgram.com";

const AURA_2_MODEL = "aura-2";
const AURA_1_MODEL = "aura";

/** Aura-2 voices by language, from https://developers.deepgram.com/docs/tts-models. */
const AURA_2_VOICE_NAMES: Readonly<Record<string, readonly string[]>> = {
  en: [
    "thalia",
    "amalthea",
    "andromeda",
    "apollo",
    "arcas",
    "aries",
    "asteria",
    "athena",
    "atlas",
    "aurora",
    "callista",
    "cora",
    "cordelia",
    "delia",
    "draco",
    "electra",
    "harmonia",
    "helena",
    "hera",
    "hermes",
    "hyperion",
    "iris",
    "janus",
    "juno",
    "jupiter",
    "luna",
    "mars",
    "minerva",
    "neptune",
    "odysseus",
    "ophelia",
    "orion",
    "orpheus",
    "pandora",
    "phoebe",
    "pluto",
    "saturn",
    "selene",
    "theia",
    "vesta",
    "zeus"
  ],
  es: [
    "celeste",
    "agustina",
    "alvaro",
    "antonia",
    "aquila",
    "carina",
    "diana",
    "estrella",
    "gloria",
    "javier",
    "luciano",
    "nestor",
    "olivia",
    "selena",
    "silvia",
    "sirio",
    "valerio"
  ],
  de: ["julius", "aurelia", "elara", "fabian", "kara", "lara", "viktoria"],
  fr: ["agathe", "hector"],
  it: [
    "livia",
    "cesare",
    "cinzia",
    "demetra",
    "dionisio",
    "elio",
    "flavio",
    "maia",
    "melia"
  ],
  nl: [
    "rhea",
    "beatrix",
    "cornelia",
    "daphne",
    "hestia",
    "lars",
    "leda",
    "roman",
    "sander"
  ],
  ja: ["izanami", "ama", "ebisu", "fujin", "uzume"]
};

export const DEEPGRAM_AURA_2_VOICES: readonly string[] = Object.entries(
  AURA_2_VOICE_NAMES
).flatMap(([lang, names]) => names.map((name) => `aura-2-${name}-${lang}`));

export const DEEPGRAM_AURA_1_VOICES: readonly string[] = [
  "asteria",
  "luna",
  "stella",
  "athena",
  "hera",
  "orion",
  "arcas",
  "perseus",
  "angus",
  "orpheus",
  "helios",
  "zeus"
].map((name) => `aura-${name}-en`);

/** Output containers Deepgram's `/v1/speak` produces, keyed by format hint. */
const SPEAK_FORMATS: Readonly<
  Record<string, { query: Record<string, string>; mimeType: string }>
> = {
  mp3: { query: { encoding: "mp3" }, mimeType: "audio/mpeg" },
  wav: {
    query: { encoding: "linear16", container: "wav" },
    mimeType: "audio/wav"
  },
  flac: { query: { encoding: "flac" }, mimeType: "audio/flac" },
  ogg: { query: { encoding: "opus", container: "ogg" }, mimeType: "audio/ogg" },
  aac: { query: { encoding: "aac" }, mimeType: "audio/aac" }
};

const FORMAT_ALIASES: Readonly<Record<string, string>> = {
  mpeg: "mp3",
  opus: "ogg"
};

/** Two-letter language code from a tag such as `en-US`, or null. */
function baseLanguage(language: string | undefined): string | null {
  const trimmed = language?.trim().toLowerCase();
  if (!trimmed) return null;
  return trimmed.split(/[-_]/)[0] ?? null;
}

/**
 * The Deepgram voice id to send. A full voice id passes through. A model id
 * (`aura-2`, `aura`) picks that generation's first voice for the language.
 */
export function resolveDeepgramVoice(
  model: string,
  voice: string | undefined,
  language: string | undefined
): string {
  const requested = voice?.trim().toLowerCase();
  if (requested) {
    if (requested.startsWith("aura-")) return requested;
    // A bare name such as "thalia": find it in the chosen generation.
    const pool =
      model === AURA_1_MODEL ? DEEPGRAM_AURA_1_VOICES : DEEPGRAM_AURA_2_VOICES;
    const match = pool.find((id) => id.split("-").includes(requested));
    if (match) return match;
    throw new Error(`Unknown Deepgram voice "${voice}"`);
  }
  if (model.startsWith("aura-") && model !== AURA_2_MODEL) return model;
  if (model === AURA_1_MODEL) return DEEPGRAM_AURA_1_VOICES[0]!;
  const lang = baseLanguage(language) ?? "en";
  const names = AURA_2_VOICE_NAMES[lang];
  if (!names) {
    throw new Error(
      `Deepgram Aura-2 has no voice for language "${language}". Supported: ${Object.keys(AURA_2_VOICE_NAMES).join(", ")}`
    );
  }
  return `aura-2-${names[0]}-${lang}`;
}

async function deepgramError(
  response: Response,
  operation: string
): Promise<Error> {
  const text = await response.text().catch(() => "");
  let detail = text;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      const message = parsed.err_msg ?? parsed.message ?? parsed.reason;
      if (typeof message === "string") detail = message;
    }
  } catch {
    // Not JSON: keep the raw body.
  }
  return new Error(
    `Deepgram ${operation} failed: ${response.status}${detail ? ` ${detail}` : ""}`
  );
}

function wordChunks(words: unknown): AudioChunk[] {
  if (!Array.isArray(words)) return [];
  return words.flatMap((word) => {
    if (!isRecord(word)) return [];
    const text = word.punctuated_word ?? word.word;
    if (
      typeof text !== "string" ||
      typeof word.start !== "number" ||
      typeof word.end !== "number"
    ) {
      return [];
    }
    return [{ text, timestamp: [word.start, word.end] as [number, number] }];
  });
}

export class DeepgramProvider extends BaseProvider {
  private readonly apiKey: string;

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_speech", "automatic_speech_recognition"];
  }

  static override requiredSecrets(): string[] {
    return ["DEEPGRAM_API_KEY"];
  }

  constructor(secrets: Record<string, unknown> = {}) {
    super(PROVIDER_IDS.DEEPGRAM);
    this.apiKey = (secrets["DEEPGRAM_API_KEY"] as string) ?? "";
  }

  override getContainerEnv() {
    return { DEEPGRAM_API_KEY: this.apiKey };
  }

  private authHeaders(): Record<string, string> {
    if (!this.apiKey.trim()) {
      throw new Error("DEEPGRAM_API_KEY is not configured");
    }
    return { Authorization: `Token ${this.apiKey}` };
  }

  async generateMessage(
    _args: Parameters<BaseProvider["generateMessage"]>[0]
  ): Promise<Message> {
    throw new Error("deepgram does not support chat generation");
  }

  // eslint-disable-next-line require-yield
  async *generateMessages(
    _args: Parameters<BaseProvider["generateMessages"]>[0]
  ): AsyncGenerator<ProviderStreamItem> {
    throw new Error("deepgram does not support chat generation");
  }

  // ─── Text-to-speech ─────────────────────────────────────────────────────

  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    if (!this.apiKey) return [];
    return [
      {
        id: "aura-2",
        name: "Deepgram Aura-2",
        provider: PROVIDER_IDS.DEEPGRAM,
        voices: DEEPGRAM_AURA_2_VOICES.slice(),
        languages: Object.keys(AURA_2_VOICE_NAMES)
      },
      {
        id: "aura",
        name: "Deepgram Aura",
        provider: PROVIDER_IDS.DEEPGRAM,
        voices: DEEPGRAM_AURA_1_VOICES.slice(),
        languages: ["en"]
      }
    ];
  }

  /** `/v1/speak` answers with a whole encoded file. */
  override supportsStreamingTextToSpeech(): boolean {
    return false;
  }

  // eslint-disable-next-line require-yield
  override async *textToSpeech(
    _args: TextToSpeechParams
  ): AsyncGenerator<StreamingAudioChunk> {
    throw new Error(
      "deepgram returns encoded audio only; use textToSpeechEncoded"
    );
  }

  override async textToSpeechEncoded(
    args: TextToSpeechParams
  ): Promise<EncodedAudioResult> {
    if (!args.text?.trim()) throw new Error("text must not be empty");
    const voice = resolveDeepgramVoice(args.model, args.voice, args.language);
    const requested = (args.audioFormat ?? "mp3").toLowerCase();
    const format =
      SPEAK_FORMATS[FORMAT_ALIASES[requested] ?? requested] ??
      SPEAK_FORMATS.mp3!;

    const query = new URLSearchParams({ model: voice, ...format.query });
    if (args.speed != null && args.speed !== 1) {
      query.set("speed", String(args.speed));
    }

    log.debug("Deepgram speak", { voice, encoding: format.query.encoding });
    const init: RequestInit = {
      method: "POST",
      headers: { ...this.authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ text: args.text })
    };
    if (args.signal) init.signal = args.signal;
    const response = await fetch(
      `${DEEPGRAM_API_BASE}/v1/speak?${query.toString()}`,
      init
    );
    if (!response.ok) throw await deepgramError(response, "text-to-speech");

    const requestId = response.headers.get("dg-request-id");
    if (requestId) recordGenerationReceipt({ provider_request_id: requestId });
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length === 0) {
      throw new Error("Deepgram text-to-speech returned no audio");
    }
    return { data, mimeType: format.mimeType };
  }

  // ─── Speech-to-text ─────────────────────────────────────────────────────

  override async getAvailableASRModels(): Promise<ASRModel[]> {
    if (!this.apiKey) return [];
    return [
      {
        id: "nova-3",
        name: "Deepgram Nova-3",
        provider: PROVIDER_IDS.DEEPGRAM
      },
      {
        id: "nova-3-medical",
        name: "Deepgram Nova-3 Medical",
        provider: PROVIDER_IDS.DEEPGRAM
      },
      { id: "nova-2", name: "Deepgram Nova-2", provider: PROVIDER_IDS.DEEPGRAM }
    ];
  }

  /**
   * Transcribe pre-recorded audio. No language turns on Deepgram's language
   * detection. `word_timestamps` returns one chunk per word. `prompt` and
   * `temperature` have no Deepgram equivalent and are ignored.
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
    const query = new URLSearchParams({
      model: args.model,
      smart_format: "true"
    });
    const language = args.language?.trim();
    if (language) query.set("language", language);
    else query.set("detect_language", "true");

    log.debug("Deepgram listen", { model: args.model });
    const response = await fetch(
      `${DEEPGRAM_API_BASE}/v1/listen?${query.toString()}`,
      {
        method: "POST",
        headers: {
          ...this.authHeaders(),
          "Content-Type":
            sniffAudioMimeOrNull(args.audio) ?? "application/octet-stream"
        },
        body: new Uint8Array(args.audio)
      }
    );
    if (!response.ok) throw await deepgramError(response, "speech-to-text");

    const payload: unknown = await response.json();
    const metadata = isRecord(payload) ? payload.metadata : undefined;
    if (isRecord(metadata) && typeof metadata.request_id === "string") {
      recordGenerationReceipt({ provider_request_id: metadata.request_id });
    }
    const results = isRecord(payload) ? payload.results : undefined;
    const channels = isRecord(results) ? results.channels : undefined;
    const channel = Array.isArray(channels) ? channels[0] : undefined;
    const alternatives = isRecord(channel) ? channel.alternatives : undefined;
    const best = Array.isArray(alternatives) ? alternatives[0] : undefined;
    if (!isRecord(best) || typeof best.transcript !== "string") {
      throw new Error("Deepgram speech-to-text returned no transcript");
    }
    const result: ASRResult = { text: best.transcript };
    if (args.word_timestamps) result.chunks = wordChunks(best.words);
    return result;
  }
}
