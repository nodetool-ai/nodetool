/**
 * TextInput Component
 *
 * A semantic wrapper around MUI TextField with consistent styling
 * and simplified API for common text input patterns. The label renders
 * above the control via the shared Label primitive — no floating labels.
 */

import { memo, forwardRef, useId } from "react";
import {
  Box,
  TextField as MuiTextField,
  TextFieldProps as MuiTextFieldProps,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { BORDER_RADIUS, CONTROL, TYPOGRAPHY, sxEntries } from "./tokens.js";
import { Label } from "./Label.js";
import { useFormFieldContext } from "./formFieldContext.js";
import { useFieldDensity } from "./fieldDensity.js";
import { SPACING } from "./spacing.js";
import { isString } from "../utils/typePredicates.js";

export interface TextInputProps
  extends Omit<MuiTextFieldProps, "variant" | "size"> {
  /** Visual variant. `filled` is not part of the token-height contract. */
  variant?: "outlined" | "standard";
  /** Size variant */
  size?: "small" | "medium";
  /** Compact mode with reduced padding */
  compact?: boolean;
  /** Full width (default: true) */
  fullWidth?: boolean;
  /** Error message string (sets error state and helperText) */
  errorMessage?: string;
  /** Hide the label visually while keeping it as the accessible name */
  hideLabel?: boolean;
  /** Render the value in the mono code style, for source text such as SVG or JSON */
  monospace?: boolean;
}

/**
 * TextInput - A themed text input field
 *
 * @example
 * // Basic text input
 * <TextInput label="Name" value={name} onChange={handleChange} />
 *
 * @example
 * // With error message
 * <TextInput label="Email" value={email} errorMessage={emailError} />
 *
 * @example
 * // Compact multiline
 * <TextInput label="Notes" multiline rows={3} compact />
 *
 * @example
 * // Password input
 * <TextInput label="Password" type="password" size="small" />
 */
export const TextInput = memo(
  forwardRef<HTMLDivElement, TextInputProps>(
    (
      {
        variant = "outlined",
        size = "medium",
        compact = false,
        fullWidth = true,
        errorMessage,
        error,
        helperText,
        label,
        required,
        disabled,
        id,
        hideLabel = false,
        monospace = false,
        className,
        style,
        inputProps,
        sx,
        ...props
      },
      ref
    ) => {
      const theme = useTheme();
      const formField = useFormFieldContext();
      const reactId = useId();
      // Inside a FormField the context id wins — even over a caller `id` —
      // because FormField's label htmlFor is fixed to it; honoring a caller
      // id would silently break the association. Callers needing a specific
      // id set it on FormField (htmlFor) instead.
      const fieldId = formField ? formField.controlId : id ?? reactId;

      // A compact surface (FieldDensityContext) gives every field the
      // inspector look, the same one SelectField takes there.
      const dense = useFieldDensity() === "compact";
      const isSmall = dense || compact || size === "small";
      const controlHeight = isSmall ? CONTROL.height.sm : CONTROL.height.lg;

      const hasError = error || !!errorMessage;
      const displayHelperText = errorMessage || helperText;

      // Inside a labeled FormField the label is FormField's job: suppress our
      // own (even when a label prop is passed) and skip aria-label too — the
      // FormField label's htmlFor names the input via the adopted id, and an
      // aria-label here would override it. A label-LESS FormField suppresses
      // nothing: the child keeps its own label, or the field would end up
      // with no accessible name at all.
      const suppressed = !!formField && formField.labeled;
      const showLabel = !suppressed && !!label && !hideLabel;
      // A hidden (or absent) visible label still needs an accessible name.
      const ariaLabel =
        !suppressed && !showLabel && isString(label)
          ? label
          : undefined;

      return (
        // Block wrapper, never a fragment: callers place <TextInput> inside
        // FlexRow/FlexColumn and a fragment would explode into two flex
        // children. ALL root layout props — className, style, sx — land here
        // so layout sizing (width, flex) and `& .Mui*` descendant overrides
        // keep working; splitting them across wrapper and inner field breaks
        // callers that mix them (e.g. className flex + style width).
        <Box
          ref={ref}
          className={className}
          style={style}
          sx={[
            {
              display: "block",
              width: fullWidth ? "100%" : undefined,
            },
            ...sxEntries(sx),
          ]}
        >
          {showLabel && (
            <Label
              htmlFor={fieldId}
              required={required}
              disabled={disabled}
              error={hasError}
            >
              {label}
            </Label>
          )}
          <MuiTextField
            id={fieldId}
            variant={variant}
            size={isSmall ? "small" : size}
            fullWidth={fullWidth}
            required={required}
            disabled={disabled}
            error={hasError}
            helperText={displayHelperText}
            inputProps={
              ariaLabel !== undefined
                ? { "aria-label": ariaLabel, ...inputProps }
                : inputProps
            }
            sx={{
              // One form-control size shared with SelectField: the value renders
              // at the body token (15px), or at the control token (13px label)
              // on a compact surface. The `compact` prop only tightens height
              // (via MUI size="small"), never shrinks the text.
              "& .MuiInputBase-input": monospace
                ? { ...TYPOGRAPHY.mono.code, overflowWrap: "anywhere" }
                : dense
                  ? TYPOGRAPHY.sans.label
                  : { fontSize: theme.fontSizeNormal || "15px" },
              // Opaque secondary-text placeholders meet WCAG AA contrast on both
              // dark and light field surfaces (MUI's default opacity: 0.42 drops
              // light-theme placeholders to ~2.6:1).
              "& .MuiInputBase-input::placeholder": {
                color: theme.vars.palette.text.secondary,
                opacity: 1,
              },
              // Fields read as fields: the outlined root (single-line and
              // multiline) gets the same constant field background the editor
              // controls use. Filled/standard variants keep MUI's own surface
              // treatment. Hover/focus stay border-emphasis only.
              "& .MuiOutlinedInput-root": {
                backgroundColor: dense
                  ? theme.vars.palette.background.default
                  : theme.vars.palette.Paper.overlay,
              },
              ...(dense && {
                "& .MuiOutlinedInput-notchedOutline": {
                  borderColor: theme.vars.palette.c_overlay,
                  borderRadius: BORDER_RADIUS.sm,
                },
              }),
              // Deterministic control height from the CONTROL token. MUI's
              // outlined padding (16.5px / 8.5px vertical) is calibrated for
              // ~56px / 40px fields; shrink it so the 1.4375em content box plus
              // padding fits inside the token height, and let the centered
              // inline-flex root make up the sub-pixel remainder.
              "& .MuiInputBase-root:not(.MuiInputBase-multiline)": {
                minHeight: `${controlHeight}px`,
              },
              "& .MuiInputBase-root:not(.MuiInputBase-multiline) .MuiInputBase-input":
                {
                  paddingTop: isSmall ? "3px" : "7px",
                  paddingBottom: isSmall ? "3px" : "7px",
                  // Dense text starts at the same inset as a SelectField value.
                  ...(dense && {
                    paddingLeft: theme.spacing(SPACING.md),
                    paddingRight: theme.spacing(SPACING.md),
                  }),
                },
              // Helper and error text match FormField's hint line: caption
              // size, flush with the field edge, 4px below it.
              "& .MuiFormHelperText-root": {
                fontSize: theme.fontSizeSmaller,
                lineHeight: 1.4,
                margin: 0,
                marginTop: theme.spacing(1),
              },
              // A dense one-row text area is exactly one control high.
              "& .MuiInputBase-multiline": dense
                ? {
                    minHeight: `${CONTROL.height.sm}px`,
                    padding: theme.spacing(SPACING.xs, SPACING.md),
                  }
                : { minHeight: 0 },
            }}
            {...props}
          />
        </Box>
      );
    }
  )
);

TextInput.displayName = "TextInput";
