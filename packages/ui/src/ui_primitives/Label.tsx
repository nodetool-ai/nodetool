/**
 * Label Component
 *
 * A semantic label component for form fields and UI labels.
 * Provides consistent label styling across the application.
 */

import React, { forwardRef } from "react";
import { joinClassNames } from "./Box.js";

export interface LabelProps extends React.HTMLAttributes<HTMLElement> {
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
  /** Text alignment */
  align?: "inherit" | "left" | "center" | "right" | "justify";
  /** Truncate with ellipsis */
  noWrap?: boolean;
  /** Add bottom margin */
  gutterBottom?: boolean;
  /** Paragraph spacing */
  paragraph?: boolean;
  /** Polymorphic component override */
  component?: React.ElementType;
}

const ALIGN_CLASS: Readonly<Record<string, string | undefined>> = {
  inherit: undefined,
  left: "nt-text--align-left",
  center: "nt-text--align-center",
  right: "nt-text--align-right",
  justify: "nt-text--align-justify"
};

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
    component,
    className,
    children,
    ...rest
  } = allProps;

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
