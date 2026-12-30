/**
 * Single framework-free token source for @nodetool-ai/ui.
 *
 * Defines the canonical CSS cascade layer order, spacing, radii, shadows,
 * motion, typography, control sizes, focus ring, breakpoints, and in-surface
 * z-index scales matching docs/DESIGN.md, ThemeNodetool.tsx, and
 * web/src/styles/vars.css.
 *
 * During coexistence with MUI, --nt-color-* tokens alias MUI's live
 * --palette-* custom properties so dark, light, and soft-contrast modes never
 * drift.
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

export const TOKEN_FONT_SIZES = {
  display: "var(--fontSizeGiant, 22px)",
  title: "var(--fontSizeBig, 18px)",
  body: "var(--fontSizeNormal, 15px)",
  label: "var(--fontSizeSmall, 13px)",
  caption: "var(--fontSizeSmaller, 11px)"
} as const;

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
  `${TOKEN_SHADOW_GEOMETRIES[level]} rgba(var(--palette-common-blackChannel, 0 0 0) / calc(${TOKEN_SHADOW_OPACITIES[level]} * var(--nt-shadow-alpha, var(--palette-c_shadow_alpha, 1))))`;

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

/** Coexistence semantic color aliases pointing at live MUI --palette-* vars. */
export const TOKEN_COLOR_ALIASES = {
  "--nt-color-bg": "var(--palette-background-default)",
  "--nt-color-surface": "var(--palette-background-paper)",
  "--nt-color-surface-elevated": "var(--palette-Paper-paper, var(--palette-background-paper))",
  "--nt-color-surface-overlay": "var(--palette-Paper-overlay, var(--palette-background-paper))",
  "--nt-color-text": "var(--palette-text-primary)",
  "--nt-color-text-secondary": "var(--palette-text-secondary)",
  "--nt-color-text-disabled": "var(--palette-text-disabled)",
  "--nt-color-divider": "var(--palette-divider)",
  "--nt-color-primary": "var(--palette-primary-main)",
  "--nt-color-primary-contrast": "var(--palette-primary-contrastText)",
  "--nt-color-secondary": "var(--palette-secondary-main)",
  "--nt-color-error": "var(--palette-error-main)",
  "--nt-color-warning": "var(--palette-warning-main)",
  "--nt-color-success": "var(--palette-success-main)",
  "--nt-color-info": "var(--palette-info-main)",
  "--nt-color-action-hover": "var(--palette-action-hover)",
  "--nt-color-action-selected": "var(--palette-action-selected)",
  "--nt-color-action-disabled": "var(--palette-action-disabled)",
  "--nt-color-action-disabled-bg": "var(--palette-action-disabledBackground)",
  "--nt-color-scrim-soft": "var(--palette-c_scrim_soft)",
  "--nt-color-scrim": "var(--palette-c_scrim)",
  "--nt-color-scrim-strong": "var(--palette-c_scrim_strong)",
  "--nt-color-overlay-subtle": "var(--palette-c_overlay_subtle)",
  "--nt-color-overlay": "var(--palette-c_overlay)",
  "--nt-color-overlay-strong": "var(--palette-c_overlay_strong)",
  "--nt-color-selection": "var(--palette-c_selection)",
  "--nt-color-selection-rect": "var(--palette-c_selection_rect)",
  "--nt-color-scroll-bg": "var(--palette-c_scroll_bg)",
  "--nt-color-scroll-thumb": "var(--palette-c_scroll_thumb)",
  "--nt-color-scroll-hover": "var(--palette-c_scroll_hover)"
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

function formatDeclarations(entries: ReadonlyArray<readonly [string, string]>, indent: string): string {
  return entries.map(([prop, val]) => `${indent}${prop}: ${val};`).join("\n");
}

export function generateLayersCss(): string {
  return `/* Canonical CSS cascade layer order for @nodetool-ai/ui and editor packages.\n * Generated from packages/ui/src/tokenSource.ts. */\n${CASCADE_LAYER_STATEMENT}\n`;
}

export function generateTokensCss(): string {
  const rootEntries: Array<readonly [string, string]> = [
    // Legacy rounded custom properties decoupled from MuiCssBaseline resets (OPUS-8).
    ...Object.entries(TOKEN_RADII).map(([k, v]): readonly [string, string] => [`--rounded-${k}`, v]),
    // Spacing scale (4px grid + 2px micro step).
    ...Object.entries(TOKEN_SPACING_PX).map(([k, v]): readonly [string, string] => [
      `--nt-space-${k}`,
      v === 0 ? "0" : `${v}px`
    ]),
    // Radius scale.
    ...Object.entries(TOKEN_RADII).map(([k, v]): readonly [string, string] => [`--nt-radius-${k}`, v]),
    ["--nt-radius-control", TOKEN_CONTROL.radius],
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
    // Typography.
    ["--nt-font-sans", TOKEN_FONT_FAMILIES.sans],
    ["--nt-font-mono", TOKEN_FONT_FAMILIES.mono],
    ["--nt-font-size-display", TOKEN_FONT_SIZES.display],
    ["--nt-font-size-title", TOKEN_FONT_SIZES.title],
    ["--nt-font-size-body", TOKEN_FONT_SIZES.body],
    ["--nt-font-size-label", TOKEN_FONT_SIZES.label],
    ["--nt-font-size-caption", TOKEN_FONT_SIZES.caption],
    ["--nt-font-weight-normal", String(TOKEN_FONT_WEIGHTS.normal)],
    ["--nt-font-weight-medium", String(TOKEN_FONT_WEIGHTS.medium)],
    ["--nt-font-weight-semibold", String(TOKEN_FONT_WEIGHTS.semibold)],
    // Motion.
    ["--nt-motion-fast", TOKEN_MOTION.fast],
    ["--nt-motion-medium", TOKEN_MOTION.medium],
    ["--nt-motion-normal", TOKEN_MOTION.normal],
    ["--nt-motion-slow", TOKEN_MOTION.slow],
    ["--nt-motion-spin", TOKEN_MOTION.spin],
    ["--nt-motion-pulse", TOKEN_MOTION.pulse],
    // Elevation shadows.
    ["--nt-shadow-ambient", TOKEN_SHADOWS.ambient],
    ["--nt-shadow-sm", TOKEN_SHADOWS.sm],
    ["--nt-shadow-md", TOKEN_SHADOWS.md],
    ["--nt-shadow-lg", TOKEN_SHADOWS.lg],
    ["--nt-shadow-xl", TOKEN_SHADOWS.xl],
    ["--nt-shadow-panel-left", TOKEN_SHADOWS.panelLeft],
    ["--nt-shadow-panel-right", TOKEN_SHADOWS.panelRight],
    // Focus ring.
    ["--nt-focus-ring", TOKEN_FOCUS_RING.ring],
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
    // Coexistence color aliases pointing at live MUI --palette-* variables.
    ...Object.entries(TOKEN_COLOR_ALIASES)
  ];

  const schemeDerivedEntries: Array<readonly [string, string]> = [
    ["--nt-focus-ring", TOKEN_FOCUS_RING.ring],
    ["--nt-shadow-ambient", TOKEN_SHADOWS.ambient],
    ["--nt-shadow-sm", TOKEN_SHADOWS.sm],
    ["--nt-shadow-md", TOKEN_SHADOWS.md],
    ["--nt-shadow-lg", TOKEN_SHADOWS.lg],
    ["--nt-shadow-xl", TOKEN_SHADOWS.xl],
    ["--nt-shadow-panel-left", TOKEN_SHADOWS.panelLeft],
    ["--nt-shadow-panel-right", TOKEN_SHADOWS.panelRight]
  ];

  const darkEntries: Array<readonly [string, string]> = [
    ["color-scheme", "dark"],
    ["--nt-shadow-alpha", "var(--palette-c_shadow_alpha, 1)"],
    ...Object.entries(TOKEN_COLOR_ALIASES),
    ...schemeDerivedEntries
  ];

  const lightEntries: Array<readonly [string, string]> = [
    ["color-scheme", "light"],
    ["--nt-shadow-alpha", "var(--palette-c_shadow_alpha, 0.35)"],
    ...Object.entries(TOKEN_COLOR_ALIASES),
    ...schemeDerivedEntries
  ];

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
    "  :host(.dark) {",
    formatDeclarations(darkEntries, "    "),
    "  }",
    "",
    "  .light,",
    "  :host(.light) {",
    formatDeclarations(lightEntries, "    "),
    "  }",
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
