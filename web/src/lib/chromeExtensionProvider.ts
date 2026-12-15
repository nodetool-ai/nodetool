/**
 * Shared helpers for Chrome-extension-backed providers (`chatgpt`,
 * `gemini_web`, `google_flow`, `suno`, `dreamina`) and actionable error links
 * into Settings -> Integrations -> Browser extension.
 */

import { getI18n } from "react-i18next";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";

import { openSettingsTab } from "../components/workspace/openPageTab";

/** Providers that execute requests through the user's Chrome tab extension. */
export const CHROME_EXTENSION_PROVIDERS: ReadonlySet<string> = new Set([
  PROVIDER_IDS.CHATGPT,
  PROVIDER_IDS.GEMINI_WEB,
  PROVIDER_IDS.GOOGLE_FLOW,
  PROVIDER_IDS.SUNO,
  PROVIDER_IDS.DREAMINA
]);

/** True when `provider` runs through the NodeTool Chrome extension. */
export const isChromeExtensionProvider = (
  provider: string | null | undefined
): boolean =>
  typeof provider === "string" &&
  CHROME_EXTENSION_PROVIDERS.has(provider.trim().toLowerCase());

const CHROME_EXTENSION_ERROR_PATTERNS: readonly RegExp[] = [
  /\b(?:browser|chrome|nodetool)\s+extension\b/i,
  /\bextension\s+(?:is\s+)?not\s+connected\b/i,
  /\bextension\s+(?:detached|cdp|tab\s+pool)\b/i,
  /\bupdate\s+(?:the\s+)?(?:nodetool\s+|chrome\s+|browser\s+)?extension\b/i,
  /\bextension\s+(?:needs?\s+an?\s+update|is\s+out\s+of\s+date|is\s+outdated)\b/i,
  /\battaching\s+to\s+extension\b/i,
  /\battach\s+to\s+this\s+tab\b/i,
  /chrome:\/\/extensions/i,
  /\bbrowser\s+bridge\b/i,
  /\bnative\s+host\b/i,
  /\bno\s+supported\s+browser\s+profile\s+directory\b/i,
  /\bdoes\s+not\s+respond\s+to\s+the\s+debugger\b/i,
  /\bcdp\s+\S+\s+timed\s+out\b/i
];

/**
 * True when an error message reports a missing, disconnected, or unresponsive
 * NodeTool Chrome extension bridge.
 */
export const isChromeExtensionError = (
  message: string | null | undefined
): boolean => {
  if (typeof message !== "string" || message.trim().length === 0) {
    return false;
  }
  return CHROME_EXTENSION_ERROR_PATTERNS.some((pattern) =>
    pattern.test(message)
  );
};

/** Open Settings -> Integrations scrolled directly to Browser extension. */
export const openBrowserExtensionSettings = (): void => {
  openSettingsTab("integrations", "browser-extension");
};

/** Localized label for non-React surfaces such as `NotificationStore`. */
export const browserExtensionSettingsLabel = (): string => {
  const i18n = getI18n();
  if (i18n?.isInitialized) {
    return i18n.t("screens4_6.settings.sidebar.items.browserExtension");
  }
  return "Browser extension";
};
