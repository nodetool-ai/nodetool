import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type {
  AudioToAudioModel,
  Chunk,
  FolderRef,
  InputMode,
  MusicModel,
  OutputCorrelation,
  Platform,
  AudioRef,
  TTSModel
} from "@nodetool-ai/protocol";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { loadKernels } from "@nodetool-ai/kernels";
import { tagAsServer } from "@nodetool-ai/nodes-utils";
import {
  loadNodeFsPromises,
  loadNodePath,
  assertSaveTargetIsOwn,
  saveFilename,
  writeSaveTargetFile,
  writeSavedFileAsset,
  savedMediaRef,
  workspaceFolderOf,
  type FolderValue,
  VISIBLE_WHEN_NOT_SAVING_TO_WORKSPACE,
  SAVE_TO_WORKSPACE_DESCRIPTION,
  SAVE_TO_WORKSPACE_TITLE
} from "@nodetool-ai/nodes-utils";

const NODE_ONLY: readonly Platform[] = ["node"];
import {
  audioBytesAsync,
  audioRefFromBytes,
  audioRefFromWav,
  concatBytes,
  decodeAudioToWav,
  encodePcm16Wav,
  encodeWav,
  readWavHeader,
  requireAudioBytes,
  toBytes,
  uriToPath,
  type WavData
} from "../lib/audio-wav.js";
import { f32leToFloat32 } from "../lib/cv.js";
import {
  isNonEmptyString,
  isObjectLike,
  isPositiveNumber,
  isString
} from "@nodetool-ai/node-sdk";

const DEFAULT_AUDIO_EXTENSIONS = [
  ".mp3",
  ".wav",
  ".flac",
  ".ogg",
  ".m4a",
  ".aac"
];

/** Number of sample frames (samples per channel) in a decoded WAV. */
function wavFrameCount(wav: WavData): number {
  return wav.numChannels > 0
    ? Math.floor(wav.samples.length / wav.numChannels)
    : 0;
}

/**
 * Match interleaved samples to `toChannels` (`toChannels >= fromChannels`).
 * Mono duplicates across all output channels; multi-channel copies existing
 * channels and zero-fills any extra channels.
 */
function upmixChannels(
  samples: Float32Array,
  fromChannels: number,
  toChannels: number
): Float32Array {
  if (fromChannels === toChannels) return samples;
  const frames = fromChannels > 0 ? Math.floor(samples.length / fromChannels) : 0;
  const out = new Float32Array(frames * toChannels);
  if (fromChannels === 1) {
    for (let frame = 0; frame < frames; frame += 1) {
      const sample = samples[frame];
      const base = frame * toChannels;
      for (let ch = 0; ch < toChannels; ch += 1) {
        out[base + ch] = sample;
      }
    }
    return out;
  }
  for (let frame = 0; frame < frames; frame += 1) {
    const srcBase = frame * fromChannels;
    const dstBase = frame * toChannels;
    for (let ch = 0; ch < fromChannels; ch += 1) {
      out[dstBase + ch] = samples[srcBase + ch];
    }
  }
  return out;
}

/**
 * Recursively (optionally) walk a folder yielding audio files whose extension
 * is in `extensions` (compared case-insensitively, leading dot required).
 */
async function* walkAudioFiles(
  folder: string,
  extensions: string[],
  recursive: boolean
): AsyncGenerator<{ full: string; name: string }> {
  const fs = await loadNodeFsPromises();
  const path = await loadNodePath();
  let entries;
  try {
    entries = await fs.readdir(folder, { withFileTypes: true });
  } catch {
    // folder does not exist or is not accessible
    return;
  }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (recursive) yield* walkAudioFiles(full, extensions, recursive);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!extensions.includes(ext)) continue;
    yield { full, name: entry.name };
  }
}

/**
 * Resolve a folder prop that may be a plain path string, a `file:` URI, or a
 * folder asset ref (`{ type: "folder", uri }`) into a filesystem path.
 */
function resolveFolderPath(raw: unknown): string {
  if (isNonEmptyString(raw)) {
    return raw.startsWith("file:") ? uriToPath(raw) : raw;
  }
  if (isObjectLike(raw) && isNonEmptyString((raw as { uri?: unknown }).uri)) {
    return uriToPath((raw as { uri: string }).uri);
  }
  return "";
}

function dateName(name: string): string {
  const now = new Date();
  const pad = (v: number): string => String(v).padStart(2, "0");
  return name
    .replaceAll("%Y", String(now.getFullYear()))
    .replaceAll("%m", pad(now.getMonth() + 1))
    .replaceAll("%d", pad(now.getDate()))
    .replaceAll("%H", pad(now.getHours()))
    .replaceAll("%M", pad(now.getMinutes()))
    .replaceAll("%S", pad(now.getSeconds()));
}

/** Detect an audio container MIME type from leading magic bytes. */
function sniffAudioMimeFromBytes(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return "audio/wav";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x66 &&
    bytes[1] === 0x4c &&
    bytes[2] === 0x61 &&
    bytes[3] === 0x43
  ) {
    return "audio/flac";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return "audio/ogg";
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0x49 &&
    bytes[1] === 0x44 &&
    bytes[2] === 0x33
  ) {
    return "audio/mpeg";
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) {
    return "audio/aac";
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    return "audio/mpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return "audio/mp4";
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return "audio/webm";
  }
  return null;
}

/** The file extension the audio bytes themselves indicate. */
function audioExtension(bytes: Uint8Array): string {
  switch (sniffAudioMimeFromBytes(bytes)) {
    case "audio/mpeg":
      return ".mp3";
    case "audio/flac":
      return ".flac";
    case "audio/ogg":
      return ".ogg";
    case "audio/mp4":
      return ".m4a";
    case "audio/aac":
      return ".aac";
    case "audio/webm":
      return ".webm";
    default:
      return ".wav";
  }
}

/** Infer an audio MIME type from magic bytes first, then filename extension. */
function inferAudioMime(filename: string, bytes: Uint8Array): string {
  const sniffed = sniffAudioMimeFromBytes(bytes);
  if (sniffed) return sniffed;
  const lower = filename.toLowerCase();
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".flac")) return "audio/flac";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".aac")) return "audio/aac";
  if (lower.endsWith(".webm")) return "audio/webm";
  return "audio/wav";
}

function isPcm16ChunkMetadata(encoding: string, format: string): boolean {
  return (
    encoding === "pcm16le" ||
    encoding === "pcm16" ||
    encoding === "pcm" ||
    encoding === "s16le" ||
    format === "pcm" ||
    format === "pcm16" ||
    format.startsWith("pcm_")
  );
}

function getModelConfig(props: Record<string, unknown>) {
  const model = (props.model ?? {}) as Record<string, unknown>;
  if (isString(model)) {
    return { providerId: "", modelId: model };
  }
  return {
    providerId: isString(model.provider) ? model.provider : "",
    modelId: isString(model.id) ? model.id : ""
  };
}

function hasProviderSupport(
  context: ProcessingContext | undefined,
  providerId: string,
  modelId: string
): context is ProcessingContext {
  return (
    !!context &&
    typeof context.runProviderPrediction === "function" &&
    typeof context.streamProviderPrediction === "function" &&
    typeof context.providerSupportsStreamingTTS === "function" &&
    typeof context.textToSpeechEncoded === "function" &&
    !!providerId &&
    !!modelId
  );
}

export class LoadAudioAssetsNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.LoadAudioAssets";
  static readonly platforms = NODE_ONLY;
  static readonly title = "Load Audio Assets";
  static readonly description =
    "Load audio files from an asset folder.\n    load, audio, file, import";
  static readonly metadataOutputTypes = {
    audio: "audio",
    name: "str",
    audios: "list"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation = {
    audio: { kind: "iteration", source: "__execution__", group: "items" },
    name: { kind: "iteration", source: "__execution__", group: "items" },
    audios: { kind: "single", source: "__execution__" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "folder",
    default: {
      type: "folder",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Folder",
    description: "The asset folder to load the audio files from."
  })
  declare folder: FolderRef;

  async process(): Promise<Record<string, unknown>> {
    const collected: Record<string, unknown>[] = [];
    const names: string[] = [];
    for await (const item of this._loadAudios()) {
      collected.push(item.audio as Record<string, unknown>);
      names.push(String(item.name ?? ""));
    }
    return {
      audio: collected[0] ?? {},
      name: names[0] ?? "",
      audios: collected
    };
  }

  private async *_loadAudios(): AsyncGenerator<Record<string, unknown>> {
    const folder = resolveFolderPath(this.folder);
    if (!folder) return;
    const fs = await loadNodeFsPromises();
    for await (const { full, name } of walkAudioFiles(
      folder,
      DEFAULT_AUDIO_EXTENSIONS,
      false
    )) {
      const data = new Uint8Array(await fs.readFile(full));
      yield {
        audio: audioRefFromBytes(data, `file://${full}`),
        name
      };
    }
  }

  async *genProcess(): AsyncGenerator<Record<string, unknown>> {
    const collected: Record<string, unknown>[] = [];
    for await (const item of this._loadAudios()) {
      collected.push(item.audio as Record<string, unknown>);
      yield item;
    }
    yield { audios: collected };
  }
}

/** Output handles LoadAudioFileNode.process() emits. */
type LoadAudioFileNodeOutputs = {
  output: AudioRef;
};

export class LoadAudioFileNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.LoadAudioFile";
  static readonly platforms = NODE_ONLY;
  static readonly title = "Load Audio File";
  static readonly description =
    "Read an audio file from disk.\n    audio, input, load, file";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = ["path"];
  static readonly inputFields: string[] = [];

  @prop({
    type: "str",
    default: "",
    title: "Path",
    description: "Path to the audio file to read"
  })
  declare path: string;

  async process(): Promise<LoadAudioFileNodeOutputs> {
    const p = uriToPath(this.path);
    const fs = await loadNodeFsPromises();
    const data = new Uint8Array(await fs.readFile(p));
    return { output: audioRefFromBytes(data, `file://${p}`) };
  }
}

export class LoadAudioFolderNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.LoadAudioFolder";
  static readonly platforms = NODE_ONLY;
  static readonly title = "Load Audio Folder";
  static readonly description =
    "Load all audio files from a folder, optionally including subfolders.\n    audio, load, folder, files";
  static readonly metadataOutputTypes = {
    audio: "audio",
    path: "str",
    audios: "list"
  };
  static readonly inlineFields: string[] = ["folder"];
  static readonly inputFields: string[] = [];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation = {
    audio: { kind: "iteration", source: "__execution__", group: "items" },
    path: { kind: "iteration", source: "__execution__", group: "items" },
    audios: { kind: "single", source: "__execution__" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "str",
    default: "",
    title: "Folder",
    description: "Folder to scan for audio files"
  })
  declare folder: string;

  @prop({
    type: "bool",
    default: false,
    title: "Include Subdirectories",
    description: "Include audio in subfolders"
  })
  declare include_subdirectories: boolean;

  @prop({
    type: "list[str]",
    default: DEFAULT_AUDIO_EXTENSIONS,
    title: "Extensions",
    description: "Audio file extensions to include"
  })
  declare extensions: string[];

  private _extensions(): string[] {
    return this.extensions.map((e) => {
      const s = String(e).toLowerCase();
      return s.startsWith(".") ? s : `.${s}`;
    });
  }

  private async *_load(): AsyncGenerator<Record<string, unknown>> {
    const folder = resolveFolderPath(this.folder);
    if (!folder) return;
    const recursive = this.include_subdirectories;
    const extensions = this._extensions();
    const fs = await loadNodeFsPromises();
    for await (const { full } of walkAudioFiles(
      folder,
      extensions,
      recursive
    )) {
      const data = new Uint8Array(await fs.readFile(full));
      yield { audio: audioRefFromBytes(data, `file://${full}`), path: full };
    }
  }

  async process(): Promise<Record<string, unknown>> {
    const collected: Record<string, unknown>[] = [];
    const paths: string[] = [];
    for await (const item of this._load()) {
      collected.push(item.audio as Record<string, unknown>);
      paths.push(String(item.path ?? ""));
    }
    return { audio: collected[0] ?? {}, path: paths[0] ?? "", audios: collected };
  }

  async *genProcess(): AsyncGenerator<Record<string, unknown>> {
    const collected: Record<string, unknown>[] = [];
    for await (const item of this._load()) {
      collected.push(item.audio as Record<string, unknown>);
      yield item;
    }
    yield { audios: collected };
  }
}

/** Output handles SaveAudioNode.process() emits. */
type SaveAudioNodeOutputs = {
  output: AudioRef;
  path: string;
};

export class SaveAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.SaveAudio";
  static readonly platforms = NODE_ONLY;
  static readonly title = "Save Audio";
  static readonly description =
    "Save audio into the project folder, or to a folder on disk.\n    audio, output, save, file, asset\n\n    The filename can include time and date variables:\n    %Y - Year, %m - Month, %d - Day\n    %H - Hour, %M - Minute, %S - Second\n\n    Supported formats: mp3, wav, ogg, flac, aac, m4a";
  static readonly metadataOutputTypes = {
    output: "audio",
    path: "str"
  };
  static readonly inlineFields: string[] = ["save_to_workspace", "filename"];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio to save"
  })
  declare audio: AudioRef;

  @prop({
    type: "bool",
    default: true,
    title: SAVE_TO_WORKSPACE_TITLE,
    description: SAVE_TO_WORKSPACE_DESCRIPTION
  })
  declare save_to_workspace: boolean;

  @prop({
    type: "str",
    default: "",
    title: "Folder",
    description: "Folder where the file will be saved",
    json_schema_extra: VISIBLE_WHEN_NOT_SAVING_TO_WORKSPACE
  })
  declare folder: FolderValue;

  @prop({
    type: "str",
    default: "",
    title: "Filename",
    description:
      "\n        Name of the file to save.\n        You can use time and date variables to create unique names:\n        %Y - Year\n        %m - Month\n        %d - Day\n        %H - Hour\n        %M - Minute\n        %S - Second\n        "
  })
  declare filename: string;

  @prop({
    type: "bool",
    default: false,
    title: "Overwrite",
    description:
      "Overwrite the file if it already exists, otherwise file will be renamed"
  })
  declare overwrite: boolean;

  async process(context?: ProcessingContext): Promise<SaveAudioNodeOutputs> {
    const bytes = await audioBytesAsync(this.audio, context);
    const filename = saveFilename({
      filename: dateName(String(this.filename ?? "")),
      fallback: dateName("audio_%Y-%m-%d_%H-%M-%S"),
      extension: audioExtension(bytes)
    });
    const { path: p, asset_id } = await writeSavedFileAsset({
      folder: this.folder,
      filename,
      workspaceFolder: await workspaceFolderOf(this.folder, context),
      saveToWorkspace: this.save_to_workspace,
      workspace: context?.workspace,
      workspaceDir: context?.workspaceDir,
      context: context ?? null,
      contentType: inferAudioMime(filename, bytes),
      overwrite: this.overwrite,
      bytes
    });
    return { output: savedMediaRef(audioRefFromBytes(bytes, `file://${p}`), asset_id), path: p };
  }
}

/** Output handles NormalizeAudioNode.process() emits. */
type NormalizeAudioNodeOutputs = {
  output: AudioRef;
};

export class NormalizeAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.Normalize";
  static readonly title = "Normalize";
  static readonly description =
    "Normalizes the volume of an audio file.\n    audio, fix, dynamics, volume";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to normalize."
  })
  declare audio: AudioRef;

  async process(context?: ProcessingContext): Promise<NormalizeAudioNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const wav = await decodeAudioToWav(bytes);
    if (wav.samples.length === 0) {
      return {
        output: audioRefFromWav(
          encodeWav(wav.samples, wav.sampleRate, wav.numChannels)
        )
      };
    }

    let peak = 0;
    for (const sample of wav.samples) peak = Math.max(peak, Math.abs(sample));
    if (peak === 0) {
      return {
        output: audioRefFromWav(
          encodeWav(wav.samples, wav.sampleRate, wav.numChannels)
        )
      };
    }

    const gain = 1 / peak;
    const normalized = new Float32Array(wav.samples.length);
    for (let i = 0; i < wav.samples.length; i += 1) {
      normalized[i] = wav.samples[i] * gain;
    }
    return {
      output: audioRefFromWav(
        encodeWav(normalized, wav.sampleRate, wav.numChannels)
      )
    };
  }
}

/** Output handles OverlayAudioNode.process() emits. */
type OverlayAudioNodeOutputs = {
  output: AudioRef;
};

export class OverlayAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.OverlayAudio";
  static readonly title = "Overlay Audio";
  static readonly description =
    "Overlays two audio files together.\n    audio, edit, transform";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["a", "b"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "A",
    description: "The first audio file."
  })
  declare a: AudioRef;

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "B",
    description: "The second audio file."
  })
  declare b: AudioRef;

  async process(context?: ProcessingContext): Promise<OverlayAudioNodeOutputs> {
    const aBytes = await audioBytesAsync(this.a, context);
    const bBytes = await audioBytesAsync(this.b, context);
    const [aw, bw] = await Promise.all([
      decodeAudioToWav(aBytes),
      decodeAudioToWav(bBytes)
    ]);

    const sampleRate = Math.max(aw.sampleRate, bw.sampleRate);
    const channels = Math.max(aw.numChannels, bw.numChannels);

    let aSamples = aw.samples;
    let bSamples = bw.samples;

    if (aw.sampleRate !== bw.sampleRate) {
      const kernels = await loadKernels();
      if (aw.sampleRate !== sampleRate) {
        aSamples = kernels.resample(
          aSamples,
          aw.numChannels,
          aw.sampleRate,
          sampleRate
        );
      }
      if (bw.sampleRate !== sampleRate) {
        bSamples = kernels.resample(
          bSamples,
          bw.numChannels,
          bw.sampleRate,
          sampleRate
        );
      }
    }

    aSamples = upmixChannels(aSamples, aw.numChannels, channels);
    bSamples = upmixChannels(bSamples, bw.numChannels, channels);

    const len = Math.max(aSamples.length, bSamples.length);
    const mixed = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      mixed[i] = (aSamples[i] ?? 0) + (bSamples[i] ?? 0);
    }
    return {
      output: audioRefFromWav(encodeWav(mixed, sampleRate, channels))
    };
  }
}

/** Output handles RemoveSilenceNode.process() emits. */
type RemoveSilenceNodeOutputs = {
  output: AudioRef;
};

export class RemoveSilenceNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.RemoveSilence";
  static readonly title = "Remove Silence";
  static readonly description =
    "Removes or shortens silence in an audio file with smooth transitions.\n    audio, edit, clean";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to process."
  })
  declare audio: AudioRef;

  @prop({
    type: "int",
    default: 200,
    title: "Min Length",
    description: "Minimum length of silence to be processed (in milliseconds).",
    min: 0,
    max: 10000
  })
  declare min_length: number;

  @prop({
    type: "int",
    default: -40,
    title: "Threshold",
    description:
      "Silence threshold in dB (relative to full scale). Higher values detect more silence.",
    min: -60,
    max: 0
  })
  declare threshold: number;

  @prop({
    type: "float",
    default: 1,
    title: "Reduction Factor",
    description:
      "Factor to reduce silent parts (0.0 to 1.0). 0.0 keeps silence as is, 1.0 removes it completely.",
    min: 0,
    max: 1
  })
  declare reduction_factor: number;

  @prop({
    type: "int",
    default: 10,
    title: "Crossfade",
    description:
      "Duration of crossfade in milliseconds to apply between segments for smooth transitions.",
    min: 0,
    max: 50
  })
  declare crossfade: number;

  @prop({
    type: "int",
    default: 100,
    title: "Min Silence Between Parts",
    description:
      "Minimum silence duration in milliseconds to maintain between non-silent segments",
    min: 0,
    max: 500
  })
  declare min_silence_between_parts: number;

  async process(context?: ProcessingContext): Promise<RemoveSilenceNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const wav = await decodeAudioToWav(bytes);
    if (wav.samples.length === 0) {
      return {
        output: audioRefFromWav(
          encodeWav(wav.samples, wav.sampleRate, wav.numChannels)
        )
      };
    }

    const { sampleRate, numChannels } = wav;
    const frames = wavFrameCount(wav);
    const thresholdDb = this.threshold;
    const minLenMs = Math.max(0, this.min_length);
    const reduction = Math.min(1, Math.max(0, this.reduction_factor));
    const minGapMs = Math.max(0, this.min_silence_between_parts);
    const crossfadeMs = Math.max(0, this.crossfade);

    const thresholdLin = Math.pow(10, thresholdDb / 20);
    const minLenFrames = Math.round((minLenMs / 1000) * sampleRate);
    const minGapFrames = Math.round((minGapMs / 1000) * sampleRate);
    const crossfadeFrames = Math.round((crossfadeMs / 1000) * sampleRate);

    const isSilent = (f: number): boolean => {
      let amp = 0;
      for (let ch = 0; ch < numChannels; ch++) {
        amp = Math.max(amp, Math.abs(wav.samples[f * numChannels + ch]));
      }
      return amp < thresholdLin;
    };

    // Collect the source frame indices to keep, shortening long silences.
    const kept: number[] = [];
    let f = 0;
    while (f < frames) {
      if (!isSilent(f)) {
        kept.push(f);
        f += 1;
        continue;
      }
      const runStart = f;
      while (f < frames && isSilent(f)) f += 1;
      const runLen = f - runStart;
      if (runLen < minLenFrames) {
        for (let k = runStart; k < f; k++) kept.push(k);
      } else {
        let keep = Math.round(runLen * (1 - reduction));
        // Preserve a minimum gap between non-silent segments.
        if (kept.length > 0 && f < frames) keep = Math.max(keep, minGapFrames);
        keep = Math.min(keep, runLen);
        for (let k = 0; k < keep; k++) kept.push(runStart + k);
      }
    }

    if (kept.length === frames) {
      return {
        output: audioRefFromWav(
          encodeWav(wav.samples, sampleRate, numChannels)
        )
      };
    }

    const out = new Float32Array(kept.length * numChannels);
    for (let i = 0; i < kept.length; i++) {
      const src = kept[i];
      for (let ch = 0; ch < numChannels; ch++) {
        out[i * numChannels + ch] = wav.samples[src * numChannels + ch];
      }
    }

    // Smooth the splices: short fades on either side of each discontinuity
    // (where consecutive kept frames are not adjacent in the source) to avoid
    // audible clicks.
    if (crossfadeFrames > 0) {
      for (let i = 1; i < kept.length; i++) {
        if (kept[i] === kept[i - 1] + 1) continue;
        for (let k = 0; k < crossfadeFrames; k++) {
          const g = (k + 1) / (crossfadeFrames + 1);
          const before = i - 1 - k;
          const after = i + k;
          if (before >= 0) {
            for (let ch = 0; ch < numChannels; ch++) {
              out[before * numChannels + ch] *= g;
            }
          }
          if (after < kept.length) {
            for (let ch = 0; ch < numChannels; ch++) {
              out[after * numChannels + ch] *= g;
            }
          }
        }
      }
    }

    return {
      output: audioRefFromWav(encodeWav(out, sampleRate, numChannels))
    };
  }
}

/** Output handles SliceAudioNode.process() emits. */
type SliceAudioNodeOutputs = {
  output: AudioRef;
};

export class SliceAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.SliceAudio";
  static readonly title = "Slice Audio";
  static readonly description =
    "Extracts a section of an audio file.\n    audio, edit, trim";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file."
  })
  declare audio: AudioRef;

  @prop({
    type: "float",
    default: 0,
    title: "Start",
    description: "The start time in seconds.",
    min: 0
  })
  declare start: number;

  @prop({
    type: "float",
    default: 1,
    title: "End",
    description: "The end time in seconds. 0 or less slices to the end.",
    min: 0
  })
  declare end: number;

  async process(context?: ProcessingContext): Promise<SliceAudioNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const start = Math.max(0, this.start);
    const end = this.end;
    const wav = await decodeAudioToWav(bytes);
    const { sampleRate, numChannels } = wav;
    const frames = wavFrameCount(wav);
    const startFrame = Math.min(frames, Math.round(start * sampleRate));
    const endFrame =
      end <= 0 ? frames : Math.min(frames, Math.round(end * sampleRate));
    const sliced = wav.samples.slice(
      startFrame * numChannels,
      Math.max(startFrame, endFrame) * numChannels
    );
    return {
      output: audioRefFromWav(encodeWav(sliced, sampleRate, numChannels))
    };
  }
}

/** Output handles MonoToStereoNode.process() emits. */
type MonoToStereoNodeOutputs = {
  output: AudioRef;
};

export class MonoToStereoNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.MonoToStereo";
  static readonly title = "Mono To Stereo";
  static readonly description =
    "Converts a mono audio signal to stereo.\n    audio, convert, channels";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The mono audio file to convert."
  })
  declare audio: AudioRef;

  async process(context?: ProcessingContext): Promise<MonoToStereoNodeOutputs> {
    const bytes = await audioBytesAsync(this.audio, context);
    const wav = await decodeAudioToWav(bytes);
    // Already stereo (or more): pass through unchanged.
    if (wav.numChannels >= 2) {
      return {
        output: audioRefFromWav(
          encodeWav(wav.samples, wav.sampleRate, wav.numChannels)
        )
      };
    }
    const frames = wav.samples.length;
    const out = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i += 1) {
      out[i * 2] = wav.samples[i];
      out[i * 2 + 1] = wav.samples[i];
    }
    return { output: audioRefFromWav(encodeWav(out, wav.sampleRate, 2)) };
  }
}

/** Output handles StereoToMonoNode.process() emits. */
type StereoToMonoNodeOutputs = {
  output: AudioRef;
};

export class StereoToMonoNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.StereoToMono";
  static readonly title = "Stereo To Mono";
  static readonly description =
    "Converts a stereo audio signal to mono.\n    audio, convert, channels";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The stereo audio file to convert."
  })
  declare audio: AudioRef;

  @prop({
    type: "str",
    default: "average",
    title: "Method",
    description: "Method to use for conversion: 'average', 'left', or 'right'."
  })
  declare method: string;

  async process(context?: ProcessingContext): Promise<StereoToMonoNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const method = this.method;
    const wav = await decodeAudioToWav(bytes);
    const numChannels = wav.numChannels;
    // Already mono: pass through unchanged.
    if (numChannels <= 1) {
      return {
        output: audioRefFromWav(encodeWav(wav.samples, wav.sampleRate, 1))
      };
    }
    const frames = wavFrameCount(wav);
    const out = new Float32Array(frames);
    for (let f = 0; f < frames; f += 1) {
      const base = f * numChannels;
      if (method === "left") {
        out[f] = wav.samples[base];
      } else if (method === "right") {
        out[f] = wav.samples[base + 1];
      } else {
        let sum = 0;
        for (let ch = 0; ch < numChannels; ch++) sum += wav.samples[base + ch];
        out[f] = sum / numChannels;
      }
    }
    return { output: audioRefFromWav(encodeWav(out, wav.sampleRate, 1)) };
  }
}

/** Output handles ReverseAudioNode.process() emits. */
type ReverseAudioNodeOutputs = {
  output: AudioRef;
};

export class ReverseAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.Reverse";
  static readonly title = "Reverse";
  static readonly description =
    "Reverses an audio file.\n    audio, edit, transform";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to reverse."
  })
  declare audio: AudioRef;

  async process(context?: ProcessingContext): Promise<ReverseAudioNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const wav = await decodeAudioToWav(bytes);
    const { sampleRate, numChannels } = wav;
    const frames = wavFrameCount(wav);
    const out = new Float32Array(wav.samples.length);
    for (let f = 0; f < frames; f += 1) {
      const src = frames - 1 - f;
      for (let ch = 0; ch < numChannels; ch++) {
        out[f * numChannels + ch] = wav.samples[src * numChannels + ch];
      }
    }
    return {
      output: audioRefFromWav(encodeWav(out, sampleRate, numChannels))
    };
  }
}

/** Output handles FadeInAudioNode.process() emits. */
type FadeInAudioNodeOutputs = {
  output: AudioRef;
};

export class FadeInAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.FadeIn";
  static readonly title = "Fade In";
  static readonly description =
    "Applies a fade-in effect to the beginning of an audio file.\n    audio, edit, transition";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to apply fade-in to."
  })
  declare audio: AudioRef;

  @prop({
    type: "float",
    default: 1,
    title: "Duration",
    description: "Duration of the fade-in effect in seconds.",
    min: 0
  })
  declare duration: number;

  async process(context?: ProcessingContext): Promise<FadeInAudioNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const duration = Math.max(0, this.duration);
    const wav = await decodeAudioToWav(bytes);
    const { sampleRate, numChannels } = wav;
    const frames = wavFrameCount(wav);
    const fadeFrames = Math.min(frames, Math.round(duration * sampleRate));
    const out = new Float32Array(wav.samples);
    for (let f = 0; f < fadeFrames; f += 1) {
      const gain = fadeFrames > 0 ? f / fadeFrames : 1;
      for (let ch = 0; ch < numChannels; ch++) {
        out[f * numChannels + ch] *= gain;
      }
    }
    return {
      output: audioRefFromWav(encodeWav(out, sampleRate, numChannels))
    };
  }
}

/** Output handles FadeOutAudioNode.process() emits. */
type FadeOutAudioNodeOutputs = {
  output: AudioRef;
};

export class FadeOutAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.FadeOut";
  static readonly title = "Fade Out";
  static readonly description =
    "Applies a fade-out effect to the end of an audio file.\n    audio, edit, transition";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to apply fade-out to."
  })
  declare audio: AudioRef;

  @prop({
    type: "float",
    default: 1,
    title: "Duration",
    description: "Duration of the fade-out effect in seconds.",
    min: 0
  })
  declare duration: number;

  async process(context?: ProcessingContext): Promise<FadeOutAudioNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const duration = Math.max(0, this.duration);
    const wav = await decodeAudioToWav(bytes);
    const { sampleRate, numChannels } = wav;
    const frames = wavFrameCount(wav);
    const fadeFrames = Math.min(frames, Math.round(duration * sampleRate));
    const out = new Float32Array(wav.samples);
    const startFrame = frames - fadeFrames;
    for (let f = startFrame; f < frames; f += 1) {
      const gain = fadeFrames > 0 ? (frames - f) / fadeFrames : 1;
      for (let ch = 0; ch < numChannels; ch++) {
        out[f * numChannels + ch] *= gain;
      }
    }
    return {
      output: audioRefFromWav(encodeWav(out, sampleRate, numChannels))
    };
  }
}

/** Output handles RepeatAudioNode.process() emits. */
type RepeatAudioNodeOutputs = {
  output: AudioRef;
};

export class RepeatAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.Repeat";
  static readonly title = "Repeat";
  static readonly description =
    "Loops an audio file a specified number of times.\n    audio, edit, repeat";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to loop."
  })
  declare audio: AudioRef;

  @prop({
    type: "int",
    default: 2,
    title: "Loops",
    description:
      "Number of times to loop the audio. Minimum 1 (plays once), maximum 100.",
    min: 1,
    max: 100
  })
  declare loops: number;

  async process(context?: ProcessingContext): Promise<RepeatAudioNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const count = Math.max(1, Math.floor(this.loops));
    const wav = await decodeAudioToWav(bytes);
    const out = new Float32Array(wav.samples.length * count);
    for (let r = 0; r < count; r += 1) {
      out.set(wav.samples, r * wav.samples.length);
    }
    return {
      output: audioRefFromWav(
        encodeWav(out, wav.sampleRate, wav.numChannels)
      )
    };
  }
}

/** Output handles AudioMixerNode.process() emits. */
type AudioMixerNodeOutputs = {
  output: AudioRef;
};

export class AudioMixerNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.AudioMixer";
  static readonly body = "content_card";
  static readonly title = "Audio Mixer";
  static readonly description =
    "Mix multiple audio tracks together. Add tracks dynamically with the “add audio input” button; wire a Gain node upstream of any track that needs a different level.\n    audio, mix, combine, blend, layer, add, overlay";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];
  static readonly supportsDynamicInputs = true;

  async process(context?: ProcessingContext): Promise<AudioMixerNodeOutputs> {
    const inputs = Array.from(this.dynamicProps.values()).filter(
      (t) => isObjectLike(t)
    );

    const tracks = (
      await Promise.all(inputs.map((t) => audioBytesAsync(t, context)))
    ).filter((bytes) => bytes.length > 0);

    if (tracks.length === 0)
      return { output: audioRefFromBytes(new Uint8Array()) };

    // Decode every track to PCM (WAV directly, or compressed formats via libav/WebAudio).
    // Undecodable input throws instead of falling through to a meaningless
    // byte-level average.
    const wavs = await Promise.all(
      tracks.map((bytes) => decodeAudioToWav(bytes))
    );

    // Index-based mixing only lines up when sample rate and channel count
    // match across tracks; resampling is out of scope, so a mismatch is an
    // error rather than a silently distorted mix.
    const uniform = wavs.every(
      (w) =>
        w.sampleRate === wavs[0].sampleRate &&
        w.numChannels === wavs[0].numChannels
    );
    if (!uniform) {
      throw new Error(
        "Audio Mixer requires all tracks to share the same sample rate and " +
          "channel count. Resample or convert the inputs to a common format " +
          "upstream before mixing."
      );
    }

    const len = Math.max(...wavs.map((w) => w.samples.length));
    const mixed = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      let total = 0;
      for (const w of wavs) total += w.samples[i] ?? 0;
      mixed[i] = total / wavs.length;
    }
    return {
      output: audioRefFromWav(
        encodeWav(mixed, wavs[0].sampleRate, wavs[0].numChannels)
      )
    };
  }
}

/** Output handles TrimAudioNode.process() emits. */
type TrimAudioNodeOutputs = {
  output: AudioRef;
};

export class TrimAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.Trim";
  static readonly title = "Trim";
  static readonly description =
    "Trim an audio file to a specified duration.\n    audio, trim, cut";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio file to trim."
  })
  declare audio: AudioRef;

  @prop({
    type: "float",
    default: 0,
    title: "Start",
    description: "The start time of the trimmed audio in seconds.",
    min: 0
  })
  declare start: number;

  @prop({
    type: "float",
    default: 0,
    title: "End",
    description: "The end time of the trimmed audio in seconds.",
    min: 0
  })
  declare end: number;

  async process(context?: ProcessingContext): Promise<TrimAudioNodeOutputs> {
    const bytes = await requireAudioBytes(this.audio, context);
    const start = Math.max(0, this.start);
    const end = Math.max(0, this.end);
    const wav = await decodeAudioToWav(bytes);
    const { sampleRate, numChannels } = wav;
    const frames = wavFrameCount(wav);
    // start/end are absolute times in seconds; end <= 0 means "to the end".
    const startFrame = Math.min(frames, Math.round(start * sampleRate));
    const endFrame =
      end > 0 ? Math.min(frames, Math.round(end * sampleRate)) : frames;
    const trimmed = wav.samples.slice(
      startFrame * numChannels,
      Math.max(startFrame, endFrame) * numChannels
    );
    return {
      output: audioRefFromWav(encodeWav(trimmed, sampleRate, numChannels))
    };
  }
}

/** Output handles CreateSilenceNode.process() emits. */
type CreateSilenceNodeOutputs = {
  output: AudioRef;
};

export class CreateSilenceNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.CreateSilence";
  static readonly title = "Create Silence";
  static readonly description =
    "Creates a silent audio file with a specified duration.\n    audio, silence, empty";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];

  @prop({
    type: "float",
    default: 1,
    title: "Duration",
    description: "The duration of the silence in seconds.",
    min: 0
  })
  declare duration: number;

  @prop({
    type: "int",
    default: 44100,
    title: "Sample Rate",
    description: "Sample rate of the generated silence in Hz.",
    min: 1
  })
  declare sample_rate: number;

  async process(): Promise<CreateSilenceNodeOutputs> {
    const duration = Math.max(0, this.duration);
    const sampleRate = Math.max(1, Math.floor(this.sample_rate));
    const frames = Math.round(duration * sampleRate);
    return {
      output: audioRefFromWav(
        encodeWav(new Float32Array(frames), sampleRate, 1)
      )
    };
  }
}

/** Output handles ConcatAudioNode.process() emits. */
type ConcatAudioNodeOutputs = {
  output: AudioRef;
};

export class ConcatAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.Concat";
  static readonly body = "content_card";
  static readonly title = "Concatenate Audio";
  static readonly description =
    "Concatenates audio files together. Add inputs dynamically with the “add audio input” button, or wire a list of audio into a single input.\n    audio, edit, join, +";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [];
  static readonly supportsDynamicInputs = true;

  async process(context?: ProcessingContext): Promise<ConcatAudioNodeOutputs> {
    // Each dynamic input may be a single audio ref or a list<audio> from an
    // upstream loop/list node — flatten so list elements concatenate in order.
    const values = Array.from(this.dynamicProps.values()).flatMap((v) =>
      Array.isArray(v) ? v : [v]
    );
    const parts = (
      await Promise.all(values.map((v) => audioBytesAsync(v, context)))
    ).filter((b) => b.length > 0);
    return { output: await concatAudio(parts) };
  }
}

type AudioRefResult = ReturnType<typeof audioRefFromBytes>;

/**
 * Concatenate audio byte buffers. Every part is decoded to PCM (WAV directly,
 * or mp3/flac/… via WebAudio) and joined in sample space so the result is a
 * single valid WAV. Undecodable input throws rather than silently emitting an
 * unplayable byte concatenation, and mismatched layouts throw because joining
 * differing sample rates without resampling would distort the audio.
 */
async function concatAudio(parts: Uint8Array[]): Promise<AudioRefResult> {
  if (parts.length === 0) return audioRefFromBytes(new Uint8Array());
  const list = await Promise.all(parts.map((b) => decodeAudioToWav(b)));
  const uniform = list.every(
    (w) =>
      w.sampleRate === list[0].sampleRate &&
      w.numChannels === list[0].numChannels
  );
  if (!uniform) {
    throw new Error(
      "Cannot concatenate audio with differing sample rates or channel " +
        "counts. Convert the inputs to a common format upstream before " +
        "joining."
    );
  }
  const total = list.reduce((s, w) => s + w.samples.length, 0);
  const out = new Float32Array(total);
  let pos = 0;
  for (const w of list) {
    out.set(w.samples, pos);
    pos += w.samples.length;
  }
  return audioRefFromWav(
    encodeWav(out, list[0].sampleRate, list[0].numChannels)
  );
}

/** Output handles ConcatAudioListNode.process() emits. */
type ConcatAudioListNodeOutputs = {
  output: AudioRef;
};

export class ConcatAudioListNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.ConcatList";
  static readonly title = "Concatenate Audio List";
  static readonly description =
    "Concatenates multiple audio files together in sequence.\n    audio, edit, join, multiple, +";
  static readonly metadataOutputTypes = {
    output: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio_files"];

  @prop({
    type: "list[audio]",
    default: [],
    title: "Audio Files",
    description: "List of audio files to concatenate in sequence."
  })
  declare audio_files: AudioRef[];

  async process(context?: ProcessingContext): Promise<ConcatAudioListNodeOutputs> {
    const audios = this.audio_files;
    const parts = (
      await Promise.all(audios.map((a) => audioBytesAsync(a, context)))
    ).filter((b) => b.length > 0);
    return { output: await concatAudio(parts) };
  }
}

/** Output handles TextToSpeechNode.process() emits. */
type TextToSpeechNodeOutputs = {
  audio: AudioRef;
};

export class TextToSpeechNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.TextToSpeech";
  static readonly body = "content_card";
  static readonly title = "Text To Speech";
  static readonly description =
    "Generate speech audio from text using any supported TTS provider. Automatically routes to the appropriate backend (OpenAI, HuggingFace, MLX).\n    audio, generation, AI, text-to-speech, tts, voice";
  static readonly metadataOutputTypes = {
    audio: "audio",
    chunk: "chunk"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["text", "reference_audio"];
  static readonly autoSaveAsset = true;

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation = {
    audio: { kind: "single", source: "__execution__" },
    // `chunk` is declared on the output schema but the current process()
    // accumulates and returns only `audio`. PR 1 classifies it as single
    // (aspirational) per the design's stale-chunk-port guidance; a follow-up
    // either makes the node stream real chunks or removes the handle.
    chunk: { kind: "single", source: "__execution__" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "tts_model",
    default: {
      type: "tts_model",
      provider: "openai",
      id: "tts-1",
      name: "TTS 1",
      path: null,
      voices: ["alloy", "echo", "fable", "onyx", "nova", "shimmer"],
      selected_voice: "alloy",
      capabilities: ["preset_voice"]
    },
    title: "Model",
    description: "The text-to-speech model to use"
  })
  declare model: TTSModel;

  @prop({
    type: "str",
    default: "Hello! This is a text-to-speech demonstration.",
    title: "Text",
    description: "Text to convert to speech"
  })
  declare text: string;

  @prop({
    type: "float",
    default: 1,
    title: "Speed",
    description: "Speech speed multiplier (0.25 to 4.0)",
    min: 0.25,
    max: 4
  })
  declare speed: number;

  @prop({
    type: "audio",
    required: false,
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Reference Audio",
    description: "A voice recording used by models that support voice cloning.",
    json_schema_extra: {
      visible_when: {
        property: "model",
        path: "capabilities",
        includes: "voice_cloning"
      }
    }
  })
  declare reference_audio: AudioRef;

  @prop({
    type: "str",
    default: "",
    title: "Reference Text",
    description: "Transcript of the reference recording when required.",
    json_schema_extra: {
      visible_when: {
        property: "model",
        path: "capabilities",
        includes: "reference_transcript"
      }
    }
  })
  declare reference_text: string;

  @prop({
    type: "str",
    default: "",
    title: "Language",
    description: "Optional language code or name.",
    json_schema_extra: {
      visible_when: {
        property: "model",
        path: "capabilities",
        includes: "language_selection"
      }
    }
  })
  declare language: string;

  @prop({
    type: "str",
    default: "",
    title: "Instructions",
    description: "Optional voice style and delivery instructions.",
    json_schema_extra: {
      visible_when: {
        property: "model",
        path: "capabilities",
        includes_any: ["voice_design", "instruction_control"]
      }
    }
  })
  declare instructions: string;

  async process(context?: ProcessingContext): Promise<TextToSpeechNodeOutputs> {
    const text = this.text;
    const { providerId, modelId } = getModelConfig(this.serialize());
    const modelObj = this.model;
    const explicitVoice = isString(modelObj.selected_voice)
      ? modelObj.selected_voice
      : "";
    const voiceList = Array.isArray(modelObj.voices)
      ? (modelObj.voices as string[])
      : [];
    const capabilities = new Set(
      Array.isArray(modelObj.capabilities)
        ? modelObj.capabilities.filter(isString)
        : []
    );
    const voice = explicitVoice || voiceList[0] || "";
    if (hasProviderSupport(context, providerId, modelId)) {
      const params: Record<string, unknown> = {
        text,
        voice,
        speed: this.speed
      };
      let hasReferenceAudio = false;
      if (capabilities.has("voice_cloning")) {
        const referenceAudio = await audioBytesAsync(
          this.reference_audio,
          context
        );
        if (referenceAudio.length > 0) {
          params.reference_audio = referenceAudio;
          hasReferenceAudio = true;
        }
      }
      if (modelObj.requires_reference_text === true) {
        if (!hasReferenceAudio) {
          throw new Error(`${modelId} requires reference audio for voice cloning.`);
        }
        if (!isNonEmptyString(this.reference_text)) {
          throw new Error(
            `${modelId} requires an exact transcript of the reference audio.`
          );
        }
      }
      if (
        capabilities.has("reference_transcript") &&
        isNonEmptyString(this.reference_text)
      ) {
        params.reference_text = this.reference_text;
      }
      if (
        capabilities.has("language_selection") &&
        isNonEmptyString(this.language)
      ) {
        params.language = this.language;
      }
      if (
        (capabilities.has("voice_design") ||
          capabilities.has("instruction_control")) &&
        isNonEmptyString(this.instructions)
      ) {
        params.instructions = this.instructions;
      }
      // Providers that stream raw PCM (OpenAI, Together, Replicate, ElevenLabs…)
      // are wrapped into a WAV. Providers that return an encoded audio file
      // (FAL, KIE) are consumed via the encoded path below.
      if (await context.providerSupportsStreamingTTS(providerId)) {
        const chunks: Uint8Array[] = [];
        let sampleRate = 24000;
        for await (const item of context.streamProviderPrediction({
          provider: providerId,
          capability: "text_to_speech",
          model: modelId,
          params
        })) {
          const piece = item as { samples?: Int16Array; sampleRate?: number };
          if (piece.sampleRate !== undefined) {
            if (
              !Number.isInteger(piece.sampleRate) ||
              piece.sampleRate <= 0 ||
              piece.sampleRate > 0xffffffff / 2
            ) {
              throw new Error(
                "Text To Speech returned an invalid PCM sample rate."
              );
            }
            sampleRate = piece.sampleRate;
          }
          if (piece.samples instanceof Int16Array) {
            chunks.push(
              new Uint8Array(
                piece.samples.buffer.slice(
                  piece.samples.byteOffset,
                  piece.samples.byteOffset + piece.samples.byteLength
                )
              )
            );
          }
        }
        const pcm = concatBytes(chunks);
        if (pcm.length < 2) {
          throw new Error(
            `Text To Speech produced no audio samples for ${providerId} / ${modelId}.`
          );
        }
        const wav = encodePcm16Wav(pcm, sampleRate, 1);
        return { audio: audioRefFromWav(wav) };
      }

      const encoded = await context.textToSpeechEncoded({
        provider: providerId,
        capability: "text_to_speech",
        model: modelId,
        params
      });
      if (encoded?.data && encoded.data.length > 0) {
        return { audio: audioRefFromBytes(encoded.data) };
      }
      throw new Error(
        `Text To Speech produced no audio for provider "${providerId}" / ` +
          `model "${modelId}".`
      );
    }
    throw new Error(
      `Text To Speech requires a TTS provider; no provider available for ` +
        `provider "${providerId}" / model "${modelId}".`
    );
  }
}

function hasMusicProviderSupport(
  context: ProcessingContext | undefined,
  providerId: string,
  modelId: string
): context is ProcessingContext & {
  textToMusic: (
    req: Record<string, unknown>
  ) => Promise<{ data: Uint8Array; mimeType: string }>;
} {
  return (
    !!context &&
    typeof context.textToMusic === "function" && !!providerId &&
    !!modelId
  );
}

/** Output handles TextToMusicNode.process() emits. */
type TextToMusicNodeOutputs = {
  audio: AudioRef;
};

export class TextToMusicNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.TextToMusic";
  static readonly body = "content_card";
  static readonly title = "Text To Music";
  static readonly description =
    "Generate music from a text prompt using any supported music provider (FAL, Replicate, KIE/Suno, MiniMax). Optionally supply lyrics for vocal models.\n    audio, generation, AI, text-to-music, music, song";
  static readonly metadataOutputTypes = {
    audio: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["prompt", "lyrics"];
  static readonly autoSaveAsset = true;

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation = {
    audio: { kind: "single", source: "__execution__" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "music_model",
    default: {
      type: "music_model",
      provider: "replicate",
      id: "meta/musicgen",
      name: "MusicGen",
      path: null
    },
    title: "Model",
    description: "The text-to-music model to use"
  })
  declare model: MusicModel;

  @prop({
    type: "str",
    default: "An upbeat electronic track with a catchy melody and driving beat",
    title: "Prompt",
    description: "Describe the style, mood, genre, and instrumentation"
  })
  declare prompt: string;

  @prop({
    type: "str",
    default: "",
    title: "Lyrics",
    description:
      "Optional song lyrics for vocal models (e.g. Suno, MiniMax). Leave empty for instrumental."
  })
  declare lyrics: string;

  @prop({
    type: "float",
    default: 8,
    title: "Duration",
    description: "Requested duration in seconds (providers clamp to their limits).",
    min: 1,
    max: 300
  })
  declare duration: number;

  async process(context?: ProcessingContext): Promise<TextToMusicNodeOutputs> {
    const prompt = this.prompt;
    const lyrics = this.lyrics;
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasMusicProviderSupport(context, providerId, modelId)) {
      throw new Error(
        `Text To Music requires a music provider; no provider available for ` +
          `provider "${providerId}" / model "${modelId}".`
      );
    }
    const encoded = await context.textToMusic({
      provider: providerId,
      capability: "text_to_music",
      model: modelId,
      params: {
        prompt,
        lyrics: lyrics || undefined,
        duration_seconds: this.duration || undefined
      }
    });
    if (encoded?.data && encoded.data.length > 0) {
      return { audio: audioRefFromBytes(encoded.data) };
    }
    throw new Error(
      `Text To Music produced no audio for provider "${providerId}" / ` +
        `model "${modelId}".`
    );
  }
}

function hasAudioToAudioSupport(
  context: ProcessingContext | undefined,
  providerId: string,
  modelId: string
): context is ProcessingContext & {
  audioToAudio: (
    req: Record<string, unknown>
  ) => Promise<{ data: Uint8Array; mimeType: string }>;
} {
  return (
    !!context &&
    typeof context.audioToAudio === "function" &&
    !!providerId &&
    !!modelId
  );
}

/** Output handles AudioToAudioNode.process() emits. */
type AudioToAudioNodeOutputs = {
  audio: AudioRef;
};

export class AudioToAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.AudioToAudio";
  static readonly body = "content_card";
  static readonly title = "Audio To Audio";
  static readonly description =
    "Rewrite an existing recording with an audio-to-audio model: change the voice, isolate or denoise it, separate a stem, raise its sample rate.\n    audio, audio-to-audio, voice-changer, isolation, denoise, stem-separation, AI";
  static readonly metadataOutputTypes = {
    audio: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio", "prompt"];
  static readonly autoSaveAsset = true;

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation = {
    audio: { kind: "single", source: "__execution__" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "audio_to_audio_model",
    default: {
      type: "audio_to_audio_model",
      provider: "fal_ai",
      id: "fal-ai/elevenlabs/voice-changer",
      name: "ElevenLabs Voice Changer",
      path: null,
      supported_tasks: []
    },
    title: "Model",
    description: "The audio-to-audio model to use"
  })
  declare model: AudioToAudioModel;

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The recording to transform"
  })
  declare audio: AudioRef;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description:
      "Optional direction for models that take one. Separators and denoisers ignore it."
  })
  declare prompt: string;

  @prop({
    type: "str",
    default: "",
    title: "Voice",
    description:
      "Target voice, for voice-conversion models that name one. Leave empty otherwise."
  })
  declare voice: string;

  @prop({
    type: "float",
    default: 0.6,
    title: "Strength",
    description: "How far from the source to move, where the model takes it.",
    min: 0,
    max: 1
  })
  declare strength: number;

  async process(
    context?: ProcessingContext
  ): Promise<AudioToAudioNodeOutputs> {
    const bytes = await audioBytesAsync(this.audio, context);
    if (bytes.length === 0) throw new Error("The input audio is empty.");
    const { providerId, modelId } = getModelConfig(this.serialize());
    if (!hasAudioToAudioSupport(context, providerId, modelId)) {
      throw new Error(
        `Audio To Audio requires an audio-to-audio provider; no provider ` +
          `available for provider "${providerId}" / model "${modelId}".`
      );
    }
    const encoded = await context.audioToAudio({
      provider: providerId,
      capability: "audio_to_audio",
      model: modelId,
      params: {
        audio: bytes,
        prompt: this.prompt || undefined,
        voice: this.voice || undefined,
        strength: Number(this.strength ?? 0.6)
      }
    });
    if (encoded?.data && encoded.data.length > 0) {
      return { audio: audioRefFromBytes(encoded.data) };
    }
    throw new Error(
      `Audio To Audio produced no audio for provider "${providerId}" / ` +
        `model "${modelId}".`
    );
  }
}

/** Output handles ChunkToAudioNode.process() emits. */
type ChunkToAudioNodeOutputs = {
  audio: AudioRef | { type: string; uri: string; data: string };
};

export class ChunkToAudioNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.ChunkToAudio";
  static readonly title = "Chunk To Audio";
  static readonly description =
    "Converts audio chunks from an input stream into AudioRef objects.\n    audio, stream, chunk, convert";
  static readonly metadataOutputTypes = {
    audio: "audio"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["chunk"];

  @prop({
    type: "chunk",
    default: {
      type: "chunk",
      node_id: null,
      thread_id: null,
      workflow_id: null,
      content_type: "text",
      content: "",
      content_metadata: {},
      done: false,
      thinking: false
    },
    title: "Chunk",
    description: "Stream of audio chunks"
  })
  declare chunk: Chunk;

  async process(): Promise<ChunkToAudioNodeOutputs> {
    const chunk = this.chunk;
    if (isObjectLike(chunk)) {
      const c = chunk as {
        data?: Uint8Array | string | null;
        uri?: string;
        content?: unknown;
        content_type?: string;
        content_metadata?: unknown;
      };
      // Legacy refs may carry bytes in `data`; ignore empty buffers so they
      // do not shadow `content` or `uri`.
      if (c.data !== undefined && c.data !== null) {
        const dataBytes = toBytes(c.data);
        if (dataBytes.length > 0) {
          return { audio: audioRefFromBytes(dataBytes) };
        }
      }
      if (c.content_type === "audio") {
        const meta = isObjectLike(c.content_metadata)
          ? (c.content_metadata as {
              encoding?: unknown;
              format?: unknown;
              sample_rate?: unknown;
              channels?: unknown;
            })
          : {};
        const sampleRate = isPositiveNumber(meta.sample_rate)
          ? Math.round(meta.sample_rate)
          : 24000;
        const channels = isPositiveNumber(meta.channels)
          ? Math.max(1, Math.round(meta.channels))
          : 1;
        // In-process signal chunks carry native Float32Array samples.
        if (c.content instanceof Float32Array && c.content.length > 0) {
          return {
            audio: audioRefFromWav(encodeWav(c.content, sampleRate, channels))
          };
        }
        if (isNonEmptyString(c.content)) {
          const bytes = toBytes(c.content);
          if (bytes.length > 0) {
            const encoding = isString(meta.encoding)
              ? meta.encoding.toLowerCase()
              : "";
            const format = isString(meta.format)
              ? meta.format.toLowerCase()
              : "";
            if (encoding === "f32le" || format === "f32le") {
              return {
                audio: audioRefFromWav(
                  encodeWav(f32leToFloat32(bytes), sampleRate, channels)
                )
              };
            }
            if (isPcm16ChunkMetadata(encoding, format)) {
              return {
                audio: audioRefFromWav(
                  encodePcm16Wav(bytes, sampleRate, channels)
                )
              };
            }
            return { audio: audioRefFromBytes(bytes) };
          }
        }
      }
      if (isNonEmptyString(c.uri)) {
        return { audio: { type: "audio", uri: c.uri, data: "" } };
      }
    }
    return { audio: audioRefFromBytes(new Uint8Array()) };
  }
}

/** Output handles GetAudioInfoNode.process() emits. */
type GetAudioInfoNodeOutputs = {
  duration: number;
  sample_rate: number;
  channels: number;
  format: string;
  size_bytes: number;
};

export class GetAudioInfoNode extends BaseNode {
  static readonly nodeType = "nodetool.audio.GetAudioInfo";
  static readonly title = "Get Audio Info";
  static readonly description =
    "Extract metadata from an audio file: duration, sample rate, channels, format.\n    audio, info, metadata, duration, sample_rate, channels, format";
  static readonly metadataOutputTypes = {
    duration: "float",
    sample_rate: "int",
    channels: "int",
    format: "str",
    size_bytes: "int"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["audio"];

  @prop({
    type: "audio",
    default: {
      type: "audio",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Audio",
    description: "The audio to inspect."
  })
  declare audio: AudioRef;

  async process(context?: ProcessingContext): Promise<GetAudioInfoNodeOutputs> {
    const bytes = await audioBytesAsync(this.audio, context);
    if (bytes.length === 0) {
      return { duration: 0, sample_rate: 0, channels: 0, format: "unknown", size_bytes: 0 };
    }

    let format = "unknown";
    let sampleRate = 0;
    let channels = 0;
    let duration = 0;

    const header = readWavHeader(bytes);
    if (header) {
      format = "wav";
      channels = header.numChannels;
      sampleRate = header.sampleRate;
      const { bitsPerSample, dataSize } = header;
      if (sampleRate > 0 && channels > 0 && bitsPerSample > 0) {
        duration = dataSize / (sampleRate * channels * (bitsPerSample / 8));
      }
    }

    if (format === "unknown" && bytes.length >= 4) {
      if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
        format = "mp3";
      } else if (
        bytes[0] === 0x66 && bytes[1] === 0x4c &&
        bytes[2] === 0x61 && bytes[3] === 0x43
      ) {
        format = "flac";
      } else if (
        bytes[0] === 0x4f && bytes[1] === 0x67 &&
        bytes[2] === 0x67 && bytes[3] === 0x53
      ) {
        format = "ogg";
      }
    }

    return {
      duration: Math.round(duration * 1000) / 1000,
      sample_rate: sampleRate,
      channels,
      format,
      size_bytes: bytes.length
    };
  }
}

/**
 * Sample/byte transforms — server-only. They decode their input to PCM (WAV
 * directly, or compressed formats via libav on Node); stored
 * `/api/storage/<key>` refs also resolve reliably only against the server's
 * storage.
 */
const AUDIO_TRANSFORM_NODES = tagAsServer([
  NormalizeAudioNode,
  OverlayAudioNode,
  RemoveSilenceNode,
  SliceAudioNode,
  MonoToStereoNode,
  StereoToMonoNode,
  ReverseAudioNode,
  FadeInAudioNode,
  FadeOutAudioNode,
  RepeatAudioNode,
  AudioMixerNode,
  TrimAudioNode,
  CreateSilenceNode,
  ConcatAudioNode,
  ConcatAudioListNode,
  ChunkToAudioNode,
  GetAudioInfoNode
]);

/**
 * Server-only nodes: asset/file I/O (the Load/Save classes also declare
 * `static platforms = NODE_ONLY`, which wins over the tagger) and TTS,
 * which needs the server's provider prediction.
 */
const AUDIO_SERVER_NODES = tagAsServer([
  LoadAudioAssetsNode,
  LoadAudioFileNode,
  LoadAudioFolderNode,
  SaveAudioNode,
  TextToSpeechNode,
  TextToMusicNode,
  AudioToAudioNode
]);

export const AUDIO_NODES = [...AUDIO_TRANSFORM_NODES, ...AUDIO_SERVER_NODES];
