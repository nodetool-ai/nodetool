declare module "@mui/material/styles" {
  interface CssThemeVariables {
    enabled: true;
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
    /**
     * Minimal editor-specific values (kept small; expand only when needed).
     * Used behind editor marker classes so styles don't leak globally.
     */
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

  // When using @mui/material with CSS variables, many APIs use CssVarsTheme
  // Merge our custom fields there as well to satisfy callback typings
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

  // Extend ZIndex with app-specific levels used across the project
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

import type {} from "@mui/material/Button";

declare module "@mui/material/Button" {
  interface ButtonPropsVariantOverrides {
    medium: true;
  }
}


import type {} from "@mui/material/themeCssVarsAugmentation";
import type { Theme as MuiTheme } from "@mui/material/styles";

declare module "@emotion/react" {
  export interface Theme extends MuiTheme {}
}
