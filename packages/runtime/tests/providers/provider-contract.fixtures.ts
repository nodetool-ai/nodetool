/**
 * Shared fixture constants for `provider-contract.test.ts` and the cassette
 * generator (`scripts/generate-provider-contract-cassettes.ts`). Keeping the
 * request shapes here means the suite and the generator can never drift: both
 * hash the exact same `{messages, model}` requests.
 */
import type { Message } from "../../src/providers/types.js";

/** The single chat turn every contract cassette is recorded against. */
export const CONTRACT_MESSAGES: Message[] = [
  { role: "user", content: "Say hello in exactly one word." }
];

/** Model id for the "happy path" streaming/cost/shape interaction. */
export const CONTRACT_MODEL = "contract-test-model";

/** Model id whose recorded interaction is a scripted 429 (rate limit). */
export const CONTRACT_MODEL_RATE_LIMIT = "contract-test-model-error-429";

/** Model id whose recorded interaction is a scripted 401 (auth failure). */
export const CONTRACT_MODEL_AUTH_ERROR = "contract-test-model-error-401";

/**
 * Providers registered in `provider-registry.ts` whose `generateMessage`/
 * `generateMessages` unconditionally throw "does not support chat
 * generation" — they exist for a different modality entirely (image, video,
 * TTS, embeddings, 3D, upscaling). `CassetteProvider` only records the chat
 * surface, so there is no contract cassette to author for them; the
 * exemption is enforced by a dedicated test (`rejects chat cleanly`) rather
 * than a silent skip. Verified against each provider's source in
 * packages/runtime/src/providers/*.ts (grep for "does not support chat").
 */
export const MEDIA_ONLY_EXEMPTIONS: Record<string, string> = {
  dreamina:
    "Image/video/music generation provider; generateMessage(s) always throws.",
  google_flow:
    "Google Flow image/video generation provider driven through flow.google.com; generateMessage(s) always throws.",
  suno:
    "Suno music, sound, speech, and visual generation provider driven through suno.com; generateMessage(s) always throws.",
  nodetool:
    "Delegating provider (NodeTool's managed models): it makes no wire calls " +
    "of its own — chat routes to the delegate named in NODETOOL_MODELS, whose " +
    "own cassette covers the contract. An id outside the curated catalog " +
    "(like the contract model) rejects cleanly.",
  fal_ai: "Image/video generation provider; generateMessage(s) always throws.",
  elevenlabs: "Text-to-speech and music provider; generateMessage(s) always throws.",
  elevenlabs_mcp:
    "ElevenLabs MCP speech and audio provider scaffold; generateMessage(s) always throws.",
  deepgram: "Speech-to-text and text-to-speech provider; generateMessage(s) always throws.",
  assemblyai: "Speech-to-text and text-to-speech provider; generateMessage(s) always throws.",
  topaz: "Image upscaling provider; generateMessage(s) always throws.",
  reve: "Image generation provider; generateMessage(s) always throws.",
  imagineart:
    "Image and video generation provider; generateMessage(s) always throws.",
  wangp: "Wan2GP video and image generation over MCP; generateMessage(s) always throws.",
  comfy:
    "ComfyUI workflow execution provider (local server, Comfy Cloud, worker); generateMessage(s) always throws.",
  browser:
    "Headless Chrome CDP provider for screenshots and 3D glTF renders; generateMessage(s) always throws.",
  stable_diffusion_cpp:
    "Local image generation through a spawned sd-server; generateMessage(s) always throws.",
  acestep:
    "Music mode generation through a spawned or remote ace-server; generateMessage(s) always throws.",
  higgsfield:
    "Image/video generation provider; generateMessage(s) always throws.",
  runway:
    "Runway MCP image, video, and speech provider; generateMessage(s) always throws.",
  pika:
    "Pika MCP image, video, audio, and 3D provider; generateMessage(s) always throws.",
  krea:
    "Krea MCP image, video, audio, and 3D provider; generateMessage(s) always throws.",
  krea_account:
    "Krea OAuth account MCP image, video, audio, and 3D provider; generateMessage(s) always throws.",
  useapi:
    "Google Flow and Dreamina image/video provider; generateMessage(s) always throws.",
  vgenv: "MiniMax H3 video provider; generateMessage(s) always throws.",
  toapis: "GPT Image and Seedance 2 image/video provider; generateMessage(s) always throws.",
  studiorouter: "Image and video provider for third-party models; generateMessage(s) always throws.",
  kling: "Kling video and image provider; generateMessage(s) always throws.",
  kling_mcp: "Kling AI MCP image and video provider; generateMessage(s) always throws.",
  bfl: "Black Forest Labs FLUX image and video provider; generateMessage(s) always throws.",
  giky: "Giky Seedance 2.5 first/last-frame video provider; generateMessage(s) always throws.",
  loopling: "loopling video provider; generateMessage(s) always throws.",
  pixeldojo: "PixelDojo P-Image and P-Video image and video provider; generateMessage(s) always throws.",
  meshy: "3D asset generation provider; generateMessage(s) always throws.",
  rodin: "3D asset generation provider; generateMessage(s) always throws.",
  cohere: "Embeddings/rerank provider; generateMessage(s) always throws.",
  voyage: "Embeddings provider; generateMessage(s) always throws.",
  jina: "Embeddings/rerank provider; generateMessage(s) always throws.",
  assetfeed: "Embeddings provider; generateMessage(s) always throws."
};

/**
 * Providers whose chat runs inside the user's own logged-in browser tab,
 * reached through the NodeTool extension. They make no HTTP calls of their
 * own, so `CassetteProvider` has nothing to record. Their unit tests drive a
 * fake tab instead (`tests/providers/<id>-provider.test.ts`). The contract
 * suite checks that each one needs no secrets and stays off the cloud profile.
 */
export const BROWSER_TAB_EXEMPTIONS: Record<string, string> = {
  chatgpt: "Chat runs in the user's chatgpt.com tab; covered by chatgpt-provider.test.ts.",
  gemini_web: "Chat runs in the user's gemini.google.com tab; covered by gemini-web-provider.test.ts."
};
