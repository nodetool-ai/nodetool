/**
 * Funnel events for the opt-in product analytics in `./analytics`: which ways
 * to start on Home people use, how often the provider setup dialog opens, and
 * how often it ends with a saved key. Kinds only: never which project,
 * document, skill or key. See docs/analytics.md.
 */
import type {
  HomeEntry,
  HomeState,
  KeyProvider,
  KeySurface,
  ProviderCapability,
  ProviderSetupTrigger
} from "@nodetool-ai/analytics";
import { useProviderOnboardingStore } from "../stores/ProviderOnboardingStore";
import { currentViewport, trackProductEvent } from "./analytics";

const reportedStarts = new Set<string>();

/**
 * A way to start on Home was used. Reported once per entry and Home state per
 * session, so the count is a count of sessions.
 */
export const noteHomeStartUsed = (entry: HomeEntry, homeState: HomeState): void => {
  try {
    const key = `${homeState}:${entry}`;
    if (reportedStarts.has(key)) {
      return;
    }
    reportedStarts.add(key);
    trackProductEvent({
      event: "home_start_used",
      properties: { entry, homeState, viewport: currentViewport() }
    });
  } catch {
    // Analytics never affects the product.
  }
};

/** Home creation card ids, which are flow ids plus four special cards. */
const HOME_ENTRY_BY_CARD: Readonly<Record<string, HomeEntry>> = {
  image: "card_image",
  video: "card_video",
  storyboard: "card_storyboard",
  app: "card_app",
  workflow: "card_workflow",
  script: "card_script",
  speech: "card_speech",
  game: "card_game",
  entity: "card_entity",
  model3d: "card_model3d",
  examples: "card_examples",
  "blank-document": "card_blank_document",
  "comfy-workflow": "card_comfy"
};

/** The entry a Home creation card reports, or null for an unknown card. */
export const homeEntryForCard = (cardId: string): HomeEntry | null =>
  Object.prototype.hasOwnProperty.call(HOME_ENTRY_BY_CARD, cardId)
    ? HOME_ENTRY_BY_CARD[cardId]
    : null;

/**
 * Secret keys of the well-known providers. Every other key, including keys a
 * person named themselves, reports `other`, so a key name never leaves the
 * client.
 */
const PROVIDER_BY_SECRET_KEY: Readonly<Record<string, KeyProvider>> = {
  OPENAI_API_KEY: "openai",
  ANTHROPIC_API_KEY: "anthropic",
  GEMINI_API_KEY: "gemini",
  GOOGLE_VERTEX_API_KEY: "google_vertex",
  AZURE_OPENAI_API_KEY: "azure_openai",
  GROQ_API_KEY: "groq",
  MISTRAL_API_KEY: "mistral",
  DEEPSEEK_API_KEY: "deepseek",
  XAI_API_KEY: "xai",
  OPENROUTER_API_KEY: "openrouter",
  TOGETHER_API_KEY: "together",
  CEREBRAS_API_KEY: "cerebras",
  MINIMAX_API_KEY: "minimax",
  KIMI_API_KEY: "kimi",
  DASHSCOPE_API_KEY: "dashscope",
  HF_TOKEN: "huggingface",
  REPLICATE_API_TOKEN: "replicate",
  FAL_API_KEY: "fal",
  KIE_API_KEY: "kie",
  ELEVENLABS_API_KEY: "elevenlabs",
  MESHY_API_KEY: "meshy",
  KLING_API_KEY: "kling",
  BFL_API_KEY: "bfl",
  COMFY_API_KEY: "comfy",
  RUNPOD_API_KEY: "runpod"
};

export const providerForSecretKey = (secretKey: string): KeyProvider =>
  Object.prototype.hasOwnProperty.call(PROVIDER_BY_SECRET_KEY, secretKey)
    ? PROVIDER_BY_SECRET_KEY[secretKey]
    : "other";

/** A provider key was saved. Takes the key's name, never its value. */
export const noteProviderKeySaved = (secretKey: string, surface: KeySurface): void => {
  try {
    trackProductEvent({
      event: "provider_key_saved",
      properties: {
        provider: providerForSecretKey(secretKey),
        surface,
        viewport: currentViewport()
      }
    });
  } catch {
    // Analytics never affects the product.
  }
};

interface ProviderSetupSnapshot {
  capability?: string;
  authFailure?: unknown;
  highlightSecretKey?: string;
}

const CAPABILITY_VALUES: ReadonlySet<string> = new Set<ProviderCapability>([
  "generate_message",
  "text_to_image",
  "text_to_speech",
  "automatic_speech_recognition",
  "text_to_music",
  "audio_to_audio",
  "lip_sync",
  "text_to_video",
  "generate_embedding",
  "text_to_3d",
  "image_to_3d"
]);

/** What opening the provider setup dialog with these options reports. */
export const providerSetupOpen = (
  state: ProviderSetupSnapshot
): { trigger: ProviderSetupTrigger; capability: ProviderCapability } => {
  const capability =
    state.capability && CAPABILITY_VALUES.has(state.capability)
      ? (state.capability as ProviderCapability)
      : "any";
  if (state.authFailure) {
    return { trigger: "auth_failure", capability };
  }
  if (capability !== "any" || state.highlightSecretKey) {
    return { trigger: "blocked", capability };
  }
  return { trigger: "browse", capability };
};

let stopTracking: (() => void) | null = null;

/**
 * Start watching the provider setup dialog. Safe to call more than once.
 * Without consent every report is dropped by the analytics client.
 */
export const startFunnelAnalytics = (): void => {
  if (stopTracking) {
    return;
  }
  try {
    stopTracking = useProviderOnboardingStore.subscribe((state, prev) => {
      if (!state.open || prev.open) {
        return;
      }
      trackProductEvent({
        event: "provider_setup_opened",
        properties: { ...providerSetupOpen(state), viewport: currentViewport() }
      });
    });
  } catch {
    // Analytics never affects the product.
  }
};

/** For tests: stop watching and forget what this session reported. */
export const resetFunnelAnalyticsForTests = (): void => {
  stopTracking?.();
  stopTracking = null;
  reportedStarts.clear();
};
