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
import {
  BORDER_RADIUS,
  CONTROL,
  MOTION,
  TYPOGRAPHY,
  reducedMotion,
  sxEntries,
} from "./tokens.js";
import { Label } from "./Label.js";
import { useFormFieldContext } from "./formFieldContext.js";
import { useFieldDensity } from "./fieldDensity.js";
import { SPACING } from "./spacing.js";
import { isString } from "../utils/typePredicates.js";

type TextFieldSlotProps = NonNullable<MuiTextFieldProps["slotProps"]>;

function mergeTextFieldSlot<S>(
  injected: Record<string, unknown>,
  legacyProps: Record<string, unknown> | undefined,
  slotProp: S
): S {
  const base = legacyProps ? { ...injected, ...legacyProps } : injected;
  if (typeof slotProp === "function") {
    const fn = slotProp as (ownerState: unknown) => Record<string, unknown> | undefined;
    return ((ownerState: unknown) => ({
      ...base,
      ...fn(ownerState),
    })) as S;
  }
  return (slotProp ? { ...base, ...(slotProp as Record<string, unknown>) } : base) as S;
}

export interface TextInputProps
  extends Omit<MuiTextFieldProps, "variant" | "size"> {
  /** Visual variant. `filled` is not part of the token-height contract. */
  variant?: "outlined" | "standard";
  /** Size variant */
  size?: "small" | "medium";
  /** Compact mode with reduced padding */
  compact?: boolean;
  /** Semantic density preset: default form, compact inspector, or micro inline/picker. */
  density?: "default" | "compact" | "micro";
  /** Text alignment inside the input element. */
  align?: "left" | "center" | "right" | "start" | "end";
  /**
   * Surface chrome preset:
   * - `default`: standard outlined/standard field
   * - `quiet`: transparent until hovered or focused (document/script inline fields)
   * - `borderless`: transparent with no border chrome
   * - `subtle`: subtle hover surface with border appearing on hover/focus/error
   */
  appearance?: "default" | "quiet" | "borderless" | "subtle";
  /** Full width (default: true) */
  fullWidth?: boolean;
  /** Error message string (sets error state and helperText) */
  errorMessage?: string;
  /** Hide the label visually while keeping it as the accessible name */
  hideLabel?: boolean;
  /** Render the value in the mono code style, for source text such as SVG or JSON */
  monospace?: boolean;
  /** Prevent editing while keeping the value selectable and focusable */
  readOnly?: boolean;
  /** Native minimum value attribute forwarded to the underlying input element */
  min?: number | string;
  /** Native maximum value attribute forwarded to the underlying input element */
  max?: number | string;
  /** Native step attribute forwarded to the underlying input element */
  step?: number | string;
  /** Explicit aria-label forwarded to the underlying input element */
  inputAriaLabel?: string;
  /** Data attributes (e.g. `data-*`) forwarded to the underlying input/textarea element */
  inputDataAttributes?: Record<string, string | undefined>;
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
        density,
        align,
        appearance,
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
        readOnly,
        min,
        max,
        step,
        inputAriaLabel,
        inputDataAttributes,
        className,
        style,
        inputProps,
        InputProps,
        FormHelperTextProps,
        slotProps,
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
      // inspector look, the same one SelectField takes there. An explicit
      // `density` prop overrides the inherited context.
      const contextDense = useFieldDensity() === "compact";
      const isMicro = density === "micro";
      const dense =
        density === "compact" ||
        isMicro ||
        (density === undefined && contextDense);
      const isSmall = dense || compact || size === "small";
      const controlHeight = isMicro
        ? CONTROL.height.xs
        : isSmall
          ? CONTROL.height.sm
          : CONTROL.height.lg;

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

      const sanitizedInputProps =
        inputProps &&
        "aria-label" in inputProps &&
        inputProps["aria-label"] === undefined
          ? (() => {
              const { "aria-label": _unused, ...rest } = inputProps;
              return rest;
            })()
          : inputProps;

      const effectiveAriaLabel = inputAriaLabel ?? ariaLabel;

      const mergedSlotProps: TextFieldSlotProps = {
        ...slotProps,
        input: mergeTextFieldSlot(
          {
            "data-nt-part": "field",
            ...(readOnly !== undefined ? { readOnly } : undefined)
          },
          InputProps as Record<string, unknown> | undefined,
          slotProps?.input
        ),
        htmlInput: mergeTextFieldSlot(
          {
            "data-nt-part": "input",
            ...(effectiveAriaLabel !== undefined
              ? { "aria-label": effectiveAriaLabel }
              : undefined),
            ...(min !== undefined ? { min } : undefined),
            ...(max !== undefined ? { max } : undefined),
            ...(step !== undefined ? { step } : undefined),
            ...inputDataAttributes
          },
          sanitizedInputProps as Record<string, unknown> | undefined,
          slotProps?.htmlInput
        ),
        formHelperText: mergeTextFieldSlot(
          { "data-nt-part": "helper" },
          FormHelperTextProps as Record<string, unknown> | undefined,
          slotProps?.formHelperText
        ),
      };

      const rootClasses = ["nt-text-input"];
      if (density === "compact") rootClasses.push("nt-text-input--density-compact");
      if (isMicro) rootClasses.push("nt-text-input--density-micro");
      if (align) rootClasses.push(`nt-text-input--align-${align}`);
      if (appearance === "quiet") rootClasses.push("nt-text-input--quiet");
      if (appearance === "borderless") rootClasses.push("nt-text-input--borderless");
      if (appearance === "subtle") rootClasses.push("nt-text-input--subtle");
      if (className) rootClasses.push(className);

      const appearanceSx =
        appearance === "borderless"
          ? {
              "& .MuiOutlinedInput-root": {
                backgroundColor: "transparent",
              },
              "& .MuiOutlinedInput-notchedOutline": {
                border: "none",
              },
            }
          : appearance === "quiet"
            ? {
                "& .MuiOutlinedInput-root": {
                  backgroundColor: "transparent",
                  transition: MOTION.background,
                  ...reducedMotion({ transition: MOTION.none }),
                  "& .MuiOutlinedInput-notchedOutline": {
                    borderColor: "transparent",
                    transition: MOTION.border,
                    ...reducedMotion({ transition: MOTION.none }),
                  },
                  "&:hover:not(.Mui-disabled) .MuiOutlinedInput-notchedOutline": {
                    borderColor: theme.vars.palette.divider,
                  },
                  "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
                    borderColor: theme.vars.palette.primary.main,
                  },
                  "&.Mui-error .MuiOutlinedInput-notchedOutline": {
                    borderColor: theme.vars.palette.error.main,
                  },
                },
              }
            : appearance === "subtle"
              ? {
                  "& .MuiOutlinedInput-root": {
                    backgroundColor: theme.vars.palette.action.hover,
                    borderRadius: BORDER_RADIUS.sm,
                    "& .MuiOutlinedInput-notchedOutline": {
                      borderColor: "transparent",
                      transition: MOTION.border,
                      ...reducedMotion({ transition: MOTION.none }),
                    },
                    "&:hover:not(.Mui-disabled) .MuiOutlinedInput-notchedOutline": {
                      borderColor: theme.vars.palette.divider,
                    },
                    "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
                      borderColor: theme.vars.palette.primary.main,
                    },
                    "&.Mui-error .MuiOutlinedInput-notchedOutline": {
                      borderColor: theme.vars.palette.error.main,
                    },
                  },
                }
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
          data-nt-part="root"
          data-nt-density={density}
          data-nt-appearance={appearance}
          className={rootClasses.join(" ")}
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
            slotProps={mergedSlotProps}
            sx={{
              // One form-control size shared with SelectField: the value renders
              // at the body token (15px), or at the control token (13px label)
              // on a compact surface. The `compact` prop only tightens height
              // (via MUI size="small"), never shrinks the text.
              "& .MuiInputBase-input": {
                ...(monospace
                  ? { ...TYPOGRAPHY.mono.code, overflowWrap: "anywhere" }
                  : isMicro
                    ? TYPOGRAPHY.sans.caption
                    : dense
                      ? TYPOGRAPHY.sans.label
                      : { fontSize: theme.fontSizeNormal || "15px" }),
                ...(align && { textAlign: align }),
              },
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
                isMicro
                  ? {
                      paddingTop: theme.spacing(SPACING.micro),
                      paddingBottom: theme.spacing(SPACING.micro),
                      paddingLeft: theme.spacing(SPACING.xs),
                      paddingRight: theme.spacing(SPACING.xs),
                    }
                  : {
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
                    minHeight: `${controlHeight}px`,
                    padding: isMicro
                      ? theme.spacing(SPACING.micro, SPACING.xs)
                      : theme.spacing(SPACING.xs, SPACING.md),
                  }
                : { minHeight: 0 },
              ...appearanceSx,
            }}
            {...props}
          />
        </Box>
      );
    }
  )
);

TextInput.displayName = "TextInput";
