import {
  createTheme,
  type ColorSystemOptions,
  type PaletteOptions,
  type Theme,
  type ThemeOptions
} from "@mui/material/styles";
import type {} from "./themeAugmentation.js";
import { ButtonSpinner } from "@nodetool-ai/ui";
import {
  DEFAULT_TEXT_SIZE,
  DEFAULT_THEME_CONTRAST,
  TEXT_SIZE_SCALES,
  paletteDark,
  paletteDarkSoft,
  paletteLight,
  paletteLightSoft,
  type TextSize,
  type ThemeContrast
} from "@nodetool-ai/ui/themes";
import {
  CONTROL,
  ICON_SIZE,
  MOTION,
  TOKEN_FONT_FAMILIES,
  TOKEN_RADII,
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "@nodetool-ai/ui/tokens";
import { editorControlsComponents } from "./components/editorControls.js";
import { scaleShadowsByScheme } from "./scaleShadowsByScheme.js";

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

const nodetoolThemeOptions: ThemeOptions = {
  cssVariables: {
    cssVarPrefix: "",
    colorSchemeSelector: "class"
  },
  colorSchemes: {
    light: {
      palette: paletteLight as NonNullable<ColorSystemOptions["palette"]>
    },
    dark: {
      palette: paletteDark as PaletteOptions
    }
  },
  fontSizeGiant: "22px", // → display
  fontSizeBig: "18px", // → title
  fontSizeNormal: "15px", // → body
  fontSizeSmall: "13px", // → label
  fontSizeSmaller: "11px", // → caption
  fontFamily1: TOKEN_FONT_FAMILIES.sans,
  fontFamily2: TOKEN_FONT_FAMILIES.mono,
  rounded: {
    ...TOKEN_RADII
  },
  editor: {
    heightNode: `${CONTROL.height.sm}px`,
    heightInspector: `${CONTROL.height.md}px`,
    padXNode: "8px",
    padYNode: "4px",
    padXInspector: "10px",
    padYInspector: "6px",
    controlRadius: CONTROL.radius
  },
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
    floatingPanel: 20000,
    highest: 100000
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: (theme) => ({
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
        h1: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeBig,
          fontWeight: 600,
          letterSpacing: "-0.02em",
          marginTop: theme.spacing(4),
          marginBottom: theme.spacing(2),
          fontFamily: theme.fontFamily1,
          lineHeight: 1.3
        }),
        h2: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeBig,
          fontWeight: 600,
          letterSpacing: "-0.015em",
          marginTop: theme.spacing(4),
          marginBottom: theme.spacing(2),
          fontFamily: theme.fontFamily1,
          lineHeight: 1.3
        }),
        h3: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeBig,
          fontWeight: 600,
          letterSpacing: "-0.01em",
          marginTop: theme.spacing(3),
          marginBottom: theme.spacing(2),
          fontFamily: theme.fontFamily1,
          lineHeight: 1.3
        }),
        h4: ({ theme }) => ({
          cursor: "default",
          fontSize: theme.fontSizeSmall,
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
          fontSize: theme.fontSizeSmall,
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
          fontSize: theme.fontSizeSmall,
          fontWeight: 500,
          letterSpacing: "0.04em",
          textTransform: "uppercase",
          marginTop: theme.spacing(3),
          marginBottom: theme.spacing(1),
          fontFamily: theme.fontFamily1,
          color: theme.vars.palette.text.secondary
        }),
        body1: ({ theme }) => ({
          fontSize: theme.fontSizeNormal,
          fontFamily: theme.fontFamily1,
          fontWeight: 400,
          wordSpacing: "0",
          lineHeight: 1.45,
          marginTop: theme.spacing(0),
          marginBottom: theme.spacing(0)
        }),
        body2: ({ theme }) => ({
          fontSize: theme.fontSizeSmall,
          lineHeight: 1.4,
          fontWeight: 500,
          color: theme.vars.palette.text.secondary,
          fontFamily: theme.fontFamily1
        })
      }
    },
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
        sizeSmall: ({ theme }) => ({
          fontSize: theme.fontSizeSmall,
          lineHeight: 1.35,
          minHeight: CONTROL.height.sm
        }),
        iconSizeSmall: {
          "--nt-icon-size": `${ICON_SIZE.sm}px`,
          "& > *:nth-of-type(1)": { fontSize: ICON_SIZE.sm }
        },
        iconSizeMedium: {
          "--nt-icon-size": `${ICON_SIZE.md}px`,
          "& > *:nth-of-type(1)": { fontSize: ICON_SIZE.md }
        },
        iconSizeLarge: {
          "--nt-icon-size": `${ICON_SIZE.lg}px`,
          "& > *:nth-of-type(1)": { fontSize: ICON_SIZE.lg }
        }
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
          fontSize: theme.fontSizeSmall,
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
          fontSize: theme.fontSizeBig,
          fontWeight: 600,
          letterSpacing: "-0.01em",
          textTransform: "none"
        })
      }
    },
    MuiTooltip: {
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
          fontSize: theme.fontSizeSmall,
          fontWeight: 500,
          borderRadius: theme.rounded.md,
          padding: theme.spacing(1.5, 2),
          boxShadow: "var(--shadow-lg), 0 0 0 1px rgba(255,255,255,0.04)",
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
        label: {
          paddingLeft: CONTROL.paddingX.normal,
          paddingRight: CONTROL.paddingX.normal
        },
        labelSmall: {
          paddingLeft: CONTROL.paddingX.compact,
          paddingRight: CONTROL.paddingX.compact
        },
        outlined: ({ theme, ownerState }) =>
          ownerState.color === "default"
            ? {
                borderColor: theme.vars.palette.divider,
                color: theme.vars.palette.text.secondary
              }
            : {},
        clickable: ({ theme }) => ({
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
          minHeight: "40px",
          minWidth: "auto",
          padding: theme.spacing(2, 4),
          fontSize: theme.fontSizeSmall,
          fontWeight: 600,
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
          fontSize: theme.fontSizeSmall,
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
          "&::before": {
            display: "none"
          }
        })
      }
    },
    MuiLinearProgress: {
      styleOverrides: {
        root: ({ theme }) => ({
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
 * Build the app MUI theme at one text size and contrast.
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
        light: {
          palette: paletteLightSoft as NonNullable<ColorSystemOptions["palette"]>
        },
        dark: {
          palette: paletteDarkSoft as PaletteOptions
        }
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

/**
 * Infer pure NodeTool `textSize` and `contrast` settings from an MUI theme
 * created by `createNodetoolTheme`, so `<MuiThemeRoot theme={softTheme}>`
 * automatically syncs `data-nt-text-size` and `data-nt-contrast`.
 */
export function resolveThemeSettings(theme: Theme | undefined): {
  textSize: TextSize;
  contrast: ThemeContrast;
} {
  if (!theme) {
    return {
      textSize: DEFAULT_TEXT_SIZE,
      contrast: DEFAULT_THEME_CONTRAST
    };
  }
  const darkBg = (
    theme.colorSchemes as
      | { dark?: { palette?: { background?: { default?: string } } } }
      | undefined
  )?.dark?.palette?.background?.default;
  const contrast: ThemeContrast =
    darkBg === paletteDarkSoft.background.default
      ? "soft"
      : DEFAULT_THEME_CONTRAST;

  const normalPx = Number.parseInt(theme.fontSizeNormal ?? "", 10);
  let textSize: TextSize = DEFAULT_TEXT_SIZE;
  for (const [key, scale] of Object.entries(TEXT_SIZE_SCALES) as Array<
    [TextSize, (typeof TEXT_SIZE_SCALES)[TextSize]]
  >) {
    if (scale.normal === normalPx) {
      textSize = key;
      break;
    }
  }
  return { textSize, contrast };
}

const ThemeNodetool = createNodetoolTheme();

export default ThemeNodetool;
