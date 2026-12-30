import { Text, Chip, FlexRow, FlexColumn, EditorButton, SPACING } from "../../ui_primitives";
import { AutoAwesomeIcon, KeyRoundedIcon } from "@nodetool-ai/ui/icons";
import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useLanguageModelProviders } from "../../../hooks/useProviders";
import useAuth from "../../../stores/useAuth";
import { openProviderOnboarding } from "../../../stores/ProviderOnboardingStore";
import { isElectron, isLocalhost } from "../../../lib/env";

import { dayPartFor, firstNameOf } from "../utils/greeting";

import openaiIcon from "../../../icons/providers/openai.svg";
import anthropicIcon from "../../../icons/providers/anthropic.svg";
import geminiColorIcon from "../../../icons/providers/gemini-color.svg";
import "./WelcomePlaceholder.css";

/**
 * Openers, not commands: clicking one drops it into the composer for the user
 * to finish. Each leads with the outcome and names only what the user is about
 * to supply — never an attachment the thread does not have.
 */
// Each chip is the start of a brief the user finishes in the composer, one
// per job the studio is built for: a product spot, a creator-style cut, a
// narrated explainer, a whole campaign, and the pipeline that repeats it.
const SUGGESTION_KEYS = [
  "i18n-next23.chat.welcome.suggestions.storyboardAd",
  "i18n-next23.chat.welcome.suggestions.ugcTestimonial",
  "i18n-next23.chat.welcome.suggestions.narratedExplainer",
  "i18n-next23.chat.welcome.suggestions.launchCampaign",
  "i18n-next23.chat.welcome.suggestions.repeatedAdWorkflow"
] as const;

// Cloud LLM providers we point first-time users at. Each maps to an API key
// they can add on the Settings → Models & Providers tab.
const SETUP_PROVIDERS = [
  { name: "OpenAI", icon: openaiIcon, mono: true },
  { name: "Anthropic", icon: anthropicIcon, mono: true },
  { name: "Gemini", icon: geminiColorIcon, mono: false }
] as const;

/**
 * A desktop install can finish a Claude or OpenAI login on this machine, so it
 * gets offered the sign-in first. A hosted deployment cannot, and is pointed
 * at an API key instead.
 */
interface WelcomePlaceholderProps {
  onSuggestionClick?: (suggestion: string) => void;
}

/**
 * Shown when a chat thread has no messages yet. When no language-model
 * provider is configured we guide the user to connect one first (otherwise
 * sending a message just fails); once a provider is available we show the
 * regular prompt suggestions.
 */
const WelcomePlaceholder: React.FC<WelcomePlaceholderProps> = ({
  onSuggestionClick
}) => {
  const { t } = useTranslation();
  const { providers, isLoading, error } = useLanguageModelProviders();
  const firstName = useAuth((state) => firstNameOf(state.user));
  const dayPart = dayPartFor(new Date().getHours());
  const greeting = firstName
    ? t(`i18n-next23.chat.welcome.greeting.${dayPart}Name`, { name: firstName })
    : t(`i18n-next23.chat.welcome.greeting.${dayPart}`);

  const handleClick = useCallback(
    (suggestion: string) => {
      onSuggestionClick?.(suggestion);
    },
    [onSuggestionClick]
  );

  const handleConnectProvider = useCallback(() => {
    openProviderOnboarding({
      capability: "generate_message",
      reason: isElectron || isLocalhost
        ? t("i18n-next23.chat.welcome.onboarding.localReason")
        : t("i18n-next23.chat.welcome.onboarding.hostedReason")
    });
  }, [t]);

  // Only treat the chat as "no provider" once the provider query has settled
  // successfully — while loading (or on a transient fetch error, which the
  // connection banner already surfaces) we keep the neutral suggestions view.
  const noProvider = !isLoading && !error && providers.length === 0;

  return (
    <div className="chat-welcome">
      <div className="welcome-inner">
        {noProvider ? (
          <FlexColumn align="center" gap={SPACING.lg} className="nt-web-welcome-placeholder-c806a8-sx-1">
            <KeyRoundedIcon className="welcome-icon" />
            <Text className="welcome-title">
              {t("i18n-next23.chat.welcome.connectProviderTitle")}
            </Text>
            <Text className="welcome-subtitle">
              {isElectron || isLocalhost
                ? t("i18n-next23.chat.welcome.onboarding.localSubtitle")
                : t("i18n-next23.chat.welcome.onboarding.hostedSubtitle")}
            </Text>
            <FlexRow gap={SPACING.xs} justify="center" wrap>
              {SETUP_PROVIDERS.map((provider) => (
                <FlexRow
                  key={provider.name}
                  align="center"
                  gap={SPACING.xs}
                  className="nt-web-welcome-placeholder-c806a8-sx-2"
                >
                  <img
                    src={provider.icon}
                    alt=""
                    aria-hidden
                    data-mono={provider.mono ? "true" : undefined}
                    className="nt-welcome-provider-icon"
                  />
                  <Text size="small" weight={500}>
                    {provider.name}
                  </Text>
                </FlexRow>
              ))}
            </FlexRow>
            <EditorButton
              variant="contained"
              color="primary"
              size="small"
              startIcon={<KeyRoundedIcon />}
              onClick={handleConnectProvider}
            >
              {t("i18n-next23.chat.welcome.connectProviderButton")}
            </EditorButton>
          </FlexColumn>
        ) : (
          <div className="chat-suggestions-block">
            <h1 className="welcome-greeting">
              <AutoAwesomeIcon className="welcome-icon" aria-hidden />
              <Text component="span" className="nt-web-welcome-placeholder-c806a8-sx-3">
                {greeting}
              </Text>
            </h1>
            <div className="suggestions">
              {SUGGESTION_KEYS.map((key) => {
                const suggestion = t(key);
                return (
                <Chip
                  key={key}
                  label={suggestion}
                  variant="outlined"
                  onClick={() => handleClick(suggestion)}
                />
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default memo(WelcomePlaceholder);
