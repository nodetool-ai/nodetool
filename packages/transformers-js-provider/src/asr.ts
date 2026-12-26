import { decodeAudioBytesToSamples, getPipeline } from "@nodetool-ai/transformers-js-nodes";
import type { ASRResult } from "@nodetool-ai/runtime";

const TARGET_SAMPLE_RATE = 16000;
/** Whisper's feature extractor keeps only the first 30 s of a single input. */
const WHISPER_WINDOW_S = 30;
const WHISPER_STRIDE_S = 5;

interface AsrArgs {
  audio: Uint8Array;
  model: string;
  language?: string;
  /** Accepted for provider-interface parity; transformers.js ASR has no
   * initial-prompt parameter, so it is currently ignored. */
  prompt?: string;
  temperature?: number;
  word_timestamps?: boolean;
}

interface AsrPipelineResult {
  text?: string;
  chunks?: Array<{ timestamp?: [number | null, number | null]; text?: string } | null>;
}

/** The `automatic-speech-recognition` call options this provider sets. */
interface AsrPipelineOptions {
  language?: string;
  do_sample?: boolean;
  temperature?: number;
  return_timestamps?: "word";
  chunk_length_s?: number;
  stride_length_s?: number;
}

type AsrPipelineFn = (
  audio: Float32Array,
  opts?: AsrPipelineOptions
) => Promise<AsrPipelineResult>;

type AsrPipelineChunk = NonNullable<AsrPipelineResult["chunks"]>[number];

/** A chunk carrying both halves of a word timestamp, the only kind `ASRResult` can hold. */
interface TimedAsrChunk {
  timestamp: [number, number];
  text: string;
}

function isTimedChunk(chunk: AsrPipelineChunk | null | undefined): chunk is TimedAsrChunk {
  if (!chunk || typeof chunk.text !== "string" || !Array.isArray(chunk.timestamp)) {
    return false;
  }
  if (chunk.timestamp.length !== 2) {
    return false;
  }
  const [start, end] = chunk.timestamp;
  return (
    typeof start === "number" &&
    Number.isFinite(start) &&
    typeof end === "number" &&
    Number.isFinite(end)
  );
}

export async function automaticSpeechRecognition(
  args: AsrArgs
): Promise<ASRResult> {
  // Decode arbitrary audio (WAV parsed directly, everything else via libav) to
  // mono Float32 at the model's expected 16 kHz — same path as the node side,
  // so mp3/m4a/flac/etc. work instead of failing with "not a WAV file".
  const samples = await decodeAudioBytesToSamples(args.audio, TARGET_SAMPLE_RATE);

  const pipeline = await getPipeline<AsrPipelineFn>({
    task: "automatic-speech-recognition",
    model: args.model
  });

  const opts: AsrPipelineOptions = {};
  if (args.language) opts.language = args.language;
  if (args.temperature != null) {
    opts.do_sample = args.temperature > 0;
    if (args.temperature > 0) {
      opts.temperature = args.temperature;
    }
  }
  if (args.word_timestamps) opts.return_timestamps = "word";
  if (samples.length > WHISPER_WINDOW_S * TARGET_SAMPLE_RATE) {
    opts.chunk_length_s = WHISPER_WINDOW_S;
    opts.stride_length_s = WHISPER_STRIDE_S;
  }

  const result = await pipeline(samples, opts);

  const text = result?.text ?? "";
  const chunks = Array.isArray(result?.chunks)
    ? result.chunks
        .filter(isTimedChunk)
        .map((c) => ({ timestamp: c.timestamp, text: c.text }))
    : undefined;

  return chunks ? { text, chunks } : { text };
}
