/**
 * Curated list of recommended models surfaced by the models API and CLI.
 *
 * Kept here (outside the websocket package) so CLI/tooling can import the
 * list without pulling in a Fastify server.
 */

import type { UnifiedModel } from "@nodetool-ai/protocol";
import type { ProviderId } from "./providers/index.js";

export interface RecommendedUnifiedModel extends UnifiedModel {
  modality:
    | "language"
    | "image"
    | "tts"
    | "asr"
    | "video"
    | "music"
    | "audio_to_audio";
  task?:
    | "text_generation"
    | "embedding"
    | "text_to_image"
    | "image_to_image"
    | "text_to_video"
    | "image_to_video"
    | "video_to_video";
  provider?: ProviderId;
  /** Optional list of platforms this entry is valid on. Undefined = all. */
  supported_systems?: Array<"darwin" | "linux" | "windows">;
}

export const RECOMMENDED_MODELS: RecommendedUnifiedModel[] = [
  ...["ggml-base.en.bin", "ggml-small.bin", "ggml-large-v3-turbo-q5_0.bin"].map((file): RecommendedUnifiedModel => ({
    id: `ggerganov/whisper.cpp/${file}`,
    type: "hf.whisper_cpp",
    name: file.replace(/^ggml-/, "").replace(/\.bin$/, ""),
    repo_id: "ggerganov/whisper.cpp",
    path: file,
    downloaded: false,
    modality: "asr",
    provider: "whisper_cpp"
  })),
  {
    id: "ggml-org/whisper-vad/ggml-silero-v5.1.2.bin",
    type: "hf.whisper_cpp_vad",
    name: "Silero VAD v5.1.2",
    repo_id: "ggml-org/whisper-vad",
    path: "ggml-silero-v5.1.2.bin",
    downloaded: false,
    modality: "asr",
    provider: "whisper_cpp"
  },
  {
    id: "claude-sonnet-5-5",
    type: "language_model",
    name: "Claude Sonnet 5.5",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "language",
    task: "text_generation",
    provider: "anthropic"
  },
  {
    id: "gpt-6.2",
    type: "language_model",
    name: "GPT-6.2",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "language",
    task: "text_generation",
    provider: "openai"
  },
  {
    id: "gemini-4-neon-preview",
    type: "language_model",
    name: "Gemini 4 Neon Preview",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "language",
    task: "text_generation",
    provider: "gemini"
  },
  {
    id: "text-embedding-3-small",
    type: "embedding_model",
    name: "Text Embedding 3 Small",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "language",
    task: "embedding",
    provider: "openai"
  },
  {
    id: "voyage-3.5",
    type: "embedding_model",
    name: "Voyage 3.5",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "language",
    task: "embedding",
    provider: "voyage"
  },
  {
    id: "embed-v4.0",
    type: "embedding_model",
    name: "Cohere Embed v4.0",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "language",
    task: "embedding",
    provider: "cohere"
  },
  {
    id: "jina-embeddings-v3",
    type: "embedding_model",
    name: "Jina Embeddings v3",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "language",
    task: "embedding",
    provider: "jina"
  },
  {
    id: "assetfeed/assetfeed-embed-v1",
    type: "embedding_model",
    name: "AssetFeed Embed v1",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "language",
    task: "embedding",
    provider: "assetfeed"
  },
  {
    id: "gpt-image-2",
    type: "image_model",
    name: "GPT Image 2",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "image",
    task: "text_to_image",
    provider: "openai"
  },
  {
    id: "gpt-image-2",
    type: "image_model",
    name: "GPT Image 2",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "image",
    task: "image_to_image",
    provider: "openai"
  },
  {
    id: "whisper-1",
    type: "asr_model",
    name: "Whisper",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "asr",
    provider: "openai"
  },
  {
    id: "tts-1",
    type: "tts_model",
    name: "TTS 1",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "tts",
    provider: "openai"
  },
  {
    id: "sora-2",
    type: "video_model",
    name: "Sora 2",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "video",
    task: "text_to_video",
    provider: "openai"
  },
  {
    id: "sora-2",
    type: "video_model",
    name: "Sora 2",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "video",
    task: "image_to_video",
    provider: "openai"
  },
  {
    id: "meta/musicgen",
    type: "music_model",
    name: "MusicGen",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "music",
    provider: "replicate"
  },
  {
    id: "music-2.6",
    type: "music_model",
    name: "MiniMax Music 2.6",
    repo_id: null,
    path: null,
    downloaded: false,
    modality: "music",
    provider: "minimax"
  }
];
