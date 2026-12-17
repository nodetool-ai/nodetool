import { createTheme, type ThemeOptions } from "@mui/material/styles";
import { scaleShadowsByScheme } from "./scaleShadowsByScheme";
import type {} from "@mui/material/themeCssVarsAugmentation";
import { paletteDark } from "./paletteDark";
import { paletteLight } from "./paletteLight";
import { paletteDarkSoft, paletteLightSoft } from "./paletteSoft";
import { editorControlsComponents } from "./components/editorControls";
import {
  DEFAULT_TEXT_SIZE,
  TEXT_SIZE_SCALES,
  type TextSize
} from "./textSizes";
import { DEFAULT_THEME_CONTRAST, type ThemeContrast } from "./themeContrasts";
import { ButtonSpinner, CONTROL, MOTION } from "../ui_primitives";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../../config/constants";

/** Palette colours a button can take, whose colours it keeps while busy. */
type BusyTone =
  | "primary"
  | "secondary"
  | "success"
  | "warning"
  | "error"
  | "info";

const CHIP_TONES = [
  "primary",
  "secondary",
  "success",
  "warning",
  "error",
  "info"
] as const;

// Latin subsets only. The unsuffixed `@fontsource/<font>/<weight>.css` files
// declare every subset the family ships (cyrillic, cyrillic-ext, greek,
// greek-ext, vietnamese, latin, latin-ext) — 7 @font-face rules per weight,
// 56 across the two families, in the render-blocking entry stylesheet. The UI
// is latin, so the other subsets only ever cost parse time.
// (`@fontsource/inter` with no path is an alias for its 400 weight; importing
// both duplicated every rule.)
import "@fontsource/inter/latin-200.css";
import "@fontsource/inter/latin-300.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-600.css";

import "@fontsource/jetbrains-mono/latin-200.css";
import "@fontsource/jetbrains-mono/latin-300.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-600.css";

// Theme augmentation moved to a single global file `theme.d.ts` to avoid duplication

const nodetoolThemeOptions: ThemeOptions = {
  cssVariables: {
    cssVarPrefix: "",
    colorSchemeSelector: "class"
  },
  colorSchemes: {
    light: {
      palette: paletteLight
    },
    dark: {
      palette: paletteDark
    }
  },
  // Canonical sans type scale — five sizes (22 / 18 / 15 / 13 / 11px), five
  // names, no aliases. These fields are the SINGLE SOURCE OF TRUTH: MUI emits
  // them as the `--fontSize*` CSS custom properties that the rest of the app
  // references via `var(--fontSize*)`. Change a size HERE and it propagates
  // everywhere. See ui_primitives/tokens.ts (TYPOGRAPHY) for the size+weight
  // combinations.
  // The default sizes; createNodetoolTheme swaps in the user's text size
  // from TEXT_SIZE_SCALES.
  fontSizeGiant: "22px", // → display
  fontSizeBig: "18px", // → title
  fontSizeNormal: "15px", // → body
  fontSizeSmall: "13px", // → label
  fontSizeSmaller: "11px", // → caption
  fontFamily1: "'Inter', Arial, sans-serif",
  fontFamily2: "'JetBrains Mono', 'Inter', Arial, sans-serif",
  // Canonical border-radius tokens. Prefer these over hardcoded values.
  // Size scale (xs…xxl) for generic surfaces; semantic aliases below map to
  // concrete product concepts. Also exposed as `--rounded-<key>` CSS vars via
  // MuiCssBaseline so plain CSS files can reference them.
  rounded: {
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
  },
  // Minimal editor-specific values. Keep this small; expand only when needed.
  // Applied only behind editor marker classes to avoid cross-screen leakage.
  editor: {
    heightNode: `${CONTROL.height.sm}px`,
    heightInspector: `${CONTROL.height.md}px`,
    padXNode: "8px",
    padYNode: "4px",
    padXInspector: "10px",
    padYInspector: "6px",
    controlRadius: CONTROL.radius,
  },
  // TanStack Virtual overscan — extra item/row count rendered outside the viewport.
  virtualScroll: {
    overscan: {
      small: 10,
      normal: 25,
      large: 50,
      gridRow: 4
    }
  },
  typography: {
    fontFamily: "var(--fontFamily1)",
    fontSize: 15
  },
  spacing: 4,
  shape: {
    // MUI's base shape multiplier (unitless px) — the fallback radius for any
    // MUI component that reads `theme.shape.borderRadius`. Not a BORDER_RADIUS
    // token: component code uses BORDER_RADIUS.* / theme.rounded.*, this is the
    // theme-level default those tokens are defined alongside.
    // eslint-disable-next-line design-tokens/border-radius-tokens
    borderRadius: 6
  },
  zIndex: {
    // MUI
    mobileStepper: 1000,
    fab: 1050,
    speedDial: 1050,
    appBar: 1100,
    drawer: 1200,
    modal: 1300,
    snackbar: 1400,
    tooltip: 1500,

    // Nodetool
    behind: -1,
    base: 0,
    commandMenu: 9999,
    popover: 10001,
    popover2: 99990,
    autocomplete: 10002,
    floating: 10003,
    // Draggable floating panels that must sit above editor content and popovers
    // (node menu, asset viewer, find-in-workflow dialog).
    floatingPanel: 20000,
    highest: 100000
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: (theme) => ({
        // Expose `theme.rounded.*` as `--rounded-*` CSS custom properties on
        // :root so plain CSS files (and raw style props) can reference them.
        ":root": {
          "--rounded-xs": theme.rounded.xs,
          "--rounded-sm": theme.rounded.sm,
          "--rounded-md": theme.rounded.md,
          "--rounded-lg": theme.rounded.lg,
          "--rounded-xl": theme.rounded.xl,
          "--rounded-xxl": theme.rounded.xxl,
          "--rounded-pill": theme.rounded.pill,
          "--rounded-circle": theme.rounded.circle,
          "--rounded-dialog": theme.rounded.dialog,
          "--rounded-node": theme.rounded.node,
          "--rounded-buttonSmall": theme.rounded.buttonSmall,
          "--rounded-buttonLarge": theme.rounded.buttonLarge,
          "--z-index-node-handle": theme.zIndex.mobileStepper - 1,
          "--z-index-node-control-handle": theme.zIndex.mobileStepper,
          "--z-index-node-handle-tooltip": theme.zIndex.mobileStepper + 1,
          "--z-index-node-tooltip": theme.zIndex.popover2
        }
      })
    },
    MuiTypography: {
      styleOverrides: {
        // Headings collapse onto two sanctioned sans combos: h1–h3 use the
        // `title` style (18px/600); h4–h6 use the `label` style (13px/500).
        // Hierarchy is conveyed by margin, letter-spacing, color and case —
        // not by introducing extra font sizes.
        h1: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeBig, // 18px — title
          fontWeight: 600,
          letterSpacing: "-0.02em",
          marginTop: theme.spacing(4),
          marginBottom: theme.spacing(2),
          fontFamily: theme.fontFamily1,
          lineHeight: 1.3
        }),
        h2: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeBig, // 18px — title
          fontWeight: 600,
          letterSpacing: "-0.015em",
          marginTop: theme.spacing(4),
          marginBottom: theme.spacing(2),
          fontFamily: theme.fontFamily1,
          lineHeight: 1.3
        }),
        h3: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeBig, // 18px — title
          fontWeight: 600,
          letterSpacing: "-0.01em",
          marginTop: theme.spacing(3),
          marginBottom: theme.spacing(2),
          fontFamily: theme.fontFamily1,
          lineHeight: 1.3
        }),
        h4: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeSmall, // 13px — label
          fontWeight: 500,
          marginTop: theme.spacing(3),
          marginBottom: theme.spacing(1),
          fontFamily: theme.fontFamily1,
          color: theme.vars.palette.text.primary,
          lineHeight: 1.35,
          wordBreak: "break-word"
        }),
        h5: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeSmall, // 13px — label
          fontWeight: 500,
          letterSpacing: "0.02em",
          marginTop: theme.spacing(3),
          marginBottom: theme.spacing(1.5),
          fontFamily: theme.fontFamily1,
          color: theme.vars.palette.text.secondary,
          lineHeight: 1.35
        }),
        h6: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeSmall, // 13px — label
          fontWeight: 500,
          letterSpacing: "0.04em",
          textTransform: "uppercase",
          marginTop: theme.spacing(3),
          marginBottom: theme.spacing(1),
          fontFamily: theme.fontFamily1,
          color: theme.vars.palette.text.secondary
        }),
        body1: ({ theme }) => ({
          fontSize: theme.fontSizeNormal, // 15px — body
          fontFamily: theme.fontFamily1,
          fontWeight: 400,
          wordSpacing: "0",
          lineHeight: 1.45,
          marginTop: theme.spacing(0),
          marginBottom: theme.spacing(0)
        }),
        body2: ({ theme }) => ({
          fontSize: theme.fontSizeSmall, // 13px — label combo
          lineHeight: 1.4,
          fontWeight: 500,
          color: theme.vars.palette.text.secondary,
          fontFamily: theme.fontFamily1
        })
      }
    },
    // A button waiting on a response shows the button spinner where its
    // start icon sits; the label stays. EditorButton and ToolbarIconButton
    // draw the same spinner through their own `loading` prop. The button is
    // disabled while it waits but keeps its colours, so the one that is
    // working stands apart from the ones that are merely off.
    MuiButton: {
      defaultProps: {
        loadingPosition: "start",
        loadingIndicator: <ButtonSpinner />
      },
      styleOverrides: {
        root: ({ theme, ownerState }) => {
          const tone =
            ownerState.color && ownerState.color !== "inherit"
              ? theme.vars.palette[ownerState.color as BusyTone]
              : undefined;
          const busy =
            ownerState.variant === "contained"
              ? {
                  color: tone ? tone.contrastText : "inherit",
                  backgroundColor: tone
                    ? tone.main
                    : theme.vars.palette.action.selected
                }
              : ownerState.variant === "outlined"
                ? {
                    color: tone ? tone.main : "inherit",
                    borderColor: tone
                      ? `rgba(${tone.mainChannel} / 0.5)`
                      : theme.vars.palette.divider
                  }
                : { color: tone ? tone.main : "inherit" };
          return {
            minWidth: 36,
            textTransform: "none",
            fontWeight: 500,
            letterSpacing: "0.005em",
            borderRadius: theme.rounded.buttonLarge,
            boxShadow: "none",
            "&:hover": {
              boxShadow: "none"
            },
            '&.Mui-disabled[aria-busy="true"], &.MuiButton-loading': busy
          };
        },
        // MUI's small size is 0.8125rem at a 1.75 line height: text between
        // the 13px and 15px tokens in a 31px box. Small buttons sit beside
        // small controls, so they take the same text size and height.
        sizeSmall: ({ theme }) => ({
          fontSize: theme.fontSizeSmall, // 13px — label
          lineHeight: 1.35,
          minHeight: CONTROL.height.sm
        }),
        // One icon size per button size, so call sites never size the icon
        // they pass as startIcon or endIcon.
        iconSizeSmall: { "& > *:nth-of-type(1)": { fontSize: 16 } },
        iconSizeMedium: { "& > *:nth-of-type(1)": { fontSize: 18 } },
        iconSizeLarge: { "& > *:nth-of-type(1)": { fontSize: 20 } }
      }
    },
    MuiIconButton: {
      defaultProps: {
        loadingIndicator: <ButtonSpinner />
      },
      styleOverrides: {
        root: ({ theme }) => ({
          '&.Mui-disabled[aria-busy="true"], & .MuiIconButton-loadingIndicator':
            { color: theme.vars.palette.text.secondary }
        })
      }
    },
    MuiFormLabel: {
      styleOverrides: {
        root: ({ theme }) => ({
          fontSize: theme.fontSizeSmall, // 13px — label
          fontWeight: 500,
          lineHeight: "1em",
          color: theme.vars.palette.grey[0],
          "&.Mui-focused": {
            color: theme.vars.palette.primary.main
          }
        })
      }
    },
    MuiFormControl: {
      styleOverrides: {
        root: () => ({
          width: "100%"
        })
      }
    },
    MuiPopover: {
      styleOverrides: {
        root: ({ theme }) => ({ zIndex: theme.zIndex.popover2 })
      }
    },
    MuiModal: {
      styleOverrides: {
        root: ({ theme }) => ({ zIndex: theme.zIndex.modal })
      }
    },
    MuiToolbar: {
      styleOverrides: {
        dense: ({ theme }) => ({
          backgroundColor: theme.vars.palette.background.paper,
          height: "100%",
          display: "flex",
          justifyContent: "space-between"
        })
      }
    },
    MuiDialogTitle: {
      styleOverrides: {
        root: ({ theme }) => ({
          fontFamily: theme.fontFamily1,
          fontSize: theme.fontSizeBig, // 18px — title
          fontWeight: 600,
          letterSpacing: "-0.01em",
          // DialogTitle renders the h6 variant, which is an uppercase eyebrow;
          // dialog titles are sentence case.
          textTransform: "none"
        })
      }
    },
    MuiTooltip: {
      // One hover delay everywhere, including the primitives that wrap the
      // MUI Tooltip themselves (ToolbarIconButton, CopyButton, ...).
      defaultProps: {
        enterDelay: TOOLTIP_ENTER_DELAY,
        enterNextDelay: TOOLTIP_ENTER_NEXT_DELAY
      },
      styleOverrides: {
        tooltip: ({ theme }) => ({
          backgroundColor: "var(--palette-c_scrim_strong)",
          backdropFilter: "blur(8px)",
          border: `1px solid ${theme.vars.palette.divider}`,
          color: theme.vars.palette.text.primary,
          maxWidth: 300,
          fontSize: theme.fontSizeSmall, // 13px — label
          fontWeight: 500,
          borderRadius: theme.rounded.md,
          padding: theme.spacing(1.5, 2), // 6px / 8px
          boxShadow:
            "var(--shadow-lg), 0 0 0 1px rgba(255,255,255,0.04)",
          // The scrim is black in both schemes; light text needs a light
          // surface or every tooltip reads dark on dark.
          ...theme.applyStyles("light", {
            backgroundColor: theme.vars.palette.background.paper
          })
        }),
        arrow: ({ theme }) => ({
          color: "var(--palette-c_scrim_strong)",
          ...theme.applyStyles("light", {
            color: theme.vars.palette.background.paper
          })
        })
      }
    },
    MuiChip: {
      // One chip look for every tag, filter and count. Callers pick `size`,
      // `variant` and `color`; they do not restyle height, radius or text.
      styleOverrides: {
        root: ({ theme }) => ({
          height: CONTROL.height.sm,
          borderRadius: theme.rounded.pill,
          fontSize: theme.fontSizeSmall,
          fontWeight: 400,
          transition: `${MOTION.border}, ${MOTION.background}, color ${MOTION.normal}`,
          "&.Mui-focusVisible": {
            outline: `2px solid ${theme.vars.palette.primary.main}`,
            outlineOffset: 1
          },
          variants: CHIP_TONES.map((tone) => ({
            props: { variant: "outlined", color: tone },
            style: {
              // Dark `primary.main` (#3d68a8) sits below 4.5:1 on tinted dark
              // surfaces; `c_link` resolves to #93C5FD in dark (>= 8.8:1) and
              // matches #2F62C4 in light (>= 5.2:1).
              color:
                tone === "primary"
                  ? theme.vars.palette.c_link
                  : theme.vars.palette[tone].main,
              borderColor: `rgba(${theme.vars.palette[tone].mainChannel} / 0.5)`,
              backgroundColor: `rgba(${theme.vars.palette[tone].mainChannel} / 0.12)`
            }
          }))
        }),
        sizeSmall: ({ theme }) => ({
          height: CONTROL.height.xs,
          fontSize: theme.fontSizeSmaller
        }),
        label: { paddingLeft: CONTROL.paddingX.normal, paddingRight: CONTROL.paddingX.normal },
        labelSmall: { paddingLeft: CONTROL.paddingX.compact, paddingRight: CONTROL.paddingX.compact },
        outlined: ({ theme, ownerState }) =>
          ownerState.color === "default"
            ? {
                borderColor: theme.vars.palette.divider,
                color: theme.vars.palette.text.secondary
              }
            : {},
        clickable: ({ theme }) => ({
          // Mouse only. iOS Safari reads a tap on an element whose :hover
          // style changes as the hover and drops the click.
          "@media (hover: hover)": {
            "&.MuiChip-outlined.MuiChip-colorDefault:hover": {
              borderColor: theme.vars.palette.text.secondary,
              color: theme.vars.palette.text.primary,
              backgroundColor: theme.vars.palette.action.hover
            }
          }
        }),
        icon: { fontSize: 16 },
        iconSmall: { fontSize: 14 },
        deleteIcon: { fontSize: 16 },
        deleteIconSmall: { fontSize: 14 }
      }
    },
    MuiDivider: {
      styleOverrides: {
        root: ({ theme }) => ({
          borderColor: theme.vars.palette.divider
        })
      }
    },
    // The raw re-exports in ui_primitives/muiReexports.ts lean on these
    // overrides — every override here matches the equivalent styled
    // primitive so the two systems agree.
    MuiTabs: {
      styleOverrides: {
        root: {
          minHeight: "40px",
          "& .MuiTabs-indicator": {
            height: "2px"
          }
        }
      }
    },
    MuiTab: {
      styleOverrides: {
        root: ({ theme }) => ({
          // Full TabGroup mirror: MUI's stock 12px vertical padding and 48px
          // min-height would keep tabs at the stock size despite the
          // minHeight, so padding and minWidth come along too.
          minHeight: "40px",
          minWidth: "auto",
          padding: theme.spacing(2, 4), // 8px 16px — matches TabGroup
          fontSize: theme.fontSizeSmall, // 13px — label
          fontWeight: 600, // matches TabGroup
          textTransform: "none"
        })
      }
    },
    MuiToggleButton: {
      styleOverrides: {
        root: ({ theme }) => ({
          minHeight: `${CONTROL.height.md}px`,
          padding: `0 ${CONTROL.paddingX.normal}px`,
          borderRadius: theme.rounded.md,
          fontSize: theme.fontSizeSmall, // 13px — label
          fontWeight: 500,
          textTransform: "none"
        })
      }
    },
    MuiAccordion: {
      styleOverrides: {
        root: ({ theme }) => ({
          backgroundColor: theme.vars.palette.Paper.paper,
          border: `1px solid ${theme.vars.palette.divider}`,
          borderRadius: theme.rounded.md,
          boxShadow: "none",
          // MUI's default hairline between stacked accordions doubles up
          // with the border.
          "&::before": {
            display: "none"
          }
        })
      }
    },
    MuiLinearProgress: {
      styleOverrides: {
        root: ({ theme }) => ({
          // Matches the ProgressBar primitive: 6px pill-ish track on the
          // hover tint, primary bar.
          height: 6,
          borderRadius: theme.rounded.sm,
          backgroundColor: theme.vars.palette.action.hover
        })
      }
    },
    ...editorControlsComponents
  }
};

/**
 * Build the app theme at one text size and contrast. Only the type scale
 * changes between sizes: the `--fontSize*` variables, the JS `theme.fontSize*`
 * values and MUI's own typography all read the same table, so text grows
 * without any CSS zoom or transform that would skew canvas or popover
 * coordinates. Contrast swaps the palettes of both color schemes, so the
 * dark/light switch keeps working on top of it.
 */
export const createNodetoolTheme = (
  textSize: TextSize = DEFAULT_TEXT_SIZE,
  contrast: ThemeContrast = DEFAULT_THEME_CONTRAST
) => {
  const sizes = TEXT_SIZE_SCALES[textSize];
  const theme = createTheme({
    ...nodetoolThemeOptions,
    ...(contrast === "soft" && {
      colorSchemes: {
        light: { palette: paletteLightSoft },
        dark: { palette: paletteDarkSoft }
      }
    }),
    fontSizeGiant: `${sizes.giant}px`,
    fontSizeBig: `${sizes.big}px`,
    fontSizeNormal: `${sizes.normal}px`,
    fontSizeSmall: `${sizes.small}px`,
    fontSizeSmaller: `${sizes.smaller}px`,
    typography: { ...nodetoolThemeOptions.typography, fontSize: sizes.normal }
  });
  theme.shadows = scaleShadowsByScheme(theme.shadows);
  return theme;
};

const ThemeNodetool = createNodetoolTheme();

export default ThemeNodetool;
