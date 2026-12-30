/**
 * Framework-free palette and theme structural types for @nodetool-ai/ui.
 *
 * Legacy theme module augmentations live in `@nodetool-ai/ui-mui-compat/themes`
 * so `@nodetool-ai/ui` stays framework-free.
 */

export interface NodeToolPaletteColor {
  main: string;
  light: string;
  dark: string;
  contrastText: string;
}

export interface NodeToolPaletteGrey {
  0: string;
  50: string;
  100: string;
  200: string;
  300: string;
  400: string;
  500: string;
  600: string;
  700: string;
  800: string;
  900: string;
  1000: string;
}

export interface NodeToolPalette {
  error: NodeToolPaletteColor;
  warning: NodeToolPaletteColor;
  info: NodeToolPaletteColor;
  success: NodeToolPaletteColor;
  primary: NodeToolPaletteColor;
  secondary: NodeToolPaletteColor;
  grey: NodeToolPaletteGrey;
  background: {
    default: string;
    paper: string;
  };
  text: {
    primary: string;
    secondary: string;
    disabled: string;
  };
  action: {
    active: string;
    hover: string;
    hoverOpacity: number;
    selected: string;
    selectedOpacity: number;
    disabled: string;
    disabledOpacity: number;
    disabledBackground: string;
    focus: string;
    focusOpacity: number;
    activatedOpacity: number;
  };
  Paper: {
    default: string;
    paper: string;
    overlay: string;
  };
  divider: string;
  glass: {
    blur: string;
    backgroundDialog: string;
    backgroundDialogContent: string;
  };
  c_black: string;
  c_bg_comment: string;
  c_brightest: string;
  c_white: string;
  c_background: string;
  c_node_menu: string;
  c_selection: string;
  c_input: string;
  c_output: string;
  c_attention: string;
  c_delete: string;
  c_debug: string;
  c_job: string;
  c_node: string;
  c_folder: string;
  c_progress: string;
  c_link: string;
  c_link_visited: string;
  c_scroll_bg: string;
  c_scroll_hover: string;
  c_scroll_thumb: string;
  c_node_bg: string;
  c_node_bg_group: string;
  c_node_header_bg: string;
  c_node_header_bg_group: string;
  c_bg_loop: string;
  c_bg_group: string;
  c_editor_bg_color: string;
  c_editor_grid_color: string;
  c_editor_axis_color: string;
  c_selection_rect: string;
  c_scrim_soft: string;
  c_scrim: string;
  c_scrim_strong: string;
  c_overlay_subtle: string;
  c_overlay: string;
  c_overlay_strong: string;
  c_timeline_chord: string;
  c_timeline_chord_fill: string;
  c_timeline_range: string;
  c_timeline_range_fill: string;
  c_shadow_alpha: string;
  c_provider_api: string;
  c_provider_local: string;
  c_provider_hf: string;
  c_app_header: string;
  c_tabs_header: string;
  c_gray0: string;
  c_gray1: string;
  c_gray2: string;
  c_gray3: string;
  c_gray4: string;
  c_gray5: string;
  c_gray6: string;
  c_hl1: string;
  c_hl2: string;
  providerApi?: string;
  providerLocal?: string;
  providerHf?: string;
  AppBar?: { defaultBg?: string };
  Avatar?: { defaultBg?: string };
  Button?: { inheritContainedBg?: string; inheritContainedHoverBg?: string };
  Chip?: {
    defaultBorder?: string;
    defaultAvatarColor?: string;
    defaultIconColor?: string;
  };
  StepConnector?: { border?: string };
  StepContent?: { border?: string };
  Switch?: { defaultDisabledColor?: string };
}

/**
 * Minimal structural theme shape consumed by token and style helpers so both
 * legacy themes and framework-free callers pass cleanly.
 */
export interface ThemeVarsLike {
  vars?: {
    palette?: {
      common?: { blackChannel?: string; white?: string };
      c_shadow_alpha?: string;
      c_scroll_thumb?: string;
      c_scroll_bg?: string;
      c_scroll_hover?: string;
      c_attention?: string;
      action?: {
        disabledBackground?: string;
        disabled?: string;
        hover?: string;
        selected?: string;
      };
      grey?: Partial<NodeToolPaletteGrey>;
      Paper?: { overlay?: string; paper?: string };
      divider?: string;
      text?: { primary?: string; secondary?: string; disabled?: string };
      primary?: { main?: string; contrastText?: string };
      error?: { main?: string };
    };
  };
  fontFamily1?: string;
  fontFamily2?: string;
  fontSizeBig?: string;
  fontSizeSmall?: string;
  rounded?: {
    xs?: string;
    sm?: string;
    md?: string;
    lg?: string;
    xl?: string;
    xxl?: string;
    pill?: string;
    circle?: string;
    dialog?: string;
    node?: string;
    buttonSmall?: string;
    buttonLarge?: string;
  };
  spacing?: (...values: number[]) => string;
}

export interface SpacingTheme {
  spacing: (value: number) => string;
}
