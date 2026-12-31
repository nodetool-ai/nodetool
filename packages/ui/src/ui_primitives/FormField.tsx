/**
 * FormField Component
 *
 * A composite form field wrapping label, input control, and helper/error text.
 * Owns the label: it provides FormFieldContext so label-bearing children
 * (TextInput, SelectField) suppress their own label and adopt the control id —
 * no double labels by construction.
 */

import React, { useId, useMemo } from "react";
import { type BoxProps, joinClassNames } from "./Box.js";
import { Label } from "./Label.js";
import { FieldError } from "./FieldError.js";
import {
  FormFieldContext,
  type FormFieldContextValue
} from "./formFieldContext.js";

export interface FormFieldProps extends Omit<BoxProps, "onChange"> {
  /** Field label */
  label?: string;
  /** Helper text shown below the input */
  helperText?: string;
  /** Error message (replaces helperText when present) */
  error?: string;
  /** Whether the field is required */
  required?: boolean;
  /** Layout direction */
  direction?: "column" | "row";
  /** Compact spacing for dense layouts */
  compact?: boolean;
  /** Label width when direction is "row" */
  labelWidth?: string | number;
  /**
   * Explicit control id; defaults to a generated one. Context-aware children
   * (TextInput, SelectField) adopt it, making the label's htmlFor a real
   * association. Custom children that don't adopt it leave the htmlFor
   * dangling — the label is then visual-only; such controls can name
   * themselves via aria-labelledby={`${htmlFor}-label`}.
   */
  htmlFor?: string;
}

/**
 * FormField - A composite label + input + helper text wrapper
 */
export const FormField: React.FC<FormFieldProps> = ({
  label,
  helperText,
  error,
  required = false,
  direction = "column",
  compact = false,
  labelWidth,
  htmlFor,
  className,
  component,
  children,
  ...rest
}) => {
  const reactId = useId();
  const controlId = htmlFor ?? reactId;
  const contextValue = useMemo<FormFieldContextValue>(
    () => ({ controlId, labeled: Boolean(label) }),
    [controlId, label]
  );

  const isRow = direction === "row";

  return React.createElement(
    component ?? "div",
    {
      className: joinClassNames(
        "nt-form-field",
        isRow ? "nt-form-field--row" : "nt-form-field--column",
        isRow && compact && "nt-form-field--compact",
        className
      ),
      ...rest
    },
    label && (
      <Label
        htmlFor={controlId}
        id={`${controlId}-label`}
        size="normal"
        required={required}
        error={Boolean(error)}
        className={isRow ? "nt-form-field__label--row" : undefined}
        style={
          isRow && labelWidth !== undefined ? { minWidth: labelWidth } : undefined
        }
      >
        {label}
      </Label>
    ),
    <div
      className={joinClassNames(
        "nt-form-field__control",
        isRow && "nt-form-field__control--row"
      )}
    >
      <FormFieldContext.Provider value={contextValue}>
        {children}
      </FormFieldContext.Provider>
      {error ? (
        <FieldError className="nt-form-field__error">{error}</FieldError>
      ) : helperText ? (
        <p className="nt-form-field__helper">{helperText}</p>
      ) : null}
    </div>
  );
};

FormField.displayName = "FormField";
