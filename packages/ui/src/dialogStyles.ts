import type { ThemeVarsLike } from "./themeTypes.js";
import {
  MOTION,
  SPACING,
  TYPOGRAPHY,
  getSpacingPx
} from "./ui_primitives/index.js";

const dialogStyles = (theme?: ThemeVarsLike) => {
  const palette = theme?.vars?.palette;
  const fontFamily1 = theme?.fontFamily1 ?? "var(--nt-font-sans)";
  const fontFamily2 = theme?.fontFamily2 ?? "var(--nt-font-mono)";
  const fontSizeBig = theme?.fontSizeBig ?? "var(--nt-font-size-title)";
  const fontSizeSmall = theme?.fontSizeSmall ?? "var(--nt-font-size-label)";
  const textPrimary = palette?.text?.primary ?? "var(--nt-color-text)";
  const divider = palette?.divider ?? "var(--nt-color-divider)";
  const primaryMain = palette?.primary?.main ?? "var(--nt-color-primary)";
  const errorMain = palette?.error?.main ?? "var(--nt-color-error)";
  const grey0 = palette?.grey?.[0] ?? "var(--nt-color-text)";
  const grey100 = palette?.grey?.[100] ?? "var(--nt-color-text-secondary)";
  const grey1000 = palette?.grey?.[1000] ?? "var(--nt-color-bg)";
  const attention = palette?.c_attention ?? "var(--nt-color-secondary)";

  return {
    "&": {
      position: "fixed" as const,
      backgroundColor: "transparent",
      width: "100%",
      height: "100%",
      transform: "translate(0, 0)"
    },
    "& .MuiPaper-root": {
      minWidth: "min(320px, calc(100vw - 32px))",
      "&:focus, &:focus-visible": {
        outline: "none"
      }
    },
    ".dialog-content": {
      ...TYPOGRAPHY.sans.body,
      color: textPrimary,
      padding: `${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.xxl)}`
    },
    // MUI drops the content's top padding after a title; the title's divider
    // needs the gap back.
    ".dialog-title + .dialog-content": {
      paddingTop: getSpacingPx(SPACING.xl)
    },
    ".dialog-title": {
      fontFamily: fontFamily1,
      fontSize: fontSizeBig,
      fontWeight: 600,
      color: textPrimary,
      wordSpacing: "normal" as const,
      margin: 0,
      padding: `${getSpacingPx(SPACING.lg)} ${getSpacingPx(SPACING.xxl)}`,
      borderBottom: `1px solid ${divider}`
    },
    ".dialog-actions": {
      gap: getSpacingPx(SPACING.md),
      padding: `${getSpacingPx(SPACING.lg)} ${getSpacingPx(SPACING.xxl)}`,
      "& > :not(style) ~ :not(style)": {
        marginLeft: 0
      }
    },
    ".input-field": {
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.md)}`,
      marginBottom: getSpacingPx(SPACING.xl),
      width: "100%"
    },
    ".input-field input": {
      fontFamily: fontFamily1,
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.lg)}`,
      transition: MOTION.border
    },
    ".input-field:hover fieldset": {
      borderColor: grey100
    },
    ".input-field .Mui-focused fieldset": {
      borderColor: primaryMain,
      borderWidth: "2px"
    },
    ".input-field .MuiOutlinedInput-root": {
      "&:hover .MuiOutlinedInput-notchedOutline": {
        borderColor: grey100
      },
      "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
        borderColor: primaryMain,
        borderWidth: "2px"
      }
    },
    ".error-message": {
      color: grey1000,
      backgroundColor: errorMain,
      fontFamily: fontFamily2,
      fontSize: fontSizeSmall,
      margin: `0 0 ${getSpacingPx(SPACING.xl)}`,
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)}`
    },
    ".error-notice": {
      color: grey0,
      fontFamily: fontFamily2,
      fontSize: fontSizeSmall,
      margin: `0 0 ${getSpacingPx(SPACING.xl)}`,
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)}`
    },
    ".notice": {
      backgroundColor: attention,
      color: grey1000,
      fontFamily: fontFamily1,
      fontSize: fontSizeSmall,
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)}`
    },
    ".notice span": {
      fontFamily: fontFamily1
    }
  };
};

export default dialogStyles;
