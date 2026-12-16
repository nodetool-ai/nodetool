import {
  isProviderAvailable,
  PROVIDER_META,
  providerMatchesSearch
} from "./providerCatalog";
import { isLocalhost } from "../../lib/env";
import {
  SETTINGS_DESTINATIONS,
  type SettingsDestination,
  type SettingsSection
} from "../../stores/SettingsPageStore";

export const SETTINGS_TAB_ITEMS: ReadonlyArray<{
  value: SettingsDestination;
  label: string;
}> = [
  { value: "providers", label: "Models & providers" },
  { value: "general", label: "General" },
  { value: "agents", label: "Agents & tools" },
  { value: "integrations", label: "Connections & services" },
  { value: "account", label: "Account & access" },
  { value: "privacy", label: "Privacy" },
  { value: "about", label: "About & updates" }
];

const TAB_LABEL: Record<SettingsSection, string> = {
  providers: "Models & providers",
  general: "General",
  agents: "Agents & tools",
  permissions: "Agents & tools",
  integrations: "Connections & services",
  account: "Account & access",
  privacy: "Privacy",
  about: "About & updates"
};

export const settingsTabLabel = (section: SettingsSection): string =>
  TAB_LABEL[section];

export function matchesSearch(keywords: string, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (!query) {
    return true;
  }
  return keywords.toLowerCase().includes(query);
}

/** Finds the Default models fold on the Models & providers destination. */
export const DEFAULT_MODELS_KEYWORDS =
  "default models provider language image upscale remove background embedding tts asr speech video code";

/**
 * Finds the "On this computer" group on the Models & providers destination:
 * the local model manager, Chrome extension status, and local model servers.
 */
export const LOCAL_MODELS_KEYWORDS =
  "on this computer local models model manager download ollama vllm llamacpp llama.cpp lmstudio whisper comfyui comfy server worker gguf browser extension chrome chatgpt gemini google flow";

/** Finds custom endpoints and advanced provider options on Models & providers. */
const PROVIDER_EXTRA_KEYWORDS = [
  "custom providers endpoints base url openai compatible",
  "provider options zai kie claude agent"
];

/** True when the search is empty or any keyword string contains it. */
export const matchesAnyKeywords = (
  keywords: readonly string[],
  search: string
): boolean => {
  const query = search.trim().toLowerCase();
  return !query || keywords.some((words) => words.toLowerCase().includes(query));
};

/** Finds the manual desktop update check row on About & updates. */
export const DESKTOP_UPDATE_CHECK_KEYWORDS =
  "editor workspace check for updates software update version download install";

/** Finds the automatic desktop updates toggle on About & updates. */
export const DESKTOP_AUTO_UPDATES_KEYWORDS =
  "editor workspace automatic updates desktop";

/** Finds the desktop update channel selector on About & updates. */
export const DESKTOP_UPDATE_CHANNEL_KEYWORDS =
  "editor workspace update channel stable nightly";

const DESKTOP_UPDATE_SETTINGS_KEYWORDS = [
  DESKTOP_AUTO_UPDATES_KEYWORDS,
  DESKTOP_UPDATE_CHANNEL_KEYWORDS
];

export interface SettingsSearchOptions {
  /** Include desktop automatic-updates and update-channel keywords. */
  includeDesktopUpdateSettings?: boolean;
  /** Include desktop manual update-check keywords. */
  includeDesktopUpdateCheck?: boolean;
  /** Shorthand to enable/disable all desktop update keywords. */
  includeDesktopUpdates?: boolean;
  /** Destinations currently visible in the navigation rail. */
  visibleDestinations?: readonly SettingsDestination[];
}

/** Finds developer/node-editor sections inside General > Advanced. */
export const GENERAL_ADVANCED_KEYWORDS: readonly string[] = [
  "editor workspace select nodes on drag selection",
  "canvas navigation pan controls mouse select left click drag",
  "canvas navigation node selection mode full partial",
  "canvas navigation grid snap align nodes",
  "canvas navigation grid snap precision",
  "canvas navigation connection snap range",
  "execution warn before large runs confirmation",
  "execution large-run threshold",
  "audio buffer latency realtime synth playback dropout",
  "timeline preview video decoder webcodecs frame exact",
  "execution max concurrent jobs runs queue concurrency parallel",
  "execution max concurrent runs per workflow same queue concurrency parallel"
];

/** True when a non-empty search query matches a setting inside General > Advanced. */
export const matchesGeneralAdvancedSearch = (search: string): boolean => {
  const query = search.trim().toLowerCase();
  return (
    query.length > 0 &&
    GENERAL_ADVANCED_KEYWORDS.some((keywords) => keywords.includes(query))
  );
};

const GENERAL_KEYWORDS = [
  "language english chinese 简体中文 语言 appearance",
  "sound notifications beep",
  "desktop system notifications alerts",
  "on close behavior quit background tray window behavior",
  "autosave version history interval minutes enable",
  "save before running checkpoint",
  "save on window close",
  "storage database cleanup limits runs compact history",
  ...GENERAL_ADVANCED_KEYWORDS
];

const APPEARANCE_KEYWORDS = [
  "appearance theme dark light mode colors contrast readability",
  "appearance theme contrast soft dim dimmed brightness background colors readability eye strain",
  "appearance text size font size zoom larger smaller bigger readability accessibility",
  "appearance time format 12h 24h",
  "workbench layout tabs bottom panel logs nodes simple edit mode"
];

const AGENTS_KEYWORDS = [
  "permissions tools tool approval allow always ask prompt auto mode plan mode chat agent",
  "mcp servers claude desktop model context protocol integration",
  "agent access tokens oauth api",
  "external mcp servers",
  "nodetool api token"
];

const LOCALHOST_AGENTS_KEYWORDS = [
  "codex opencode antigravity mcp client"
];

/** Finds the Rented GPUs section inside Connections & services > Advanced. */
export const RENTED_GPUS_KEYWORDS =
  "rented gpus workers runpod vast pods gpu comfyui";

const INTEGRATIONS_REMOTE_ADVANCED_KEYWORDS: readonly string[] = [
  "other hf endpoint hugging face huggingface mirror 镜像 hf-mirror 下载 download",
  "region 地域 区域 china mainland 中国大陆 国内 dashscope 阿里云 百炼 通义 kimi 月之暗面 minimax 海螺 kling 可灵",
  "observability traceloop",
  "data storage supabase"
];

/** True when a non-empty search query matches a setting inside Connections & services > Advanced. */
export const matchesIntegrationsAdvancedSearch = (
  search: string,
  options?: {
    includeRentedGpus?: boolean;
    includeRemoteAdvanced?: boolean;
  }
): boolean => {
  const query = search.trim().toLowerCase();
  if (!query) {
    return false;
  }
  const includeRentedGpus = options?.includeRentedGpus ?? true;
  const includeRemoteAdvanced = options?.includeRemoteAdvanced ?? true;
  return (
    (includeRentedGpus && RENTED_GPUS_KEYWORDS.includes(query)) ||
    (includeRemoteAdvanced &&
      INTEGRATIONS_REMOTE_ADVANCED_KEYWORDS.some((keywords) =>
        keywords.includes(query)
      ))
  );
};

const INTEGRATION_KEYWORDS = [
  "folders assets project folder directory storage font blender model",
  "connected accounts telegram discord messaging",
  "browser extension chrome",
  "search provider web search serp brave serpapi",
  "library search semantic embedding",
  RENTED_GPUS_KEYWORDS,
  ...INTEGRATIONS_REMOTE_ADVANCED_KEYWORDS
];

const ACCOUNT_KEYWORDS = [
  "cloud account sign in sign out",
  "vaults isolated database",
  "signed in devices desktop sessions sign out"
];

const PRIVACY_KEYWORDS = [
  "privacy analytics usage statistics telemetry tracking consent",
  "anonymous id reset",
  "diagnostics crash reports",
  "recent events data collected",
  "marketing emails newsletter"
];

const ABOUT_KEYWORDS = [
  "version application about",
  "operating system",
  "features versions",
  "installation paths",
  "links github docs"
];

export function tabHasMatches(
  tab: SettingsSection,
  search: string,
  options?: SettingsSearchOptions
): boolean {
  const query = search.trim().toLowerCase();
  if (!query) {
    return true;
  }
  switch (tab) {
    case "providers":
      return (
        matchesAnyKeywords(
          [DEFAULT_MODELS_KEYWORDS, LOCAL_MODELS_KEYWORDS, ...PROVIDER_EXTRA_KEYWORDS],
          query
        ) ||
        PROVIDER_META.some(
          (provider) =>
            provider.section !== "search" &&
            isProviderAvailable(provider) &&
            providerMatchesSearch(provider, query)
        )
      );
    case "general":
      return (
        GENERAL_KEYWORDS.some((keywords) => keywords.includes(query)) ||
        APPEARANCE_KEYWORDS.some((keywords) => keywords.includes(query))
      );
    case "agents":
    case "permissions":
      return (
        AGENTS_KEYWORDS.some((keywords) => keywords.includes(query)) ||
        (isLocalhost &&
          LOCALHOST_AGENTS_KEYWORDS.some((keywords) =>
            keywords.includes(query)
          ))
      );
    case "integrations":
      return INTEGRATION_KEYWORDS.some((keywords) => keywords.includes(query));
    case "account":
      return ACCOUNT_KEYWORDS.some((keywords) => keywords.includes(query));
    case "privacy":
      return PRIVACY_KEYWORDS.some((keywords) => keywords.includes(query));
    case "about": {
      const includeUpdateSettings =
        options?.includeDesktopUpdateSettings ??
        options?.includeDesktopUpdates ??
        false;
      const includeUpdateCheck =
        options?.includeDesktopUpdateCheck ??
        options?.includeDesktopUpdates ??
        false;
      return (
        ABOUT_KEYWORDS.some((keywords) => keywords.includes(query)) ||
        (includeUpdateSettings &&
          DESKTOP_UPDATE_SETTINGS_KEYWORDS.some((keywords) =>
            keywords.includes(query)
          )) ||
        (includeUpdateCheck && DESKTOP_UPDATE_CHECK_KEYWORDS.includes(query))
      );
    }
  }
}

export function otherMatchingTabs(
  current: SettingsSection,
  search: string,
  options?: SettingsSearchOptions
): SettingsDestination[] {
  if (!search.trim()) {
    return [];
  }
  const normalizedCurrent: SettingsDestination =
    current === "permissions" ? "agents" : current;
  const destinations = options?.visibleDestinations ?? SETTINGS_DESTINATIONS;
  return destinations.filter(
    (tab) => tab !== normalizedCurrent && tabHasMatches(tab, search, options)
  );
}
