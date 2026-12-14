import { useCallback, memo } from "react";
import { useTranslation } from "react-i18next";
import type { SettingsDestination } from "../../stores/SettingsPageStore";

const CATEGORY_KEYS: Record<string, string> = {
  Workspace: "screens4_6.settings.sidebar.categories.workspace",
  Workflow: "screens4_6.settings.sidebar.categories.workflow",
  History: "screens4_6.settings.sidebar.categories.history",
  Configuration: "screens4_6.settings.sidebar.categories.configuration",
  Accounts: "screens4_6.settings.sidebar.categories.accounts",
  Servers: "screens4_6.settings.sidebar.categories.servers",
  Credentials: "screens4_6.settings.sidebar.categories.credentials",
  Privacy: "screens4_6.settings.sidebar.categories.privacy"
};

const ITEM_KEYS: Record<string, string> = {
  // Models & providers
  "connected-providers": "screens4_6.settings.sidebar.items.connectedProviders",
  "default-models": "screens4_6.settings.sidebar.items.defaultModels",
  "on-this-computer": "screens4_6.settings.sidebar.items.onThisComputer",
  "local-model-servers": "screens4_6.settings.sidebar.items.localModelServers",
  "provider-catalog": "screens4_6.settings.sidebar.items.providerCatalog",
  "custom-providers": "screens4_6.settings.sidebar.items.customProviders",
  "provider-options": "screens4_6.settings.sidebar.items.providerOptions",
  // General
  appearance: "screens4_6.settings.sidebar.items.appearance",
  notifications: "screens4_6.settings.sections.notifications",
  autosave: "screens4_6.settings.sidebar.items.autosave",
  "close-behavior": "screens4_6.settings.sidebar.items.windowBehavior",
  editor: "screens4_6.settings.sidebar.items.editor",
  "canvas-navigation": "screens4_6.settings.sidebar.items.canvasNavigation",
  execution: "screens4_6.settings.sidebar.items.execution",
  "storage-history": "screens4_6.settings.sidebar.items.storageHistory",
  // Agents & tools
  "tool-permissions": "screens4_6.settings.sidebar.items.toolPermissions",
  "mcp-integration": "screens4_6.settings.sidebar.items.mcpIntegration",
  "agent-access": "screens4_6.settings.sidebar.items.agentAccess",
  "external-mcp-servers": "screens4_6.settings.sidebar.items.externalMcpServers",
  "nodetool-api-token": "screens4_6.settings.sidebar.items.nodetoolApi",
  // Connections & services
  "connected-accounts": "screens4_6.settings.sidebar.items.connectedAccounts",
  "search-provider": "screens4_6.searchProvider.webSearchTitle",
  "library-search": "screens4_6.settings.sidebar.items.librarySearch",
  "browser-extension": "screens4_6.settings.sidebar.items.browserExtension",
  "rented-gpus": "screens4_6.settings.sidebar.items.rentedGpus",
  folders: "screens4_6.settings.sidebar.items.folders",
  observability: "screens4_6.settings.sidebar.items.observability",
  "data-and-storage": "screens4_6.settings.sidebar.items.dataAndStorage",
  other: "screens4_6.settings.sidebar.items.other",
  // Account & access
  "cloud-account": "screens4_6.settings.sidebar.items.cloudAccount",
  vaults: "screens4_6.settings.sidebar.items.vaults",
  "signed-in-devices": "screens4_6.settings.sidebar.items.signedInDevices",
  // Privacy
  "marketing-emails": "screens4_6.settings.sidebar.items.marketingEmails",
  "product-analytics": "screens4_6.settings.sidebar.items.productAnalytics",
  "what-is-collected": "screens4_6.settings.sidebar.items.whatIsCollected",
  diagnostics: "screens4_6.settings.sidebar.items.diagnostics",
  "recent-events": "screens4_6.settings.sidebar.items.recentEvents",
  // About & updates
  application: "screens4_6.settings.sidebar.items.application",
  updates: "screens4_6.settings.sidebar.items.updates",
  "operating-system": "screens4_6.settings.sidebar.items.operatingSystem",
  "installation-paths": "screens4_6.settings.sidebar.items.installationPaths",
  features: "screens4_6.settings.sidebar.items.features",
  links: "screens4_6.settings.sidebar.items.links"
};

export interface SidebarItem {
  id: string;
  label: string;
}

export interface SidebarSection {
  category: string;
  items: SidebarItem[];
}

export interface SidebarDestination {
  id: SettingsDestination;
  label: string;
  items: SidebarItem[];
}

interface SettingsSidebarProps {
  activeSection: string;
  sections?: SidebarSection[];
  onSectionClick: (sectionId: string) => void;
  /** Unified left rail destinations; nested section items appear under the active destination. */
  destinations?: readonly SidebarDestination[];
  activeDestination?: SettingsDestination;
  onDestinationClick?: (destination: SettingsDestination) => void;
  footer?: React.ReactNode;
}

const SettingsSidebar = ({
  activeSection,
  sections = [],
  onSectionClick,
  destinations,
  activeDestination,
  onDestinationClick,
  footer
}: SettingsSidebarProps) => {
  const { t } = useTranslation();

  const handleItemClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const sectionId = event.currentTarget.dataset.sectionId;
      if (sectionId) {
        onSectionClick(sectionId);
      }
    },
    [onSectionClick]
  );

  const handleDestinationClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const destId = event.currentTarget.dataset
        .destinationId as SettingsDestination | undefined;
      if (destId && onDestinationClick) {
        onDestinationClick(destId);
      }
    },
    [onDestinationClick]
  );

  const handleTabKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (!destinations || !onDestinationClick || destinations.length === 0) {
        return;
      }
      const currentId = event.currentTarget.dataset
        .destinationId as SettingsDestination | undefined;
      const currentIndex = destinations.findIndex((d) => d.id === currentId);
      if (currentIndex === -1) {
        return;
      }
      let nextIndex: number | null = null;
      if (event.key === "ArrowDown") {
        nextIndex = (currentIndex + 1) % destinations.length;
      } else if (event.key === "ArrowUp") {
        nextIndex =
          (currentIndex - 1 + destinations.length) % destinations.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = destinations.length - 1;
      }
      if (nextIndex !== null) {
        event.preventDefault();
        const nextDest = destinations[nextIndex];
        onDestinationClick(nextDest.id);
        const navEl = document.getElementById(`settings-nav-${nextDest.id}`);
        navEl?.focus();
      }
    },
    [destinations, onDestinationClick]
  );

  const renderItemLabel = (item: SidebarItem): string =>
    ITEM_KEYS[item.id]
      ? t(ITEM_KEYS[item.id], { defaultValue: item.label })
      : item.label;

  return (
    <nav
      className="settings-sidebar"
      aria-label={t("screens4_6.settings.sidebar.ariaLabel")}
    >
      {destinations ? (
        <div className="settings-nav-list">
          {destinations.map((destination) => {
            const isSelected = activeDestination === destination.id;
            return (
              <div key={destination.id} className="settings-nav-group">
                <button
                  type="button"
                  id={`settings-nav-${destination.id}`}
                  aria-current={isSelected ? "page" : undefined}
                  data-destination-id={destination.id}
                  className={`settings-nav-destination${isSelected ? " active" : ""}`}
                  onClick={handleDestinationClick}
                  onKeyDown={handleTabKeyDown}
                >
                  {destination.label}
                </button>
                {isSelected && destination.items.length > 0 && (
                  <div
                    className="settings-nav-subitems"
                    role="group"
                    aria-label={destination.label}
                  >
                    {destination.items.map((item) => {
                      const isActive = activeSection === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-section-id={item.id}
                          className={`settings-sidebar-item settings-sidebar-subitem${isActive ? " active" : ""}`}
                          aria-current={isActive ? "true" : undefined}
                          onClick={handleItemClick}
                        >
                          {renderItemLabel(item)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        sections.map((section) => (
          <div
            key={section.category || section.items[0]?.id}
            className="settings-sidebar-folder"
          >
            {section.category ? (
              <p className="settings-sidebar-category">
                <span className="settings-sidebar-category-label">
                  {CATEGORY_KEYS[section.category]
                    ? t(CATEGORY_KEYS[section.category], {
                        defaultValue: section.category
                      })
                    : section.category}
                </span>
              </p>
            ) : null}
            <div className="settings-sidebar-folder-items">
              {section.items.map((item) => {
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-section-id={item.id}
                    className={`settings-sidebar-item${isActive ? " active" : ""}`}
                    aria-current={isActive ? "true" : undefined}
                    onClick={handleItemClick}
                  >
                    {renderItemLabel(item)}
                  </button>
                );
              })}
            </div>
          </div>
        ))
      )}
      {footer && <div className="settings-sidebar-footer">{footer}</div>}
    </nav>
  );
};

export default memo(SettingsSidebar);
