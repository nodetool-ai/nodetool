/**
 * FormSection Component
 *
 * A titled group of form fields: an optional eyebrow group label above a
 * vertical stack with on-grid gaps.
 */

import React, { forwardRef, type CSSProperties } from "react";
import {
  type CssVarStyle,
  joinClassNames,
  resolveSpacingModifier
} from "./Box.js";
import { SPACING, resolveSpacing, type SpacingValue } from "./spacing.js";

export interface FormSectionProps {
  /** Optional uppercase group label above the body */
  label?: string;
  /** Gap between fields (SPACING units), default SPACING.lg (12px) */
  gap?: SpacingValue;
  children: React.ReactNode;
  className?: string;
  style?: CSSProperties;
}

/**
 * FormSection - A titled group of form fields
 */
export const FormSection = forwardRef<HTMLDivElement, FormSectionProps>(
  ({ label, gap = SPACING.lg, children, className, style }, ref) => {
    const gapMod = resolveSpacingModifier(resolveSpacing(gap));
    const bodyStyle: CssVarStyle | undefined =
      gapMod.custom !== undefined ? { "--nt-flex-gap": gapMod.custom } : undefined;

    return (
      <div ref={ref} className={joinClassNames("nt-form-section", className)} style={style}>
        {label && <div className="nt-form-section__label">{label}</div>}
        <div
          className={joinClassNames(
            "nt-form-section__body",
            gapMod.token
              ? `nt-gap-${gapMod.token}`
              : gapMod.custom !== undefined && "nt-gap-custom"
          )}
          style={bodyStyle}
        >
          {children}
        </div>
      </div>
    );
  }
);

FormSection.displayName = "FormSection";
