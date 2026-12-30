/**
 * Label Component
 *
 * A semantic label component for form fields and UI labels.
 * Provides consistent label styling across the application.
 */

import React, { forwardRef } from "react";
import { Typography, type TypographyProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { hasEmotionClassName, hasMuiSystemProps, joinClassNames } from "./Box.js";

export interface LabelProps extends Omit<TypographyProps, "variant"> {
  /** Label size variant */
  size?: "small" | "normal" | "large";
  /** Required field indicator */
  required?: boolean;
  /** Disabled state */
  disabled?: boolean;
  /** Error state */
  error?: boolean;
  /** Associated input id (for accessibility) */
  htmlFor?: string;
}

// Label is the sanctioned "label" role (13px / 500). The `small` variant
// drops to the caption combo (11px / 400). Both stay within the 4 combos.
const FONT_SIZES = {
  small: "var(--fontSizeSmaller)", // 11px — caption combo
  normal: "var(--fontSizeSmall)", // 13px — label combo
  large: "var(--fontSizeSmall)" // 13px — label combo
} satisfies Record<NonNullable<LabelProps["size"]>, string>;

const ALIGN_CLASS: Readonly<Record<string, string | undefined>> = {
  inherit: undefined,
  left: "nt-text--align-left",
  center: "nt-text--align-center",
  right: "nt-text--align-right",
  justify: "nt-text--align-justify"
};

const LabelMuiFallback = forwardRef<HTMLElement, LabelProps>(
  (
    {
      size = "normal",
      required = false,
      disabled = false,
      error = false,
      htmlFor,
      sx,
      children,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();
    const fontWeight = size === "small" ? 400 : 500;
    const color = error
      ? theme.vars.palette.error.main
      : disabled
        ? theme.vars.palette.text.disabled
        : theme.vars.palette.text.secondary;

    return (
      <Typography
        ref={ref}
        component="label"
        htmlFor={htmlFor}
        sx={[
          {
            fontSize: FONT_SIZES[size],
            fontWeight,
            color,
            display: "block",
            marginBottom: theme.spacing(1),
            cursor: disabled ? "not-allowed" : "default"
          },
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...props}
      >
        {children}
        {required && (
          <span
            style={{
              color: theme.vars.palette.error.main,
              marginLeft: theme.spacing(0.5)
            }}
          >
            *
          </span>
        )}
      </Typography>
    );
  }
);

LabelMuiFallback.displayName = "LabelMuiFallback";

/**
 * Label - A semantic label component
 */
export const Label = forwardRef<HTMLElement, LabelProps>((allProps, ref) => {
  const {
    size = "normal",
    required = false,
    disabled = false,
    error = false,
    htmlFor,
    align = "inherit",
    noWrap = false,
    gutterBottom = false,
    paragraph = false,
    classes,
    variantMapping,
    component,
    className,
    sx,
    children,
    ...rest
  } = allProps;

  if (
    sx !== undefined ||
    classes !== undefined ||
    variantMapping !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return <LabelMuiFallback ref={ref} {...allProps} />;
  }

  return React.createElement(
    component ?? "label",
    {
      ref,
      htmlFor,
      className: joinClassNames(
        "nt-label",
        size === "small" && "nt-label--small",
        disabled && "nt-label--disabled",
        error && "nt-label--error",
        noWrap && "nt-text--truncate",
        gutterBottom && "nt-text--gutter-bottom",
        paragraph && "nt-text--paragraph",
        ALIGN_CLASS[align],
        className
      ),
      ...rest
    },
    children,
    required ? <span className="nt-label__required">*</span> : null
  );
});

Label.displayName = "Label";
