// SettingsPageStore.ts
// -----------------------------------------------------------------
// Which destination the Settings page shows. Settings used to be a route
// and kept the tab in `?tab=<n>`; it is a workspace tab now, so the
// selection lives here — a caller that wants a specific destination or
// heading anchor (e.g. "open MCP integration") sets it before opening
// the tab.
// -----------------------------------------------------------------

import { create } from "zustand";

/**
 * All accepted section keys. Indices 0..5 are frozen for legacy `/settings?tab=<n>`
 * URLs (`LEGACY_SETTINGS_TAB_SECTIONS`); newer destinations are appended.
 */
export const SETTINGS_SECTIONS = [
  "general",
  "providers",
  "integrations",
  "about",
  // Appended, not inserted: legacy `?tab=<n>` links index this list.
  "privacy",
  "permissions",
  "agents",
  "account"
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Frozen legacy `/settings?tab=0..5` lookup, independent of display order. */
export const LEGACY_SETTINGS_TAB_SECTIONS: readonly SettingsSection[] = [
  "general",
  "providers",
  "integrations",
  "about",
  "privacy",
  "permissions"
];

/**
 * The 7 primary Settings destinations in priority order (most important first).
 * `"permissions"` remains in `SettingsSection` as a legacy alias resolving to
 * `agents#tool-permissions`.
 */
export const SETTINGS_DESTINATIONS = [
  "providers",
  "general",
  "agents",
  "integrations",
  "account",
  "privacy",
  "about"
] as const;

export type SettingsDestination = (typeof SETTINGS_DESTINATIONS)[number];

/** Maps any recognized in-page heading id to its owning Settings destination. */
const ANCHOR_TO_DESTINATION: Readonly<Record<string, SettingsDestination>> = {
  // Models & providers
  "connected-providers": "providers",
  "default-models": "providers",
  "on-this-computer": "providers",
  "local-model-servers": "providers",
  "provider-catalog": "providers",
  "custom-providers": "providers",
  "provider-options": "providers",
  "providers-advanced": "providers",
  // General
  appearance: "general",
  notifications: "general",
  autosave: "general",
  "close-behavior": "general",
  editor: "general",
  execution: "general",
  "canvas-navigation": "general",
  "storage-history": "general",
  "general-advanced": "general",
  // Agents & tools
  "tool-permissions": "agents",
  "mcp-integration": "agents",
  "agent-access": "agents",
  "external-mcp-servers": "agents",
  "nodetool-api-token": "agents",
  // Connections & services
  "connected-accounts": "integrations",
  "search-provider": "integrations",
  "library-search": "integrations",
  "browser-extension": "integrations",
  "rented-gpus": "integrations",
  folders: "integrations",
  observability: "integrations",
  "data-and-storage": "integrations",
  other: "integrations",
  "integrations-advanced": "integrations",
  // Account & access
  "cloud-account": "account",
  vaults: "account",
  "signed-in-devices": "account",
  // Privacy
  "marketing-emails": "privacy",
  "product-analytics": "privacy",
  "what-is-collected": "privacy",
  diagnostics: "privacy",
  "recent-events": "privacy",
  // About & updates
  application: "about",
  updates: "about",
  "operating-system": "about",
  "installation-paths": "about",
  features: "about",
  links: "about"
};

/** Anchors living inside the collapsible Advanced group on General. */
export const GENERAL_ADVANCED_ANCHORS: ReadonlySet<string> = new Set([
  "editor",
  "canvas-navigation",
  "execution",
  "general-advanced"
]);

/** Anchors living inside the collapsible Advanced group on Connections & services. */
export const INTEGRATIONS_ADVANCED_ANCHORS: ReadonlySet<string> = new Set([
  "rented-gpus",
  "observability",
  "data-and-storage",
  "other",
  "integrations-advanced"
]);

/**
 * Resolve any (possibly legacy) section + optional anchor into its canonical
 * destination and anchor. Recognized anchors take precedence over legacy
 * section names so deep-links like `("integrations", "mcp-integration")` or
 * `("general", "updates")` land on the moved section automatically.
 */
export function resolveSettingsTarget(
  section: SettingsSection,
  anchor?: string | null
): { section: SettingsDestination; anchor: string | null } {
  const normalizedAnchor = anchor?.trim() ? anchor.trim() : null;
  if (normalizedAnchor) {
    const byAnchor = ANCHOR_TO_DESTINATION[normalizedAnchor];
    if (byAnchor) {
      return { section: byAnchor, anchor: normalizedAnchor };
    }
    if (normalizedAnchor.startsWith("tool-permissions-")) {
      return { section: "agents", anchor: normalizedAnchor };
    }
  }
  if (section === "permissions") {
    return {
      section: "agents",
      anchor: normalizedAnchor ?? "tool-permissions"
    };
  }
  return {
    section,
    anchor: normalizedAnchor
  };
}

interface SettingsPageState {
  section: SettingsDestination;
  /** Optional in-page heading id to scroll to once the section mounts. */
  anchor: string | null;
  /** Monotonic counter so repeated deep-links to the same anchor still scroll. */
  anchorRequestId: number;
  setSection: (section: SettingsSection) => void;
  navigateTo: (section: SettingsSection, anchor?: string | null) => void;
  clearAnchor: () => void;
}

export const useSettingsPageStore = create<SettingsPageState>((set) => ({
  section: "providers",
  anchor: null,
  anchorRequestId: 0,
  setSection: (section) =>
    set((state) => {
      const target = resolveSettingsTarget(section, null);
      return {
        section: target.section,
        anchor: target.anchor,
        anchorRequestId: target.anchor
          ? state.anchorRequestId + 1
          : state.anchorRequestId
      };
    }),
  navigateTo: (section, anchor = null) =>
    set((state) => {
      const target = resolveSettingsTarget(section, anchor);
      return {
        section: target.section,
        anchor: target.anchor,
        anchorRequestId: target.anchor
          ? state.anchorRequestId + 1
          : state.anchorRequestId
      };
    }),
  clearAnchor: () => set({ anchor: null })
}));
