import type {} from "@mui/material/Button";
import type {} from "@mui/material/themeCssVarsAugmentation";
import type { Theme as MuiTheme } from "@mui/material/styles";

declare module "@mui/material/styles" {
  interface CssThemeVariables {
    enabled: true;
  }

  interface PaletteOptions {
    c_bg_comment?: string;
    c_brightest?: string;
    c_black?: string;
    c_white?: string;
    c_background?: string;
    c_node_menu?: string;
    c_selection?: string;
    c_input?: string;
    c_output?: string;
    c_attention?: string;
    c_delete?: string;
    c_debug?: string;
    c_job?: string;
    c_node?: string;
    c_folder?: string;
    c_progress?: string;
    c_link?: string;
    c_link_visited?: string;
    c_scroll_bg?: string;
    c_scroll_hover?: string;
    c_scroll_thumb?: string;
    c_node_bg?: string;
    c_node_bg_group?: string;
    c_node_header_bg?: string;
    c_node_header_bg_group?: string;
    c_bg_loop?: string;
    c_bg_group?: string;
    c_editor_bg_color?: string;
    c_editor_grid_color?: string;
    c_editor_axis_color?: string;
    c_selection_rect?: string;
    c_scrim_soft?: string;
    c_scrim?: string;
    c_scrim_strong?: string;
    c_overlay_subtle?: string;
    c_overlay?: string;
    c_overlay_strong?: string;
    c_timeline_chord?: string;
    c_timeline_chord_fill?: string;
    c_timeline_range?: string;
    c_timeline_range_fill?: string;
    c_shadow_alpha?: string;
    c_provider_api?: string;
    c_provider_local?: string;
    c_provider_hf?: string;
    c_app_header?: string;
    c_tabs_header?: string;
    c_gray0?: string;
    c_gray1?: string;
    c_gray2?: string;
    c_gray3?: string;
    c_gray4?: string;
    c_gray5?: string;
    c_gray6?: string;
    c_hl1?: string;
    c_hl2?: string;
    providerApi?: string;
    providerLocal?: string;
    providerHf?: string;
    background?: { default?: string; paper?: string };
    Paper?: {
      default?: string;
      paper?: string;
      overlay?: string;
    };
    glass?: {
      blur?: string;
      backgroundDialog?: string;
      backgroundDialogContent?: string;
    };
    rounded?: {
      dialog?: string;
      node?: string;
      buttonSmall?: string;
      buttonLarge?: string;
    };
  }

  interface Palette {
    c_black?: string;
    c_bg_comment?: string;
    c_brightest?: string;
    c_white?: string;
    c_background?: string;
    c_node_menu?: string;
    c_selection?: string;
    c_input?: string;
    c_output?: string;
    c_attention?: string;
    c_delete?: string;
    c_debug?: string;
    c_job?: string;
    c_node?: string;
    c_folder?: string;
    c_progress?: string;
    c_link?: string;
    c_link_visited?: string;
    c_scroll_bg?: string;
    c_scroll_hover?: string;
    c_scroll_thumb?: string;
    c_node_bg?: string;
    c_node_bg_group?: string;
    c_node_header_bg?: string;
    c_node_header_bg_group?: string;
    c_bg_loop?: string;
    c_bg_group?: string;
    c_editor_bg_color?: string;
    c_editor_grid_color?: string;
    c_editor_axis_color?: string;
    c_selection_rect?: string;
    c_scrim_soft?: string;
    c_scrim?: string;
    c_scrim_strong?: string;
    c_overlay_subtle?: string;
    c_overlay?: string;
    c_overlay_strong?: string;
    c_timeline_chord?: string;
    c_timeline_chord_fill?: string;
    c_timeline_range?: string;
    c_timeline_range_fill?: string;
    c_shadow_alpha?: string;
    c_provider_api?: string;
    c_provider_local?: string;
    c_provider_hf?: string;
    c_app_header?: string;
    c_tabs_header?: string;
    c_gray0?: string;
    c_gray1?: string;
    c_gray2?: string;
    c_gray3?: string;
    c_gray4?: string;
    c_gray5?: string;
    c_gray6?: string;
    c_hl1?: string;
    c_hl2?: string;
    providerApi?: string;
    providerLocal?: string;
    providerHf?: string;
    background: { default: string; paper: string };
    Paper: {
      default: string;
      paper: string;
      overlay: string;
    };
    glass: {
      blur: string;
      backgroundDialog: string;
      backgroundDialogContent: string;
    };
    rounded: {
      dialog: string;
      node: string;
      buttonSmall: string;
      buttonLarge: string;
    };
  }

  interface ThemeOptions {
    fontSizeGiant?: string;
    fontSizeBig?: string;
    fontSizeNormal?: string;
    fontSizeSmall?: string;
    fontSizeSmaller?: string;
    fontFamily1?: string;
    fontFamily2?: string;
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
    editor?: {
      heightNode?: string;
      heightInspector?: string;
      padXNode?: string;
      padYNode?: string;
      padXInspector?: string;
      padYInspector?: string;
      controlRadius?: string;
    };
    virtualScroll?: {
      overscan?: {
        small?: number;
        normal?: number;
        large?: number;
        gridRow?: number;
      };
    };
  }

  interface Theme {
    fontSizeGiant: string;
    fontSizeBig: string;
    fontSizeNormal: string;
    fontSizeSmall: string;
    fontSizeSmaller: string;
    fontFamily1: string;
    fontFamily2: string;
    rounded: {
      xs: string;
      sm: string;
      md: string;
      lg: string;
      xl: string;
      xxl: string;
      pill: string;
      circle: string;
      dialog: string;
      node: string;
      buttonSmall: string;
      buttonLarge: string;
    };
    editor: {
      heightNode: string;
      heightInspector: string;
      padXNode: string;
      padYNode: string;
      padXInspector: string;
      padYInspector: string;
      controlRadius: string;
    };
    virtualScroll: {
      overscan: {
        small: number;
        normal: number;
        large: number;
        gridRow: number;
      };
    };
  }

  interface CssVarsThemeOptions {
    fontSizeGiant?: string;
    fontSizeBig?: string;
    fontSizeNormal?: string;
    fontSizeSmall?: string;
    fontSizeSmaller?: string;
    fontFamily1?: string;
    fontFamily2?: string;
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
    editor?: {
      heightNode?: string;
      heightInspector?: string;
      padXNode?: string;
      padYNode?: string;
      padXInspector?: string;
      padYInspector?: string;
      controlRadius?: string;
    };
    virtualScroll?: {
      overscan?: {
        small?: number;
        normal?: number;
        large?: number;
        gridRow?: number;
      };
    };
  }

  interface CssVarsTheme {
    fontSizeGiant: string;
    fontSizeBig: string;
    fontSizeNormal: string;
    fontSizeSmall: string;
    fontSizeSmaller: string;
    fontFamily1: string;
    fontFamily2: string;
    rounded: {
      xs: string;
      sm: string;
      md: string;
      lg: string;
      xl: string;
      xxl: string;
      pill: string;
      circle: string;
      dialog: string;
      node: string;
      buttonSmall: string;
      buttonLarge: string;
    };
    editor: {
      heightNode: string;
      heightInspector: string;
      padXNode: string;
      padYNode: string;
      padXInspector: string;
      padYInspector: string;
      controlRadius: string;
    };
    virtualScroll: {
      overscan: {
        small: number;
        normal: number;
        large: number;
        gridRow: number;
      };
    };
  }

  interface PaletteCommonChannel {
    whiteChannel: string;
    blackChannel: string;
  }

  interface PaletteActionChannel {
    hoverChannel: string;
  }

  interface Color {
    0?: string;
    850?: string;
    1000?: string;
  }

  interface ThemeVars {
    fontSizeGiant: string;
    fontSizeBig: string;
    fontSizeNormal: string;
    fontSizeSmall: string;
    fontSizeSmaller: string;
    fontFamily1: string;
    fontFamily2: string;
    rounded: {
      xs: string;
      sm: string;
      md: string;
      lg: string;
      xl: string;
      xxl: string;
      pill: string;
      circle: string;
      dialog: string;
      node: string;
      buttonSmall: string;
      buttonLarge: string;
    };
    editor: {
      heightNode: string;
      heightInspector: string;
      padXNode: string;
      padYNode: string;
      padXInspector: string;
      padYInspector: string;
      controlRadius: string;
    };
    virtualScroll: {
      overscan: {
        small: string;
        normal: string;
        large: string;
        gridRow: string;
      };
    };
  }

  interface ZIndex {
    behind: number;
    base: number;
    commandMenu: number;
    popover: number;
    autocomplete: number;
    popover2: number;
    floating: number;
    floatingPanel: number;
    highest: number;
  }
}

declare module "@mui/material/Button" {
  interface ButtonPropsVariantOverrides {
    medium: true;
  }
}

declare module "@emotion/react" {
  export interface Theme extends MuiTheme {}
}
