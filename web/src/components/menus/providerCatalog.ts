/**
 * The provider registry behind the Models & Providers settings tab.
 *
 * Kept apart from the tab component so anything that needs to know which
 * secret keys belong to an AI provider — the "has a provider configured"
 * signal the new-project surface's checklist reads — has one source to read
 * instead of its own hardcoded list.
 */
import {
  PROVIDER_IDS,
  isCloudProvider,
  type ProviderId
} from "@nodetool-ai/protocol";
import { isElectron, isLocalhost } from "../../lib/env";
import { isCloudProfile } from "../../lib/runtimeConfig";

// Provider icons vendored from @lobehub/icons-static-svg (see src/icons/providers/README.md)
import openaiIcon from "../../icons/providers/openai.svg";
import anthropicIcon from "../../icons/providers/anthropic.svg";
import openrouterIcon from "../../icons/providers/openrouter.svg";
import cerebrasColorIcon from "../../icons/providers/cerebras-color.svg";
import togetherColorIcon from "../../icons/providers/together-color.svg";
import deepseekColorIcon from "../../icons/providers/deepseek-color.svg";
import groqIcon from "../../icons/providers/groq.svg";
import mistralColorIcon from "../../icons/providers/mistral-color.svg";
import geminiColorIcon from "../../icons/providers/gemini-color.svg";
import xaiIcon from "../../icons/providers/xai.svg";
import huggingfaceColorIcon from "../../icons/providers/huggingface-color.svg";
import replicateIcon from "../../icons/providers/replicate.svg";
import falColorIcon from "../../icons/providers/fal-color.svg";
import elevenlabsIcon from "../../icons/providers/elevenlabs.svg";
import comfyuiIcon from "../../icons/providers/comfyui.svg";
import moonshotIcon from "../../icons/providers/moonshot.svg";
import topazlabsIcon from "../../icons/providers/topazlabs.svg";
import atlascloudIcon from "../../icons/providers/atlascloud.svg";
import zhipuColorIcon from "../../icons/providers/zhipu-color.svg";
import minimaxColorIcon from "../../icons/providers/minimax-color.svg";
import alibabacloudColorIcon from "../../icons/providers/alibabacloud-color.svg";
import meshyColorIcon from "../../icons/providers/meshy-color.svg";
import githubIcon from "../../icons/providers/github.svg";
import googleColorIcon from "../../icons/providers/google-color.svg";
import cohereColorIcon from "../../icons/providers/cohere-color.svg";
import jinaIcon from "../../icons/providers/jina.svg";
import assetfeedIcon from "../../icons/providers/assetfeed.svg";
import voyageColorIcon from "../../icons/providers/voyage-color.svg";
import evolinkIcon from "../../icons/evolink.svg";
import gmiIcon from "../../icons/gmi.svg";
import aiapiNetworkIcon from "../../icons/aiapi-network.svg";
import metaColorIcon from "../../icons/providers/meta-color.svg";
import azureColorIcon from "../../icons/providers/azure-color.svg";
import bedrockColorIcon from "../../icons/providers/bedrock-color.svg";


/** A kind of result a provider makes, as a provider row names it. */
export type ProviderMake =
  | "chat"
  | "pictures"
  | "video"
  | "voice"
  | "music"
  | "3d"
  | "embeddings";

export interface ProviderMeta {
  key: string;
  name: string;
  description: string;
  section: "popular" | "language" | "media" | "gateways" | "search" | "compute" | "advanced";
  /**
   * What the provider makes, in the words a provider row shows ("Makes chat,
   * pictures and video"). Unset for services that make nothing, such as web
   * search, GPU rental and tracing.
   */
  makes?: readonly ProviderMake[];
  docsUrl: string;
  icon?: string;
  /** Mono (single-color black) icon — needs inversion in dark mode to be visible. */
  mono?: boolean;
  /** Extra hint rendered under the description (e.g. required key scope). */
  note?: string;
  /** Catalog key of a translated hint, shown in place of `note`. */
  noteKey?: string;
  /**
   * Other names people search for: the provider's name in another language
   * or the product its console is known by, such as 百炼 for Alibaba Cloud.
   */
  aliases?: readonly string[];
  /**
   * Also generates images, video or speech, though it is listed with the
   * language models, so a media connect dialog offers it.
   */
  media?: boolean;
  /**
   * Reachable from mainland China without a VPN and sells keys there. The
   * connect dialog lists these first when the interface is in Chinese.
   */
  mainlandChina?: boolean;
  /** Provider supports OAuth sign-in in place of (or alongside) an API key. */
  oauth?:
    | "openai"
    | "hf"
    | "claude"
    | "higgsfield"
    | "runway"
    | "pika"
    | "krea"
    | "suno";
  /**
   * OAuth sign-in connects the user's account for MCP tool inspection without
   * yet unlocking `providerId`'s runtime model catalog on its own (used while
   * API keys remain required for the REST provider).
   */
  oauthPreviewOnly?: boolean;
  /**
   * Note kept visible while `oauthPreviewOnly` OAuth is connected without an
   * API key so the remaining API-key requirement stays explicit.
   */
  oauthPreviewNote?: string;
  /**
   * Authentication is OAuth-only — there is no API key to store, so the card
   * shows sign-in/sign-out and nothing else. `key` is a display id, not a
   * secret NodeTool persists.
   */
  oauthOnly?: boolean;
  /**
   * Connecting only works when the browser and the server share a machine —
   * the flow finishes on the server's loopback listener and writes credentials
   * to its filesystem. Hidden on hosted deployments, where it can't complete.
   */
  localOnly?: boolean;
  /**
   * Multi-field credentials (e.g. login + password). Single-field providers
   * omit this. An `optional` field may stay empty; the card counts as
   * connected once every other field is set.
   */
  fields?: Array<{ key: string; label: string; secret?: boolean; optional?: boolean }>;
  /** One copied value that is parsed into the separately stored credential fields. */
  combinedCredential?: {
    label: string;
    placeholder: string;
    errorMessage: string;
    parse: (value: string) => Record<string, string> | null;
  };
  /**
   * The registry provider this card credentials, when there is one. A card can
   * hold a valid credential for a provider the server does not offer — a cloud
   * profile prunes the local and OAuth-backed providers, and a build may ship
   * without one — so the card reads `models.providers` and says so instead of
   * claiming a connection that yields no models. Entries with no registry
   * provider behind them (web search, GPU rental, tracing) leave this unset.
   */
  providerId?: ProviderId;
  /**
   * The registry provider the OAuth sign-in credentials, when it differs from
   * the one the API key credentials. Signing in to OpenAI stores a ChatGPT
   * Codex token, which the `codex` provider consumes — `openai` stays
   * unconfigured until a key is pasted. Left unset when both paths lead to
   * `providerId`.
   */
  oauthProviderId?: ProviderId;
}

/** Whether a search for `query` (already lower-cased) names this provider. */
export const providerMatchesSearch = (meta: ProviderMeta, query: string): boolean =>
  !query ||
  [meta.name, meta.description, meta.key, ...(meta.aliases ?? [])].some((text) =>
    text.toLowerCase().includes(query)
  );

/** True when the active cloud profile excludes this provider from the runtime. */
export const isCloudExcludedProvider = (meta: ProviderMeta): boolean =>
  isCloudProfile() &&
  Boolean(meta.providerId && !isCloudProvider(meta.providerId));

/**
 * Whether a provider card can be configured in this deployment.
 *
 * Local-only providers require the browser and server to share a machine (and
 * are excluded under the cloud profile). Providers outside the active cloud
 * profile are likewise hidden so hosted deployments do not offer sign-ins the
 * runtime excludes.
 */
export const isProviderAvailable = (meta: ProviderMeta): boolean => {
  if (meta.localOnly && (isCloudProfile() || (!isLocalhost && !isElectron))) {
    return false;
  }
  if (isCloudExcludedProvider(meta)) {
    return false;
  }
  return true;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const parseHiggsfieldCredential = (
  value: string
): Record<string, string> | null => {
  const separatorIndex = value.indexOf(":");
  if (separatorIndex < 0) return null;

  const keyId = value.slice(0, separatorIndex).trim();
  const secret = value.slice(separatorIndex + 1).trim();
  if (!UUID_PATTERN.test(keyId) || !secret) return null;

  return {
    HIGGSFIELD_API_KEY_ID: keyId,
    HIGGSFIELD_API_KEY_SECRET: secret
  };
};

export const PROVIDER_META: ProviderMeta[] = [
  {
    key: "ANTIGRAVITY_CLI",
    providerId: PROVIDER_IDS.ANTIGRAVITY,
    name: "Antigravity",
    description: "Use your Google Antigravity account for language models. No API key needed.",
    section: "language",
    makes: ["chat"],
    docsUrl: "https://antigravity.google/docs/cli/install/",
    icon: googleColorIcon,
    localOnly: true
  },
  {
    key: "COPILOT_CLI",
    providerId: PROVIDER_IDS.COPILOT,
    name: "GitHub Copilot",
    description: "Use your GitHub Copilot account for language models. No API key needed.",
    section: "language",
    makes: ["chat"],
    docsUrl: "https://docs.github.com/copilot/concepts/agents/about-copilot-cli",
    icon: githubIcon,
    mono: true,
    localOnly: true
  },
  {
    key: "OPENAI_API_KEY",
    providerId: PROVIDER_IDS.OPENAI,
    name: "OpenAI",
    description: "GPT models, images, embeddings, and more.",
    section: "popular",
    makes: ["chat", "pictures", "video", "voice"],
    docsUrl: "https://platform.openai.com/docs",
    icon: openaiIcon,
    mono: true,
    // One card for both OpenAI paths, as in provider onboarding: two cards
    // with the same logo read as a duplicate to a new user.
    note: "Sign in with your ChatGPT account to use Codex models, or add an API key.",
    oauth: "openai",
    oauthProviderId: PROVIDER_IDS.CODEX
  },
  {
    key: "CLAUDE_SUBSCRIPTION",
    providerId: PROVIDER_IDS.CLAUDE_AGENT_SDK,
    name: "Claude Code",
    description: "Use a Claude Pro or Max subscription instead of API credits.",
    section: "popular",
    makes: ["chat"],
    docsUrl: "https://code.claude.com/docs/en/overview",
    icon: anthropicIcon,
    mono: true,
    note: "Shares the credentials used by Claude Code.",
    oauth: "claude",
    oauthOnly: true,
    localOnly: true
  },
  {
    key: "ANTHROPIC_API_KEY",
    providerId: PROVIDER_IDS.ANTHROPIC,
    name: "Anthropic",
    description: "Claude models for advanced reasoning.",
    section: "popular",
    makes: ["chat"],
    docsUrl: "https://docs.anthropic.com",
    icon: anthropicIcon,
    mono: true
  },
  {
    key: "OPENROUTER_API_KEY",
    providerId: PROVIDER_IDS.OPENROUTER,
    name: "OpenRouter",
    description: "Access multiple AI models through one API.",
    section: "popular",
    makes: ["chat", "pictures"],
    docsUrl: "https://openrouter.ai/docs",
    icon: openrouterIcon,
    mono: true
  },
  {
    key: "GEMINI_API_KEY",
    providerId: PROVIDER_IDS.GEMINI,
    name: "Gemini",
    description: "Google Gemini AI models and services.",
    section: "popular",
    makes: ["chat", "pictures", "video", "voice"],
    docsUrl: "https://ai.google.dev/docs",
    icon: geminiColorIcon
  },
  {
    // Gemini through Vertex AI: billed to a Google Cloud project instead of
    // an AI Studio key. A local install can leave both credentials empty and
    // use `gcloud auth application-default login`.
    key: "GOOGLE_CLOUD_PROJECT",
    providerId: PROVIDER_IDS.GEMINI_VERTEX,
    name: "Gemini (Google Cloud)",
    description: "Gemini on Vertex AI, billed to your Google Cloud project.",
    section: "popular",
    makes: ["chat", "pictures", "video"],
    docsUrl: "https://cloud.google.com/vertex-ai/generative-ai/docs/start/gcp-auth",
    icon: geminiColorIcon,
    note: "Paste a service account key or a Vertex AI API key. On this computer you can instead run gcloud auth application-default login and leave both empty.",
    fields: [
      { key: "GOOGLE_CLOUD_PROJECT", label: "Project ID" },
      { key: "GOOGLE_CLOUD_LOCATION", label: "Location (default: global)", optional: true },
      { key: "GOOGLE_VERTEX_CREDENTIALS", label: "Service account key (JSON)", secret: true, optional: true },
      { key: "GOOGLE_VERTEX_API_KEY", label: "Vertex AI API key", secret: true, optional: true }
    ]
  },
  {
    key: "GROQ_API_KEY",
    providerId: PROVIDER_IDS.GROQ,
    name: "Groq",
    description: "Ultra-fast LLM inference on LPU hardware.",
    section: "language",
    makes: ["chat", "voice"],
    docsUrl: "https://console.groq.com/docs",
    icon: groqIcon,
    mono: true
  },
  {
    key: "MISTRAL_API_KEY",
    providerId: PROVIDER_IDS.MISTRAL,
    name: "Mistral",
    description: "Mistral AI models and embeddings.",
    section: "language",
    makes: ["chat", "embeddings"],
    docsUrl: "https://docs.mistral.ai/",
    icon: mistralColorIcon
  },
  {
    key: "DEEPSEEK_API_KEY",
    providerId: PROVIDER_IDS.DEEPSEEK,
    name: "DeepSeek",
    description: "State-of-the-art open models.",
    section: "language",
    makes: ["chat"],
    docsUrl: "https://platform.deepseek.com/docs",
    icon: deepseekColorIcon,
    aliases: ["深度求索"],
    mainlandChina: true
  },
  {
    key: "XAI_API_KEY",
    providerId: PROVIDER_IDS.XAI,
    name: "xAI",
    description: "Grok models via xAI's API.",
    section: "language",
    makes: ["chat", "pictures", "video"],
    docsUrl: "https://docs.x.ai/",
    icon: xaiIcon,
    mono: true
  },
  {
    key: "AZURE_OPENAI_API_KEY",
    providerId: PROVIDER_IDS.AZURE_OPENAI,
    name: "Azure OpenAI",
    description: "OpenAI models deployed on Azure or Microsoft Foundry.",
    section: "language",
    makes: ["chat", "pictures", "voice"],
    docsUrl: "https://learn.microsoft.com/azure/ai-foundry/openai/",
    icon: azureColorIcon,
    note: "List deployment names separated by commas, e.g. gpt-5.5, gpt-image-2.",
    fields: [
      { key: "AZURE_OPENAI_API_KEY", label: "API key", secret: true },
      { key: "AZURE_OPENAI_ENDPOINT", label: "Endpoint" },
      { key: "AZURE_OPENAI_DEPLOYMENTS", label: "Deployments" },
      { key: "AZURE_SPEECH_REGION", label: "Speech region (MAI-Voice)" }
    ]
  },
  {
    key: "BEDROCK_ACCESS_KEY_ID",
    providerId: PROVIDER_IDS.BEDROCK,
    name: "Amazon Bedrock",
    description: "Claude, Llama, Mistral, Nova and image models on AWS.",
    section: "language",
    makes: ["chat", "pictures"],
    docsUrl: "https://docs.aws.amazon.com/bedrock/",
    icon: bedrockColorIcon,
    fields: [
      { key: "BEDROCK_ACCESS_KEY_ID", label: "Access key ID", secret: true },
      { key: "BEDROCK_SECRET_ACCESS_KEY", label: "Secret access key", secret: true },
      { key: "BEDROCK_REGION", label: "Region" }
    ]
  },
  {
    key: "META_API_KEY",
    providerId: PROVIDER_IDS.META,
    name: "Meta AI",
    description: "Meta's Muse models: Muse Spark chat, Muse Image 2 and Muse Video 2 with sound.",
    section: "language",
    makes: ["chat", "pictures", "video"],
    docsUrl: "https://dev.meta.ai/docs/overview",
    icon: metaColorIcon
  },
  {
    key: "CEREBRAS_API_KEY",
    providerId: PROVIDER_IDS.CEREBRAS,
    name: "Cerebras",
    description: "Fast LLM inference on Cerebras hardware.",
    section: "language",
    makes: ["chat"],
    docsUrl: "https://docs.cerebras.ai/",
    icon: cerebrasColorIcon
  },
  {
    key: "TOGETHER_API_KEY",
    providerId: PROVIDER_IDS.TOGETHER,
    name: "Together AI",
    description: "Open-source models through Together API.",
    section: "language",
    makes: ["chat", "pictures"],
    docsUrl: "https://docs.together.ai/",
    icon: togetherColorIcon
  },
  {
    key: "KIMI_API_KEY",
    providerId: PROVIDER_IDS.MOONSHOT,
    name: "Kimi",
    description: "Moonshot AI models via Kimi API.",
    section: "language",
    makes: ["chat"],
    docsUrl: "https://platform.moonshot.cn/docs",
    icon: moonshotIcon,
    mono: true,
    aliases: ["月之暗面", "Moonshot"],
    mainlandChina: true
  },
  {
    key: "SARVAM_API_KEY",
    providerId: PROVIDER_IDS.SARVAM,
    name: "Sarvam AI",
    description:
      "Indian-language chat, Bulbul text-to-speech, and Saaras speech-to-text.",
    section: "language",
    makes: ["chat", "voice"],
    docsUrl: "https://docs.sarvam.ai/"
  },
  {
    key: "ZAI_API_KEY",
    providerId: PROVIDER_IDS.ZAI,
    name: "Z.ai",
    description: "GLM chat, GLM-Image, CogVideoX video and GLM-ASR.",
    section: "language",
    makes: ["chat", "pictures", "video", "voice"],
    docsUrl: "https://docs.z.ai/",
    icon: zhipuColorIcon,
    aliases: ["智谱", "智谱清言", "Zhipu", "ChatGLM", "BigModel"],
    media: true,
    mainlandChina: true
  },
  {
    key: "MINIMAX_API_KEY",
    providerId: PROVIDER_IDS.MINIMAX,
    name: "MiniMax",
    description: "MiniMax AI models.",
    section: "language",
    makes: ["chat", "pictures", "video", "voice", "music"],
    docsUrl: "https://platform.minimax.chat/",
    icon: minimaxColorIcon,
    aliases: ["海螺", "稀宇", "Hailuo"],
    media: true,
    mainlandChina: true
  },
  {
    key: "DASHSCOPE_API_KEY",
    providerId: PROVIDER_IDS.ALIBABA,
    name: "Alibaba Cloud",
    description: "Qwen chat, Qwen-Image, Wan video, and Qwen TTS via Alibaba Cloud Model Studio.",
    section: "language",
    makes: ["chat", "pictures", "video", "voice"],
    docsUrl: "https://www.alibabacloud.com/help/en/model-studio/",
    icon: alibabacloudColorIcon,
    aliases: [
      "阿里云",
      "阿里云百炼",
      "百炼",
      "通义千问",
      "千问",
      "通义万相",
      "万相",
      "DashScope",
      "Bailian"
    ],
    media: true,
    mainlandChina: true
  },
  {
    key: "BYTEPLUS_ARK_API_KEY",
    providerId: PROVIDER_IDS.BYTEPLUS,
    name: "BytePlus",
    description: "Seed chat, Seedream images, and Seedance video via BytePlus ModelArk.",
    section: "language",
    makes: ["chat", "pictures", "video"],
    docsUrl: "https://docs.byteplus.com/en/docs/ModelArk/",
    media: true
  },
  {
    key: "HF_TOKEN",
    providerId: PROVIDER_IDS.HUGGINGFACE,
    name: "Hugging Face",
    description: "Inference providers and model hub access.",
    section: "language",
    makes: ["chat", "pictures", "voice"],
    docsUrl: "https://huggingface.co/docs",
    icon: huggingfaceColorIcon,
    oauth: "hf",
    noteKey: "i18n-next33.provider.hfMirrorNote",
    aliases: ["镜像", "mirror", "hf-mirror"]
  },
  {
    key: "COHERE_API_KEY",
    providerId: PROVIDER_IDS.COHERE,
    name: "Cohere",
    description: "Embed v4 text embeddings and reranking.",
    section: "language",
    makes: ["embeddings"],
    docsUrl: "https://docs.cohere.com/",
    icon: cohereColorIcon
  },
  {
    key: "JINA_API_KEY",
    providerId: PROVIDER_IDS.JINA,
    name: "Jina AI",
    description: "Jina embeddings and reranker models.",
    section: "language",
    makes: ["embeddings"],
    docsUrl: "https://jina.ai/",
    icon: jinaIcon,
    mono: true
  },
  {
    key: "ASSETFEED_API_KEY",
    providerId: PROVIDER_IDS.ASSETFEED,
    name: "AssetFeed",
    description: "Text embeddings.",
    section: "language",
    makes: ["embeddings"],
    docsUrl: "https://assetfeed.com/models/embeddings",
    icon: assetfeedIcon
  },
  {
    key: "VOYAGE_API_KEY",
    providerId: PROVIDER_IDS.VOYAGE,
    name: "Voyage AI",
    description: "High-quality text and multimodal embeddings.",
    section: "language",
    makes: ["embeddings"],
    docsUrl: "https://docs.voyageai.com/",
    icon: voyageColorIcon
  },
  {
    key: "DREAMINA_CLI",
    providerId: PROVIDER_IDS.DREAMINA,
    name: "Dreamina",
    description:
      "Generate images, video, and Seed Audio on your Dreamina account through the official CLI. No API key needed.",
    section: "media",
    makes: ["pictures", "video", "voice", "music"],
    docsUrl: "https://dreamina.capcut.com/",
    localOnly: true,
    aliases: ["seedance", "seedream", "capcut", "dreamina-canvas"]
  },
  {
    key: "FAL_API_KEY",
    providerId: PROVIDER_IDS.FAL_AI,
    name: "FAL",
    description: "Serverless AI image and video generation.",
    section: "media",
    makes: ["pictures", "video", "voice", "music", "3d"],
    docsUrl: "https://fal.ai/docs",
    icon: falColorIcon,
    note: 'For exact cost tracking, use an admin key (fal.ai dashboard → Keys → scope "Admin"). NodeTool reads each request\'s actual billing from FAL; a standard key only yields estimates.'
  },
  {
    key: "REPLICATE_API_TOKEN",
    providerId: PROVIDER_IDS.REPLICATE,
    name: "Replicate",
    description: "Run models on Replicate's cloud infrastructure.",
    section: "media",
    makes: ["pictures", "video", "voice", "music"],
    docsUrl: "https://replicate.com/docs",
    icon: replicateIcon,
    mono: true
  },
  {
    key: "ELEVENLABS_API_KEY",
    providerId: PROVIDER_IDS.ELEVENLABS,
    name: "ElevenLabs",
    description: "High-quality text-to-speech services.",
    section: "media",
    makes: ["voice", "music"],
    docsUrl: "https://elevenlabs.io/docs",
    icon: elevenlabsIcon,
    mono: true
  },
  {
    key: "DEEPGRAM_API_KEY",
    providerId: PROVIDER_IDS.DEEPGRAM,
    name: "Deepgram",
    description: "Nova speech-to-text and Aura text-to-speech voices.",
    section: "media",
    docsUrl: "https://developers.deepgram.com/"
  },
  {
    key: "ASSEMBLYAI_API_KEY",
    providerId: PROVIDER_IDS.ASSEMBLYAI,
    name: "AssemblyAI",
    description: "Speech-to-text in 99 languages and text-to-speech voices.",
    section: "media",
    docsUrl: "https://www.assemblyai.com/docs"
  },
  {
    key: "COMFY_API_KEY",
    providerId: PROVIDER_IDS.COMFY_CLOUD,
    name: "Comfy Cloud",
    description:
      "Image, video, speech and chat models through the Comfy Router, and ComfyUI workflows on Comfy's hosted GPUs, with one key.",
    section: "media",
    makes: ["pictures", "video", "voice", "chat"],
    docsUrl: "https://platform.comfy.org",
    icon: comfyuiIcon,
    mono: true
  },
  {
    key: "TOPAZ_API_KEY",
    providerId: PROVIDER_IDS.TOPAZ,
    name: "Topaz",
    description: "Topaz Labs image and video enhancement.",
    section: "media",
    makes: ["pictures", "video"],
    docsUrl: "https://developer.topazlabs.com/",
    icon: topazlabsIcon,
    mono: true
  },
  {
    key: "ATLASCLOUD_API_KEY",
    providerId: PROVIDER_IDS.ATLASCLOUD,
    name: "AtlasCloud",
    description: "Chat, image, and video models behind one key.",
    section: "gateways",
    makes: ["chat", "pictures", "video"],
    docsUrl: "https://www.atlascloud.ai/",
    icon: atlascloudIcon
  },
  {
    key: "HIGGSFIELD_API_KEY_ID",
    providerId: PROVIDER_IDS.HIGGSFIELD,
    name: "Higgsfield",
    description: "Curated image and video generation models.",
    section: "media",
    makes: ["pictures", "video"],
    docsUrl: "https://docs.higgsfield.ai/",
    note: "Sign in with your Higgsfield account for Higgsfield MCP, or paste an API key for direct Higgsfield API models.",
    oauth: "higgsfield",
    oauthPreviewOnly: true,
    oauthPreviewNote:
      "Higgsfield MCP sign-in is connected for tool inspection. Direct Higgsfield API models still require pasting an API key.",
    fields: [
      { key: "HIGGSFIELD_API_KEY_ID", label: "API key ID", secret: true },
      { key: "HIGGSFIELD_API_KEY_SECRET", label: "API key secret", secret: true }
    ],
    combinedCredential: {
      label: "API key",
      placeholder: "Paste key-id:secret",
      errorMessage:
        "Paste the complete Higgsfield API key in the key-id:secret format.",
      parse: parseHiggsfieldCredential
    }
  },
  {
    key: "RUNWAY_ACCESS_TOKEN",
    providerId: PROVIDER_IDS.RUNWAY,
    name: "Runway",
    description: "Gen-4.5, Seedance, Kling, Nano Banana, and speech on your Runway plan.",
    section: "media",
    makes: ["pictures", "video", "voice"],
    docsUrl: "https://mcp.runwayml.com/",
    note: "Sign in with your Runway Pro or Max account. Generations spend your Runway plan credits.",
    oauth: "runway",
    oauthOnly: true
  },
  {
    key: "SUNO_ACCESS_TOKEN",
    providerId: PROVIDER_IDS.SUNO,
    name: "Suno",
    description:
      "Songs, covers, extensions, stems, sound effects and speech on your Suno account.",
    section: "media",
    makes: ["music", "voice"],
    docsUrl: "https://suno.com/mcp",
    note: "Sign in with your Suno account. Generations use your plan's credits and land in your Suno library.",
    oauth: "suno",
    oauthOnly: true
  },
  {
    key: "PIKA_ACCESS_TOKEN",
    providerId: PROVIDER_IDS.PIKA,
    name: "Pika",
    description: "Image, video, music, sound effects, speech, and 3D models on your Pika account.",
    section: "media",
    makes: ["pictures", "video", "music", "voice", "3d"],
    docsUrl: "https://pika.art/mcp",
    note: "Sign in with your Pika account. Generations spend your Pika plan credits.",
    oauth: "pika",
    oauthOnly: true
  },
  {
    key: "KREA_API_KEY",
    providerId: PROVIDER_IDS.KREA,
    oauthProviderId: PROVIDER_IDS.KREA_ACCOUNT,
    name: "Krea",
    description: "Image, video, upscaling, 3D, and audio models through Krea.",
    section: "media",
    makes: ["pictures", "video", "music", "voice", "3d"],
    docsUrl: "https://www.krea.ai/docs/developers/mcp",
    note: "Sign in with your Krea account (Krea (your account)) or paste an API key (Krea (API key)).",
    oauth: "krea"
  },
  {
    key: "VGENV_API_KEY",
    providerId: PROVIDER_IDS.VGENV,
    name: "vgenv",
    description: "MiniMax H3 text, image, and reference video generation.",
    section: "media",
    makes: ["chat", "pictures", "video"],
    docsUrl: "https://vgenv.com/developers/docs"
  },
  {
    key: "TOAPIS_API_KEY",
    providerId: PROVIDER_IDS.TOAPIS,
    name: "ToAPIs",
    description: "GPT Image generation and editing, and Seedance 2 video.",
    section: "media",
    makes: ["pictures", "video"],
    docsUrl: "https://docs.toapis.com/"
  },
  {
    key: "STUDIOROUTER_API_KEY",
    providerId: PROVIDER_IDS.STUDIOROUTER,
    name: "Studio Router",
    description: "Image and video models from multiple providers, including Seedance, Kling, Nano Banana, Muse, and GPT Image.",
    section: "media",
    makes: ["pictures", "video"],
    docsUrl: "https://studiorouter.com/docs"
  },
  {
    key: "KLING_API_KEY",
    providerId: PROVIDER_IDS.KLING,
    name: "Kling AI",
    description: "Kling 4.0, 3.0, O1, and 2.6 video, and Kling Image 3.0 and O1.",
    section: "media",
    makes: ["pictures", "video"],
    docsUrl: "https://kling.ai/document-api/api/get-started/authentication",
    aliases: ["可灵"]
  },
  {
    key: "BFL_API_KEY",
    providerId: PROVIDER_IDS.BFL,
    name: "Black Forest Labs",
    description: "FLUX 3 Video, FLUX 3.1 and FLUX 3 Image, FLUX.2, and FLUX.1 Kontext.",
    section: "media",
    makes: ["pictures", "video"],
    docsUrl: "https://docs.bfl.ai/quick_start/get_started",
    aliases: ["BFL", "FLUX"]
  },
  {
    key: "GIKY_API_KEY",
    providerId: PROVIDER_IDS.GIKY,
    name: "Giky",
    description: "Seedance 2.5 video from a first and optional last frame, billed to your prepaid Giky balance.",
    section: "media",
    makes: ["video"],
    docsUrl: "https://gikyapi.com/docs/"
  },
  {
    key: "LOOPLING_API_KEY",
    providerId: PROVIDER_IDS.LOOPLING,
    name: "loopling",
    description: "Seedance, Kling, PixVerse and other video models, billed to your loopling account.",
    section: "media",
    makes: ["video"],
    docsUrl: "https://loopling.ai/developers/docs"
  },
  {
    key: "PIXELDOJO_API_KEY",
    providerId: PROVIDER_IDS.PIXELDOJO,
    name: "PixelDojo",
    description: "P-Image and P-Video for images, video, clip edits, extensions and upscales, billed to your PixelDojo credits.",
    section: "media",
    makes: ["pictures", "video"],
    docsUrl: "https://pixeldojo.ai/api-platform"
  },
  {
    key: "REVE_API_KEY",
    providerId: PROVIDER_IDS.REVE,
    name: "Reve",
    description: "Image creation, editing, and remix with strong prompt adherence.",
    section: "media",
    makes: ["pictures"],
    docsUrl: "https://api.reve.com/"
  },
  {
    key: "IMAGINE_API_KEY",
    providerId: PROVIDER_IDS.IMAGINEART,
    name: "ImagineArt",
    description: "Image and video generation with ImagineArt 2.0 and Happy Wan.",
    section: "media",
    makes: ["pictures", "video"],
    docsUrl: "https://docs.imagine.art/api/generations"
  },
  {
    key: "MESHY_API_KEY",
    providerId: PROVIDER_IDS.MESHY,
    name: "Meshy",
    description: "3D model generation.",
    section: "media",
    makes: ["3d"],
    docsUrl: "https://docs.meshy.ai/",
    icon: meshyColorIcon
  },
  {
    key: "RODIN_API_KEY",
    providerId: PROVIDER_IDS.RODIN,
    name: "Rodin",
    description: "Rodin AI 3D model generation.",
    section: "media",
    makes: ["3d"],
    docsUrl: "https://hyperhuman.deemos.com/"
  },
  {
    key: "EVOLINK_API_KEY",
    providerId: PROVIDER_IDS.EVOLINK,
    name: "Evolink",
    description: "GPT, Claude, Gemini, DeepSeek and more through one gateway.",
    section: "gateways",
    makes: ["chat", "pictures", "video"],
    docsUrl: "https://docs.evolink.ai",
    icon: evolinkIcon
  },
  {
    key: "GMI_API_KEY",
    providerId: PROVIDER_IDS.GMI,
    name: "GMI Cloud",
    description: "Open-weight LLMs through GMI's OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://docs.gmicloud.ai/",
    icon: gmiIcon
  },
  {
    key: "AKI_API_KEY",
    providerId: PROVIDER_IDS.AKI,
    name: "AKI",
    description: "AKI.IO AI Model Hub.",
    section: "gateways",
    makes: ["chat", "pictures"],
    docsUrl: "https://aki.io/"
  },
  {
    key: "KIE_API_KEY",
    providerId: PROVIDER_IDS.KIE,
    name: "Kie.ai",
    description: "Kie.ai unified model access.",
    section: "gateways",
    makes: ["pictures", "video", "music"],
    docsUrl: "https://kie.ai/"
  },
  {
    key: "REQUESTY_API_KEY",
    providerId: PROVIDER_IDS.REQUESTY,
    name: "Requesty",
    description: "Access multiple AI models through one OpenAI-compatible router.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://docs.requesty.ai"
  },
  {
    key: "OPPER_API_KEY",
    providerId: PROVIDER_IDS.OPPER,
    name: "Opper",
    description: "Access multiple AI models through one EU-hosted OpenAI-compatible gateway.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://docs.opper.ai"
  },
  {
    key: "CHEAPER_INFERENCE_API_KEY",
    providerId: PROVIDER_IDS.CHEAPER_INFERENCE,
    name: "Cheaper Inference",
    description: "Access multiple AI models through one OpenAI-compatible gateway.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://cheaperinference.com/docs"
  },
  {
    key: "API_ROUTE_API_KEY",
    providerId: PROVIDER_IDS.API_ROUTE,
    name: "API Route",
    description: "Use hosted chat models through an OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://www.api-route.com/docs/quickstart"
  },
  {
    key: "RUNCRATE_API_KEY",
    providerId: PROVIDER_IDS.RUNCRATE,
    name: "Runcrate",
    description: "Use open-weight chat models through an OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://runcrate.ai/docs/models/overview"
  },
  {
    key: "STANDARDCOMPUTE_API_KEY",
    providerId: PROVIDER_IDS.STANDARD_COMPUTE,
    name: "Standard Compute",
    description: "Use open and frontier chat models through an OpenAI-compatible gateway.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://docs.standardcompute.com"
  },
  {
    key: "UBERLLM_API_KEY",
    providerId: PROVIDER_IDS.UBERLLM,
    name: "MartLLM",
    description: "Chat and image models on one key through an OpenAI-compatible gateway.",
    section: "gateways",
    makes: ["chat", "pictures"],
    docsUrl: "https://martllm.com/docs?ref=agent:nodetool"
  },
  {
    key: "MORSE_API_KEY",
    providerId: PROVIDER_IDS.MORSE,
    name: "Morse",
    description: "Use uncensored and standard open-weight chat models through a private, OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://trymorse.ai/inference/docs"
  },
  {
    key: "ATLARA_API_KEY",
    providerId: PROVIDER_IDS.ATLARA,
    name: "Atlara",
    description: "Open models plus Claude, GPT and Gemini on one key through a local-first, OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://cloud.atlara.ai/docs"
  },
  {
    key: "BF16_API_KEY",
    providerId: PROVIDER_IDS.BF16,
    name: "bf16.ai",
    description: "Uncensored open-weight chat models and smart routing through an OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://bf16.ai/docs"
  },
  {
    key: "KUNAVO_API_KEY",
    providerId: PROVIDER_IDS.KUNAVO,
    name: "Kunavo",
    description: "Use Claude and GPT chat models through Kunavo’s OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://kunavo.com/docs/chat"
  },
  {
    key: "TRUSTEDROUTER_API_KEY",
    providerId: PROVIDER_IDS.TRUSTEDROUTER,
    name: "TrustedRouter",
    description: "Open and commercial chat models on one key through an OpenAI-compatible router.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://trustedrouter.com/docs?utm_source=nodetool"
  },
  {
    key: "AIGROW_API_KEY",
    providerId: PROVIDER_IDS.AIGROW,
    name: "AIGROW",
    description: "Claude, GPT, Gemini and other chat models on one key through an OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://aigrow.gg/ai-api/guide"
  },
  {
    key: "SIDEHOP_API_KEY",
    providerId: PROVIDER_IDS.SIDEHOP,
    name: "Sidehop",
    description: "Open and uncensored chat models on one key through an OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://sidehop.com/docs/"
  },
  {
    key: "AIAPI_NETWORK_API_KEY",
    providerId: PROVIDER_IDS.AIAPI_NETWORK,
    name: "AI API (aiapi.network)",
    description: "Claude, GPT, Gemini and other chat models on one key through an OpenAI-compatible API.",
    section: "gateways",
    makes: ["chat"],
    docsUrl: "https://docs.aiapi.network",
    icon: aiapiNetworkIcon
  },
  {
    key: "SERPAPI_API_KEY",
    name: "SerpAPI",
    description: "Web search via SerpAPI.",
    section: "search",
    docsUrl: "https://serpapi.com/"
  },
  {
    key: "APIFY_API_TOKEN",
    name: "Apify",
    description: "Web search via Apify Google Search Scraper.",
    section: "search",
    docsUrl: "https://docs.apify.com/"
  },
  {
    key: "BRAVE_API_KEY",
    name: "Brave Search",
    description: "Brave Search web API.",
    section: "search",
    docsUrl: "https://brave.com/search/api/"
  },
  {
    key: "DATA_FOR_SEO_LOGIN",
    name: "DataForSEO",
    description: "Web search via DataForSEO.",
    section: "search",
    docsUrl: "https://docs.dataforseo.com/",
    fields: [
      { key: "DATA_FOR_SEO_LOGIN", label: "Login" },
      { key: "DATA_FOR_SEO_PASSWORD", label: "Password", secret: true }
    ]
  },
  {
    key: "RUNPOD_API_KEY",
    name: "RunPod",
    description: "Rent GPU pods to run NodeTool workers.",
    section: "compute",
    docsUrl: "https://docs.runpod.io/"
  },
  {
    key: "VAST_API_KEY",
    name: "Vast.ai",
    description: "Rent marketplace GPUs to run NodeTool workers.",
    section: "compute",
    docsUrl: "https://docs.vast.ai/"
  },
  {
    key: "VERDA_CLIENT_ID",
    name: "Verda",
    description: "Cloud API client id and secret for renting GPU instances as workers.",
    section: "compute",
    docsUrl: "https://docs.verda.com/welcome-to-verda/api-credentials/",
    fields: [
      { key: "VERDA_CLIENT_ID", label: "Client ID" },
      { key: "VERDA_CLIENT_SECRET", label: "Client secret", secret: true }
    ]
  },
  {
    key: "LLAMA_API_KEY",
    providerId: PROVIDER_IDS.LLAMA_CPP,
    name: "llama.cpp",
    description: "Bearer auth for a local llama-server instance.",
    section: "compute",
    makes: ["chat"],
    docsUrl: "https://github.com/ggml-org/llama.cpp"
  },
  {
    key: "GOOGLE_MAIL_USER",
    name: "Google Mail",
    description:
      "Gmail address and app password for the Gmail Search, Add Label and Move To Archive nodes.",
    section: "advanced",
    docsUrl: "https://support.google.com/accounts/answer/185833",
    icon: googleColorIcon,
    note: "Use a Google app password, not your account password. Google offers app passwords once 2-step verification is on.",
    fields: [
      { key: "GOOGLE_MAIL_USER", label: "Email address" },
      { key: "GOOGLE_APP_PASSWORD", label: "App password", secret: true }
    ]
  },
  {
    key: "GITHUB_CLIENT_ID",
    name: "GitHub OAuth App",
    description: "OAuth App credentials for GitHub PKCE flow.",
    section: "advanced",
    docsUrl: "https://docs.github.com/en/apps/oauth-apps",
    icon: githubIcon,
    mono: true,
    fields: [
      { key: "GITHUB_CLIENT_ID", label: "Client ID" },
      { key: "GITHUB_CLIENT_SECRET", label: "Client secret", secret: true }
    ]
  },
  {
    key: "NODE_SUPABASE_KEY",
    name: "NodeSupabase",
    description: "Supabase service key for user-provided nodes.",
    section: "advanced",
    docsUrl: "https://supabase.com/docs"
  },
  {
    key: "TRACELOOP_API_KEY",
    name: "Traceloop",
    description: "OpenLLMetry trace export to Traceloop.",
    section: "advanced",
    docsUrl: "https://www.traceloop.com/docs"
  },
  {
    key: "SERVER_AUTH_TOKEN",
    name: "Server auth token",
    description: "Bearer token to secure NodeTool server endpoints.",
    section: "advanced",
    docsUrl: "https://github.com/nodetool-ai/nodetool"
  }
];

export const getProviderMeta = (key: string): ProviderMeta | undefined =>
  PROVIDER_META.find((p) => p.key === key);

/**
 * OAuth providers pruned by the cloud profile. On hosted cloud deployments
 * they are hidden from the catalog so users cannot start new sign-ins, while
 * any previously stored token still renders a disconnect card.
 */
export type CloudExcludedOAuthMeta = ProviderMeta & {
  oauth: NonNullable<ProviderMeta["oauth"]>;
};

export const CLOUD_EXCLUDED_OAUTH_META: readonly CloudExcludedOAuthMeta[] =
  PROVIDER_META.filter(
    (meta): meta is CloudExcludedOAuthMeta =>
      Boolean(meta.oauth) &&
      !meta.localOnly &&
      meta.providerId !== undefined &&
      !isCloudProvider(meta.providerId)
  );
