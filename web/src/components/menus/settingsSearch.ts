import {
  isProviderAvailable,
  PROVIDER_META,
  providerMatchesSearch
} from "./providerCatalog";
import type { SettingsSection } from "../../stores/SettingsPageStore";

export const SETTINGS_TAB_ITEMS: ReadonlyArray<{
  value: SettingsSection;
  label: string;
}> = [
  { value: "general", label: "General" },
  { value: "providers", label: "Models & providers" },
  { value: "permissions", label: "Permissions" },
  { value: "integrations", label: "Integrations" },
  { value: "privacy", label: "Privacy" },
  { value: "about", label: "About" }
];

const TAB_LABEL: Record<SettingsSection, string> = {
  general: "General",
  providers: "Models & providers",
  permissions: "Permissions",
  integrations: "Integrations",
  privacy: "Privacy",
  about: "About"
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

/** Finds the Default models fold on the Models & providers tab. */
export const DEFAULT_MODELS_KEYWORDS =
  "default models provider language image upscale remove background embedding tts asr speech video code";

/**
 * Finds the "On this computer" group on the Models & providers tab: the local
 * model manager and the local model server addresses.
 */
export const LOCAL_MODELS_KEYWORDS =
  "on this computer local models model manager download ollama vllm llamacpp llama.cpp lmstudio whisper comfyui comfy server worker gguf";

/** True when the search is empty or any keyword string contains it. */
export const matchesAnyKeywords = (
  keywords: readonly string[],
  search: string
): boolean => {
  const query = search.trim().toLowerCase();
  return !query || keywords.some((words) => words.toLowerCase().includes(query));
};

/** Finds the manual desktop update check row on the General tab. */
export const DESKTOP_UPDATE_CHECK_KEYWORDS =
  "editor workspace check for updates software update version download install";

/** Finds the automatic desktop updates toggle on the General tab. */
export const DESKTOP_AUTO_UPDATES_KEYWORDS =
  "editor workspace automatic updates desktop";

/** Finds the desktop update channel selector on the General tab. */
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
}

const GENERAL_KEYWORDS = [
  "language english chinese 简体中文 语言 appearance",
  "select nodes on drag selection editor workspace",
  "sound notifications beep",
  "desktop system notifications alerts",
  "on close behavior quit background tray",
  "vaults isolated database",
  "warn before large runs confirmation execution",
  "large-run threshold",
  "audio buffer latency realtime synth playback dropout",
  "max concurrent jobs runs queue concurrency parallel",
  "max concurrent runs per workflow same queue",
  "pan controls mouse select left click drag canvas navigation",
  "node selection mode full partial",
  "grid snap align nodes",
  "grid snap precision",
  "connection snap range",
  "autosave version history interval minutes enable",
  "save before running checkpoint",
  "save on window close",
  "storage database cleanup limits runs compact",
  "appearance theme dark light mode colors contrast readability",
  "appearance theme contrast soft dim dimmed brightness background colors readability eye strain",
  "appearance text size font size zoom larger smaller bigger readability accessibility",
  "appearance time format 12h 24h"
];

const INTEGRATION_KEYWORDS = [
  "folders assets project folder directory storage",
  "connected accounts telegram discord messaging",
  "mcp servers claude desktop",
  "browser extension chrome",
  "search provider serp brave serpapi",
  "provider options zai kie",
  "other hf endpoint hugging face huggingface mirror 镜像 hf-mirror 下载 download",
  "region 地域 区域 china mainland 中国大陆 国内 dashscope 阿里云 百炼 通义 kimi 月之暗面 minimax 海螺 kling 可灵",
  "observability traceloop",
  "data storage supabase",
  "nodetool api token"
];

const PERMISSIONS_KEYWORDS = [
  "permissions tools tool approval allow always ask prompt auto mode plan mode chat agent"
];

const PRIVACY_KEYWORDS = [
  "privacy analytics usage statistics telemetry tracking consent",
  "anonymous id reset",
  "diagnostics crash reports",
  "recent events data collected"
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
    case "general": {
      const includeUpdateSettings =
        options?.includeDesktopUpdateSettings ??
        options?.includeDesktopUpdates ??
        false;
      const includeUpdateCheck =
        options?.includeDesktopUpdateCheck ??
        options?.includeDesktopUpdates ??
        false;
      return (
        GENERAL_KEYWORDS.some((keywords) => keywords.includes(query)) ||
        (includeUpdateSettings &&
          DESKTOP_UPDATE_SETTINGS_KEYWORDS.some((keywords) =>
            keywords.includes(query)
          )) ||
        (includeUpdateCheck && DESKTOP_UPDATE_CHECK_KEYWORDS.includes(query))
      );
    }
    case "providers":
      return (
        matchesAnyKeywords([DEFAULT_MODELS_KEYWORDS, LOCAL_MODELS_KEYWORDS], query) ||
        PROVIDER_META.some(
          (provider) =>
            provider.section !== "search" &&
            isProviderAvailable(provider) &&
            providerMatchesSearch(provider, query)
        )
      );
    case "integrations":
      return INTEGRATION_KEYWORDS.some((keywords) => keywords.includes(query));
    case "permissions":
      return PERMISSIONS_KEYWORDS.some((keywords) => keywords.includes(query));
    case "privacy":
      return PRIVACY_KEYWORDS.some((keywords) => keywords.includes(query));
    case "about":
      return ABOUT_KEYWORDS.some((keywords) => keywords.includes(query));
  }
}

export function otherMatchingTabs(
  current: SettingsSection,
  search: string,
  options?: SettingsSearchOptions
): SettingsSection[] {
  if (!search.trim()) {
    return [];
  }
  return SETTINGS_TAB_ITEMS.map((tab) => tab.value).filter(
    (tab) => tab !== current && tabHasMatches(tab, search, options)
  );
}
