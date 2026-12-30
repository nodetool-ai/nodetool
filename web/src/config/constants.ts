// APP
// Build provenance injected by Vite at build time (see web/vite.config.ts).
// In non-Vite contexts (e.g. Jest), the defines are absent — fall back to a
// stable placeholder so the About dialog still renders.
// VERSION comes from web/package.json, which the release workflow sets to the
// release tag. Analytics reports it as app_version.
declare const __APP_VERSION__: string;
export const VERSION =
  typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.0.0";
declare const __GIT_COMMIT_HASH__: string;
declare const __BUILD_NUMBER__: string;
export const GIT_COMMIT_HASH =
  typeof __GIT_COMMIT_HASH__ !== "undefined" ? __GIT_COMMIT_HASH__ : "dev";
export const BUILD_NUMBER =
  typeof __BUILD_NUMBER__ !== "undefined" ? __BUILD_NUMBER__ : "0";

// TOOLTIPS
// One hover delay for every tooltip in the app. The theme applies it to every
// MUI Tooltip (see ThemeNodetool), so a tooltip passes a delay only to wait
// longer, as a long description does (TOOLTIP_DESCRIPTION_DELAY).
export { TOOLTIP_ENTER_DELAY, TOOLTIP_ENTER_NEXT_DELAY } from "@nodetool-ai/ui/tokens";
export const TOOLTIP_DESCRIPTION_DELAY = 1000;

// NOTIFICATIONS
export const NOTIFICATION_TIMEOUT_DEFAULT = 3000; // 3 seconds - default notification timeout
export const NOTIFICATION_TIMEOUT_SHORT = 2000; // 2 seconds - brief success messages
export const NOTIFICATION_TIMEOUT_MEDIUM = 4000; // 4 seconds - warnings and info messages
export const NOTIFICATION_TIMEOUT_JOB_COMPLETED = 30000; // 30 seconds - job completion notifications
export const NOTIFICATION_TIMEOUT_MIN = 2000; // 2 seconds minimum
export const NOTIFICATION_TIMEOUT_MAX = 12000; // 12 seconds maximum
export const NOTIFICATION_READING_WPM = 200; // average reading speed in words per minute

// GITHUB STAR PROMPT
export const GITHUB_REPO_URL = "https://github.com/nodetool-ai/nodetool";
/** The invite used across nodetool.ai, the README and the app. */
export const DISCORD_INVITE_URL = "https://discord.gg/WmQTWZRcYE";
export const GITHUB_STAR_PROMPT_AFTER_MS = 10 * 60 * 1000; // 10 minutes of active use, summed across sessions
export const GITHUB_STAR_PROMPT_TICK_MS = 30 * 1000; // how often active time is counted
export const GITHUB_STAR_PROMPT_TIMEOUT = 20000; // 20 seconds on screen

// LAYOUT
export const HEADER_HEIGHT = 36; // Workspace app bar height in px
// Vertical toolbar (workspace rail) width in px. Wide enough for a caption
// label under each destination icon while keeping a compact rail rhythm.
export const TOOLBAR_WIDTH = 72;
export const LEFT_PANEL_MIN_DRAWER_WIDTH = 250; // Min width of the left panel drawer (excludes toolbar) in px
export const NODES_MIN_DRAWER_WIDTH = 380; // Two-column Nodes browser needs extra width so node names do not truncate

/** Effective drawer width (excluding the icon rail) for the active left-panel view. */
export const effectiveLeftDrawerWidth = (
  panelSize: number,
  activeView?: string
): number => {
  const minWidth =
    activeView === "nodes"
      ? NODES_MIN_DRAWER_WIDTH
      : LEFT_PANEL_MIN_DRAWER_WIDTH;
  return Math.max(panelSize - TOOLBAR_WIDTH, minWidth);
};

// EDITOR
export const DUPLICATE_SPACING = 50;
export const MIN_ZOOM = 0.12;
export const MAX_ZOOM = 4.0;
export const ZOOMED_OUT = 0.35;
export const NODE_MENU_HOVER_INFO_DELAY_MS = 250;

// MODEL
export const DEFAULT_MODEL = "gpt-oss:20b";

// IMAGE PRESETS
export type PresetOption = {
    label: string;
    width: number;
    height: number;
    aspectRatio: string;
    category: string;
    description?: string;
};

export const IMAGE_SIZE_PRESETS: PresetOption[] = [
    // SD (Standard Definition)
    { label: "NTSC SD", width: 720, height: 480, aspectRatio: "3:2", category: "SD", description: "North America" },
    { label: "PAL SD", width: 720, height: 576, aspectRatio: "5:4", category: "SD", description: "Europe Asia" },

    // HD (High Definition)
    { label: "720p HD", width: 1280, height: 720, aspectRatio: "16:9", category: "HD", description: "HD Ready" },
    { label: "1080p Full HD", width: 1920, height: 1080, aspectRatio: "16:9", category: "HD", description: "" },

    // 2K
    { label: "DCI 2K Cinema", width: 2048, height: 1080, aspectRatio: "1.9:1", category: "2K", description: "" },
    { label: "QHD 2K", width: 2560, height: 1440, aspectRatio: "16:9", category: "2K", description: "1440p" },

    // UHD/4K
    { label: "4K UHD", width: 3840, height: 2160, aspectRatio: "16:9", category: "UHD/4K", description: "" },
    { label: "DCI 4K Cinema", width: 4096, height: 2160, aspectRatio: "1.9:1", category: "UHD/4K", description: "" },

    // 5K
    { label: "iMac 5K", width: 5120, height: 2880, aspectRatio: "16:9", category: "5K", description: "" },

    // 6K
    { label: "Cinema 6K RED BMPCC", width: 6144, height: 3160, aspectRatio: "1.94:1", category: "6K", description: "" },
    { label: "Canon R5C 6K", width: 6016, height: 3200, aspectRatio: "1.88:1", category: "6K", description: "" },

    // 8K
    { label: "8K UHD", width: 7680, height: 4320, aspectRatio: "16:9", category: "8K", description: "" },
    { label: "8K DCI Cinema", width: 8192, height: 4320, aspectRatio: "1.9:1", category: "8K", description: "" },

    // Vertical Video
    { label: "9:16 Social Media", width: 1080, height: 1920, aspectRatio: "9:16", category: "Vertical video", description: "" },
    { label: "4K Vertical", width: 2160, height: 3840, aspectRatio: "9:16", category: "Vertical video", description: "" },

    // Specialty Ratios
    { label: "2.39:1 Cinema Anamorphic", width: 2048, height: 858, aspectRatio: "2.39:1", category: "Specialty ratios", description: "" },
    { label: "1.85:1 Cinema", width: 1998, height: 1080, aspectRatio: "1.85:1", category: "Specialty ratios", description: "" },
    { label: "2.39:1 Cinema 4K", width: 4096, height: 1716, aspectRatio: "2.39:1", category: "Specialty ratios", description: "" },

    // Devices (Phone)
    { label: "iPhone 16 Pro Max", width: 440, height: 956, aspectRatio: "19.5:9", category: "Phone", description: "" },
    { label: "iPhone 16 Pro", width: 402, height: 874, aspectRatio: "19.5:9", category: "Phone", description: "" },
    { label: "iPhone 16", width: 390, height: 844, aspectRatio: "19.5:9", category: "Phone", description: "" },
    { label: "iPhone SE", width: 375, height: 667, aspectRatio: "16:9", category: "Phone", description: "" },
    { label: "Android large", width: 360, height: 800, aspectRatio: "20:9", category: "Phone", description: "" },

    // Tablet
    { label: "iPad Pro 13\"", width: 1032, height: 1376, aspectRatio: "3:4", category: "Tablet", description: "" },
    { label: "iPad Pro 11\"", width: 834, height: 1194, aspectRatio: "3:4", category: "Tablet", description: "" },
    { label: "iPad Mini", width: 744, height: 1133, aspectRatio: "2:3", category: "Tablet", description: "" },
    { label: "Surface Pro 8", width: 1368, height: 912, aspectRatio: "3:2", category: "Tablet", description: "" },

    // Desktop
    { label: "MacBook Pro 14\"", width: 1512, height: 982, aspectRatio: "16:10", category: "Desktop", description: "" },
    { label: "MacBook Pro 16\"", width: 1728, height: 1117, aspectRatio: "16:10", category: "Desktop", description: "" },
    { label: "iMac 24\"", width: 2240, height: 1260, aspectRatio: "16:9", category: "Desktop", description: "" },

    // Social Media
    { label: "Instagram post", width: 1080, height: 1080, aspectRatio: "1:1", category: "Social media", description: "" },
    { label: "Facebook post", width: 1200, height: 630, aspectRatio: "1.91:1", category: "Social media", description: "" },
    { label: "Twitter post", width: 1200, height: 675, aspectRatio: "16:9", category: "Social media", description: "" },
    { label: "YouTube thumbnail", width: 1280, height: 720, aspectRatio: "16:9", category: "Social media", description: "" },

    // Paper
    { label: "A4", width: 595, height: 842, aspectRatio: "1:1.414", category: "Paper", description: "" },
    { label: "A5", width: 420, height: 595, aspectRatio: "1:1.414", category: "Paper", description: "" },
    { label: "Letter", width: 612, height: 792, aspectRatio: "1:1.29", category: "Paper", description: "" },
];
