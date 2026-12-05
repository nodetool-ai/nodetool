/**
 * Microsoft AI (MAI) models on a Microsoft Foundry resource. They do not use
 * the OpenAI wire format: images go to `/mai/v1/images/*` on the resource's
 * `services.ai.azure.com` host, transcription to the Speech
 * `transcriptions:transcribe` API, and voices to the Speech text-to-speech
 * REST API with an SSML body.
 *
 * Docs:
 * - https://learn.microsoft.com/azure/foundry/foundry-models/how-to/use-foundry-models-mai
 * - https://learn.microsoft.com/azure/ai-services/speech-service/mai-transcribe
 * - https://learn.microsoft.com/azure/ai-services/speech-service/mai-voices
 */
import type { ASRResult, AudioChunk } from "./types.js";

export const MAI_TRANSCRIBE_API_VERSION = "2025-10-15";

/** Model identities served by the MAI routes, matched case-insensitively. */
export function isMaiImageModel(model: string): boolean {
  return /^mai-image/i.test(model);
}

export function isMaiTranscribeModel(model: string): boolean {
  return /^mai-transcribe/i.test(model);
}

export function isMaiVoiceModel(model: string): boolean {
  return /^mai-voice/i.test(model);
}

const AZURE_RESOURCE_HOST =
  /^([a-z0-9][a-z0-9-]*)\.(openai\.azure\.com|services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/i;

/**
 * The hosts a Foundry resource answers MAI requests on. One resource serves
 * `<name>.openai.azure.com`, `<name>.services.ai.azure.com` and
 * `<name>.cognitiveservices.azure.com`, so any of them in the endpoint setting
 * names the resource. A host that is none of these (a gateway or proxy) is
 * used as given for every route.
 */
export function maiHosts(resourceRoot: string): { images: string; speech: string } {
  const url = new URL(resourceRoot);
  const match = AZURE_RESOURCE_HOST.exec(url.hostname);
  if (!match) {
    return { images: resourceRoot, speech: resourceRoot };
  }
  const name = match[1].toLowerCase();
  return {
    images: `https://${name}.services.ai.azure.com`,
    speech: `https://${name}.cognitiveservices.azure.com`
  };
}

const MAI_IMAGE_MIN_SIDE = 768;

/** Pixel budget per model line. MAI-Image-2.5 allows 1 MP, 2.6 and later 2.36 MP. */
function maiImagePixelLimit(model: string): number {
  return /^mai-image-2\.5/i.test(model) ? 1_048_576 : 2_359_296;
}

/**
 * Fit a requested size into MAI's limits: each side at least 768 and
 * `width * height` within the model's pixel budget, keeping the aspect ratio.
 * Returns null when no size was requested, so the service picks its default.
 */
export function fitMaiImageSize(
  model: string,
  width: number | null | undefined,
  height: number | null | undefined
): { width: number; height: number } | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  let w = width;
  let h = height;
  const limit = maiImagePixelLimit(model);
  if (w * h > limit) {
    const scale = Math.sqrt(limit / (w * h));
    w *= scale;
    h *= scale;
  }
  const shortSide = Math.min(w, h);
  if (shortSide < MAI_IMAGE_MIN_SIDE) {
    const scale = MAI_IMAGE_MIN_SIDE / shortSide;
    w *= scale;
    h *= scale;
  }
  // Round down to a multiple of 8, but never below the minimum side.
  const snap = (value: number) =>
    Math.max(MAI_IMAGE_MIN_SIDE, Math.floor(value / 8) * 8);
  return { width: snap(w), height: snap(h) };
}

interface MaiImageResponse {
  data?: Array<{ b64_json?: string }>;
}

async function readMaiError(response: Response, label: string): Promise<Error> {
  const body = await response.text().catch(() => "");
  let message = body.slice(0, 500);
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string }; message?: string };
    message = parsed.error?.message ?? parsed.message ?? message;
  } catch {
    // Not JSON: keep the raw text.
  }
  return new Error(`${label} failed (${response.status}): ${message}`);
}

function decodeMaiImage(payload: MaiImageResponse, label: string): Uint8Array {
  const b64 = payload.data?.find((item) => item.b64_json)?.b64_json;
  if (!b64) {
    throw new Error(`${label} returned no image data.`);
  }
  return Uint8Array.from(Buffer.from(b64, "base64"));
}

export interface MaiRequestContext {
  fetchFn: typeof fetch;
  apiKey: string;
  resourceRoot: string;
}

export async function maiGenerateImage(
  ctx: MaiRequestContext,
  args: {
    deployment: string;
    identity: string;
    prompt: string;
    width?: number | null;
    height?: number | null;
    signal?: AbortSignal;
  }
): Promise<Uint8Array> {
  const body: Record<string, unknown> = {
    model: args.deployment,
    prompt: args.prompt
  };
  const size = fitMaiImageSize(args.identity, args.width, args.height);
  if (size) {
    body.width = size.width;
    body.height = size.height;
  }
  const response = await ctx.fetchFn(
    `${maiHosts(ctx.resourceRoot).images}/mai/v1/images/generations`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-key": ctx.apiKey },
      body: JSON.stringify(body),
      signal: args.signal
    }
  );
  if (!response.ok) {
    throw await readMaiError(response, "MAI image generation");
  }
  return decodeMaiImage((await response.json()) as MaiImageResponse, "MAI image generation");
}

/** MAI edits accept up to five JPEG or PNG source images. */
export const MAI_IMAGE_EDIT_MAX_SOURCES = 5;

export async function maiEditImage(
  ctx: MaiRequestContext,
  args: {
    deployment: string;
    prompt: string;
    images: Uint8Array[];
    signal?: AbortSignal;
  }
): Promise<Uint8Array> {
  const sources = args.images.filter((bytes) => bytes.length > 0);
  if (sources.length === 0) {
    throw new Error("image must not be empty.");
  }
  if (sources.length > MAI_IMAGE_EDIT_MAX_SOURCES) {
    throw new Error(
      `MAI image edits accept at most ${MAI_IMAGE_EDIT_MAX_SOURCES} source images, got ${sources.length}.`
    );
  }
  const form = new FormData();
  form.append("model", args.deployment);
  form.append("prompt", args.prompt);
  sources.forEach((bytes, index) => {
    form.append("image", new Blob([new Uint8Array(bytes)], { type: "image/png" }), `image_${index}.png`);
  });
  const response = await ctx.fetchFn(
    `${maiHosts(ctx.resourceRoot).images}/mai/v1/images/edits`,
    {
      method: "POST",
      headers: { "api-key": ctx.apiKey },
      body: form,
      signal: args.signal
    }
  );
  if (!response.ok) {
    throw await readMaiError(response, "MAI image edit");
  }
  return decodeMaiImage((await response.json()) as MaiImageResponse, "MAI image edit");
}

interface MaiTranscribeResponse {
  durationMilliseconds?: number;
  combinedPhrases?: Array<{ text?: string }>;
  phrases?: Array<{
    text?: string;
    offsetMilliseconds?: number;
    durationMilliseconds?: number;
    words?: Array<{ text?: string; offsetMilliseconds?: number; durationMilliseconds?: number }>;
  }>;
}

function msSpan(offset: number | undefined, duration: number | undefined): [number, number] {
  const start = (offset ?? 0) / 1000;
  return [start, start + (duration ?? 0) / 1000];
}

/** A two-letter or BCP-47 code the Speech API accepts in `locales`. */
function maiLocale(language: string | undefined): string | undefined {
  const trimmed = language?.trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") return undefined;
  return /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i.test(trimmed) ? trimmed : undefined;
}

export async function maiTranscribe(
  ctx: MaiRequestContext,
  args: {
    model: string;
    audio: Uint8Array;
    audioMime: string;
    audioName: string;
    language?: string;
    prompt?: string;
    wordTimestamps?: boolean;
  }
): Promise<{ result: ASRResult; durationSeconds?: number }> {
  const enhancedMode: Record<string, unknown> = { enabled: true, model: args.model };
  if (args.wordTimestamps) {
    enhancedMode.modelOptions = { timestamps: "word" };
  }
  const definition: Record<string, unknown> = { enhancedMode };
  const locale = maiLocale(args.language);
  if (locale) {
    definition.locales = [locale];
  }
  // The prompt is the closest thing to OpenAI's: comma-separated terms bias
  // recognition through the phrase list.
  const phrases = (args.prompt ?? "")
    .split(/[,\n]/)
    .map((phrase) => phrase.trim())
    .filter((phrase) => phrase.length > 0);
  if (phrases.length > 0) {
    definition.phraseList = { phrases };
  }

  const form = new FormData();
  form.append(
    "audio",
    new Blob([new Uint8Array(args.audio)], { type: args.audioMime }),
    args.audioName
  );
  form.append("definition", JSON.stringify(definition));

  const response = await ctx.fetchFn(
    `${maiHosts(ctx.resourceRoot).speech}/speechtotext/transcriptions:transcribe?api-version=${MAI_TRANSCRIBE_API_VERSION}`,
    {
      method: "POST",
      headers: { "Ocp-Apim-Subscription-Key": ctx.apiKey },
      body: form
    }
  );
  if (!response.ok) {
    throw await readMaiError(response, "MAI transcription");
  }
  const payload = (await response.json()) as MaiTranscribeResponse;
  const text = (payload.combinedPhrases ?? [])
    .map((phrase) => phrase.text ?? "")
    .join(" ")
    .trim();
  const durationSeconds =
    typeof payload.durationMilliseconds === "number"
      ? payload.durationMilliseconds / 1000
      : undefined;
  if (!args.wordTimestamps) {
    return { result: { text }, durationSeconds };
  }
  const chunks: AudioChunk[] = [];
  for (const phrase of payload.phrases ?? []) {
    for (const word of phrase.words ?? []) {
      chunks.push({
        timestamp: msSpan(word.offsetMilliseconds, word.durationMilliseconds),
        text: word.text ?? ""
      });
    }
  }
  return {
    result: { text, chunks: chunks.length > 0 ? chunks : undefined },
    durationSeconds
  };
}

/**
 * Prebuilt voices that serve MAI-Voice-2.1 and MAI-Voice-2.1-Flash, from the
 * MAI voices page. A request names `<voice>:<model>`.
 */
export const MAI_VOICES = [
  "en-US-Harper",
  "en-US-Ethan",
  "en-US-Grant",
  "en-US-Iris",
  "en-US-Jasper",
  "en-US-Olivia",
  "en-US-Sage",
  "en-GB-Emily",
  "en-GB-Harry",
  "en-AU-Isla",
  "en-IN-Dhruv",
  "en-IN-Priya",
  "cs-CZ-Grant",
  "cs-CZ-Harper",
  "da-DK-Grant",
  "da-DK-Harper",
  "de-DE-Grant",
  "de-DE-Harper",
  "de-DE-Klaus",
  "de-DE-Mia",
  "es-ES-Marta",
  "es-MX-Alejo",
  "es-MX-Grant",
  "es-MX-Harper",
  "es-MX-Valeria",
  "fi-FI-Grant",
  "fi-FI-Harper",
  "fr-FR-Grant",
  "fr-FR-Harper",
  "fr-FR-Marc",
  "fr-FR-Soleil",
  "hi-IN-Arjun",
  "hi-IN-Dhruv",
  "hi-IN-Grant",
  "hi-IN-Harper",
  "hi-IN-Kavya",
  "hi-IN-Priya",
  "hu-HU-Bence",
  "hu-HU-Grant",
  "hu-HU-Harper",
  "hu-HU-Levente",
  "hu-HU-Lilla",
  "hu-HU-Reka",
  "id-ID-Grant",
  "id-ID-Harper",
  "it-IT-Grant",
  "it-IT-Harper",
  "it-IT-Luca",
  "it-IT-Rosa",
  "ko-KR-Grant",
  "ko-KR-Haena",
  "ko-KR-Harper",
  "ko-KR-Junho",
  "nb-NO-Grant",
  "nb-NO-Harper",
  "nl-NL-Grant",
  "nl-NL-Harper",
  "nl-NL-Sander",
  "pl-PL-Grant",
  "pl-PL-Harper",
  "pt-BR-Caio",
  "pt-BR-Grant",
  "pt-BR-Harper",
  "pt-BR-Luana",
  "pt-BR-Pedro",
  "pt-BR-Rafael",
  "pt-PT-Grant",
  "pt-PT-Harper",
  "pt-PT-Rui",
  "ro-RO-Andrei",
  "ro-RO-Elena",
  "ro-RO-Grant",
  "ro-RO-Harper",
  "ro-RO-Ioana",
  "ro-RO-Radu",
  "ru-RU-Grant",
  "ru-RU-Harper",
  "ru-RU-Lev",
  "ru-RU-Masha",
  "sv-SE-Grant",
  "sv-SE-Harper",
  "th-TH-Grant",
  "th-TH-Harper",
  "th-TH-Krit",
  "th-TH-Nattapong",
  "tr-TR-Aydin",
  "tr-TR-Elif",
  "tr-TR-Grant",
  "tr-TR-Harper",
  "vi-VN-Grant",
  "vi-VN-Harper",
  "zh-CN-Bo",
  "zh-CN-Grant",
  "zh-CN-Harper",
  "zh-CN-Lan",
  "zh-CN-Mei",
  "zh-CN-Wei"
];

const DEFAULT_MAI_VOICE = "en-US-Harper";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** The SSML body for one MAI voice request. Speed maps to a prosody rate. */
export function maiVoiceSsml(args: {
  text: string;
  model: string;
  voice?: string;
  speed?: number;
}): string {
  const voice = args.voice?.trim() || DEFAULT_MAI_VOICE;
  const locale = /^([a-z]{2,3}-[A-Z]{2})-/.exec(voice)?.[1] ?? "en-US";
  let content = escapeXml(args.text);
  const speed = args.speed ?? 1;
  if (Number.isFinite(speed) && speed !== 1) {
    const percent = Math.round((Math.max(0.5, Math.min(2, speed)) - 1) * 100);
    content = `<prosody rate="${percent >= 0 ? "+" : ""}${percent}%">${content}</prosody>`;
  }
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${locale}">` +
    `<voice name="${escapeXml(voice)}:${escapeXml(args.model)}">${content}</voice>` +
    "</speak>"
  );
}

const SPEECH_REGION = /^[a-z0-9]+$/;

/** Speech output formats keyed by NodeTool audio format. */
export const MAI_VOICE_FORMATS: Record<string, { header: string; mime: string }> = {
  mp3: { header: "audio-24khz-160kbitrate-mono-mp3", mime: "audio/mpeg" },
  wav: { header: "riff-24khz-16bit-mono-pcm", mime: "audio/wav" },
  opus: { header: "ogg-24khz-16bit-mono-opus", mime: "audio/ogg" },
  pcm: { header: "raw-24khz-16bit-mono-pcm", mime: "audio/pcm" }
};

export async function maiSynthesize(
  ctx: MaiRequestContext & { speechRegion: string | undefined },
  args: {
    text: string;
    model: string;
    voice?: string;
    speed?: number;
    format: keyof typeof MAI_VOICE_FORMATS;
    signal?: AbortSignal;
  }
): Promise<Uint8Array> {
  const region = ctx.speechRegion?.trim().toLowerCase();
  if (!region) {
    throw new Error(
      "MAI voices need AZURE_SPEECH_REGION, the region of the Foundry resource (for example eastus)."
    );
  }
  if (!SPEECH_REGION.test(region)) {
    throw new Error(`AZURE_SPEECH_REGION is not a region name: ${region}`);
  }
  const response = await ctx.fetchFn(
    `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": MAI_VOICE_FORMATS[args.format].header,
        "Ocp-Apim-Subscription-Key": ctx.apiKey
      },
      body: maiVoiceSsml(args),
      signal: args.signal
    }
  );
  if (!response.ok) {
    throw await readMaiError(response, "MAI voice synthesis");
  }
  return new Uint8Array(await response.arrayBuffer());
}
