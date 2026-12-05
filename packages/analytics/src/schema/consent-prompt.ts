import type { AnalyticsClientType, AnalyticsPlatform } from "./clients.js";
import { GUI_CLIENT_TYPES } from "./clients.js";
import { ANALYTICS_SCHEMA_VERSION } from "./envelope.js";
import type { ViewportClass } from "./properties.js";

/**
 * The one record a client sends without consent: that it showed the consent
 * prompt. It answers how many people were asked, which the opt-in rate needs
 * and which no consented event can count, because a person who says no or
 * ignores the prompt sends nothing else.
 *
 * It carries no anonymous ID, no session ID, no time and no answer. The
 * receiver counts it per day and keeps no row for it.
 */
export interface ConsentPromptShown {
  schemaVersion: typeof ANALYTICS_SCHEMA_VERSION;
  clientType: AnalyticsClientType;
  appVersion: string;
  platform: AnalyticsPlatform;
  viewport: ViewportClass;
}

/** The keys of {@link ConsentPromptShown}. Nothing else is accepted. */
export const CONSENT_PROMPT_SHOWN_KEYS = [
  "schemaVersion",
  "clientType",
  "appVersion",
  "platform",
  "viewport"
] as const satisfies readonly (keyof ConsentPromptShown)[];

/** Only the clients that show the prompt may report it. */
export const CONSENT_PROMPT_CLIENT_TYPES: readonly AnalyticsClientType[] = GUI_CLIENT_TYPES;

/** The path for {@link ConsentPromptShown}, relative to a server or the analytics host. */
export const ANALYTICS_CONSENT_PROMPT_PATH = "/api/analytics/v1/consent-prompt";

/** The event name the daily counts use for a shown prompt. */
export const CONSENT_PROMPT_SHOWN_EVENT = "consent_prompt_shown";
