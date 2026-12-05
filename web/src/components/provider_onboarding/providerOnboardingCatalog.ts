import type { OnboardingCapability } from "../../stores/ProviderOnboardingStore";
import { isElectron, isLocalhost } from "../../lib/env";
import {
  PROVIDER_META,
  isProviderAvailable,
  type ProviderMeta
} from "../menus/providerCatalog";

import meshyIcon from "../../icons/providers/meshy-color.svg";
import openaiIcon from "../../icons/providers/openai.svg";
import anthropicIcon from "../../icons/providers/anthropic.svg";
import geminiColorIcon from "../../icons/providers/gemini-color.svg";
import huggingfaceColorIcon from "../../icons/providers/huggingface-color.svg";
import groqIcon from "../../icons/providers/groq.svg";
import mistralColorIcon from "../../icons/providers/mistral-color.svg";
import falColorIcon from "../../icons/providers/fal-color.svg";
import replicateIcon from "../../icons/providers/replicate.svg";
import elevenlabsIcon from "../../icons/providers/elevenlabs.svg";

export interface OnboardingProvider {
  id: string;
  name: string;
  /** Secret key / env var this provider stores its credential under. */
  secretKey: string;
  /** Logo. A provider without one shows its initial. */
  icon?: string;
  /** Single-color (black) glyph — needs inverting in dark mode to stay visible. */
  mono?: boolean;
  /** Supports one-click OAuth sign-in instead of pasting a key. */
  oauth?: "openai" | "hf" | "claude";
  /**
   * Authentication is OAuth-only — there is no API key to store, so the card
   * offers sign-in and nothing else. `secretKey` is a display id, not a secret
   * NodeTool persists.
   */
  oauthOnly?: boolean;
  /**
   * Connecting only works when the browser and the server share a machine —
   * the flow finishes on the server's loopback listener and writes credentials
   * to its filesystem. Hidden on hosted deployments, where it can't complete.
   */
  localOnly?: boolean;
  /** Short, plain-language description of what the provider is good for. */
  tagline: string;
  /** Other names a search finds the provider by, such as 百炼. */
  aliases?: readonly string[];
  /** Reachable and sold in mainland China. Listed first in Chinese. */
  mainlandChina?: boolean;
  /** Capabilities this provider unlocks (matches the providers endpoint). */
  capabilities: OnboardingCapability[];
  /**
   * Image steps beyond text to image that the provider runs, as the providers
   * endpoint names them (`remove_background`, `upscale_image`, …). A picker
   * for one of these steps lists only the providers that declare it.
   */
  stepCapabilities?: readonly string[];
  /** Page where the user creates an API key. */
  keyUrl: string;
  /** Provider pricing / docs page. */
  pricingUrl: string;
  /** One-line, beginner-friendly cost summary. */
  costHint?: string;
  /**
   * The credential is more than one pasted key (an endpoint, a region, a CLI
   * sign-in), so the card sends the user to Settings instead of a key field.
   */
  setupInSettings?: boolean;
  /** Whether a free tier or free credits are available to start. */
  freeTier?: string;
  /** Highlighted as an easy first choice. */
  recommended?: boolean;
  /**
   * A subscription sign-in offered on this provider's row, next to its API
   * key, such as ChatGPT on the OpenAI row. One row per provider kept the key
   * rows above the fold at 1280 × 720 (review F4, study-15-R2).
   */
  signIn?: OnboardingSignIn;
  /**
   * The provider whose row offers this sign-in. The connect dialog leaves
   * the entry out and shows the sign-in on that row instead.
   */
  mergedInto?: string;
}

export interface OnboardingSignIn {
  oauth: "openai" | "claude";
  /** The plan people sign in with, as the button names it. */
  account: string;
  /** What the sign-in serves. A step outside these offers the key only. */
  capabilities: readonly OnboardingCapability[];
  /** The sign-in finishes on the server's loopback listener. */
  localOnly?: boolean;
}

/**
 * Curated set of providers surfaced in onboarding. Deliberately smaller than
 * the full API-Keys registry — the goal is to give a beginner a short, clear
 * menu of good first choices, not every option. OAuth providers come first
 * because they're the easiest to connect (no key to copy).
 */
export const ONBOARDING_PROVIDERS: OnboardingProvider[] = [
  {
    id: "meshy", name: "Meshy", secretKey: "MESHY_API_KEY", icon: meshyIcon,
    tagline: "Generate 3D models from text or images.",
    capabilities: ["text_to_3d", "image_to_3d"],
    keyUrl: "https://docs.meshy.ai/", pricingUrl: "https://www.meshy.ai/pricing",
    costHint: "Usage is billed to your Meshy account."
  },
  {
    id: "openai",
    name: "OpenAI",
    secretKey: "OPENAI_API_KEY",
    icon: openaiIcon,
    mono: true,
    tagline: "GPT for chat, plus image, speech, and embeddings.",
    signIn: {
      oauth: "openai",
      account: "ChatGPT",
      capabilities: ["generate_message", "text_to_image"]
    },
    capabilities: [
      "generate_message",
      "text_to_image",
      "text_to_speech",
      "automatic_speech_recognition",
      "generate_embedding"
    ],
    stepCapabilities: ["image_to_image", "inpainting"],
    keyUrl: "https://platform.openai.com/api-keys",
    pricingUrl: "https://openai.com/api/pricing/",
    costHint: "Pay per token, ~$0.15–$5 per 1M tokens depending on the model.",
    recommended: true
  },
  {
    id: "codex",
    name: "ChatGPT (Codex)",
    // Display id, not a stored secret: the sign-in stores a ChatGPT token
    // that the `codex` provider reads. The OpenAI card holds the API key.
    secretKey: "CODEX_SUBSCRIPTION",
    icon: openaiIcon,
    mono: true,
    oauth: "openai",
    oauthOnly: true,
    mergedInto: "openai",
    tagline: "Use your ChatGPT Plus or Pro plan for chat and images. No API key.",
    // The `codex` provider also generates images (GPT Image) on the plan.
    capabilities: ["generate_message", "text_to_image"],
    keyUrl: "https://chatgpt.com/pricing",
    pricingUrl: "https://chatgpt.com/pricing",
    costHint: "Included in your ChatGPT subscription — no per-token API bill.",
    freeTier: "No API key",
    recommended: true
  },
  {
    id: "claude",
    name: "Claude",
    // Display id, not a stored secret: the sign-in writes Claude Code's own
    // credential file. Matches the key APIKeysTab uses for the same card.
    secretKey: "CLAUDE_SUBSCRIPTION",
    icon: anthropicIcon,
    mono: true,
    oauth: "claude",
    oauthOnly: true,
    localOnly: true,
    mergedInto: "anthropic",
    tagline: "Use a Claude Pro or Max subscription — no API key.",
    capabilities: ["generate_message"],
    keyUrl: "https://claude.com/pricing",
    pricingUrl: "https://claude.com/pricing",
    costHint: "Included in your Claude subscription — no per-token API bill.",
    freeTier: "No API key",
    recommended: true
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    secretKey: "HF_TOKEN",
    icon: huggingfaceColorIcon,
    oauth: "hf",
    tagline: "Thousands of open models for image, chat, and audio.",
    capabilities: [
      "generate_message",
      "text_to_image",
      "text_to_speech",
      "automatic_speech_recognition"
    ],
    keyUrl: "https://huggingface.co/settings/tokens",
    pricingUrl: "https://huggingface.co/docs/inference-providers/pricing",
    costHint: "Pay for compute time on serverless inference providers.",
    freeTier: "Free monthly credits",
    recommended: true
  },
  {
    id: "anthropic",
    name: "Anthropic",
    secretKey: "ANTHROPIC_API_KEY",
    icon: anthropicIcon,
    mono: true,
    tagline: "Claude models for reasoning, writing, and agents.",
    capabilities: ["generate_message"],
    signIn: {
      oauth: "claude",
      account: "Claude",
      capabilities: ["generate_message"],
      localOnly: true
    },
    keyUrl: "https://console.anthropic.com/settings/keys",
    pricingUrl: "https://www.anthropic.com/pricing#api",
    costHint: "Pay per token, ~$0.25–$15 per 1M tokens depending on the model.",
    recommended: true
  },
  {
    id: "gemini",
    name: "Google Gemini",
    secretKey: "GEMINI_API_KEY",
    icon: geminiColorIcon,
    tagline: "Gemini for chat and images, Veo for video.",
    capabilities: [
      "generate_message",
      "text_to_image",
      "text_to_video",
      "generate_embedding"
    ],
    stepCapabilities: ["image_to_image"],
    keyUrl: "https://aistudio.google.com/apikey",
    pricingUrl: "https://ai.google.dev/pricing",
    costHint: "Pay per token, with a generous free tier to experiment.",
    freeTier: "Free tier available",
    recommended: true
  },
  {
    id: "groq",
    name: "Groq",
    secretKey: "GROQ_API_KEY",
    icon: groqIcon,
    mono: true,
    tagline: "Very fast open-model chat on custom hardware.",
    capabilities: ["generate_message", "automatic_speech_recognition"],
    keyUrl: "https://console.groq.com/keys",
    pricingUrl: "https://groq.com/pricing/",
    costHint: "Low per-token pricing, among the cheapest for open models.",
    freeTier: "Free tier available"
  },
  {
    id: "mistral",
    name: "Mistral",
    secretKey: "MISTRAL_API_KEY",
    icon: mistralColorIcon,
    tagline: "European open models for chat and embeddings.",
    capabilities: ["generate_message", "generate_embedding"],
    keyUrl: "https://console.mistral.ai/api-keys/",
    pricingUrl: "https://mistral.ai/pricing",
    costHint: "Pay per token, competitive pricing for open models.",
    freeTier: "Free tier available"
  },
  {
    id: "fal",
    name: "FAL",
    secretKey: "FAL_API_KEY",
    icon: falColorIcon,
    tagline: "Fast image and video generation (FLUX and more).",
    capabilities: ["text_to_image", "text_to_video", "lip_sync"],
    stepCapabilities: [
      "image_to_image",
      "inpainting",
      "outpaint_image",
      "upscale_image",
      "remove_background",
      "relight_image",
      "segment_image",
      "vectorize_image"
    ],
    keyUrl: "https://fal.ai/dashboard/keys",
    pricingUrl: "https://fal.ai/pricing",
    costHint: "Pay per generation, priced per image or per second of video."
  },
  {
    id: "replicate",
    name: "Replicate",
    secretKey: "REPLICATE_API_TOKEN",
    icon: replicateIcon,
    mono: true,
    tagline: "Run open image, video, and audio models in the cloud.",
    capabilities: [
      "text_to_image",
      "text_to_video",
      "lip_sync",
      "text_to_music",
      "generate_message"
    ],
    stepCapabilities: [
      "image_to_image",
      "inpainting",
      "outpaint_image",
      "upscale_image",
      "remove_background",
      "relight_image",
      "vectorize_image"
    ],
    keyUrl: "https://replicate.com/account/api-tokens",
    pricingUrl: "https://replicate.com/pricing",
    costHint: "Pay for compute by the second while a model runs."
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    secretKey: "ELEVENLABS_API_KEY",
    icon: elevenlabsIcon,
    mono: true,
    tagline: "High-quality, natural text-to-speech voices.",
    capabilities: ["text_to_speech"],
    keyUrl: "https://elevenlabs.io/app/settings/api-keys",
    pricingUrl: "https://elevenlabs.io/pricing",
    costHint: "Pay per character of speech generated.",
    freeTier: "Free tier available"
  }
];

/**
 * The sign-in a provider row offers for this capability and step, if any.
 * Signing in to ChatGPT cannot make speech, so a speech step offers the
 * OpenAI key only.
 */
export const signInForCapability = (
  provider: OnboardingProvider,
  capability?: OnboardingCapability,
  stepCapabilities?: readonly string[]
): OnboardingSignIn | undefined => {
  const signIn = provider.signIn;
  if (!signIn || (signIn.localOnly && !isLocalhost && !isElectron)) {
    return undefined;
  }
  const serves = (need: string) =>
    (signIn.capabilities as readonly string[]).includes(need);
  if (capability && !serves(capability)) {
    return undefined;
  }
  if (stepCapabilities?.length && !stepCapabilities.some(serves)) {
    return undefined;
  }
  return signIn;
};

/** Human-readable label for a required capability, for the dialog subtitle. */
export const CAPABILITY_LABELS = {
  generate_message: "chat and language models",
  text_to_image: "image generation",
  text_to_speech: "text-to-speech",
  automatic_speech_recognition: "speech-to-text",
  text_to_music: "music generation",
  audio_to_audio: "audio transforms (voice change, isolation, separation)",
  text_to_video: "video generation",
  lip_sync: "lipsync video",
  generate_embedding: "embeddings",
  text_to_3d: "3D generation",
  image_to_3d: "3D generation from images"
} satisfies Record<OnboardingCapability, string>;

/**
 * Hosted deployments can't finish a same-machine sign-in — hide those entries
 * there. Mirrors the same rule in the settings provider catalog.
 */
export const isOnboardingProviderAvailable = (
  provider: OnboardingProvider
): boolean => !provider.localOnly || isLocalhost || isElectron;

/**
 * Providers for a blocking capability, recommended ones first. With no
 * capability we show the whole curated list (recommended first).
 */
export const providersForCapability = (
  capability?: OnboardingCapability,
  stepCapabilities?: readonly string[]
): OnboardingProvider[] => {
  const available = ONBOARDING_PROVIDERS.filter(
    (provider) => isOnboardingProviderAvailable(provider) && !provider.mergedInto
  );
  const forCapability = capability
    ? available.filter((p) => p.capabilities.includes(capability))
    : available;
  // A step such as background removal runs on fewer providers than its model
  // kind. Offering every image provider there let people connect one that
  // cannot do the step, and the picker reopened this dialog (study 12).
  const forStep = stepCapabilities?.length
    ? available.filter((p) =>
        stepCapabilities.some(
          (step) =>
            (p.capabilities as readonly string[]).includes(step) ||
            (p.stepCapabilities ?? []).includes(step)
        )
      )
    : [];
  const matches = forStep.length > 0 ? forStep : forCapability;
  return matches.sort(
    (a, b) => Number(b.recommended ?? false) - Number(a.recommended ?? false)
  );
};

/** Settings sections that hold AI model providers, in display order. */
const DIRECTORY_SECTIONS: readonly ProviderMeta["section"][] = [
  "popular",
  "language",
  "media",
  "gateways"
];

/** Capabilities the language-model sections serve; the rest are media. */
const TEXT_CAPABILITIES: readonly OnboardingCapability[] = [
  "generate_message",
  "generate_embedding"
];

const toOnboardingProvider = (meta: ProviderMeta): OnboardingProvider => ({
  id: meta.providerId ?? meta.key,
  name: meta.name,
  secretKey: meta.key,
  icon: meta.icon,
  mono: meta.mono,
  oauth: meta.oauth,
  oauthOnly: meta.oauthOnly,
  localOnly: meta.localOnly,
  tagline: meta.description,
  aliases: meta.aliases,
  mainlandChina: meta.mainlandChina,
  capabilities: [],
  keyUrl: meta.docsUrl,
  pricingUrl: meta.docsUrl,
  setupInSettings: Boolean(meta.fields) || (!meta.oauth && Boolean(meta.localOnly))
});

/**
 * Every AI provider in the settings registry that the curated list leaves
 * out, so onboarding can connect any of them without a trip to Settings.
 * The registry does not record capabilities, so a capability narrows the
 * list by section only: chat and embeddings to the language sections, the
 * rest to media. Web search, GPU rental and service keys are not AI
 * providers and stay in Settings.
 */
export const directoryProviders = (
  capability?: OnboardingCapability
): OnboardingProvider[] => {
  const curatedKeys = new Set(ONBOARDING_PROVIDERS.map((p) => p.secretKey));
  const sections = !capability
    ? DIRECTORY_SECTIONS
    : TEXT_CAPABILITIES.includes(capability)
      ? DIRECTORY_SECTIONS.filter((s) => s !== "media")
      : DIRECTORY_SECTIONS.filter((s) => s === "media" || s === "gateways");
  const mediaOnly = capability !== undefined && !TEXT_CAPABILITIES.includes(capability);
  return PROVIDER_META.filter(
    (meta) =>
      meta.providerId !== undefined &&
      (sections.includes(meta.section) ||
        (mediaOnly && meta.media === true && DIRECTORY_SECTIONS.includes(meta.section))) &&
      !curatedKeys.has(meta.key) &&
      isProviderAvailable(meta)
  )
    .sort(
      (a, b) =>
        sectionRank(sections, a) - sectionRank(sections, b) ||
        a.name.localeCompare(b.name)
    )
    .map(toOnboardingProvider);
};

/** A media-capable language provider sorts with the media section. */
const sectionRank = (
  sections: readonly ProviderMeta["section"][],
  meta: ProviderMeta
): number => {
  const rank = sections.indexOf(meta.section);
  return rank >= 0 ? rank : sections.indexOf("media");
};

/**
 * Providers people in mainland China can reach and pay for, for the connect
 * dialog's short list when the interface is in Chinese. The curated list
 * holds none of them, and its providers are blocked there (study 22).
 */
export const mainlandChinaProviders = (
  capability?: OnboardingCapability
): OnboardingProvider[] =>
  directoryProviders(capability).filter((provider) => provider.mainlandChina);

/** Whether an interface language is Chinese, as `i18n.language` reports it. */
export const isChineseLanguage = (language: string | undefined): boolean =>
  (language ?? "").toLowerCase().startsWith("zh");

/** Case-insensitive match on a provider's name and description. */
export const matchesProviderQuery = (
  provider: OnboardingProvider,
  query: string
): boolean => {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return [provider.name, provider.tagline, ...(provider.aliases ?? [])]
    .join(" ")
    .toLowerCase()
    .includes(needle);
};
