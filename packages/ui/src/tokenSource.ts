/**
 * Single framework-free token source for @nodetool-ai/ui.
 *
 * Defines the canonical CSS cascade layer order, spacing, radii, shadows,
 * motion, typography, control sizes, focus ring, breakpoints, in-surface
 * z-index scales, and concrete color / contrast / text-size palettes matching
 * docs/DESIGN.md and web/src/styles/vars.css.
 *
 * `--nt-*` CSS custom properties are PRIMARY and carry concrete values
 * directly with zero indirection to MUI `--palette-*`, `--fontSize*`, or
 * `--rounded-*` variables. Legacy `--rounded-*`, `--spacing-*`, `--motion-*`,
 * `--shadow-*`, `--fontFamily*`, and `--fontSize*` custom properties are
 * emitted from the same source so existing sheets keep working seamlessly.
 */

export const CASCADE_LAYER_ORDER = [
  "reset",
  "vendor",
  "app",
  "mui",
  "nt.tokens",
  "nt.stage",
  "nt.components",
  "nt.editors",
  "nt.overrides"
] as const;

export type CascadeLayerName = (typeof CASCADE_LAYER_ORDER)[number];

export const CASCADE_LAYER_STATEMENT = `@layer ${CASCADE_LAYER_ORDER.join(", ")};`;

export const TOKEN_SPACING_PX = {
  none: 0,
  micro: 2,
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
  xxl: 24,
  xxxl: 32
} as const;

export const TOKEN_RADII = {
  xs: "2px",
  sm: "4px",
  md: "6px",
  lg: "8px",
  xl: "12px",
  xxl: "16px",
  pill: "9999px",
  circle: "50%",
  dialog: "20px",
  node: "8px",
  buttonSmall: "4px",
  buttonLarge: "6px"
} as const;

export const TOKEN_MOTION = {
  fast: "120ms",
  medium: "150ms",
  normal: "200ms",
  slow: "350ms",
  spin: "1s",
  pulse: "2s",
  easing: "ease",
  easingLinear: "linear",
  easingPulse: "ease-in-out"
} as const;

export const TOKEN_FONT_FAMILIES = {
  sans: "'Inter', Arial, sans-serif",
  mono: "'JetBrains Mono', 'Inter', Arial, sans-serif"
} as const;

export const TOKEN_TEXT_SIZE_SCALES = {
  small: {
    display: "20px",
    title: "16px",
    body: "14px",
    label: "12px",
    caption: "10px"
  },
  default: {
    display: "22px",
    title: "18px",
    body: "15px",
    label: "13px",
    caption: "11px"
  },
  large: {
    display: "24px",
    title: "20px",
    body: "17px",
    label: "15px",
    caption: "12px"
  },
  larger: {
    display: "26px",
    title: "22px",
    body: "19px",
    label: "17px",
    caption: "14px"
  }
} as const;

export const TOKEN_FONT_SIZES = TOKEN_TEXT_SIZE_SCALES.default;

export const TOKEN_FONT_WEIGHTS = {
  normal: 400,
  medium: 500,
  semibold: 600
} as const;

export const TOKEN_CONTROL = {
  height: {
    xs: 24,
    sm: 28,
    md: 32,
    lg: 36,
    xl: 44
  },
  paddingX: {
    compact: 8,
    normal: 12
  },
  radius: "var(--nt-radius-md)"
} as const;

export const TOKEN_ICON_SIZE = {
  xs: 14,
  sm: 16,
  md: 18,
  lg: 20
} as const;

export const TOKEN_BREAKPOINTS = {
  sm: 600,
  md: 900,
  lg: 1200,
  xl: 1536
} as const;

/** In-surface stacking tiers only (never for portaled overlays). */
export const TOKEN_Z_INDEX = {
  base: 0,
  raised: 1,
  dropdown: 10,
  sticky: 20,
  overlay: 100,
  modal: 200,
  tooltip: 300,
  toast: 400,
  canvasTagOverlay: 2000
} as const;

/** Base z-index for OverlayStackProvider (above legacy 10000-20000 web modals). */
export const OVERLAY_STACK_BASE_Z_INDEX = 20100;

export const TOKEN_SHADOW_GEOMETRIES = {
  ambient: "0 0 5px 1px",
  sm: "0 1px 3px",
  md: "0 4px 12px",
  lg: "0 8px 32px",
  xl: "0 16px 64px",
  panelLeft: "4px 0 8px",
  panelRight: "-4px 0 8px"
} as const;

export const TOKEN_SHADOW_OPACITIES = {
  ambient: 0.25,
  sm: 0.3,
  md: 0.35,
  lg: 0.4,
  xl: 0.45,
  panelLeft: 0.05,
  panelRight: 0.05
} as const;

const tokenShadowVar = (level: keyof typeof TOKEN_SHADOW_GEOMETRIES): string =>
  `${TOKEN_SHADOW_GEOMETRIES[level]} rgba(0 0 0 / calc(${TOKEN_SHADOW_OPACITIES[level]} * var(--nt-shadow-alpha, 1)))`;

export const TOKEN_SHADOWS = {
  ambient: tokenShadowVar("ambient"),
  sm: tokenShadowVar("sm"),
  md: tokenShadowVar("md"),
  lg: tokenShadowVar("lg"),
  xl: tokenShadowVar("xl"),
  panelLeft: tokenShadowVar("panelLeft"),
  panelRight: tokenShadowVar("panelRight")
} as const;

export const TOKEN_FOCUS_RING = {
  ring: "2px solid var(--nt-color-primary)",
  offset: "2px"
} as const;

/** Concrete dark-scheme semantic color tokens (matches paletteDark). */
export const TOKEN_COLORS_DARK = {
  "--nt-color-bg": "#08090A",
  "--nt-color-editor-bg": "#08090A",
  "--nt-color-black": "#000",
  "--nt-color-white": "#fff",
  "--nt-color-surface": "#101113",
  "--nt-color-surface-elevated": "#101113",
  "--nt-color-surface-overlay": "#17181B",
  "--nt-color-text": "#F7F8F8",
  "--nt-color-text-secondary": "#8A8F98",
  "--nt-color-text-disabled": "rgba(247, 248, 248, 0.38)",
  "--nt-color-divider": "rgba(255, 255, 255, 0.08)",
  "--nt-color-primary": "#3d68a8",
  "--nt-color-primary-text": "#7AA0D6",
  "--nt-color-primary-contrast": "#fff",
  "--nt-color-secondary": "#E879F9",
  "--nt-color-error": "#FF5555",
  "--nt-color-warning": "#FFB86C",
  "--nt-color-success": "#50FA7B",
  "--nt-color-info": "#22D3EE",
  "--nt-color-action-active": "#fff",
  "--nt-color-action-hover": "rgba(255, 255, 255, 0.02)",
  "--nt-color-action-selected": "rgba(255, 255, 255, 0.05)",
  "--nt-color-action-disabled": "rgba(255, 255, 255, 0.3)",
  "--nt-color-action-disabled-bg": "rgba(255, 255, 255, 0.1)",
  "--nt-color-scrim-soft": "rgba(0, 0, 0, 0.3)",
  "--nt-color-scrim": "rgba(0, 0, 0, 0.6)",
  "--nt-color-scrim-strong": "rgba(0, 0, 0, 0.85)",
  "--nt-color-overlay-subtle": "rgba(255, 255, 255, 0.03)",
  "--nt-color-overlay": "rgba(255, 255, 255, 0.06)",
  "--nt-color-overlay-strong": "rgba(255, 255, 255, 0.15)",
  "--nt-color-selection": "#8EACA777",
  "--nt-color-selection-rect": "#cdcdcd33",
  "--nt-color-scroll-bg": "transparent",
  "--nt-color-scroll-thumb": "#27292E",
  "--nt-color-scroll-hover": "#3A3D44",
  "--nt-color-gray-1": "#1B1D21",
  "--nt-color-gray-2": "#27292E",
  "--nt-color-gray-3": "#3A3D44",
  "--nt-color-gray-4": "#5C606A",
  "--nt-color-gray-5": "#808590",
  "--nt-color-gray-6": "#9CA0A8",
  "--nt-color-gray-7": "#B4B7BD"
} as const;

/** Concrete light-scheme semantic color tokens (matches paletteLight). */
export const TOKEN_COLORS_LIGHT = {
  "--nt-color-bg": "#F5F5F6",
  "--nt-color-editor-bg": "#F6F6F8",
  "--nt-color-black": "#000",
  "--nt-color-white": "#fff",
  "--nt-color-surface": "#FFFFFF",
  "--nt-color-surface-elevated": "#FAFAFB",
  "--nt-color-surface-overlay": "#F2F2F4",
  "--nt-color-text": "#18181B",
  "--nt-color-text-secondary": "#5B5B66",
  "--nt-color-text-disabled": "#A1A1AA",
  "--nt-color-divider": "#E4E4E7",
  "--nt-color-primary": "#2F62C4",
  "--nt-color-primary-text": "#2F62C4",
  "--nt-color-primary-contrast": "#FFFFFF",
  "--nt-color-secondary": "#B13BCF",
  "--nt-color-error": "#D92D20",
  "--nt-color-warning": "#DC6803",
  "--nt-color-success": "#16A34A",
  "--nt-color-info": "#0E7490",
  "--nt-color-action-active": "rgba(24, 24, 27, 0.7)",
  "--nt-color-action-hover": "rgba(24, 24, 27, 0.04)",
  "--nt-color-action-selected": "rgba(24, 24, 27, 0.07)",
  "--nt-color-action-disabled": "rgba(24, 24, 27, 0.3)",
  "--nt-color-action-disabled-bg": "rgba(24, 24, 27, 0.08)",
  "--nt-color-scrim-soft": "rgba(0, 0, 0, 0.3)",
  "--nt-color-scrim": "rgba(0, 0, 0, 0.6)",
  "--nt-color-scrim-strong": "rgba(0, 0, 0, 0.85)",
  "--nt-color-overlay-subtle": "rgba(24, 24, 27, 0.025)",
  "--nt-color-overlay": "rgba(24, 24, 27, 0.045)",
  "--nt-color-overlay-strong": "rgba(24, 24, 27, 0.09)",
  "--nt-color-selection": "#2F62C440",
  "--nt-color-selection-rect": "rgba(47, 98, 196, 0.08)",
  "--nt-color-scroll-bg": "transparent",
  "--nt-color-scroll-thumb": "#D4D4D8",
  "--nt-color-scroll-hover": "#A1A1AA",
  "--nt-color-gray-1": "#F5F5F6",
  "--nt-color-gray-2": "#E4E4E7",
  "--nt-color-gray-3": "#CDCDD3",
  "--nt-color-gray-4": "#A1A1AA",
  "--nt-color-gray-5": "#71717A",
  "--nt-color-gray-6": "#52525B",
  "--nt-color-gray-7": "#3F3F46"
} as const;

/** Concrete dark soft-contrast overrides (matches paletteDarkSoft). */
export const TOKEN_COLORS_DARK_SOFT = {
  ...TOKEN_COLORS_DARK,
  "--nt-color-bg": "#1C1E22",
  "--nt-color-editor-bg": "#1C1E22",
  "--nt-color-surface": "#24272D",
  "--nt-color-surface-elevated": "#24272D",
  "--nt-color-surface-overlay": "#2C2F36",
  "--nt-color-text": "#DCDFE4",
  "--nt-color-text-secondary": "#A3A8B0",
  "--nt-color-text-disabled": "rgba(220, 223, 228, 0.4)",
  "--nt-color-divider": "rgba(255, 255, 255, 0.11)",
  "--nt-color-action-active": "#DCDFE4",
  "--nt-color-action-hover": "rgba(255, 255, 255, 0.04)",
  "--nt-color-action-selected": "rgba(255, 255, 255, 0.07)",
  "--nt-color-overlay-subtle": "rgba(255, 255, 255, 0.04)",
  "--nt-color-overlay": "rgba(255, 255, 255, 0.07)",
  "--nt-color-overlay-strong": "rgba(255, 255, 255, 0.16)",
  "--nt-color-scroll-thumb": "#3A3D44",
  "--nt-color-scroll-hover": "#4A4E57",
  "--nt-color-gray-1": "#24272D",
  "--nt-color-gray-2": "#2E3138",
  "--nt-color-gray-3": "#3E414A",
  "--nt-color-gray-4": "#60646E",
  "--nt-color-gray-5": "#868B96",
  "--nt-color-gray-6": "#A3A8B0"
} as const;

/** Concrete light soft-contrast overrides (matches paletteLightSoft). */
export const TOKEN_COLORS_LIGHT_SOFT = {
  ...TOKEN_COLORS_LIGHT,
  "--nt-color-bg": "#E9EAED",
  "--nt-color-editor-bg": "#E4E5E9",
  "--nt-color-surface": "#F1F2F4",
  "--nt-color-surface-elevated": "#EDEEF1",
  "--nt-color-surface-overlay": "#E6E7EB",
  "--nt-color-text": "#26262C",
  "--nt-color-text-secondary": "#55555F",
  "--nt-color-text-disabled": "#9C9CA6",
  "--nt-color-divider": "#D6D7DD",
  "--nt-color-scroll-thumb": "#C9CAD0",
  "--nt-color-gray-1": "#E9EAED",
  "--nt-color-gray-2": "#DCDDE1",
  "--nt-color-gray-3": "#C6C7CE"
} as const;

export const CANVAS_THEME_BRIDGE = {
  "--nt-canvas-bg": "var(--nt-color-bg)",
  "--nt-canvas-surface": "var(--nt-color-surface)",
  "--nt-canvas-ink": "var(--nt-color-text)",
  "--nt-canvas-dot": "var(--nt-color-text-secondary)",
  "--nt-canvas-line": "var(--nt-color-divider)",
  "--nt-canvas-accent": "var(--nt-color-primary)",
  "--nt-canvas-focus": "var(--nt-color-primary)",
  "--nt-canvas-font-family": "var(--nt-font-sans)",
  "--nt-canvas-radius": "var(--nt-radius-lg)",
  "--nt-canvas-radius-sm": "var(--nt-radius-xs)",
  "--nt-canvas-space-sm": "var(--nt-space-sm)",
  "--nt-canvas-space-lg": "var(--nt-space-lg)",
  "--nt-canvas-handle-size": "10px",
  "--nt-canvas-shadow": "var(--nt-shadow-sm)",
  "--nt-canvas-note-font-size": "var(--nt-font-size-body)",
  "--nt-canvas-text-font-size": "var(--nt-font-size-title)"
} as const;

function formatDeclarations(
  entries: ReadonlyArray<readonly [string, string]>,
  indent: string
): string {
  return entries.map(([prop, val]) => `${indent}${prop}: ${val};`).join("\n");
}

function buildFontSizeDeclarations(
  scale: (typeof TOKEN_TEXT_SIZE_SCALES)[keyof typeof TOKEN_TEXT_SIZE_SCALES]
): Array<readonly [string, string]> {
  return [
    ["--nt-font-size-display", scale.display],
    ["--nt-font-size-title", scale.title],
    ["--nt-font-size-body", scale.body],
    ["--nt-font-size-label", scale.label],
    ["--nt-font-size-caption", scale.caption],
    ["--fontSizeGiant", "var(--nt-font-size-display)"],
    ["--fontSizeBig", "var(--nt-font-size-title)"],
    ["--fontSizeNormal", "var(--nt-font-size-body)"],
    ["--fontSizeSmall", "var(--nt-font-size-label)"],
    ["--fontSizeSmaller", "var(--nt-font-size-caption)"]
  ];
}

export function generateLayersCss(): string {
  return `/* Canonical CSS cascade layer order for @nodetool-ai/ui and editor packages.\n * Generated from packages/ui/src/tokenSource.ts. */\n${CASCADE_LAYER_STATEMENT}\n`;
}

export function generateTokensCss(): string {
  const shadowDerivedEntries: Array<readonly [string, string]> = [
    ["--nt-focus-ring", TOKEN_FOCUS_RING.ring],
    ["--nt-shadow-ambient", TOKEN_SHADOWS.ambient],
    ["--nt-shadow-sm", TOKEN_SHADOWS.sm],
    ["--nt-shadow-md", TOKEN_SHADOWS.md],
    ["--nt-shadow-lg", TOKEN_SHADOWS.lg],
    ["--nt-shadow-xl", TOKEN_SHADOWS.xl],
    ["--nt-shadow-panel-left", TOKEN_SHADOWS.panelLeft],
    ["--nt-shadow-panel-right", TOKEN_SHADOWS.panelRight],
    ["--shadow-ambient", "var(--nt-shadow-ambient)"],
    ["--shadow-sm", "var(--nt-shadow-sm)"],
    ["--shadow-md", "var(--nt-shadow-md)"],
    ["--shadow-lg", "var(--nt-shadow-lg)"],
    ["--shadow-xl", "var(--nt-shadow-xl)"],
    ["--shadow-panel-left", "var(--nt-shadow-panel-left)"],
    ["--shadow-panel-right", "var(--nt-shadow-panel-right)"]
  ];

  const rootEntries: Array<readonly [string, string]> = [
    ["color-scheme", "dark"],
    // Spacing scale (4px grid + 2px micro step) + legacy --spacing-* aliases.
    ...Object.entries(TOKEN_SPACING_PX).map(([k, v]): readonly [string, string] => [
      `--nt-space-${k}`,
      v === 0 ? "0" : `${v}px`
    ]),
    ...Object.entries(TOKEN_SPACING_PX).map(([k]): readonly [string, string] => [
      `--spacing-${k}`,
      `var(--nt-space-${k})`
    ]),
    // Radius scale + legacy --rounded-* concrete custom properties.
    ...Object.entries(TOKEN_RADII).map(([k, v]): readonly [string, string] => [
      `--nt-radius-${k}`,
      v
    ]),
    ["--nt-radius-control", TOKEN_CONTROL.radius],
    ...Object.entries(TOKEN_RADII).map(([k, v]): readonly [string, string] => [
      `--rounded-${k}`,
      v
    ]),
    // Control sizes.
    ...Object.entries(TOKEN_CONTROL.height).map(([k, v]): readonly [string, string] => [
      `--nt-control-height-${k}`,
      `${v}px`
    ]),
    ["--nt-control-pad-x-compact", `${TOKEN_CONTROL.paddingX.compact}px`],
    ["--nt-control-pad-x-normal", `${TOKEN_CONTROL.paddingX.normal}px`],
    // Icon sizes.
    ...Object.entries(TOKEN_ICON_SIZE).map(([k, v]): readonly [string, string] => [
      `--nt-icon-size-${k}`,
      `${v}px`
    ]),
    // Typography + legacy --fontFamily* / --fontSize* aliases.
    ["--nt-font-sans", TOKEN_FONT_FAMILIES.sans],
    ["--nt-font-mono", TOKEN_FONT_FAMILIES.mono],
    ["--fontFamily1", "var(--nt-font-sans)"],
    ["--fontFamily2", "var(--nt-font-mono)"],
    ...buildFontSizeDeclarations(TOKEN_TEXT_SIZE_SCALES.default),
    ["--nt-font-weight-normal", String(TOKEN_FONT_WEIGHTS.normal)],
    ["--nt-font-weight-medium", String(TOKEN_FONT_WEIGHTS.medium)],
    ["--nt-font-weight-semibold", String(TOKEN_FONT_WEIGHTS.semibold)],
    // Motion + legacy --motion-* aliases.
    ["--nt-motion-fast", TOKEN_MOTION.fast],
    ["--nt-motion-medium", TOKEN_MOTION.medium],
    ["--nt-motion-normal", TOKEN_MOTION.normal],
    ["--nt-motion-slow", TOKEN_MOTION.slow],
    ["--nt-motion-spin", TOKEN_MOTION.spin],
    ["--nt-motion-pulse", TOKEN_MOTION.pulse],
    ["--motion-fast", "var(--nt-motion-fast)"],
    ["--motion-medium", "var(--nt-motion-medium)"],
    ["--motion-normal", "var(--nt-motion-normal)"],
    ["--motion-slow", "var(--nt-motion-slow)"],
    ["--motion-spin", "var(--nt-motion-spin)"],
    ["--motion-pulse", "var(--nt-motion-pulse)"],
    // Focus ring offset.
    ["--nt-focus-ring-offset", TOKEN_FOCUS_RING.offset],
    // In-surface z-index tiers.
    ["--nt-z-base", String(TOKEN_Z_INDEX.base)],
    ["--nt-z-raised", String(TOKEN_Z_INDEX.raised)],
    ["--nt-z-dropdown", String(TOKEN_Z_INDEX.dropdown)],
    ["--nt-z-sticky", String(TOKEN_Z_INDEX.sticky)],
    ["--nt-z-overlay", String(TOKEN_Z_INDEX.overlay)],
    ["--nt-z-modal", String(TOKEN_Z_INDEX.modal)],
    ["--nt-z-tooltip", String(TOKEN_Z_INDEX.tooltip)],
    ["--nt-z-toast", String(TOKEN_Z_INDEX.toast)],
    ["--nt-z-canvas-tag-overlay", String(TOKEN_Z_INDEX.canvasTagOverlay)],
    // Default dark-first palette and elevation shadows.
    ["--nt-shadow-alpha", "1"],
    ...Object.entries(TOKEN_COLORS_DARK),
    ...shadowDerivedEntries
  ];

  const darkEntries: Array<readonly [string, string]> = [
    ["color-scheme", "dark"],
    ["--nt-shadow-alpha", "1"],
    ...Object.entries(TOKEN_COLORS_DARK),
    ...shadowDerivedEntries
  ];

  const lightEntries: Array<readonly [string, string]> = [
    ["color-scheme", "light"],
    ["--nt-shadow-alpha", "0.3"],
    ...Object.entries(TOKEN_COLORS_LIGHT),
    ...shadowDerivedEntries
  ];

  const darkSoftEntries: Array<readonly [string, string]> = [
    ["color-scheme", "dark"],
    ["--nt-shadow-alpha", "0.7"],
    ...Object.entries(TOKEN_COLORS_DARK_SOFT),
    ...shadowDerivedEntries
  ];

  const lightSoftEntries: Array<readonly [string, string]> = [
    ["color-scheme", "light"],
    ["--nt-shadow-alpha", "0.3"],
    ...Object.entries(TOKEN_COLORS_LIGHT_SOFT),
    ...shadowDerivedEntries
  ];

  const textSizeBlocks = (
    Object.entries(TOKEN_TEXT_SIZE_SCALES) as Array<
      [keyof typeof TOKEN_TEXT_SIZE_SCALES, (typeof TOKEN_TEXT_SIZE_SCALES)[keyof typeof TOKEN_TEXT_SIZE_SCALES]]
    >
  ).flatMap(([size, scale]) => [
    "",
    `  [data-nt-text-size="${size}"],`,
    `  :host([data-nt-text-size="${size}"]) {`,
    formatDeclarations(buildFontSizeDeclarations(scale), "    "),
    "  }"
  ]);

  return [
    "/* Generated design tokens for @nodetool-ai/ui.",
    " * Source of truth: packages/ui/src/tokenSource.ts. */",
    "@layer nt.tokens {",
    "  :root,",
    "  :host {",
    formatDeclarations(rootEntries, "    "),
    "  }",
    "",
    "  .dark,",
    "  :host(.dark),",
    '  [data-nt-scheme="dark"],',
    '  :host([data-nt-scheme="dark"]) {',
    formatDeclarations(darkEntries, "    "),
    "  }",
    "",
    "  .light,",
    "  :host(.light),",
    '  [data-nt-scheme="light"],',
    '  :host([data-nt-scheme="light"]) {',
    formatDeclarations(lightEntries, "    "),
    "  }",
    "",
    "  .soft,",
    "  :root.dark-soft,",
    "  :host(.dark-soft),",
    '  [data-nt-contrast="soft"],',
    '  :host([data-nt-contrast="soft"]),',
    '  :root.dark[data-nt-contrast="soft"],',
    '  :host(.dark[data-nt-contrast="soft"]),',
    '  [data-nt-scheme="dark"][data-nt-contrast="soft"],',
    '  :host([data-nt-scheme="dark"][data-nt-contrast="soft"]),',
    '  [data-nt-scheme="dark"] [data-nt-contrast="soft"],',
    '  [data-nt-contrast="soft"] [data-nt-scheme="dark"] {',
    formatDeclarations(darkSoftEntries, "    "),
    "  }",
    "",
    "  :root.light-soft,",
    "  :host(.light-soft),",
    '  :root.light[data-nt-contrast="soft"],',
    '  :host(.light[data-nt-contrast="soft"]),',
    '  [data-nt-scheme="light"][data-nt-contrast="soft"],',
    '  :host([data-nt-scheme="light"][data-nt-contrast="soft"]),',
    '  [data-nt-scheme="light"] [data-nt-contrast="soft"],',
    '  [data-nt-contrast="soft"] [data-nt-scheme="light"] {',
    formatDeclarations(lightSoftEntries, "    "),
    "  }",
    ...textSizeBlocks,
    "}",
    ""
  ].join("\n");
}

export function generateStylesCss(): string {
  const bridgeEntries = Object.entries(CANVAS_THEME_BRIDGE);
  return [
    "/* @nodetool-ai/ui canonical cascade order, tokens, and theme bridges.",
    " * Source of truth: packages/ui/src/tokenSource.ts. */",
    CASCADE_LAYER_STATEMENT,
    '@import "./tokens.css";',
    '@import "./styles/layoutText.css";',
    '@import "./styles/surfacesFeedback.css";',
    '@import "./styles/controlParts.css";',
    '@import "./styles/overlaysPop.css";',
    '@import "./styles/dialogsTabs.css";',
    '@import "./styles/interactiveControls.css";',
    '@import "./styles/selectControls.css";',
    '@import "./styles/formInputs.css";',
    '@import "./styles/actionButtons.css";',
    '@import "./styles/compositeSurfaces.css";',
    '@import "./styles/specializedMedia.css";',
    "",
    "@layer nt.components {",
    "  /* Opt-in bridge mapping --nt-* tokens onto @nodetool-ai/canvas-stage --nt-canvas-* tokens.",
    "   * Keeps Layer FS independent of Layer F1 (Pi Roam never loads @nodetool-ai/ui). */",
    "  .nt-canvas-theme {",
    formatDeclarations(bridgeEntries, "    "),
    "  }",
    "",
    "  /* Framework-free Material SVG icons (@nodetool-ai/ui/icons). */",
    "  .nt-icon {",
    "    display: inline-block;",
    "    width: 1em;",
    "    height: 1em;",
    "    font-size: var(--nt-icon-size, 1em);",
    "    fill: currentColor;",
    "    flex-shrink: 0;",
    "    user-select: none;",
    "    vertical-align: middle;",
    "  }",
    "",
    "  .nt-icon--xs {",
    "    font-size: var(--nt-icon-size, var(--nt-icon-size-xs));",
    "  }",
    "",
    "  .nt-icon--sm {",
    "    font-size: var(--nt-icon-size, var(--nt-icon-size-sm));",
    "  }",
    "",
    "  .nt-icon--md {",
    "    font-size: var(--nt-icon-size, var(--nt-icon-size-md));",
    "  }",
    "",
    "  .nt-icon--lg {",
    "    font-size: var(--nt-icon-size, var(--nt-icon-size-lg));",
    "  }",
    "",
    "  .nt-icon--inherit {",
    "    font-size: var(--nt-icon-size, inherit);",
    "  }",
    "",
    "  .nt-icon--tone-primary {",
    "    color: var(--nt-color-primary);",
    "  }",
    "",
    "  .nt-icon--tone-secondary {",
    "    color: var(--nt-color-secondary);",
    "  }",
    "",
    "  .nt-icon--tone-muted {",
    "    color: var(--nt-color-text-secondary);",
    "  }",
    "",
    "  .nt-icon--tone-disabled {",
    "    color: var(--nt-color-text-disabled);",
    "  }",
    "",
    "  .nt-icon--tone-error {",
    "    color: var(--nt-color-error);",
    "  }",
    "",
    "  .nt-icon--tone-warning {",
    "    color: var(--nt-color-warning);",
    "  }",
    "",
    "  .nt-icon--tone-success {",
    "    color: var(--nt-color-success);",
    "  }",
    "",
    "  .nt-icon--tone-info {",
    "    color: var(--nt-color-info);",
    "  }",
    "}",
    ""
  ].join("\n");
}
