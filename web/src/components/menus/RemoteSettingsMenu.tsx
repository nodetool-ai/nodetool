import { SaveOutlinedIcon } from "@nodetool-ai/ui/icons";
import { useTranslation } from "react-i18next";

import type React from "react";
import { useMemo, useState, useCallback, useEffect, memo, Fragment } from "react";

import {
  Box,
  Caption,
  CollapsibleSection,
  EditorButton,
  EmptyState,
  FlexColumn,
  LoadingSpinner,
  SelectField,
  SPACING,
  Text,
  TextInput
} from "../ui_primitives";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import useRemoteSettingsStore, {
  type SettingWithValue
} from "../../stores/RemoteSettingStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  MODEL_QUERY_KEYS,
  PROVIDER_QUERY_KEYS
} from "../../stores/resourceChangeHandler";
import { formatSettingLabel } from "./settingsLabel";
import ExternalLink from "../common/ExternalLink";
import SearchProviderSection from "./SearchProviderSection";
import LibrarySearchStatusPanel from "../search/LibrarySearchStatusPanel";
import { ComfyServerStatusLine } from "../comfy/LocalComfyConnect";
import { matchesSearch } from "./settingsSearch";
import "./RemoteSettingsMenu.css";

/**
 * Groups surfaced elsewhere (General tab, Folders panel) or via
 * SearchProviderSection, so they are not echoed by the generic list.
 */
const HIDDEN_SETTING_GROUPS = new Set([
  "Folders",
  "Search",
  "Execution",
  "Autosave" // already surfaced on the General tab
]);
/** Search-provider settings rendered by SearchProviderSection, not the generic list. */
const SEARCH_RELATED_SETTINGS = new Set([
  "SERP_PROVIDER",
  "SERPAPI_API_KEY",
  "DATA_FOR_SEO_LOGIN",
  "DATA_FOR_SEO_PASSWORD",
  "BRAVE_API_KEY",
  "APIFY_API_TOKEN"
]);

/**
 * Ordered meta-sections shown on the Integrations tab. Each maps one or more
 * registry groups to a single, stable heading so the panel doesn't just echo
 * raw backend group names. `groups` also defines the preferred display order
 * within the section. The trailing "Other" section catches any future registry
 * group that isn't mapped, so nothing silently disappears.
 */
const META_SECTION_GROUPS: ReadonlyArray<{
  key: string;
  label: string;
  groups: ReadonlyArray<string>;
}> = [
  {
    key: "local-model-servers",
    label: "Local model servers",
    groups: [
      "vLLM",
      "Ollama",
      "ComfyUI",
      "LlamaCpp",
      "NodeLlamaCpp",
      "LMStudio",
      "WhisperCpp",
      "WhisperCppServer",
      "TransformersJs",
      "PythonNodes",
      "Wan2GP"
    ]
  },
  {
    key: "library-search",
    label: "Library search",
    groups: ["Library Search"]
  },
  {
    key: "provider-options",
    label: "Provider options",
    groups: ["ClaudeAgent", "ZAI", "KIE"]
  },
  {
    key: "observability",
    label: "Observability",
    groups: ["Observability", "Traceloop"]
  },
  {
    key: "data-and-storage",
    label: "Data & storage",
    groups: ["NodeSupabase", "Supabase"]
  },
  { key: "other", label: "Other", groups: [] }
];

/** Inverted, lowercased lookup: registry group (lowercase) → meta-section key. */
const GROUP_SECTIONS: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const section of META_SECTION_GROUPS) {
    for (const group of section.groups) {
      map[group.toLowerCase()] = section.key;
    }
  }
  return map;
})();

interface MetaSectionEntry {
  group: string;
  settings: SettingWithValue[];
}

interface MetaSection {
  key: string;
  label: string;
  entries: MetaSectionEntry[];
}

interface DisplayedGroup {
  id: string;
  label: string;
}

/**
 * Partitions visible registry groups into the fixed meta-section order. Shared
 * by the panel (rendering) and getDisplayedSettingGroups (sidebar) so the two
 * stay in sync and never drift.
 */
const partitionByMetaSection = (
  visibleGroups: Map<string, SettingWithValue[]>
): MetaSection[] => {
  const sections: MetaSection[] = [];
  for (const section of META_SECTION_GROUPS) {
    const entries: MetaSectionEntry[] = [];
    if (section.key === "other") {
      // Unmapped (future) groups, in backend order.
      for (const [groupName, settings] of visibleGroups) {
        if (groupName.toLowerCase() in GROUP_SECTIONS) continue;
        entries.push({ group: groupName, settings });
      }
    } else {
      // Known groups, in the section's preferred display order.
      for (const preferred of section.groups) {
        for (const [groupName, settings] of visibleGroups) {
          if (groupName.toLowerCase() === preferred.toLowerCase()) {
            entries.push({ group: groupName, settings });
          }
        }
      }
    }
    if (entries.length > 0) {
      sections.push({ key: section.key, label: section.label, entries });
    }
  }
  return sections;
};

/**
 * Meta-sections the Integrations panel actually renders, in order — used to
 * build the sidebar so it mirrors the visible sections. The Web-search entry
 * (rendered by SearchProviderSection) is inserted right after Local Model
 * Servers, matching the panel layout.
 */
export const getDisplayedSettingGroups = (
  settings: SettingWithValue[],
  exclude: ReadonlyArray<string> = []
): DisplayedGroup[] => {
  const visibleGroups = new Map<string, SettingWithValue[]>();
  for (const setting of settings) {
    if (
      HIDDEN_SETTING_GROUPS.has(setting.group) ||
      setting.is_secret ||
      SEARCH_RELATED_SETTINGS.has(setting.env_var)
    ) {
      continue;
    }
    if (!visibleGroups.has(setting.group)) {
      visibleGroups.set(setting.group, []);
    }
    visibleGroups.get(setting.group)!.push(setting);
  }
  if (visibleGroups.size === 0) {
    return [];
  }
  const presentKeys = new Set(
    partitionByMetaSection(visibleGroups).map((s) => s.key)
  );
  const result: DisplayedGroup[] = [];
  for (const section of META_SECTION_GROUPS) {
    if (presentKeys.has(section.key) && !exclude.includes(section.key)) {
      result.push({ id: section.key, label: section.label });
    }
    // SearchProviderSection always renders alongside the registry list, so
    // the sidebar always lists it at this slot (after Local Model Servers).
    if (section.key === "local-model-servers") {
      result.push({ id: "search-provider", label: "Search provider" });
    }
  }
  return result;
};

const SETTING_LINKS: Record<string, string> = {
  OPENAI_API_KEY: "https://platform.openai.com/api-keys",
  ANTHROPIC_API_KEY: "https://console.anthropic.com/",
  GEMINI_API_KEY: "https://aistudio.google.com/app/apikey",
  GOOGLE_APP_PASSWORD: "https://myaccount.google.com/apppasswords",
  OPENROUTER_API_KEY: "https://openrouter.ai/keys",
  REQUESTY_API_KEY: "https://app.requesty.ai/api-keys",
  OPPER_API_KEY: "https://platform.opper.ai",
  CHEAPER_INFERENCE_API_KEY: "https://cheaperinference.com/signup",
  API_ROUTE_API_KEY: "https://www.api-route.com/api-keys",
  RUNCRATE_API_KEY: "https://runcrate.ai/dashboard/api-keys",
  STANDARDCOMPUTE_API_KEY: "https://standardcompute.com/dashboard/api-keys",
  UBERLLM_API_KEY: "https://martllm.com/signup?ref=agent:nodetool&next=/dashboard/keys",
  MORSE_API_KEY: "https://console.trymorse.ai",
  ATLARA_API_KEY: "https://cloud.atlara.ai",
  BF16_API_KEY: "https://bf16.ai/dashboard/keys",
  KUNAVO_API_KEY: "https://kunavo.com/app/keys",
  TRUSTEDROUTER_API_KEY:
    "https://trustedrouter.com/console/api-keys?utm_source=nodetool",
  AIGROW_API_KEY: "https://aigrow.gg/dashboard/api",
  SIDEHOP_API_KEY: "https://sidehop.com/dashboard/settings/keys/",
  QUICKSILVERPRO_API_KEY:
    "https://quicksilverpro.io/dashboard/?utm_source=nodetool",
  HF_TOKEN: "https://huggingface.co/settings/tokens",
  REPLICATE_API_TOKEN: "https://replicate.com/account/api-tokens",
  ELEVENLABS_API_KEY: "https://elevenlabs.io/subscription",
  FAL_API_KEY: "https://fal.ai/dashboard/keys",
  SERPAPI_API_KEY: "https://serpapi.com/manage-api-key",
  DATA_FOR_SEO_LOGIN: "https://app.dataforseo.com/api-dashboard",
  BRAVE_API_KEY: "https://api-dashboard.search.brave.com/",
  APIFY_API_TOKEN: "https://console.apify.com/account/integrations",
  KIMI_API_KEY: "https://platform.moonshot.ai/console/api-keys",
  ZAI_API_KEY: "https://z.ai/manage-apikey/apikey-list",
  SARVAM_API_KEY: "https://dashboard.sarvam.ai/",
  DASHSCOPE_API_KEY:
    "https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key",
  AKI_API_KEY: "https://aki.io"
};

const SETTING_CREDENTIAL_KEYS: Record<string, string> = {
  OPENAI_API_KEY: "OPENAI_API_KEY",
  ANTHROPIC_API_KEY: "ANTHROPIC_API_KEY",
  GEMINI_API_KEY: "GEMINI_API_KEY",
  GOOGLE_APP_PASSWORD: "GOOGLE_APP_PASSWORD",
  OPENROUTER_API_KEY: "OPENROUTER_API_KEY",
  REQUESTY_API_KEY: "REQUESTY_API_KEY",
  OPPER_API_KEY: "OPPER_API_KEY",
  CHEAPER_INFERENCE_API_KEY: "CHEAPER_INFERENCE_API_KEY",
  API_ROUTE_API_KEY: "API_ROUTE_API_KEY",
  RUNCRATE_API_KEY: "RUNCRATE_API_KEY",
  STANDARDCOMPUTE_API_KEY: "STANDARDCOMPUTE_API_KEY",
  UBERLLM_API_KEY: "UBERLLM_API_KEY",
  MORSE_API_KEY: "MORSE_API_KEY",
  ATLARA_API_KEY: "ATLARA_API_KEY",
  BF16_API_KEY: "BF16_API_KEY",
  KUNAVO_API_KEY: "KUNAVO_API_KEY",
  TRUSTEDROUTER_API_KEY: "TRUSTEDROUTER_API_KEY",
  AIGROW_API_KEY: "AIGROW_API_KEY",
  SIDEHOP_API_KEY: "SIDEHOP_API_KEY",
  QUICKSILVERPRO_API_KEY: "QUICKSILVERPRO_API_KEY",
  HF_TOKEN: "HF_TOKEN",
  REPLICATE_API_TOKEN: "REPLICATE_API_TOKEN",
  ELEVENLABS_API_KEY: "ELEVENLABS_API_KEY",
  FAL_API_KEY: "FAL_API_KEY",
  SERPAPI_API_KEY: "SERPAPI_API_KEY",
  DATA_FOR_SEO_LOGIN: "DATA_FOR_SEO_LOGIN",
  BRAVE_API_KEY: "BRAVE_API_KEY",
  APIFY_API_TOKEN: "APIFY_API_TOKEN",
  KIMI_API_KEY: "KIMI_API_KEY",
  ZAI_API_KEY: "ZAI_API_KEY",
  SARVAM_API_KEY: "SARVAM_API_KEY",
  DASHSCOPE_API_KEY: "DASHSCOPE_API_KEY",
  AKI_API_KEY: "AKI_API_KEY"
};

/** Plain-language descriptions shown below each remote meta-section heading. */
const SECTION_INTROS: Readonly<Record<string, { key: string; fallback: string }>> = {
  "local-model-servers": {
    key: "screens4_5.remoteSettings.sectionIntros.local-model-servers",
    fallback:
      "Configure addresses and runtime options for model servers running on this computer or your local network."
  },
  "library-search": {
    key: "screens4_5.remoteSettings.sectionIntros.library-search",
    fallback:
      "Search your own saved assets, prompts, and project documents by meaning as well as by file name."
  },
  "provider-options": {
    key: "screens4_5.remoteSettings.sectionIntros.provider-options",
    fallback:
      "Optional region endpoints and routing flags for specific cloud model providers."
  },
  observability: {
    key: "screens4_5.remoteSettings.sectionIntros.observability",
    fallback:
      "Send workflow run traces to external monitoring tools for debugging and auditing."
  },
  "data-and-storage": {
    key: "screens4_5.remoteSettings.sectionIntros.data-and-storage",
    fallback:
      "Configure optional external database and backend storage connections."
  },
  other: {
    key: "screens4_5.remoteSettings.sectionIntros.other",
    fallback:
      "Additional server configuration options registered by installed packages."
  }
};

/** Friendly labels and placeholders for verbose env-var setting names. */
const FRIENDLY_SETTING_METADATA: Readonly<
  Record<string, { labelKey: string; labelFallback: string; placeholder?: string }>
> = {
  NODETOOL_SEARCH_SEMANTIC: {
    labelKey: "screens4_5.remoteSettings.fields.searchSemantic",
    labelFallback: "Semantic search"
  },
  NODETOOL_SEARCH_EMBEDDING_PROVIDER: {
    labelKey: "screens4_5.remoteSettings.fields.searchEmbeddingProvider",
    labelFallback: "Embedding provider",
    placeholder: "transformers_js or openai"
  },
  NODETOOL_SEARCH_EMBEDDING_MODEL: {
    labelKey: "screens4_5.remoteSettings.fields.searchEmbeddingModel",
    labelFallback: "Embedding model",
    placeholder: "Xenova/all-MiniLM-L6-v2"
  },
  NODETOOL_SEARCH_EXCLUDED_PROJECTS: {
    labelKey: "screens4_5.remoteSettings.fields.searchExcludedProjects",
    labelFallback: "Excluded projects",
    placeholder: "project-id-1, project-id-2"
  },
  NODETOOL_SEARCH_DAILY_SPEND_LIMIT: {
    labelKey: "screens4_5.remoteSettings.fields.searchDailySpendLimit",
    labelFallback: "Daily spend limit (USD)",
    placeholder: "No limit"
  },
  NODETOOL_SEARCH_CAPTION_MODEL: {
    labelKey: "screens4_5.remoteSettings.fields.searchCaptionModel",
    labelFallback: "Image caption model",
    placeholder: "openai:gpt-4o-mini"
  },
  NODETOOL_SEARCH_TRANSCRIPT_MODEL: {
    labelKey: "screens4_5.remoteSettings.fields.searchTranscriptModel",
    labelFallback: "Audio & video transcript model",
    placeholder: "openai:whisper-1"
  },
  NODETOOL_SEARCH_IMAGE_EMBEDDING_MODEL: {
    labelKey: "screens4_5.remoteSettings.fields.searchImageEmbeddingModel",
    labelFallback: "Image embedding model",
    placeholder: "transformers_js:Xenova/clip-vit-base-patch32"
  }
};

/**
 * Technical model-ID and limit overrides inside Library Search that stay
 * folded behind "Advanced model settings" so the calm status card leads.
 */
const ADVANCED_LIBRARY_SEARCH_VARS: ReadonlySet<string> = new Set([
  "NODETOOL_SEARCH_EMBEDDING_PROVIDER",
  "NODETOOL_SEARCH_EMBEDDING_MODEL",
  "NODETOOL_SEARCH_IMAGE_EMBEDDING_MODEL",
  "NODETOOL_SEARCH_CAPTION_MODEL",
  "NODETOOL_SEARCH_TRANSCRIPT_MODEL",
  "NODETOOL_SEARCH_EXCLUDED_PROJECTS",
  "NODETOOL_SEARCH_DAILY_SPEND_LIMIT"
]);

function formatEnumOptionLabel(option: string): string {
  if (option === "on") return "On";
  if (option === "off") return "Off";
  return option;
}

interface SettingItemProps {
  setting: SettingWithValue;
  value: string;
  onChange: (envVar: string, value: string) => void;
}

const SettingItem = memo(function SettingItem({
  setting,
  value,
  onChange
}: SettingItemProps) {
  const { t } = useTranslation();
  const friendly = FRIENDLY_SETTING_METADATA[setting.env_var];
  const label = friendly
    ? t(friendly.labelKey, friendly.labelFallback)
    : formatSettingLabel(setting.env_var);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      onChange(setting.env_var, e.target.value);
    },
    [setting.env_var, onChange]
  );

  const handleSelectChange = useCallback(
    (next: string) => {
      onChange(setting.env_var, next);
    },
    [setting.env_var, onChange]
  );

  const selectOptions = useMemo(() => {
    const base = (setting.enum ?? []).map((option: string) => ({
      value: option,
      label:
        option === "on"
          ? t("screens4_5.remoteSettings.enumOn", "On")
          : option === "off"
            ? t("screens4_5.remoteSettings.enumOff", "Off")
            : formatEnumOptionLabel(option)
    }));
    // Show an explicit default choice when the backend setting is unset so
    // the SelectField never renders as an empty blank box.
    if (!value && !(setting.enum ?? []).includes("")) {
      return [
        {
          value: "",
          label: t("screens4_5.remoteSettings.defaultOption", "Default (automatic)")
        },
        ...base
      ];
    }
    return base;
  }, [setting.enum, value, t]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    e.stopPropagation();
  }, []);

  return (
    <FlexColumn gap={SPACING.sm} className="settings-item">
      {setting.enum && setting.enum.length > 0 ? (
        <Box onKeyDown={handleKeyDown}>
          <SelectField
            id={`${setting.env_var.toLowerCase()}-select`}
            label={label}
            value={value || ""}
            onChange={handleSelectChange}
            options={selectOptions}
            description={setting.description || undefined}
          />
        </Box>
      ) : (
        <TextInput
          type={setting.is_secret ? "password" : "text"}
          autoComplete="off"
          id={`${setting.env_var.toLowerCase()}-input`}
          label={label}
          placeholder={friendly?.placeholder}
          helperText={setting.description || undefined}
          value={value || ""}
          onChange={handleChange}
          size="small"
          fullWidth
          onKeyDown={handleKeyDown}
        />
      )}
      {SETTING_LINKS[setting.env_var] && (
        <Box>
          <ExternalLink
            href={SETTING_LINKS[setting.env_var]}
            tooltipText={SETTING_CREDENTIAL_KEYS[setting.env_var]
              ? t(`screens4_5.remoteSettings.credentials.${SETTING_CREDENTIAL_KEYS[setting.env_var]}.tooltip`)
              : ""}
          >
            {SETTING_CREDENTIAL_KEYS[setting.env_var]
              ? t(`screens4_5.remoteSettings.credentials.${SETTING_CREDENTIAL_KEYS[setting.env_var]}.button`)
              : t("screens4_5.remoteSettings.credentials.genericButton")}
          </ExternalLink>
        </Box>
      )}
    </FlexColumn>
  );
});

SettingItem.displayName = "SettingItem";

interface RemoteSettingsProps {
  search?: string;
  /** Render only these meta-sections (by key), and no search picker. */
  only?: ReadonlyArray<string>;
  /** Leave out these meta-sections (by key). */
  exclude?: ReadonlyArray<string>;
}

/**
 * Words people search for a setting by that its label and description lack,
 * such as 镜像 (mirror) for the Hugging Face endpoint (study 22).
 */
const SETTING_SEARCH_ALIASES: Readonly<Record<string, string>> = {
  HF_ENDPOINT: "hugging face huggingface mirror 镜像 下载 download",
  DASHSCOPE_REGION: "alibaba cloud 阿里云 百炼 通义 qwen 地域 区域 中国 china mainland",
  KIMI_REGION: "moonshot 月之暗面 地域 区域 中国 china mainland",
  MINIMAX_REGION: "海螺 地域 区域 中国 china mainland",
  ZAI_REGION: "智谱 glm 地域 区域 中国 china mainland",
  KLING_REGION: "可灵 地域 区域 中国 china mainland"
};

const settingMatches = (setting: SettingWithValue, search: string): boolean => {
  const friendly = FRIENDLY_SETTING_METADATA[setting.env_var]?.labelFallback ?? "";
  return matchesSearch(
    `${friendly} ${formatSettingLabel(setting.env_var)} ${setting.env_var} ${setting.description ?? ""} ${SETTING_SEARCH_ALIASES[setting.env_var] ?? ""}`,
    search
  );
};

const RemoteSettings = ({ search = "", only, exclude }: RemoteSettingsProps) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const updateSettings = useRemoteSettingsStore((state) => state.updateSettings);
  const fetchSettings = useRemoteSettingsStore((state) => state.fetchSettings);
  const storeSettingsByGroup = useRemoteSettingsStore((state) => state.settingsByGroup);
  const settings = useRemoteSettingsStore((state) => state.settings);
  const addNotification = useNotificationStore((state) => state.addNotification);

  const { data, isSuccess, isLoading } = useQuery({
    queryKey: ["settings"],
    queryFn: fetchSettings
  });

  const [settingValues, setSettingValues] = useState<Record<string, string>>(
    {}
  );
  const [libraryAdvancedOpen, setLibraryAdvancedOpen] = useState(false);

  // Initialize setting values from fetched data or store settings (non-secrets only)
  useEffect(() => {
    const settingsToUse: SettingWithValue[] | undefined = data || settings;
    if (settingsToUse && settingsToUse.length > 0) {
      setSettingValues((prev) => {
        const newValues = { ...prev };
        let hasChanges = false;
        settingsToUse.forEach((setting) => {
          if ((!setting.is_secret) && setting.value != null) {
            const value = String(setting.value);
            // Only initialize if the key doesn't exist yet
            if (!(setting.env_var in prev) || prev[setting.env_var] !== value) {
              if (!(setting.env_var in prev)) {
                newValues[setting.env_var] = value;
                hasChanges = true;
              }
            }
          }
        });
        return hasChanges ? newValues : prev;
      });
    }
  }, [data, settings]);

  const settingsByGroup = useMemo<Map<string, SettingWithValue[]>>(() => {
    if (storeSettingsByGroup && storeSettingsByGroup.size > 0) {
      return storeSettingsByGroup;
    }
    if (!data || !Array.isArray(data)) { return new Map<string, SettingWithValue[]>(); }

    const groups = new Map<string, SettingWithValue[]>();
    data.forEach((setting: SettingWithValue) => {
      const group = setting.group || "General";
      if (!groups.has(group)) {
        groups.set(group, []);
      }
      groups.get(group)!.push(setting);
    });

    return groups;
  }, [data, storeSettingsByGroup]);

  // Bucket visible registry groups into the fixed meta-sections (Local Model
  // Servers, Provider Options, …) so the panel renders stable headings instead
  // of echoing raw backend group names. partitionByMetaSection is shared with
  // getDisplayedSettingGroups so the sidebar mirrors this exactly.
  const sectionsMap = useMemo<Map<string, MetaSection>>(() => {
    const visibleGroups = new Map<string, SettingWithValue[]>();
    if (settingsByGroup && settingsByGroup.size > 0) {
      settingsByGroup.forEach((groupSettings, groupName) => {
        if (HIDDEN_SETTING_GROUPS.has(groupName)) {
          return;
        }
        const allowedSettings = groupSettings.filter(
          (setting) =>
            !setting.is_secret && !SEARCH_RELATED_SETTINGS.has(setting.env_var)
        );
        if (allowedSettings.length > 0) {
          visibleGroups.set(groupName, allowedSettings);
        }
      });
    }
    return new Map(
      partitionByMetaSection(visibleGroups)
        .filter(
          (section) =>
            (!only || only.includes(section.key)) &&
            !(exclude ?? []).includes(section.key)
        )
        .map((section) => [section.key, section])
    );
  }, [settingsByGroup, only, exclude]);

  const hasVisibleSettings = sectionsMap.size > 0;

  // The sticky save bar only appears when the user has unsaved edits.
  const isDirty = useMemo(() => {
    if (!data) return false;
    for (const setting of data) {
      const current = settingValues[setting.env_var];
      if (current === undefined) continue;
      const original = setting.value != null ? String(setting.value) : "";
      if (current !== original) return true;
    }
    return false;
  }, [data, settingValues]);

  const updateSettingsMutation = useMutation({
    mutationFn: (args: { settings: Record<string, string>; secrets: Record<string, string> }) =>
      updateSettings(args.settings, args.secrets),
    onSuccess: (_data, args) => {
      queryClient.invalidateQueries({ queryKey: ["settings"] });
      const savedSecrets = Object.keys(args.secrets).length > 0;
      if (savedSecrets) {
        queryClient.invalidateQueries({ queryKey: ["secrets"] });
      }
      // Providers resolve their configuration from secrets and plain settings
      // alike (LLAMA_CPP_URL is a setting), and the server drops its provider
      // cache on either save. Model lists are cached for minutes, so refetch
      // them here too or the picker keeps showing the old server's models.
      if (savedSecrets || Object.keys(args.settings).length > 0) {
        for (const key of PROVIDER_QUERY_KEYS) {
          queryClient.invalidateQueries({ queryKey: [key] });
        }
        for (const key of MODEL_QUERY_KEYS) {
          queryClient.invalidateQueries({ queryKey: [key] });
        }
      }
    },
    onError: (error: Error) => {
      addNotification({
        content: t("screens4_5.remoteSettings.saveError", { error: error.message }),
        type: "error",
        alert: true
      });
    }
  });

  const handleChange = useCallback((envVar: string, value: string) => {
    setSettingValues((prev) => ({ ...prev, [envVar]: value }));
  }, []);

  // Restore every edited field to its saved value.
  const handleDiscard = useCallback(() => {
    if (!data) return;
    setSettingValues((prev) => {
      const next = { ...prev };
      for (const setting of data) {
        if (setting.env_var in next) {
          next[setting.env_var] =
            setting.value != null ? String(setting.value) : "";
        }
      }
      return next;
    });
  }, [data]);

  const handleSave = useCallback(() => {
    const settings: Record<string, string> = {};
    const secrets: Record<string, string> = {};

    if (data) {
      data.forEach((setting) => {
        const value = settingValues[setting.env_var];
        if (value !== undefined) {
          if (setting.is_secret) {
            secrets[setting.env_var] = value;
          } else {
            settings[setting.env_var] = value;
          }
        }
      });
    }

    updateSettingsMutation.mutate(
      { settings, secrets },
      {
        onSuccess: () => {
          addNotification({
            content: t("screens4_5.remoteSettings.saved"),
            type: "success",
            alert: true
          });
        }
      }
    );
  }, [addNotification, settingValues, updateSettingsMutation, data, t]);

  const showSearchProvider = Boolean(
    data &&
      (only
        ? only.includes("search-provider")
        : hasVisibleSettings && !(exclude ?? []).includes("search-provider"))
  );
  const hasRenderedContent = hasVisibleSettings || showSearchProvider;

  return (
    <>
      {isLoading && !only && (
        <LoadingSpinner text={t("screens4_5.remoteSettings.loading")} />
      )}
      {isSuccess && hasRenderedContent && (
        <FlexColumn gap={SPACING.xl} className="remote-settings-sections">
          {/* Render meta-sections in the fixed order; the Web-search picker
              (SearchProviderSection) sits right after Local Model Servers. */}
          {META_SECTION_GROUPS.map((section) => {
            const sec = sectionsMap.get(section.key);
            const heading = t(
              `screens4_5.remoteSettings.sections.${section.key}`
            );
            const intro = SECTION_INTROS[section.key];
            const headingMatches = sec
              ? matchesSearch(heading, search)
              : false;
            const visibleSettings = sec
              ? sec.entries.flatMap(({ settings }) =>
                  headingMatches
                    ? settings
                    : settings.filter((setting) =>
                        settingMatches(setting, search)
                      )
                )
              : [];
            const primaryLibrarySettings =
              section.key === "library-search"
                ? visibleSettings.filter(
                    (setting) => !ADVANCED_LIBRARY_SEARCH_VARS.has(setting.env_var)
                  )
                : visibleSettings;
            const advancedLibrarySettings =
              section.key === "library-search"
                ? visibleSettings.filter((setting) =>
                    ADVANCED_LIBRARY_SEARCH_VARS.has(setting.env_var)
                  )
                : [];
            const hasSearchQuery = search.trim().length > 0;
            const showAdvancedLibrary =
              libraryAdvancedOpen ||
              (hasSearchQuery && !headingMatches && advancedLibrarySettings.length > 0);
            return (
              <Fragment key={section.key}>
                {sec && visibleSettings.length > 0 && (
                  <FlexColumn gap={SPACING.lg} className="settings-section">
                    <FlexColumn gap={SPACING.xs}>
                      <Text
                        size="big"
                        id={sec.key}
                        className="settings-heading"
                      >
                        {heading}
                      </Text>
                      {intro && (
                        <Caption color="secondary">
                          {t(intro.key, intro.fallback)}
                        </Caption>
                      )}
                    </FlexColumn>
                    {section.key === "library-search" && (
                      <LibrarySearchStatusPanel />
                    )}
                    {primaryLibrarySettings.length > 0 && (
                      <FlexColumn gap={SPACING.lg}>
                        {primaryLibrarySettings.map((setting) => (
                          <Fragment key={setting.env_var}>
                            <SettingItem
                              setting={setting}
                              value={settingValues[setting.env_var] || ""}
                              onChange={handleChange}
                            />
                            {/* Saving the address checks the server (study-18-I2). */}
                            {setting.env_var === "COMFY_SERVER_URL" && (
                              <ComfyServerStatusLine />
                            )}
                          </Fragment>
                        ))}
                      </FlexColumn>
                    )}
                    {advancedLibrarySettings.length > 0 && (
                      <CollapsibleSection
                        title={
                          <Text size="small">
                            {t(
                              "screens4_5.remoteSettings.advancedModelSettings",
                              { defaultValue: "Advanced model settings" }
                            )}
                          </Text>
                        }
                        open={showAdvancedLibrary}
                        onToggle={setLibraryAdvancedOpen}
                        compact
                        iconPosition="end"
                        unmountOnExit
                      >
                        <FlexColumn gap={SPACING.lg} className="nt-web-remote-settings-menu-d0801d-sx-1">
                          {advancedLibrarySettings.map((setting) => (
                            <SettingItem
                              key={setting.env_var}
                              setting={setting}
                              value={settingValues[setting.env_var] || ""}
                              onChange={handleChange}
                            />
                          ))}
                        </FlexColumn>
                      </CollapsibleSection>
                    )}
                  </FlexColumn>
                )}
                {section.key === "local-model-servers" && showSearchProvider && (
                  <SearchProviderSection
                    settingValues={settingValues}
                    onChange={handleChange}
                    search={search}
                  />
                )}
              </Fragment>
            );
          })}

          {isDirty && (
            <div className="save-button-container">
              <Text className="save-bar-message">
                {t("screens4_5.remoteSettings.unsavedChanges")}
              </Text>
              <EditorButton
                variant="text"
                color="inherit"
                onClick={handleDiscard}
                disabled={updateSettingsMutation.isPending}
              >
                {t("screens4_5.remoteSettings.discard")}
              </EditorButton>
              <EditorButton
                variant="contained"
                color="primary"
                onClick={handleSave}
                className="save-button"
                startIcon={<SaveOutlinedIcon />}
                loading={updateSettingsMutation.isPending}
              >
                {updateSettingsMutation.isPending
                  ? t("screens4_5.remoteSettings.saving")
                  : t("screens4_5.remoteSettings.saveChanges")}
              </EditorButton>
            </div>
          )}
        </FlexColumn>
      )}
      {isSuccess && !hasRenderedContent && !only && (
        <EmptyState
          variant="no-data"
          size="small"
          title={t("screens4_5.remoteSettings.empty")}
        />
      )}
    </>
  );
};

export default memo(RemoteSettings);
