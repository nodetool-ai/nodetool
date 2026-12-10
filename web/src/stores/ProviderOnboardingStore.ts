import { create } from "zustand";

/**
 * Backend capability strings a blocking point can require. These match the
 * `capabilities` returned by the providers endpoint (see useProviders.ts), so
 * the onboarding dialog can filter its catalog to providers that unblock the
 * feature the user was trying to use.
 */
export type OnboardingCapability =
  | "generate_message"
  | "text_to_image"
  | "text_to_speech"
  | "automatic_speech_recognition"
  | "text_to_music"
  | "audio_to_audio"
  | "lip_sync"
  | "text_to_video"
  | "generate_embedding"
  | "text_to_3d"
  | "image_to_3d";

/**
 * The dialog's pages. The extension page follows the provider list on a
 * local install, where ChatGPT images and Gemini run through Chrome.
 */
export type ProviderOnboardingStep = "providers" | "extension";

interface OpenOptions {
  /** Feature the user was blocked on — filters and orders the provider list. */
  capability?: OnboardingCapability;
  /**
   * The step's own provider capabilities, such as `remove_background`, when
   * fewer providers run it than its model kind. Narrows the list further.
   */
  stepCapabilities?: readonly string[];
  /** Friendly one-liner explaining why the dialog appeared. */
  reason?: string;
  /**
   * A run stopped because a provider refused the credential. The dialog
   * writes the reason in the interface language. `provider` is the runtime
   * provider id, absent when the error did not name one.
   */
  authFailure?: { provider?: string };
  /** Secret key of a provider to pre-expand (e.g. from a per-node warning). */
  highlightSecretKey?: string;
}

interface ProviderOnboardingState {
  open: boolean;
  capability?: OnboardingCapability;
  stepCapabilities?: readonly string[];
  reason?: string;
  authFailure?: { provider?: string };
  highlightSecretKey?: string;
  step: ProviderOnboardingStep;
  setStep: (step: ProviderOnboardingStep) => void;
  show: (options?: OpenOptions) => void;
  dismiss: () => void;
}

/**
 * Drives the global provider-onboarding dialog. Any place a user gets blocked
 * by an unconfigured AI provider — the chat welcome screen, an inline model
 * callout, a per-node "key missing" warning, the model menu — opens this
 * instead of routing to Settings, so the user can connect a provider (OAuth or
 * API key) in context and keep going.
 */
const CLOSED = {
  open: false,
  capability: undefined,
  stepCapabilities: undefined,
  reason: undefined,
  authFailure: undefined,
  highlightSecretKey: undefined,
  step: "providers"
} as const;

export const useProviderOnboardingStore = create<ProviderOnboardingState>(
  (set) => ({
    ...CLOSED,
    setStep: (step) => set({ step }),
    show: (options) =>
      set({
        ...CLOSED,
        open: true,
        capability: options?.capability,
        stepCapabilities: options?.stepCapabilities,
        reason: options?.reason,
        authFailure: options?.authFailure,
        highlightSecretKey: options?.highlightSecretKey
      }),
    dismiss: () => set({ ...CLOSED })
  })
);

/** Imperative opener for non-React call sites (run gate, event handlers). */
export const openProviderOnboarding = (options?: OpenOptions): void => {
  useProviderOnboardingStore.getState().show(options);
};

export default useProviderOnboardingStore;
