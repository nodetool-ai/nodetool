/** @jsxImportSource @emotion/react */
// Full-page settings (formerly a Dialog).
import React, { memo, useMemo, useState, useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "@mui/material";
import { useColorScheme, useTheme } from "@mui/material/styles";
import WarningIcon from "@mui/icons-material/Warning";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import { useSettingsStore } from "../../stores/SettingsStore";
import useAuth from "../../stores/useAuth";
import {
  SearchInput,
  LabeledSwitch,
  SelectField,
  Text,
  Caption,
  TextLink,
  Tooltip,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  ProgressBar,
  Box,
  SPACING,
  DocsHelpLink,
  CollapsibleSection
} from "../ui_primitives";
import type { DocsTopic } from "../../config/docsLinks";
import { isLocalhost, isElectron } from "../../lib/env";
import { isCloudWindow } from "../../lib/cloud/cloudWindow";
import WorkersPanel from "../workers/WorkersPanel";
import { isCloudProfile } from "../../lib/runtimeConfig";
import RemoteSettingsMenuComponent, {
  getDisplayedSettingGroups
} from "./RemoteSettingsMenu";
import useRemoteSettingsStore from "../../stores/RemoteSettingStore";
import FoldersSettings from "./FoldersSettingsMenu";
import AboutMenu from "./AboutMenu";
import PrivacyMenu from "./PrivacyMenu";
import MarketingEmailSettings from "../settings/MarketingEmailSettings";
import { APIKeysTabContent, SecurityNotice } from "./APIKeysTab";
import { CLOUD_EXCLUDED_OAUTH_META } from "./providerCatalog";
import {
  useOAuthConnection,
  type OAuthProvider
} from "../../hooks/useOAuthConnection";
import { CustomProvidersSection } from "./CustomProvidersSection";
import ServerNumberSetting from "./ServerNumberSetting";
import { getAboutSidebarSections } from "./aboutSidebarUtils";
import MCPSettingsMenu from "./MCPSettingsMenu";
import BrowserExtensionSettingsMenu from "./BrowserExtensionSettingsMenu";
import VaultsSettings from "./VaultsSettings";
import CloudAccountSettings from "./CloudAccountSettings";
import ConnectedAccountsSettings from "../settings/ConnectedAccountsSettings";
import DeviceSessionsSettings from "../settings/DeviceSessionsSettings";
import { useNotificationStore } from "../../stores/NotificationStore";
import SettingsSidebar, {
  type SidebarDestination,
  type SidebarItem
} from "./SettingsSidebar";
import useSecretsStore from "../../stores/SecretsStore";
import { settingsStyles } from "./settingsMenuStyles";
import {
  GENERAL_ADVANCED_ANCHORS,
  INTEGRATIONS_ADVANCED_ANCHORS,
  SETTINGS_DESTINATIONS,
  useSettingsPageStore,
  type SettingsDestination,
  type SettingsSection
} from "../../stores/SettingsPageStore";
import { isFunction } from "../../utils/typePredicates";
import { NumberSetting } from "./NumberSetting";
import {
  DEFAULT_TEXT_SIZE,
  TEXT_SIZES,
  isTextSize
} from "../themes/textSizes";
import {
  DEFAULT_THEME_CONTRAST,
  THEME_CONTRASTS,
  isThemeContrast
} from "../themes/themeContrasts";
import LanguageSetting from "../settings/LanguageSetting";
import StorageHistorySettings from "../settings/StorageHistorySettings";
import ToolPermissionsSettings from "../settings/ToolPermissionsSettings";
import {
  buildUpdateBugReportContext,
  DESKTOP_RELEASES_URL,
  getUpdateErrorMessageKey,
  openExternalReleaseUrl,
  useDesktopUpdateState
} from "../../hooks/useDesktopUpdateState";
import ErrorBanner from "../support/ErrorBanner";
import {
  DESKTOP_AUTO_UPDATES_KEYWORDS,
  DESKTOP_UPDATE_CHANNEL_KEYWORDS,
  DESKTOP_UPDATE_CHECK_KEYWORDS,
  RENTED_GPUS_KEYWORDS,
  matchesGeneralAdvancedSearch,
  matchesIntegrationsAdvancedSearch,
  matchesSearch,
  otherMatchingTabs,
  tabHasMatches
} from "./settingsSearch";

/** False when the element or an ancestor is `display: none`. */
const isRendered = (element: HTMLElement): boolean =>
  isFunction(element.checkVisibility) ? element.checkVisibility() : true;

const sameIds = (
  prev: ReadonlySet<string> | null,
  next: string[] | null
): boolean =>
  prev === null || next === null
    ? prev === next
    : prev.size === next.length && next.every((id) => prev.has(id));

const settingsDocsTopic = (section: SettingsDestination): DocsTopic =>
  section === "providers" ? "providers" : "configuration";

const DESTINATION_META: Record<
  SettingsDestination,
  {
    labelKey: string;
    defaultLabel: string;
    introKey: string;
    defaultIntro: string;
  }
> = {
  providers: {
    labelKey: "screens4_6.settings.tabs.providers",
    defaultLabel: "Models & providers",
    introKey: "screens4_6.settings.intros.providers",
    defaultIntro:
      "Connect a provider or use a model on this computer. Choose which models NodeTool uses by default."
  },
  general: {
    labelKey: "screens4_6.settings.tabs.general",
    defaultLabel: "General",
    introKey: "screens4_6.settings.intros.general",
    defaultIntro:
      "Choose how NodeTool looks, notifies you, and saves your work."
  },
  agents: {
    labelKey: "screens4_6.settings.tabs.agents",
    defaultLabel: "Agents & tools",
    introKey: "screens4_6.settings.intros.agents",
    defaultIntro:
      "Choose what agents can do and connect tools that work with NodeTool."
  },
  integrations: {
    labelKey: "screens4_6.settings.tabs.connections",
    defaultLabel: "Connections & services",
    introKey: "screens4_6.settings.intros.integrations",
    defaultIntro:
      "Connect accounts, set up search, and choose where work runs."
  },
  account: {
    labelKey: "screens4_6.settings.tabs.account",
    defaultLabel: "Account & access",
    introKey: "screens4_6.settings.intros.account",
    defaultIntro:
      "Manage your NodeTool account, vaults, and signed-in devices."
  },
  privacy: {
    labelKey: "screens4_6.settings.tabs.privacy",
    defaultLabel: "Privacy",
    introKey: "screens4_6.settings.intros.privacy",
    defaultIntro:
      "Choose what you share with NodeTool and review recent activity."
  },
  about: {
    labelKey: "screens4_6.settings.tabs.aboutUpdates",
    defaultLabel: "About & updates",
    introKey: "screens4_6.settings.intros.about",
    defaultIntro:
      "Check your version, update the desktop app, or find system details for support."
  }
};

/** Remote setting meta-sections placed behind Advanced on Models & providers. */
const PROVIDER_ADVANCED_SECTIONS: ReadonlyArray<string> = ["provider-options"];

/** Remote setting meta-sections excluded from the primary Connections & services list. */
const INTEGRATIONS_PRIMARY_EXCLUDED: ReadonlyArray<string> = [
  "local-model-servers",
  "provider-options",
  "observability",
  "data-and-storage",
  "other"
];

/** Remote setting meta-sections placed behind Advanced on Connections & services. */
const INTEGRATIONS_ADVANCED_SECTIONS: ReadonlyArray<string> = [
  "observability",
  "data-and-storage",
  "other"
];

/** Remote setting groups already displayed outside Connections & services > Advanced. */
const INTEGRATIONS_NON_ADVANCED_GROUPS: ReadonlySet<string> = new Set([
  "folders",
  "search",
  "execution",
  "autosave",
  "vllm",
  "ollama",
  "comfyui",
  "llamacpp",
  "nodellamacpp",
  "lmstudio",
  "whispercpp",
  "whispercppserver",
  "transformersjs",
  "pythonnodes",
  "wan2gp",
  "library search",
  "claudeagent",
  "zai",
  "kie"
]);

const PROVIDER_ADVANCED_SECTION_IDS: ReadonlySet<string> = new Set([
  ...PROVIDER_ADVANCED_SECTIONS,
  "custom-providers",
  "providers-advanced"
]);

const isSettingsDestination = (value: string): value is SettingsDestination =>
  (SETTINGS_DESTINATIONS as readonly string[]).includes(value);
interface TabPanelProps {
  children?: React.ReactNode;
  section: SettingsDestination;
  current: SettingsDestination;
  wide?: boolean;
}

const TabPanel = React.memo(function TabPanel(props: TabPanelProps) {
  const { children, section, current, wide = false, ...other } = props;

  return (
    <section
      hidden={section !== current}
      id={`settings-tabpanel-${section}`}
      aria-labelledby={`settings-nav-${section}`}
      className="tab-panel"
      {...other}
    >
      {section === current && (
        <Box
          className={`tab-panel-content${wide ? " tab-panel-content--wide" : ""}`}
        >
          {children}
        </Box>
      )}
    </section>
  );
});

interface DestinationHeaderProps {
  title: string;
  intro: string;
}

const DestinationHeader = React.memo(function DestinationHeader({
  title,
  intro
}: DestinationHeaderProps) {
  return (
    <div className="settings-destination-header">
      <Text size="big" component="h2" className="settings-destination-title">
        {title}
      </Text>
      <Text
        size="small"
        color="secondary"
        className="settings-destination-intro"
      >
        {intro}
      </Text>
    </div>
  );
});

interface SearchItemProps {
  /** Lowercased, trimmed search term. Empty string shows everything. */
  search: string;
  /** Free-text the item matches against (label + description keywords). */
  keywords: string;
  id?: string;
  className?: string;
  children?: React.ReactNode;
}

/**
 * A single settings row that hides itself when it doesn't match the current
 * search. Returning null removes it from the DOM so the surrounding
 * `.settings-section`/heading can collapse via CSS `:has()`.
 */
const SearchItem = React.memo(function SearchItem({
  search,
  keywords,
  id,
  className = "settings-item",
  children
}: SearchItemProps) {
  if (search && !keywords.toLowerCase().includes(search)) {
    return null;
  }
  return (
    <div id={id} className={className}>
      {children}
    </div>
  );
});

function SettingsPage() {
  const { t } = useTranslation();
  const session = useAuth((state) => state.session);
  const updateChannelOptions = useMemo(
    () => [
      { value: "latest", label: t("screens4_6.settings.options.stable") },
      { value: "nightly", label: t("screens4_6.settings.options.nightly") }
    ],
    [t]
  );
  const closeBehaviorOptions = useMemo(
    () => [
      { value: "ask", label: t("screens4_6.settings.options.askEveryTime") },
      {
        value: "quit",
        label: t("screens4_6.settings.options.quitApplication")
      },
      {
        value: "background",
        label: t("screens4_6.settings.options.keepRunningInBackground")
      }
    ],
    [t]
  );
  const panControlsOptions = useMemo(
    () => [
      { value: "LMB", label: t("screens4_6.settings.options.panCanvas") },
      { value: "RMB", label: t("screens4_6.settings.options.selectNodesBox") }
    ],
    [t]
  );
  const selectionModeOptions = useMemo(
    () => [
      { value: "full", label: t("screens4_6.settings.options.full") },
      { value: "partial", label: t("screens4_6.settings.options.partial") }
    ],
    [t]
  );
  const autosaveIntervalOptions = useMemo(
    () =>
      [1, 5, 10, 15, 30, 60].map((value) => ({
        value,
        label: t("screens4_6.settings.options.minutes", { count: value })
      })),
    [t]
  );
  const textSizeOptions = useMemo(
    () =>
      TEXT_SIZES.map((value) => ({
        value,
        label: t(`batch2_20.appearance.textSize.${value}` as const)
      })),
    [t]
  );
  const themeContrastOptions = useMemo(
    () =>
      THEME_CONTRASTS.map((value) => ({
        value,
        label: t(`batch2_20.appearance.contrast.${value}` as const)
      })),
    [t]
  );
  const themeModeOptions = useMemo(
    () => [
      { value: "dark", label: t("screens4_6.settings.options.dark") },
      { value: "light", label: t("screens4_6.settings.options.light") }
    ],
    [t]
  );
  const timeFormatOptions = useMemo(
    () => [
      { value: "12h", label: t("screens4_6.settings.options.hour12") },
      { value: "24h", label: t("screens4_6.settings.options.hour24") }
    ],
    [t]
  );

  const rawSection = useSettingsPageStore((state) => state.section);
  const anchor = useSettingsPageStore((state) => state.anchor);
  const anchorRequestId = useSettingsPageStore(
    (state) => state.anchorRequestId
  );
  const setSection = useSettingsPageStore((state) => state.setSection);
  const clearAnchor = useSettingsPageStore((state) => state.clearAnchor);

  const hasCloudAccount = Boolean(isElectron && window.api?.cloudAccount);
  const hasVaults = Boolean(isElectron && window.api?.vaults);
  const hasSignedInDevices = !isLocalhost;
  const hasAccountSection = hasCloudAccount || hasVaults || hasSignedInDevices;

  const visibleDestinations = useMemo<readonly SettingsDestination[]>(
    () =>
      SETTINGS_DESTINATIONS.filter(
        (dest) => dest !== "account" || hasAccountSection
      ),
    [hasAccountSection]
  );

  const normalizedSection: SettingsDestination =
    (rawSection as SettingsSection) === "permissions" ? "agents" : rawSection;
  const effectiveSection: SettingsDestination =
    normalizedSection === "account" && !hasAccountSection
      ? "providers"
      : normalizedSection;

  const setSnapToGrid = useSettingsStore((state) => state.setSnapToGrid);
  const setGridSnap = useSettingsStore((state) => state.setGridSnap);
  const setConnectionSnap = useSettingsStore(
    (state) => state.setConnectionSnap
  );
  const setPanControls = useSettingsStore((state) => state.setPanControls);
  const setSelectionMode = useSettingsStore((state) => state.setSelectionMode);
  const setTimeFormat = useSettingsStore((state) => state.setTimeFormat);
  const setTextSize = useSettingsStore((state) => state.setTextSize);
  const setThemeContrast = useSettingsStore((state) => state.setThemeContrast);
  const setSelectNodesOnDrag = useSettingsStore(
    (state) => state.setSelectNodesOnDrag
  );
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const setSoundNotifications = useSettingsStore(
    (state) => state.setSoundNotifications
  );
  const setSystemNotifications = useSettingsStore(
    (state) => state.setSystemNotifications
  );
  const updateAutosaveSettings = useSettingsStore(
    (state) => state.updateAutosaveSettings
  );
  const updateSettings = useSettingsStore((state) => state.updateSettings);
  const settings = useSettingsStore((state) => state.settings);

  const [searchTerm, setSearchTerm] = useState("");
  const search = searchTerm.toLowerCase().trim();
  const generalMatches = useCallback(
    (keywords: string) => matchesSearch(keywords, search),
    [search]
  );

  // Subscribe to store data so the rail and search expansion mirror registry-driven groups.
  const remoteSettings = useRemoteSettingsStore((state) => state.settings);
  const secrets = useSecretsStore((state) => state.secrets);
  void secrets;

  const providerAdvancedGroups = useMemo(
    () =>
      getDisplayedSettingGroups(remoteSettings ?? []).filter((group) =>
        PROVIDER_ADVANCED_SECTION_IDS.has(group.id)
      ),
    [remoteSettings]
  );

  const integrationsPrimaryGroups = useMemo(
    () =>
      getDisplayedSettingGroups(
        remoteSettings ?? [],
        INTEGRATIONS_PRIMARY_EXCLUDED
      ),
    [remoteSettings]
  );

  const integrationsAdvancedGroups = useMemo(
    () =>
      getDisplayedSettingGroups(remoteSettings ?? []).filter((group) =>
        INTEGRATIONS_ADVANCED_ANCHORS.has(group.id)
      ),
    [remoteSettings]
  );

  const hasRentedGpus = !isCloudProfile();
  const hasIntegrationsAdvanced =
    hasRentedGpus || integrationsAdvancedGroups.length > 0;

  const [activeSection, setActiveSection] = useState("connected-providers");
  const [requestedAnchor, setRequestedAnchor] = useState<string | null>(null);
  const [generalAdvancedOpen, setGeneralAdvancedOpen] = useState(false);
  const [providersAdvancedOpen, setProvidersAdvancedOpen] = useState(false);
  const [integrationsAdvancedOpen, setIntegrationsAdvancedOpen] =
    useState(false);

  const generalAdvancedSearchMatch = matchesGeneralAdvancedSearch(search);
  const integrationsAdvancedSearchMatch = useMemo(() => {
    if (!search) {
      return false;
    }
    if (
      matchesIntegrationsAdvancedSearch(search, {
        includeRentedGpus: hasRentedGpus,
        includeRemoteAdvanced: integrationsAdvancedGroups.length > 0
      })
    ) {
      return true;
    }
    if (integrationsAdvancedGroups.length === 0) {
      return false;
    }
    return (remoteSettings ?? []).some(
      (setting) =>
        !setting.is_secret &&
        !INTEGRATIONS_NON_ADVANCED_GROUPS.has(setting.group.toLowerCase()) &&
        (setting.env_var.toLowerCase().includes(search) ||
          setting.group.toLowerCase().includes(search) ||
          setting.description.toLowerCase().includes(search))
    );
  }, [
    hasRentedGpus,
    integrationsAdvancedGroups.length,
    remoteSettings,
    search
  ]);

  const showGeneralAdvanced =
    generalAdvancedOpen || generalAdvancedSearchMatch;
  const showProvidersAdvanced = providersAdvancedOpen || search.length > 0;
  const showIntegrationsAdvanced =
    integrationsAdvancedOpen || integrationsAdvancedSearchMatch;

  // Section heading ids actually rendered and visible in the active panel.
  const [renderedHeadingIds, setRenderedHeadingIds] =
    useState<ReadonlySet<string> | null>(null);
  const skipScrollSpyUntilRef = useRef(0);
  const cancelActiveScrollRef = useRef<(() => void) | null>(null);
  const pendingAnchorRef = useRef<string | null>(anchor);
  pendingAnchorRef.current = anchor;

  const [, setSecretsUpdated] = useState(0);
  const settingsContentRef = useRef<HTMLDivElement | null>(null);
  const [closeBehavior, setCloseBehavior] = useState<
    "ask" | "quit" | "background"
  >("ask");
  const [autoUpdatesEnabled, setAutoUpdatesEnabled] = useState(false);
  const [updateChannel, setUpdateChannel] = useState<"latest" | "nightly">(
    "latest"
  );

  const desktopUpdateSettingsApi = useMemo(() => {
    // `isElectron`, `isCloudWindow()`, and `window.api` are static for the lifetime of the renderer session.
    if (!isElectron || isCloudWindow()) {
      return null;
    }

    const api = window.api?.settings;
    if (
      !api ||
      !isFunction(api.getAutoUpdates) ||
      !isFunction(api.setAutoUpdates) ||
      !isFunction(api.getUpdateChannel) ||
      !isFunction(api.setUpdateChannel)
    ) {
      return null;
    }

    const getAutoUpdates = api.getAutoUpdates;
    const setAutoUpdates = api.setAutoUpdates;
    const getUpdateChannel = api.getUpdateChannel;
    const setUpdateChannel = api.setUpdateChannel;

    return {
      getAutoUpdates: () => getAutoUpdates(),
      setAutoUpdates: (enabled: boolean) => setAutoUpdates(enabled),
      getUpdateChannel: () => getUpdateChannel(),
      setUpdateChannel: (channel: "latest" | "nightly") =>
        setUpdateChannel(channel)
    };
  }, []);
  const supportsDesktopUpdateSettings = desktopUpdateSettingsApi !== null;
  const desktopUpdates = useDesktopUpdateState();
  const showDesktopUpdates =
    isElectron && (supportsDesktopUpdateSettings || desktopUpdates.supported);
  const [restartingForUpdate, setRestartingForUpdate] = useState(false);

  const handleCheckForUpdates = useCallback(() => {
    void desktopUpdates.checkForUpdates();
  }, [desktopUpdates]);

  const handleRestartToUpdate = useCallback(() => {
    if (
      restartingForUpdate ||
      desktopUpdates.state?.status === "installing"
    ) {
      return;
    }
    setRestartingForUpdate(true);
    void desktopUpdates.restartAndInstall().finally(() => {
      setRestartingForUpdate(false);
    });
  }, [desktopUpdates, restartingForUpdate]);

  const handleOpenUpdateReleaseUrl = useCallback(() => {
    openExternalReleaseUrl(
      desktopUpdates.state?.releaseUrl ?? DESKTOP_RELEASES_URL
    );
  }, [desktopUpdates.state?.releaseUrl]);

  const desktopUpdateBugReport = useMemo(
    () =>
      desktopUpdates.state?.status === "error"
        ? buildUpdateBugReportContext(desktopUpdates.state)
        : null,
    [desktopUpdates.state]
  );

  const desktopUpdateStatusText = useMemo(() => {
    const updateState = desktopUpdates.state;
    if (!updateState) {
      return t("screens4_6.settings.updates.check.description");
    }
    switch (updateState.status) {
      case "checking":
        return t("screens4_6.settings.updates.check.checking");
      case "available":
        return updateState.downloading
          ? t("screens4_6.settings.updates.check.available", {
              version: updateState.version ?? ""
            })
          : t("screens4_6.settings.updates.check.availableNoDownload", {
              version: updateState.version ?? ""
            });
      case "downloading":
        return t("screens4_6.settings.updates.check.downloading", {
          version: updateState.version ?? ""
        });
      case "downloaded":
        return t("screens4_6.settings.updates.check.downloaded", {
          version: updateState.version ?? ""
        });
      case "installing":
        return updateState.version
          ? t("screens4_6.settings.updates.check.installing", {
              version: updateState.version
            })
          : t("screens4_6.settings.updates.check.installingGeneric");
      case "up-to-date":
        return t("screens4_6.settings.updates.check.upToDate", {
          version: updateState.currentVersion
        });
      case "unsupported":
        return t("screens4_6.settings.updates.check.unsupported");
      case "error":
      default:
        return updateState.currentVersion
          ? t("screens4_6.settings.updates.check.currentVersion", {
              version: updateState.currentVersion
            })
          : t("screens4_6.settings.updates.check.description");
    }
  }, [desktopUpdates.state, t]);

  // Load close behavior & desktop update preferences on mount (Electron only)
  useEffect(() => {
    if (isElectron && window.api?.settings?.getCloseBehavior) {
      window.api.settings
        .getCloseBehavior()
        .then((action: "ask" | "quit" | "background") => {
          setCloseBehavior(action);
        });
    }
    if (supportsDesktopUpdateSettings) {
      desktopUpdateSettingsApi
        .getAutoUpdates()
        .then(setAutoUpdatesEnabled)
        .catch((error: unknown) => {
          console.error("Failed to load desktop auto-update setting:", error);
        });
      desktopUpdateSettingsApi
        .getUpdateChannel()
        .then(setUpdateChannel)
        .catch((error: unknown) => {
          console.error("Failed to load desktop update channel:", error);
        });
    }
  }, [desktopUpdateSettingsApi, supportsDesktopUpdateSettings]);

  const handleCloseBehaviorChange = useCallback(
    (action: "ask" | "quit" | "background") => {
      setCloseBehavior(action);
      if (window.api?.settings?.setCloseBehavior) {
        window.api.settings.setCloseBehavior(action);
      }
    },
    []
  );

  const handleAutoUpdatesChange = useCallback(
    (checked: boolean) => {
      if (!supportsDesktopUpdateSettings) {
        return;
      }
      const previousValue = autoUpdatesEnabled;
      setAutoUpdatesEnabled(checked);
      void desktopUpdateSettingsApi
        .setAutoUpdates(checked)
        .catch((error: unknown) => {
          setAutoUpdatesEnabled(previousValue);
          console.error("Failed to update desktop auto-update setting:", error);
          addNotification({
            type: "error",
            alert: true,
            content: t("screens4_6.settings.errors.saveAutoUpdates")
          });
        });
    },
    [
      addNotification,
      autoUpdatesEnabled,
      desktopUpdateSettingsApi,
      supportsDesktopUpdateSettings,
      t
    ]
  );

  const handleUpdateChannelChange = useCallback(
    (value: string) => {
      if (!supportsDesktopUpdateSettings) {
        return;
      }
      const channel = value === "nightly" ? "nightly" : "latest";
      const previousChannel = updateChannel;
      setUpdateChannel(channel);
      void desktopUpdateSettingsApi
        .setUpdateChannel(channel)
        .catch((error: unknown) => {
          setUpdateChannel(previousChannel);
          console.error("Failed to update desktop update channel:", error);
          addNotification({
            type: "error",
            alert: true,
            content: t("screens4_6.settings.errors.saveUpdateChannel")
          });
        });
    },
    [
      addNotification,
      desktopUpdateSettingsApi,
      supportsDesktopUpdateSettings,
      updateChannel,
      t
    ]
  );

  // Subscribe to secrets store changes to refresh headings when providers change
  useEffect(() => {
    const unsubscribe = useSecretsStore.subscribe(() =>
      setSecretsUpdated((n) => n + 1)
    );
    return unsubscribe;
  }, []);

  const resetScrollTop = useCallback(() => {
    const container = settingsContentRef.current;
    if (!container) {
      return;
    }
    if (isFunction(container.scrollTo)) {
      container.scrollTo({ top: 0, behavior: "auto" });
    } else {
      container.scrollTop = 0;
    }
  }, []);

  const handleSectionChange = useCallback(
    (next: string) => {
      if (isSettingsDestination(next) || next === "permissions") {
        cancelActiveScrollRef.current?.();
        skipScrollSpyUntilRef.current = 0;
        setRequestedAnchor(null);
        setSection(next);
        resetScrollTop();
      }
    },
    [resetScrollTop, setSection]
  );

  // Reset scroll position whenever switching destinations without an anchor.
  useEffect(() => {
    if (pendingAnchorRef.current) {
      return;
    }
    setRequestedAnchor(null);
    resetScrollTop();
  }, [effectiveSection, resetScrollTop]);

  // Memoized handlers for settings controls to prevent re-renders
  const handleSelectNodesOnDragChange = useCallback(
    (checked: boolean) => {
      setSelectNodesOnDrag(checked);
    },
    [setSelectNodesOnDrag]
  );

  const handleSoundNotificationsChange = useCallback(
    (checked: boolean) => {
      setSoundNotifications(checked);
    },
    [setSoundNotifications]
  );

  const handleSystemNotificationsChange = useCallback(
    (checked: boolean) => {
      setSystemNotifications(checked);
    },
    [setSystemNotifications]
  );

  const handleSnapToGridChange = useCallback(
    (checked: boolean) => {
      setSnapToGrid(checked);
    },
    [setSnapToGrid]
  );

  const handleLargeRunThresholdChange = useCallback(
    (value: number) => {
      updateSettings({ largeRunThreshold: value });
    },
    [updateSettings]
  );

  const handleAudioBufferMsChange = useCallback(
    (value: number) => {
      updateSettings({ audioBufferMs: value });
    },
    [updateSettings]
  );

  const handlePanControlsChange = useCallback(
    (value: string) => {
      setPanControls(value);
    },
    [setPanControls]
  );

  const handleSelectionModeChange = useCallback(
    (value: string) => {
      setSelectionMode(value);
    },
    [setSelectionMode]
  );

  const {
    mode: themeMode,
    systemMode,
    setMode: setThemeMode
  } = useColorScheme();
  const resolvedThemeMode = themeMode === "system" ? systemMode : themeMode;
  const handleThemeModeChange = useCallback(
    (value: string) => {
      setThemeMode(value === "light" ? "light" : "dark");
    },
    [setThemeMode]
  );
  const handleTextSizeChange = useCallback(
    (value: string) => {
      setTextSize(isTextSize(value) ? value : DEFAULT_TEXT_SIZE);
    },
    [setTextSize]
  );
  const handleThemeContrastChange = useCallback(
    (value: string) => {
      setThemeContrast(
        isThemeContrast(value) ? value : DEFAULT_THEME_CONTRAST
      );
    },
    [setThemeContrast]
  );
  const handleTimeFormatChange = useCallback(
    (value: string) => {
      setTimeFormat(value === "12h" ? "12h" : "24h");
    },
    [setTimeFormat]
  );

  const copyAuthToken = async () => {
    const accessToken = session?.access_token;
    if (accessToken) {
      try {
        await navigator.clipboard.writeText(accessToken);
        addNotification({
          type: "info",
          alert: true,
          content: t("screens4_6.settings.notifications.tokenCopied")
        });
      } catch (error) {
        console.error("Failed to copy to clipboard:", error);
        addNotification({
          type: "error",
          alert: true,
          content: t("screens4_6.settings.errors.copyToken")
        });
      }
    }
  };

  const scrollContainerToHeading = useCallback((sectionId: string): boolean => {
    const container = settingsContentRef.current;
    if (!container) {
      return false;
    }

    const activePanel = container.querySelector<HTMLElement>(
      ".tab-panel:not([hidden])"
    );
    const safeId =
      typeof CSS !== "undefined" && isFunction(CSS.escape)
        ? CSS.escape(sectionId)
        : sectionId;
    const target =
      activePanel?.querySelector<HTMLElement>(`#${safeId}`) ??
      container.querySelector<HTMLElement>(`#${safeId}`);

    if (!target) {
      return false;
    }

    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const topOffset = 20;
    const top = Math.max(
      container.scrollTop + targetRect.top - containerRect.top - topOffset,
      0
    );

    if (isFunction(container.scrollTo)) {
      container.scrollTo({ top, behavior: "auto" });
    } else {
      container.scrollTop = top;
    }
    return true;
  }, []);

  const scrollToSection = useCallback(
    (sectionId: string) => {
      cancelActiveScrollRef.current?.();
      cancelActiveScrollRef.current = null;

      setActiveSection(sectionId);
      setRequestedAnchor(sectionId);

      // Open any owning collapsed fold before scrolling so the heading mounts.
      let opensFold = false;
      if (GENERAL_ADVANCED_ANCHORS.has(sectionId) && !showGeneralAdvanced) {
        setGeneralAdvancedOpen(true);
        opensFold = true;
      }
      if (
        PROVIDER_ADVANCED_SECTION_IDS.has(sectionId) &&
        !showProvidersAdvanced
      ) {
        setProvidersAdvancedOpen(true);
        opensFold = true;
      }
      if (
        INTEGRATIONS_ADVANCED_ANCHORS.has(sectionId) &&
        !showIntegrationsAdvanced
      ) {
        setIntegrationsAdvancedOpen(true);
        opensFold = true;
      }
      if (sectionId === "default-models") {
        opensFold = true;
      }

      const lockMs = opensFold ? 1000 : 700;
      skipScrollSpyUntilRef.current = Date.now() + lockMs;

      let cancelled = false;
      let timerId: number | null = null;
      let rafId: number | null = null;
      let settleTimerId: number | null = null;
      let observer: ResizeObserver | null = null;
      let observedContainer: HTMLDivElement | null = null;

      const cleanup = () => {
        if (cancelled) {
          return;
        }
        cancelled = true;
        if (timerId !== null) {
          window.clearTimeout(timerId);
        }
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
        }
        if (settleTimerId !== null) {
          window.clearTimeout(settleTimerId);
        }
        observer?.disconnect();
        if (observedContainer) {
          observedContainer.removeEventListener("wheel", cleanup);
          observedContainer.removeEventListener("touchstart", cleanup);
          observedContainer.removeEventListener("pointerdown", cleanup);
        }
        if (cancelActiveScrollRef.current === cleanup) {
          cancelActiveScrollRef.current = null;
        }
      };
      cancelActiveScrollRef.current = cleanup;

      const align = () => {
        if (cancelled) {
          return;
        }
        scrollContainerToHeading(sectionId);
      };

      const startScroll = () => {
        if (cancelled) {
          return;
        }
        align();
        const activeContainer = settingsContentRef.current;
        const activePanelContent = activeContainer?.querySelector<HTMLElement>(
          ".tab-panel:not([hidden]) .tab-panel-content"
        );
        // Re-align while async sections above the target expand (e.g.
        // RemoteSettings / WorkersPanel / ToolPermissions). Stop as soon as
        // the user scrolls manually.
        if (
          activeContainer &&
          activePanelContent &&
          typeof ResizeObserver !== "undefined"
        ) {
          observedContainer = activeContainer;
          activeContainer.addEventListener("wheel", cleanup, { passive: true });
          activeContainer.addEventListener("touchstart", cleanup, {
            passive: true
          });
          activeContainer.addEventListener("pointerdown", cleanup, {
            passive: true
          });
          observer = new ResizeObserver(align);
          observer.observe(activePanelContent);
          settleTimerId = window.setTimeout(cleanup, lockMs);
        } else {
          cleanup();
        }
      };

      if (opensFold) {
        timerId = window.setTimeout(startScroll, 350);
      } else {
        rafId = window.requestAnimationFrame(startScroll);
      }
    },
    [
      scrollContainerToHeading,
      showGeneralAdvanced,
      showIntegrationsAdvanced,
      showProvidersAdvanced
    ]
  );

  useEffect(() => () => cancelActiveScrollRef.current?.(), []);

  useEffect(() => {
    if (!anchor) {
      return;
    }
    if (searchTerm !== "") {
      setSearchTerm("");
      return;
    }
    const targetAnchor = anchor;
    clearAnchor();
    scrollToSection(targetAnchor);
  }, [anchor, anchorRequestId, searchTerm, clearAnchor, scrollToSection]);

  const rawItemsByDestination = useMemo<
    Record<SettingsDestination, SidebarItem[]>
  >(() => {
    const hasSystemInfo = Boolean(
      isElectron && window.api?.settings?.getSystemInfo
    );
    const aboutItems = getAboutSidebarSections({
      hasSystemInfo,
      includeUpdates: showDesktopUpdates
    }).flatMap((group) => group.items);

    const generalAdvancedItems: SidebarItem[] = showGeneralAdvanced
      ? [
          { id: "editor", label: "Editor" },
          { id: "canvas-navigation", label: "Canvas & navigation" },
          { id: "execution", label: "Execution" }
        ]
      : [
          {
            id: "general-advanced",
            label: t("screens4_6.settings.sections.advanced")
          }
        ];

    const integrationsAdvancedItems: SidebarItem[] = hasIntegrationsAdvanced
      ? showIntegrationsAdvanced
        ? [
            ...(hasRentedGpus
              ? [{ id: "rented-gpus", label: "Rented GPUs" }]
              : []),
            ...integrationsAdvancedGroups
          ]
        : [
            {
              id: "integrations-advanced",
              label: t("screens4_6.settings.sections.advanced")
            }
          ]
      : [];

    return {
      providers: [
        { id: "connected-providers", label: "Connected providers" },
        { id: "default-models", label: "Default models" },
        { id: "on-this-computer", label: "On this computer" },
        { id: "local-model-servers", label: "Local model servers" },
        { id: "provider-catalog", label: "Provider catalog" },
        ...(showProvidersAdvanced
          ? [
              { id: "custom-providers", label: "Custom endpoints" },
              ...providerAdvancedGroups
            ]
          : [
              {
                id: "providers-advanced",
                label: t("screens4_6.settings.sections.advanced")
              }
            ])
      ],
      general: [
        { id: "appearance", label: "Appearance" },
        { id: "notifications", label: "Notifications" },
        { id: "autosave", label: "Autosave & version history" },
        ...(isElectron
          ? [{ id: "close-behavior", label: "Window behavior" }]
          : []),
        { id: "storage-history", label: "Storage & history" },
        ...generalAdvancedItems
      ],
      agents: [
        { id: "tool-permissions", label: "Tool permissions" },
        ...(isLocalhost
          ? [
              { id: "mcp-integration", label: "MCP integration" },
              { id: "agent-access", label: "Agent access" },
              { id: "external-mcp-servers", label: "External MCP servers" }
            ]
          : []),
        ...(session?.access_token && !isLocalhost
          ? [{ id: "nodetool-api-token", label: "Nodetool API" }]
          : [])
      ],
      integrations: [
        { id: "connected-accounts", label: "Connected accounts" },
        ...integrationsPrimaryGroups,
        ...(isLocalhost
          ? [{ id: "browser-extension", label: "Browser extension" }]
          : []),
        ...(!isCloudProfile() ? [{ id: "folders", label: "Folders" }] : []),
        ...integrationsAdvancedItems
      ],
      account: [
        ...(hasCloudAccount
          ? [{ id: "cloud-account", label: "Cloud account" }]
          : []),
        ...(hasVaults ? [{ id: "vaults", label: "Vaults" }] : []),
        ...(hasSignedInDevices
          ? [{ id: "signed-in-devices", label: "Signed-in devices" }]
          : [])
      ],
      privacy: [
        ...(session
          ? [{ id: "marketing-emails", label: "Marketing emails" }]
          : []),
        { id: "product-analytics", label: "Product analytics" },
        { id: "what-is-collected", label: "What is collected" },
        { id: "diagnostics", label: "Diagnostics" },
        { id: "recent-events", label: "Recent events" }
      ],
      about: aboutItems
    };
  }, [
    hasCloudAccount,
    hasIntegrationsAdvanced,
    hasRentedGpus,
    hasSignedInDevices,
    hasVaults,
    integrationsAdvancedGroups,
    integrationsPrimaryGroups,
    providerAdvancedGroups,
    session,
    showDesktopUpdates,
    showGeneralAdvanced,
    showIntegrationsAdvanced,
    showProvidersAdvanced,
    t
  ]);

  const activeRawItems = rawItemsByDestination[effectiveSection];
  const activeRawItemIdsRef = useRef<ReadonlySet<string>>(new Set());
  activeRawItemIdsRef.current = new Set(activeRawItems.map((item) => item.id));

  const isCollapsedFoldAnchor = useCallback(
    (id: string): boolean =>
      (effectiveSection === "general" &&
        GENERAL_ADVANCED_ANCHORS.has(id) &&
        !showGeneralAdvanced) ||
      (effectiveSection === "providers" &&
        PROVIDER_ADVANCED_SECTION_IDS.has(id) &&
        !showProvidersAdvanced) ||
      (effectiveSection === "integrations" &&
        INTEGRATIONS_ADVANCED_ANCHORS.has(id) &&
        !showIntegrationsAdvanced),
    [
      effectiveSection,
      showGeneralAdvanced,
      showIntegrationsAdvanced,
      showProvidersAdvanced
    ]
  );

  const visibleActiveItems = useMemo(() => {
    if (search) {
      if (!renderedHeadingIds) {
        return [];
      }
      return activeRawItems.filter((item) => renderedHeadingIds.has(item.id));
    }
    if (!renderedHeadingIds || renderedHeadingIds.size === 0) {
      return activeRawItems;
    }
    return activeRawItems.filter(
      (item) =>
        renderedHeadingIds.has(item.id) || isCollapsedFoldAnchor(item.id)
    );
  }, [activeRawItems, isCollapsedFoldAnchor, renderedHeadingIds, search]);

  // Deterministic scroll-spy & live DOM heading discovery across all destinations.
  useEffect(() => {
    const container = settingsContentRef.current;
    if (!container) {
      return;
    }
    const panel = container.querySelector<HTMLElement>(
      ".tab-panel:not([hidden])"
    );
    if (!panel) {
      return;
    }

    const collectVisibleHeadings = (): HTMLElement[] =>
      [...panel.querySelectorAll<HTMLElement>(".settings-heading[id]")].filter(
        (heading) => isRendered(heading)
      );

    const syncActiveHeading = (headings: HTMLElement[]) => {
      if (
        pendingAnchorRef.current ||
        Date.now() < skipScrollSpyUntilRef.current
      ) {
        return;
      }
      const allowedIds = activeRawItemIdsRef.current;
      const railHeadings = headings.filter((heading) =>
        allowedIds.has(heading.id)
      );
      if (railHeadings.length === 0) {
        return;
      }

      const containerRect = container.getBoundingClientRect();
      const threshold = containerRect.top + 80;
      const atBottom =
        container.scrollHeight > container.clientHeight + 24 &&
        container.scrollTop + container.clientHeight >=
          container.scrollHeight - 24;

      if (atBottom) {
        const lastInView = [...railHeadings]
          .reverse()
          .find(
            (heading) =>
              heading.getBoundingClientRect().top <= containerRect.bottom
          );
        if (lastInView) {
          setActiveSection(lastInView.id);
          return;
        }
      }

      let currentId = railHeadings[0].id;
      for (const heading of railHeadings) {
        if (heading.getBoundingClientRect().top <= threshold) {
          currentId = heading.id;
        } else {
          break;
        }
      }
      setActiveSection(currentId);
    };

    const refresh = () => {
      const headings = collectVisibleHeadings();
      const ids = headings.map((heading) => heading.id);
      setRenderedHeadingIds((prev) =>
        sameIds(prev, ids) ? prev : new Set(ids)
      );
      syncActiveHeading(headings);
    };

    refresh();

    let scrollRafId: number | null = null;
    const handleScroll = () => {
      if (scrollRafId !== null) {
        return;
      }
      scrollRafId = window.requestAnimationFrame(() => {
        scrollRafId = null;
        syncActiveHeading(collectVisibleHeadings());
      });
    };

    container.addEventListener("scroll", handleScroll, { passive: true });

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        refresh();
      });
      mutationObserver.observe(panel, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["id", "class", "hidden", "style"]
      });
    }

    return () => {
      container.removeEventListener("scroll", handleScroll);
      if (scrollRafId !== null) {
        window.cancelAnimationFrame(scrollRafId);
      }
      mutationObserver?.disconnect();
    };
  }, [
    effectiveSection,
    search,
    remoteSettings,
    showGeneralAdvanced,
    showProvidersAdvanced,
    showIntegrationsAdvanced
  ]);

  const getDestinationLabel = useCallback(
    (dest: SettingsDestination): string => {
      const meta = DESTINATION_META[dest];
      return t(meta.labelKey, { defaultValue: meta.defaultLabel });
    },
    [t]
  );

  const getDestinationIntro = useCallback(
    (dest: SettingsDestination): string => {
      if (dest === "about" && !showDesktopUpdates) {
        return t("screens4_6.settings.intros.aboutBrowser", {
          defaultValue:
            "Check your version, copy system details for support, or open NodeTool links."
        });
      }
      const meta = DESTINATION_META[dest];
      return t(meta.introKey, { defaultValue: meta.defaultIntro });
    },
    [showDesktopUpdates, t]
  );

  const developerGroupLabel = t(
    "screens4_6.settings.sidebar.groups.developer",
    { defaultValue: "Developer" }
  );

  const sidebarDestinations = useMemo<SidebarDestination[]>(
    () =>
      visibleDestinations.map((dest) => {
        const destination: SidebarDestination = {
          id: dest,
          label: getDestinationLabel(dest),
          items: dest === effectiveSection ? visibleActiveItems : []
        };
        if (dest === "agents") {
          destination.group = developerGroupLabel;
        }
        return destination;
      }),
    [
      developerGroupLabel,
      effectiveSection,
      getDestinationLabel,
      visibleActiveItems,
      visibleDestinations
    ]
  );

  const mobileDestinationOptions = useMemo(
    () => [
      ...visibleDestinations
        .filter((dest) => dest !== "agents")
        .map((dest) => ({
          value: dest,
          label: getDestinationLabel(dest)
        })),
      ...visibleDestinations
        .filter((dest) => dest === "agents")
        .map((dest) => ({
          value: dest,
          label: getDestinationLabel(dest)
        }))
    ],
    [getDestinationLabel, visibleDestinations]
  );

  const isCloud = isCloudProfile();
  const cloudRunwayOAuth = useOAuthConnection(isCloud ? "runway" : null);
  const cloudPikaOAuth = useOAuthConnection(isCloud ? "pika" : null);
  const cloudSunoOAuth = useOAuthConnection(isCloud ? "suno" : null);
  const connectedExcludedProviderKeys = useMemo(() => {
    if (!isCloud) return [];
    const presentByOAuth: Partial<Record<OAuthProvider, boolean>> = {
      runway:
        cloudRunwayOAuth.isConnected || Boolean(cloudRunwayOAuth.needsReauth),
      pika: cloudPikaOAuth.isConnected || Boolean(cloudPikaOAuth.needsReauth),
      suno: cloudSunoOAuth.isConnected || Boolean(cloudSunoOAuth.needsReauth)
    };
    return CLOUD_EXCLUDED_OAUTH_META.filter(
      (meta) => presentByOAuth[meta.oauth] === true
    ).map((meta) => meta.key);
  }, [
    isCloud,
    cloudRunwayOAuth.isConnected,
    cloudRunwayOAuth.needsReauth,
    cloudPikaOAuth.isConnected,
    cloudPikaOAuth.needsReauth,
    cloudSunoOAuth.isConnected,
    cloudSunoOAuth.needsReauth
  ]);

  const settingsSearchOptions = useMemo(
    () => ({
      includeDesktopUpdateSettings: supportsDesktopUpdateSettings,
      includeDesktopUpdateCheck: desktopUpdates.supported,
      visibleDestinations,
      connectedExcludedProviderKeys
    }),
    [
      connectedExcludedProviderKeys,
      desktopUpdates.supported,
      supportsDesktopUpdateSettings,
      visibleDestinations
    ]
  );
  const matchingOtherTabs = otherMatchingTabs(
    effectiveSection,
    searchTerm,
    settingsSearchOptions
  );
  const currentTabHasMatches = tabHasMatches(
    effectiveSection,
    searchTerm,
    settingsSearchOptions
  );

  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));

  return (
    <FlexColumn
      className={`settings-page${isMobile ? " settings-page--mobile" : ""}`}
      sx={{
        flex: 1,
        minHeight: 0,
        backgroundColor: theme.vars.palette.background.default
      }}
    >
      <Box css={settingsStyles(theme)} sx={{ flex: 1, minHeight: 0 }}>
        <div className="settings-menu">
          {isMobile && (
            <div className="settings-mobile-nav">
              <div className="settings-mobile-nav__row">
                <SelectField
                  label={t("screens4_6.settings.sidebar.ariaLabel")}
                  value={effectiveSection}
                  onChange={handleSectionChange}
                  options={mobileDestinationOptions}
                  size="small"
                />
                <DocsHelpLink
                  topic={settingsDocsTopic(effectiveSection)}
                  label={t(
                    effectiveSection === "providers"
                      ? "screens4_6.settings.docs.modelsAndProviders"
                      : "screens4_6.settings.docs.configuration"
                  )}
                />
              </div>
              <SearchInput
                placeholder={t("screens4_6.settings.searchPlaceholder")}
                value={searchTerm}
                onChange={setSearchTerm}
                size="small"
                fullWidth
                showClear
                ariaLabel={t("screens4_6.settings.searchLabel")}
              />
            </div>
          )}

          <div className="settings-container">
            {!isMobile && (
              <div className="settings-rail">
                <div className="settings-rail-header">
                  <SearchInput
                    placeholder={t("screens4_6.settings.searchPlaceholder")}
                    value={searchTerm}
                    onChange={setSearchTerm}
                    size="small"
                    fullWidth
                    showClear
                    ariaLabel={t("screens4_6.settings.searchLabel")}
                  />
                  <DocsHelpLink
                    topic={settingsDocsTopic(effectiveSection)}
                    label={t(
                      effectiveSection === "providers"
                        ? "screens4_6.settings.docs.modelsAndProviders"
                        : "screens4_6.settings.docs.configuration"
                    )}
                  />
                </div>
                <SettingsSidebar
                  activeSection={activeSection}
                  destinations={sidebarDestinations}
                  activeDestination={effectiveSection}
                  onDestinationClick={handleSectionChange}
                  onSectionClick={scrollToSection}
                />
              </div>
            )}

            <div className="settings-content" ref={settingsContentRef}>
              {search && (
                <div
                  className="settings-search-alts"
                  role="status"
                  aria-live="polite"
                >
                  {!currentTabHasMatches && (
                    <Caption>
                      {t("screens4_6.settings.noMatchesInTab", {
                        tab: getDestinationLabel(effectiveSection)
                      })}
                    </Caption>
                  )}
                  {matchingOtherTabs.length > 0 && (
                    <>
                      <Caption>
                        {currentTabHasMatches
                          ? t("screens4_6.settings.alsoIn")
                          : t("screens4_6.settings.see")}
                      </Caption>
                      {matchingOtherTabs.map((tab) => (
                        <TextLink
                          key={tab}
                          asButton
                          onClick={() => handleSectionChange(tab)}
                        >
                          {getDestinationLabel(tab)}
                        </TextLink>
                      ))}
                    </>
                  )}
                </div>
              )}

              {/* 1. Models & providers */}
              <TabPanel section="providers" current={effectiveSection} wide>
                <DestinationHeader
                  title={getDestinationLabel("providers")}
                  intro={getDestinationIntro("providers")}
                />
                <div className="settings-destination-body providers-settings">
                  <APIKeysTabContent
                    searchTerm={searchTerm}
                    activeAnchor={requestedAnchor}
                    showCustomProviders={false}
                    connectedExcludedProviderKeys={connectedExcludedProviderKeys}
                  />
                  <CollapsibleSection
                    className="settings-advanced"
                    title={
                      <Text size="big" component="h2" id="providers-advanced">
                        {t("screens4_6.settings.sections.advanced")}
                      </Text>
                    }
                    open={showProvidersAdvanced}
                    onToggle={setProvidersAdvancedOpen}
                  >
                    <FlexColumn gap={SPACING.xl}>
                      <CustomProvidersSection searchTerm={search} />
                      {providerAdvancedGroups.length > 0 && (
                        <RemoteSettingsMenuComponent
                          search={searchTerm}
                          only={PROVIDER_ADVANCED_SECTIONS}
                        />
                      )}
                    </FlexColumn>
                  </CollapsibleSection>
                  <Box sx={{ marginTop: theme.spacing(SPACING.xxl) }}>
                    <SecurityNotice />
                  </Box>
                </div>
              </TabPanel>

              {/* 2. General */}
              <TabPanel section="general" current={effectiveSection}>
                <DestinationHeader
                  title={getDestinationLabel("general")}
                  intro={getDestinationIntro("general")}
                />
                <div className="settings-destination-body general-settings">
                  <div className="settings-section">
                    <Text
                      size="big"
                      id="appearance"
                      className="settings-heading"
                    >
                      {t("screens4_6.settings.sections.appearance")}
                    </Text>
                    <SearchItem
                      search={search}
                      keywords="language English Chinese 简体中文 语言 appearance"
                    >
                      <LanguageSetting />
                    </SearchItem>
                    {resolvedThemeMode && (
                      <SearchItem
                        search={search}
                        keywords="appearance theme dark light mode colors contrast readability"
                      >
                        <SelectField
                          label={t(
                            "screens4_6.settings.appearance.theme.label"
                          )}
                          value={resolvedThemeMode}
                          onChange={handleThemeModeChange}
                          options={themeModeOptions}
                          description={t(
                            "screens4_6.settings.appearance.theme.description"
                          )}
                        />
                      </SearchItem>
                    )}
                    <SearchItem
                      search={search}
                      keywords="appearance theme contrast soft dim dimmed brightness background colors readability eye strain"
                    >
                      <SelectField
                        label={t(
                          "screens4_6.settings.appearance.contrast.label"
                        )}
                        value={settings.themeContrast}
                        onChange={handleThemeContrastChange}
                        options={themeContrastOptions}
                        description={t(
                          "screens4_6.settings.appearance.contrast.description"
                        )}
                      />
                    </SearchItem>
                    <SearchItem
                      search={search}
                      keywords="appearance text size font size zoom larger smaller bigger readability accessibility"
                    >
                      <SelectField
                        label={t(
                          "screens4_6.settings.appearance.textSize.label"
                        )}
                        value={settings.textSize}
                        onChange={handleTextSizeChange}
                        options={textSizeOptions}
                        description={t(
                          "screens4_6.settings.appearance.textSize.description"
                        )}
                      />
                    </SearchItem>
                    <SearchItem
                      search={search}
                      keywords="appearance time format 12h 24h"
                    >
                      <SelectField
                        label={t(
                          "screens4_6.settings.appearance.timeFormat.label"
                        )}
                        value={settings.timeFormat}
                        onChange={handleTimeFormatChange}
                        options={timeFormatOptions}
                        description={t(
                          "screens4_6.settings.appearance.timeFormat.description"
                        )}
                      />
                    </SearchItem>
                  </div>

                  <div className="settings-section">
                    <Text
                      size="big"
                      id="notifications"
                      className="settings-heading"
                    >
                      {t("screens4_6.settings.sections.notifications")}
                    </Text>
                    {isElectron && (
                      <SearchItem
                        search={search}
                        keywords="editor workspace sound notifications beep"
                      >
                        <LabeledSwitch
                          label={t(
                            "screens4_6.settings.editor.soundNotifications.label"
                          )}
                          checked={!!settings.soundNotifications}
                          onChange={handleSoundNotificationsChange}
                          description={t(
                            "screens4_6.settings.editor.soundNotifications.description"
                          )}
                        />
                      </SearchItem>
                    )}
                    <SearchItem
                      search={search}
                      keywords="editor workspace desktop system notifications alerts"
                    >
                      <LabeledSwitch
                        label={t(
                          "screens4_6.settings.editor.systemNotifications.label"
                        )}
                        checked={!!settings.systemNotifications}
                        onChange={handleSystemNotificationsChange}
                        description={t(
                          "screens4_6.settings.editor.systemNotifications.description"
                        )}
                      />
                    </SearchItem>
                  </div>

                  <div className="settings-section">
                    <Text size="big" id="autosave" className="settings-heading">
                      {t("screens4_6.settings.sections.autosave")}
                    </Text>
                    <SearchItem
                      search={search}
                      keywords="autosave version history enable"
                    >
                      <LabeledSwitch
                        label={t("screens4_6.settings.autosave.enabled.label")}
                        checked={settings.autosave?.enabled ?? true}
                        onChange={(checked) =>
                          updateAutosaveSettings({ enabled: checked })
                        }
                        description={t(
                          "screens4_6.settings.autosave.enabled.description"
                        )}
                      />
                    </SearchItem>

                    <SearchItem
                      search={search}
                      keywords="autosave version history interval minutes"
                    >
                      <SelectField
                        label={t(
                          "screens4_6.settings.autosave.interval.label"
                        )}
                        value={settings.autosave?.intervalMinutes ?? 10}
                        onChange={(v) =>
                          updateAutosaveSettings({
                            intervalMinutes: Number(v)
                          })
                        }
                        options={autosaveIntervalOptions}
                        disabled={!settings.autosave?.enabled}
                        description={t(
                          "screens4_6.settings.autosave.interval.description"
                        )}
                      />
                    </SearchItem>

                    <SearchItem
                      search={search}
                      keywords="autosave version history save before running checkpoint"
                    >
                      <LabeledSwitch
                        label={t(
                          "screens4_6.settings.autosave.saveBeforeRun.label"
                        )}
                        checked={settings.autosave?.saveBeforeRun ?? true}
                        onChange={(checked) =>
                          updateAutosaveSettings({
                            saveBeforeRun: checked
                          })
                        }
                        description={t(
                          "screens4_6.settings.autosave.saveBeforeRun.description"
                        )}
                      />
                    </SearchItem>

                    <SearchItem
                      search={search}
                      keywords="autosave version history save on window close"
                    >
                      <LabeledSwitch
                        label={t(
                          "screens4_6.settings.autosave.saveOnClose.label"
                        )}
                        checked={settings.autosave?.saveOnClose ?? true}
                        onChange={(checked) =>
                          updateAutosaveSettings({
                            saveOnClose: checked
                          })
                        }
                        description={t(
                          "screens4_6.settings.autosave.saveOnClose.description"
                        )}
                      />
                    </SearchItem>
                  </div>

                  {isElectron && (
                    <div className="settings-section">
                      <Text
                        size="big"
                        id="close-behavior"
                        className="settings-heading"
                      >
                        {t("screens4_6.settings.sections.windowBehavior", {
                          defaultValue: "Window behavior"
                        })}
                      </Text>
                      <SearchItem
                        search={search}
                        keywords="editor workspace on close behavior quit background tray window behavior"
                      >
                        <SelectField
                          label={t(
                            "screens4_6.settings.updates.closeBehavior.label"
                          )}
                          value={closeBehavior}
                          onChange={(v) =>
                            handleCloseBehaviorChange(
                              v as "ask" | "quit" | "background"
                            )
                          }
                          options={closeBehaviorOptions}
                          description={t(
                            "screens4_6.settings.updates.closeBehavior.description"
                          )}
                        />
                      </SearchItem>
                    </div>
                  )}

                  {generalMatches(
                    "autosave version history storage database cleanup limits runs compact"
                  ) && (
                    <div className="settings-section settings-section--custom">
                      <Text
                        size="big"
                        id="storage-history"
                        className="settings-heading"
                      >
                        {t("screens4_6.settings.sections.storageHistory", {
                          defaultValue: "Storage & history"
                        })}
                      </Text>
                      <StorageHistorySettings />
                    </div>
                  )}

                  <CollapsibleSection
                    className="settings-advanced"
                    title={
                      <Text size="big" component="h2" id="general-advanced">
                        {t("screens4_6.settings.sections.advanced")}
                      </Text>
                    }
                    open={showGeneralAdvanced}
                    onToggle={setGeneralAdvancedOpen}
                  >
                    <div className="settings-section">
                      <Text size="big" id="editor" className="settings-heading">
                        {t("i18n-next115.settings.editorHeading")}
                      </Text>
                      <SearchItem
                        search={search}
                        keywords="editor workspace select nodes on drag selection"
                      >
                        <LabeledSwitch
                          label={t(
                            "screens4_6.settings.editor.selectNodesOnDrag.label"
                          )}
                          checked={!!settings.selectNodesOnDrag}
                          onChange={handleSelectNodesOnDragChange}
                          description={t(
                            "screens4_6.settings.editor.selectNodesOnDrag.description"
                          )}
                        />
                      </SearchItem>
                    </div>

                    <div className="settings-section">
                      <Text
                        size="big"
                        id="canvas-navigation"
                        className="settings-heading"
                      >
                        {t("screens4_6.settings.sections.canvasNavigation")}
                      </Text>
                      <SearchItem
                        search={search}
                        keywords="canvas navigation pan controls mouse select left click drag"
                      >
                        <SelectField
                          label={t(
                            "screens4_6.settings.canvasNavigation.leftClickDrag.label"
                          )}
                          value={settings.panControls}
                          onChange={handlePanControlsChange}
                          options={panControlsOptions}
                          description={t(
                            "screens4_6.settings.canvasNavigation.leftClickDrag.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="canvas navigation node selection mode full partial"
                      >
                        <SelectField
                          label={t(
                            "screens4_6.settings.canvasNavigation.selectionMode.label"
                          )}
                          value={settings.selectionMode}
                          onChange={handleSelectionModeChange}
                          options={selectionModeOptions}
                          description={t(
                            "screens4_6.settings.canvasNavigation.selectionMode.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="canvas navigation grid snap align nodes"
                      >
                        <LabeledSwitch
                          label={t(
                            "screens4_6.settings.canvasNavigation.snapToGrid.label"
                          )}
                          checked={!!settings.snapToGrid}
                          onChange={handleSnapToGridChange}
                          description={t(
                            "screens4_6.settings.canvasNavigation.snapToGrid.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="canvas navigation grid snap precision"
                      >
                        <NumberSetting
                          id="grid-snap-input"
                          label={t(
                            "screens4_6.settings.canvasNavigation.gridSnapPrecision.label"
                          )}
                          value={settings.gridSnap}
                          onCommit={setGridSnap}
                          min={1}
                          max={100}
                          fallback={25}
                          disabled={!settings.snapToGrid}
                          description={t(
                            "screens4_6.settings.canvasNavigation.gridSnapPrecision.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="canvas navigation connection snap range"
                      >
                        <NumberSetting
                          id="connection-snap-input"
                          label={t(
                            "screens4_6.settings.canvasNavigation.connectionSnapRange.label"
                          )}
                          value={settings.connectionSnap}
                          onCommit={setConnectionSnap}
                          min={5}
                          max={30}
                          fallback={20}
                          description={t(
                            "screens4_6.settings.canvasNavigation.connectionSnapRange.description"
                          )}
                        />
                      </SearchItem>
                    </div>

                    <div className="settings-section">
                      <Text
                        size="big"
                        id="execution"
                        className="settings-heading"
                      >
                        {t("screens4_6.settings.sections.execution")}
                      </Text>
                      <SearchItem
                        search={search}
                        keywords="execution warn before large runs confirmation"
                      >
                        <LabeledSwitch
                          label={t(
                            "screens4_6.settings.execution.warnLargeRuns.label"
                          )}
                          checked={settings.confirmLargeRun ?? true}
                          onChange={(checked) =>
                            updateSettings({ confirmLargeRun: checked })
                          }
                          description={t(
                            "screens4_6.settings.execution.warnLargeRuns.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="execution large-run threshold"
                      >
                        <NumberSetting
                          id="large-run-threshold-input"
                          label={t(
                            "screens4_6.settings.execution.largeRunThreshold.label"
                          )}
                          value={settings.largeRunThreshold ?? 5}
                          onCommit={handleLargeRunThresholdChange}
                          min={1}
                          max={100}
                          fallback={5}
                          disabled={!(settings.confirmLargeRun ?? true)}
                          description={t(
                            "screens4_6.settings.execution.largeRunThreshold.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="audio buffer latency realtime synth playback dropout"
                      >
                        <NumberSetting
                          id="audio-buffer-ms-input"
                          label={t(
                            "screens4_6.settings.execution.audioBuffer.label"
                          )}
                          value={settings.audioBufferMs ?? 100}
                          onCommit={handleAudioBufferMsChange}
                          min={20}
                          max={1000}
                          step={10}
                          fallback={100}
                          description={t(
                            "screens4_6.settings.execution.audioBuffer.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="timeline preview video decoder webcodecs frame exact"
                      >
                        <LabeledSwitch
                          label={t(
                            "screens4_6.settings.execution.webCodecs.label"
                          )}
                          checked={
                            settings.timelinePreviewDecoder === "webcodecs"
                          }
                          onChange={(checked) =>
                            updateSettings({
                              timelinePreviewDecoder: checked
                                ? "webcodecs"
                                : "element"
                            })
                          }
                          description={t(
                            "screens4_6.settings.execution.webCodecs.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="execution max concurrent jobs runs queue concurrency parallel"
                      >
                        <ServerNumberSetting
                          envVar="MAX_CONCURRENT_JOBS"
                          label={t(
                            "screens4_6.settings.execution.maxConcurrentRuns.label"
                          )}
                          defaultValue={4}
                          min={1}
                          max={64}
                          description={t(
                            "screens4_6.settings.execution.maxConcurrentRuns.description"
                          )}
                        />
                      </SearchItem>

                      <SearchItem
                        search={search}
                        keywords="execution max concurrent runs per workflow same queue concurrency parallel"
                      >
                        <ServerNumberSetting
                          envVar="MAX_CONCURRENT_RUNS_PER_WORKFLOW"
                          label={t(
                            "screens4_6.settings.execution.maxConcurrentRunsPerWorkflow.label"
                          )}
                          defaultValue={4}
                          min={1}
                          max={64}
                          description={t(
                            "screens4_6.settings.execution.maxConcurrentRunsPerWorkflow.description"
                          )}
                        />
                      </SearchItem>
                    </div>
                  </CollapsibleSection>
                </div>
              </TabPanel>

              {/* 3. Agents & tools */}
              <TabPanel section="agents" current={effectiveSection}>
                <DestinationHeader
                  title={getDestinationLabel("agents")}
                  intro={getDestinationIntro("agents")}
                />
                <div className="settings-destination-body agents-settings">
                  <ToolPermissionsSettings search={searchTerm} />

                  {isLocalhost &&
                    matchesSearch(
                      "mcp servers claude desktop codex antigravity model context protocol integration agent access tokens oauth external",
                      search
                    ) && (
                      <div className="settings-section">
                        <Text
                          size="big"
                          id="mcp-integration"
                          className="settings-heading"
                        >
                          {t("screens4_6.settings.sidebar.items.mcpIntegration")}
                        </Text>
                        <MCPSettingsMenu />
                      </div>
                    )}

                  {session?.access_token &&
                    !isLocalhost &&
                    matchesSearch("nodetool api token", search) && (
                      <div className="settings-section">
                        <Text
                          size="big"
                          id="nodetool-api-token"
                          className="settings-heading"
                        >
                          {t("screens4_6.settings.sidebar.items.nodetoolApi")}
                        </Text>
                        <div className="settings-item">
                          <Text>
                            {t("screens4_6.settings.apiToken.intro")}{" "}
                            <TextLink
                              href="https://github.com/nodetool-ai/nodetool#using-the-workflow-api-"
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {t(
                                "screens4_6.settings.apiToken.documentationLink"
                              )}
                            </TextLink>
                          </Text>
                          <div className="secrets">
                            <WarningIcon
                              sx={{
                                color: (muiTheme) =>
                                  muiTheme.vars.palette.warning.main
                              }}
                            />
                            <Text component="span">
                              {t("screens4_6.settings.apiToken.securityNotice")}
                            </Text>
                          </div>
                          <Box>
                            <Tooltip
                              title={t(
                                "screens4_6.settings.apiToken.copyTooltip"
                              )}
                            >
                              <EditorButton
                                size="small"
                                variant="outlined"
                                color="inherit"
                                startIcon={<ContentCopyIcon />}
                                onClick={copyAuthToken}
                              >
                                {t("screens4_6.settings.apiToken.copyButton")}
                              </EditorButton>
                            </Tooltip>
                          </Box>
                        </div>
                      </div>
                    )}
                </div>
              </TabPanel>

              {/* 4. Connections & services */}
              <TabPanel section="integrations" current={effectiveSection}>
                <DestinationHeader
                  title={getDestinationLabel("integrations")}
                  intro={getDestinationIntro("integrations")}
                />
                <div className="settings-destination-body integrations-settings">
                  {matchesSearch(
                    "connected accounts telegram discord messaging",
                    search
                  ) && (
                    <div className="settings-section">
                      <Text
                        size="big"
                        id="connected-accounts"
                        className="settings-heading"
                      >
                        {t(
                          "screens4_6.settings.sidebar.items.connectedAccounts"
                        )}
                      </Text>
                      <ConnectedAccountsSettings />
                    </div>
                  )}

                  <RemoteSettingsMenuComponent
                    search={searchTerm}
                    exclude={INTEGRATIONS_PRIMARY_EXCLUDED}
                  />

                  {isLocalhost &&
                    matchesSearch("browser extension chrome", search) && (
                      <div className="settings-section">
                        <Text
                          size="big"
                          id="browser-extension"
                          className="settings-heading"
                        >
                          {t(
                            "screens4_6.settings.sidebar.items.browserExtension"
                          )}
                        </Text>
                        <BrowserExtensionSettingsMenu />
                      </div>
                    )}

                  {!isCloudProfile() &&
                    matchesSearch(
                      "folders assets project folder directory storage font blender model",
                      search
                    ) && (
                      <div className="settings-section">
                        <Text
                          size="big"
                          id="folders"
                          className="settings-heading"
                        >
                          {t("screens4_6.settings.sidebar.items.folders")}
                        </Text>
                        <FoldersSettings />
                      </div>
                    )}

                  {hasIntegrationsAdvanced && (
                    <CollapsibleSection
                      className="settings-advanced"
                      title={
                        <Text
                          size="big"
                          component="h2"
                          id="integrations-advanced"
                        >
                          {t("screens4_6.settings.sections.advanced")}
                        </Text>
                      }
                      open={showIntegrationsAdvanced}
                      onToggle={setIntegrationsAdvancedOpen}
                    >
                      {hasRentedGpus &&
                        matchesSearch(RENTED_GPUS_KEYWORDS, search) && (
                          <div className="settings-section rented-gpus">
                            <Text
                              size="big"
                              id="rented-gpus"
                              className="settings-heading"
                            >
                              {t("screens4_6.settings.sidebar.items.rentedGpus")}
                            </Text>
                            <WorkersPanel embedded />
                          </div>
                        )}

                      {integrationsAdvancedGroups.length > 0 && (
                        <RemoteSettingsMenuComponent
                          search={searchTerm}
                          only={INTEGRATIONS_ADVANCED_SECTIONS}
                        />
                      )}
                    </CollapsibleSection>
                  )}
                </div>
              </TabPanel>

              {/* 5. Account & access */}
              {hasAccountSection && (
                <TabPanel section="account" current={effectiveSection}>
                  <DestinationHeader
                    title={getDestinationLabel("account")}
                    intro={getDestinationIntro("account")}
                  />
                  <div className="settings-destination-body account-settings">
                    {hasCloudAccount &&
                      matchesSearch("cloud account sign in sign out", search) && (
                        <CloudAccountSettings />
                      )}

                    {hasVaults &&
                      matchesSearch("vaults isolated database", search) && (
                        <VaultsSettings />
                      )}

                    {hasSignedInDevices &&
                      matchesSearch(
                        "signed in devices desktop sessions sign out",
                        search
                      ) && <DeviceSessionsSettings />}
                  </div>
                </TabPanel>
              )}

              {/* 6. Privacy */}
              <TabPanel section="privacy" current={effectiveSection}>
                <DestinationHeader
                  title={getDestinationLabel("privacy")}
                  intro={getDestinationIntro("privacy")}
                />
                <div className="settings-destination-body privacy-settings">
                  <MarketingEmailSettings />
                  <PrivacyMenu />
                </div>
              </TabPanel>

              {/* 7. About & updates */}
              <TabPanel section="about" current={effectiveSection}>
                <DestinationHeader
                  title={getDestinationLabel("about")}
                  intro={getDestinationIntro("about")}
                />
                <div className="settings-destination-body about-settings">
                  {showDesktopUpdates && (
                    <div className="settings-section">
                      <Text
                        size="big"
                        id="updates"
                        className="settings-heading"
                      >
                        {t("screens4_6.settings.sections.updates")}
                      </Text>
                      {supportsDesktopUpdateSettings && (
                        <SearchItem
                          search={search}
                          keywords={DESKTOP_AUTO_UPDATES_KEYWORDS}
                        >
                          <LabeledSwitch
                            label={t(
                              "screens4_6.settings.updates.automatic.label"
                            )}
                            checked={autoUpdatesEnabled}
                            onChange={handleAutoUpdatesChange}
                            description={t(
                              "screens4_6.settings.updates.automatic.description"
                            )}
                          />
                        </SearchItem>
                      )}
                      {supportsDesktopUpdateSettings && (
                        <SearchItem
                          search={search}
                          keywords={DESKTOP_UPDATE_CHANNEL_KEYWORDS}
                        >
                          <SelectField
                            label={t(
                              "screens4_6.settings.updates.channel.label"
                            )}
                            value={updateChannel}
                            onChange={handleUpdateChannelChange}
                            options={updateChannelOptions}
                            description={t(
                              "screens4_6.settings.updates.channel.description"
                            )}
                          />
                        </SearchItem>
                      )}
                      {desktopUpdates.supported && (
                        <SearchItem
                          search={search}
                          keywords={DESKTOP_UPDATE_CHECK_KEYWORDS}
                        >
                          <FlexColumn gap={GAP.tight}>
                            <FlexRow
                              justify="space-between"
                              align="center"
                              gap={GAP.normal}
                            >
                              <FlexColumn gap={GAP.tight}>
                                <Text size="normal" weight={500}>
                                  {t("screens4_6.settings.updates.check.label")}
                                </Text>
                                <Caption>{desktopUpdateStatusText}</Caption>
                              </FlexColumn>
                              {desktopUpdates.state?.status === "downloaded" ||
                              desktopUpdates.state?.status === "installing" ? (
                                <EditorButton
                                  size="small"
                                  variant="contained"
                                  loading={
                                    restartingForUpdate ||
                                    desktopUpdates.state.status === "installing"
                                  }
                                  onClick={handleRestartToUpdate}
                                >
                                  {desktopUpdates.state.status === "installing"
                                    ? t(
                                        "screens4_6.settings.updates.actions.installing"
                                      )
                                    : t(
                                        "screens4_6.settings.updates.actions.restartToUpdate"
                                      )}
                                </EditorButton>
                              ) : (
                                <EditorButton
                                  size="small"
                                  variant="outlined"
                                  color="inherit"
                                  loading={
                                    desktopUpdates.state?.status === "checking"
                                  }
                                  disabled={
                                    desktopUpdates.state?.status ===
                                      "downloading" ||
                                    desktopUpdates.state?.status ===
                                      "unsupported"
                                  }
                                  onClick={handleCheckForUpdates}
                                >
                                  {t(
                                    "screens4_6.settings.updates.actions.checkNow"
                                  )}
                                </EditorButton>
                              )}
                            </FlexRow>
                            {desktopUpdates.state?.status === "downloading" && (
                              <ProgressBar
                                size="small"
                                value={desktopUpdates.state.percent ?? 0}
                                showValue
                              />
                            )}
                            {desktopUpdates.state?.status === "error" &&
                              desktopUpdateBugReport && (
                                <ErrorBanner
                                  report={desktopUpdateBugReport}
                                  onRetry={handleCheckForUpdates}
                                  retryLabel={t(
                                    "screens4_6.settings.updates.actions.checkAgain"
                                  )}
                                  actions={
                                    <EditorButton
                                      size="small"
                                      variant="text"
                                      onClick={handleOpenUpdateReleaseUrl}
                                    >
                                      {t(
                                        "screens4_6.settings.updates.actions.downloadFromGitHub"
                                      )}
                                    </EditorButton>
                                  }
                                >
                                  {t(
                                    getUpdateErrorMessageKey(
                                      desktopUpdates.state.errorCode
                                    )
                                  )}
                                </ErrorBanner>
                              )}
                          </FlexColumn>
                        </SearchItem>
                      )}
                    </div>
                  )}
                  <AboutMenu />
                </div>
              </TabPanel>
            </div>
          </div>
        </div>
      </Box>
    </FlexColumn>
  );
}

export default memo(SettingsPage);
