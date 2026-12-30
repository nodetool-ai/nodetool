/**
 * TextInput Component
 *
 * Semantic text input field rendered with native `<input>` / `<textarea>` and
 * `@layer nt.components` CSS (`styles/formInputs.css`). The label renders above
 * the control via the shared Label primitive — no floating labels.
 *
 * Falls back to MUI TextField when a caller passes `sx`, an Emotion `css-*`
 * className, `select`, MUI `classes`/`slots`, or slotProps containing `.sx`,
 * without emitting `[data-nt-ui="base"]` so `@layer mui` rules are never
 * shadowed.
 */

import React, {
  memo,
  forwardRef,
  useCallback,
  useId,
  useLayoutEffect,
  useRef
} from "react";
import {
  Box,
  TextField as MuiTextField,
  type TextFieldProps as MuiTextFieldProps
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  BORDER_RADIUS,
  CONTROL,
  MOTION,
  TYPOGRAPHY,
  reducedMotion,
  sxEntries
} from "./tokens.js";
import { hasEmotionClassName } from "./Box.js";
import { Label } from "./Label.js";
import { useFormFieldContext } from "./formFieldContext.js";
import { useFieldDensity } from "./fieldDensity.js";
import { SPACING } from "./spacing.js";
import { isRecord, isString } from "../utils/typePredicates.js";

type TextFieldSlotProps = NonNullable<MuiTextFieldProps["slotProps"]>;

function mergeTextFieldSlot<S>(
  injected: Record<string, unknown>,
  legacyProps: Record<string, unknown> | undefined,
  slotProp: S
): S {
  const base = legacyProps ? { ...injected, ...legacyProps } : injected;
  if (typeof slotProp === "function") {
    const fn = slotProp as (
      ownerState: unknown
    ) => Record<string, unknown> | undefined;
    return ((ownerState: unknown) => ({
      ...base,
      ...fn(ownerState)
    })) as S;
  }
  return (
    slotProp ? { ...base, ...(slotProp as Record<string, unknown>) } : base
  ) as S;
}

function resolveSlotObject(
  legacyProps: unknown,
  slotProp: unknown
): Record<string, unknown> {
  const legacyObj = isRecord(legacyProps) ? legacyProps : undefined;
  const resolved =
    typeof slotProp === "function"
      ? (slotProp as (ownerState: unknown) => unknown)({})
      : slotProp;
  const slotObj = isRecord(resolved) ? resolved : undefined;
  if (legacyObj && slotObj) {
    return { ...legacyObj, ...slotObj };
  }
  return slotObj ?? legacyObj ?? {};
}

function slotNeedsMuiFallback(slot: Record<string, unknown>): boolean {
  if (
    slot.sx !== undefined ||
    slot.classes !== undefined ||
    slot.inputComponent !== undefined ||
    slot.components !== undefined ||
    slot.componentsProps !== undefined
  ) {
    return true;
  }
  if (isString(slot.className) && hasEmotionClassName(slot.className)) {
    return true;
  }
  return false;
}

function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (!ref) {
    return;
  }
  if (typeof ref === "function") {
    ref(value);
  } else {
    (ref as React.MutableRefObject<T | null>).current = value;
  }
}

function pickSafeDomProps(
  source: Record<string, unknown>,
  omitKeys: ReadonlySet<string>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(source)) {
    if (val === undefined || omitKeys.has(key)) {
      continue;
    }
    out[key] = val;
  }
  return out;
}

const FIELD_SLOT_OMIT = new Set([
  "startAdornment",
  "endAdornment",
  "readOnly",
  "className",
  "style",
  "ref",
  "sx",
  "classes",
  "disableUnderline",
  "notched",
  "multiline",
  "fullWidth",
  "error",
  "disabled",
  "size",
  "margin",
  "color",
  "inputProps",
  "inputRef",
  "inputComponent",
  "components",
  "componentsProps",
  "slotProps",
  "slots",
  "label",
  "rows",
  "minRows",
  "maxRows",
  "type",
  "value",
  "defaultValue",
  "onChange"
]);

const HELPER_SLOT_OMIT = new Set([
  "className",
  "style",
  "sx",
  "classes",
  "component",
  "disabled",
  "error",
  "filled",
  "focused",
  "margin",
  "required",
  "variant"
]);

const HTML_INPUT_OMIT = new Set([
  "className",
  "style",
  "ref",
  "sx",
  "classes",
  "readOnly",
  "aria-label",
  "min",
  "max",
  "step",
  "onChange",
  "onFocus",
  "onBlur",
  "onKeyDown",
  "onKeyUp"
]);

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

const TextInputMuiFallback = forwardRef<HTMLDivElement, TextInputProps>(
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
    const fieldId = formField ? formField.controlId : (id ?? reactId);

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

    const suppressed = !!formField && formField.labeled;
    const showLabel = !suppressed && !!label && !hideLabel;
    const ariaLabel =
      !suppressed && !showLabel && isString(label) ? label : undefined;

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
      )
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
              backgroundColor: "transparent"
            },
            "& .MuiOutlinedInput-notchedOutline": {
              border: "none"
            }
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
                  ...reducedMotion({ transition: MOTION.none })
                },
                "&:hover:not(.Mui-disabled) .MuiOutlinedInput-notchedOutline": {
                  borderColor: theme.vars.palette.divider
                },
                "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
                  borderColor: theme.vars.palette.primary.main
                },
                "&.Mui-error .MuiOutlinedInput-notchedOutline": {
                  borderColor: theme.vars.palette.error.main
                }
              }
            }
          : appearance === "subtle"
            ? {
                "& .MuiOutlinedInput-root": {
                  backgroundColor: theme.vars.palette.action.hover,
                  borderRadius: BORDER_RADIUS.sm,
                  "& .MuiOutlinedInput-notchedOutline": {
                    borderColor: "transparent",
                    transition: MOTION.border,
                    ...reducedMotion({ transition: MOTION.none })
                  },
                  "&:hover:not(.Mui-disabled) .MuiOutlinedInput-notchedOutline": {
                    borderColor: theme.vars.palette.divider
                  },
                  "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
                    borderColor: theme.vars.palette.primary.main
                  },
                  "&.Mui-error .MuiOutlinedInput-notchedOutline": {
                    borderColor: theme.vars.palette.error.main
                  }
                }
              }
            : undefined;

    return (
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
            width: fullWidth ? "100%" : undefined
          },
          ...sxEntries(sx)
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
            "& .MuiInputBase-input": {
              ...(monospace
                ? { ...TYPOGRAPHY.mono.code, overflowWrap: "anywhere" }
                : isMicro
                  ? TYPOGRAPHY.sans.caption
                  : dense
                    ? TYPOGRAPHY.sans.label
                    : { fontSize: theme.fontSizeNormal || "15px" }),
              ...(align && { textAlign: align })
            },
            "& .MuiInputBase-input::placeholder": {
              color: theme.vars.palette.text.secondary,
              opacity: 1
            },
            "& .MuiOutlinedInput-root": {
              backgroundColor: dense
                ? theme.vars.palette.background.default
                : theme.vars.palette.Paper.overlay
            },
            ...(dense && {
              "& .MuiOutlinedInput-notchedOutline": {
                borderColor: theme.vars.palette.c_overlay,
                borderRadius: BORDER_RADIUS.sm
              }
            }),
            "& .MuiInputBase-root:not(.MuiInputBase-multiline)": {
              minHeight: `${controlHeight}px`
            },
            "& .MuiInputBase-root:not(.MuiInputBase-multiline) .MuiInputBase-input":
              isMicro
                ? {
                    paddingTop: theme.spacing(SPACING.micro),
                    paddingBottom: theme.spacing(SPACING.micro),
                    paddingLeft: theme.spacing(SPACING.xs),
                    paddingRight: theme.spacing(SPACING.xs)
                  }
                : {
                    paddingTop: isSmall ? "3px" : "7px",
                    paddingBottom: isSmall ? "3px" : "7px",
                    ...(dense && {
                      paddingLeft: theme.spacing(SPACING.md),
                      paddingRight: theme.spacing(SPACING.md)
                    })
                  },
            "& .MuiFormHelperText-root": {
              fontSize: theme.fontSizeSmaller,
              lineHeight: 1.4,
              margin: 0,
              marginTop: theme.spacing(1)
            },
            "& .MuiInputBase-multiline": dense
              ? {
                  minHeight: `${controlHeight}px`,
                  padding: isMicro
                    ? theme.spacing(SPACING.micro, SPACING.xs)
                    : theme.spacing(SPACING.xs, SPACING.md)
                }
              : { minHeight: 0 },
            ...appearanceSx
          }}
          {...props}
        />
      </Box>
    );
  }
);

TextInputMuiFallback.displayName = "TextInputMuiFallback";

/**
 * TextInput - A themed text input field
 */
export const TextInput = memo(
  forwardRef<HTMLDivElement, TextInputProps>((allProps, ref) => {
    const {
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
      multiline = false,
      rows,
      minRows,
      maxRows,
      value,
      defaultValue,
      placeholder,
      type,
      name,
      autoFocus,
      autoComplete,
      inputRef,
      onChange,
      onFocus,
      onBlur,
      onKeyDown,
      onKeyUp,
      onClick,
      onDoubleClick,
      onMouseDown,
      onMouseUp,
      onMouseEnter,
      onMouseLeave,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      select,
      classes,
      slots,
      // Strip MUI-only props on semantic path
      SelectProps: _selectProps,
      InputLabelProps: _inputLabelProps,
      margin: _margin,
      color: _color,
      focused: _focused,
      hiddenLabel: _hiddenLabel,
      ...rest
    } = allProps;

    const formField = useFormFieldContext();
    const reactId = useId();
    const contextDense = useFieldDensity() === "compact";
    const textareaElRef = useRef<HTMLTextAreaElement | null>(null);

    const fieldSlot = resolveSlotObject(InputProps, slotProps?.input);
    const sanitizedInputProps =
      inputProps &&
      "aria-label" in inputProps &&
      inputProps["aria-label"] === undefined
        ? (() => {
            const { "aria-label": _unused, ...restInput } = inputProps;
            return restInput;
          })()
        : inputProps;
    const htmlInputSlot = resolveSlotObject(
      sanitizedInputProps,
      slotProps?.htmlInput
    );
    const helperSlot = resolveSlotObject(
      FormHelperTextProps,
      slotProps?.formHelperText
    );

    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      Boolean(select) ||
      classes !== undefined ||
      slots !== undefined ||
      slotProps?.root !== undefined ||
      slotProps?.select !== undefined ||
      slotProps?.inputLabel !== undefined ||
      slotNeedsMuiFallback(fieldSlot) ||
      slotNeedsMuiFallback(htmlInputSlot) ||
      slotNeedsMuiFallback(helperSlot);

    const autoSizeTextarea = useCallback(() => {
      const el = textareaElRef.current;
      if (!el || !multiline || rows !== undefined) {
        return;
      }
      if (el.scrollHeight <= 0) {
        return;
      }
      el.style.height = "auto";
      const computed =
        typeof window !== "undefined" ? window.getComputedStyle(el) : null;
      const lineHeight = computed ? parseFloat(computed.lineHeight) : NaN;
      const effectiveLineHeight = Number.isFinite(lineHeight) ? lineHeight : 20;
      const minH =
        minRows !== undefined
          ? Number(minRows) * effectiveLineHeight
          : effectiveLineHeight;
      const maxH =
        maxRows !== undefined ? Number(maxRows) * effectiveLineHeight : Infinity;
      const nextHeight = Math.min(Math.max(el.scrollHeight, minH), maxH);
      el.style.height = `${nextHeight}px`;
      el.style.overflowY = el.scrollHeight > maxH ? "auto" : "hidden";
    }, [multiline, rows, minRows, maxRows]);

    useLayoutEffect(() => {
      if (needsMuiFallback || !multiline || rows !== undefined) {
        return;
      }
      autoSizeTextarea();
      const el = textareaElRef.current;
      if (!el || typeof ResizeObserver === "undefined") {
        return;
      }
      let lastWidth = el.clientWidth;
      const observer = new ResizeObserver(() => {
        if (el.clientWidth !== lastWidth) {
          lastWidth = el.clientWidth;
          autoSizeTextarea();
        }
      });
      observer.observe(el);
      return () => observer.disconnect();
    }, [needsMuiFallback, multiline, rows, value, autoSizeTextarea]);

    if (needsMuiFallback) {
      return <TextInputMuiFallback ref={ref} {...allProps} />;
    }

    const fieldId = formField ? formField.controlId : (id ?? reactId);
    const helperId =
      isString(helperSlot.id) ? helperSlot.id : `${fieldId}-helper-text`;

    const isMicro = density === "micro";
    const dense =
      density === "compact" ||
      isMicro ||
      (density === undefined && contextDense);
    const isSmall = dense || compact || size === "small";

    const hasError = Boolean(error || errorMessage);
    const displayHelperText = errorMessage || helperText;

    const suppressed = Boolean(formField && formField.labeled);
    const showLabel = !suppressed && Boolean(label) && !hideLabel;
    const ariaLabelFromLabel =
      !suppressed && !showLabel && isString(label) ? label : undefined;

    const effectiveAriaLabel =
      (isString(htmlInputSlot["aria-label"])
        ? htmlInputSlot["aria-label"]
        : undefined) ??
      inputAriaLabel ??
      ariaLabelFromLabel;

    const effectiveReadOnly =
      readOnly !== undefined
        ? readOnly
        : typeof htmlInputSlot.readOnly === "boolean"
          ? htmlInputSlot.readOnly
          : typeof fieldSlot.readOnly === "boolean"
            ? fieldSlot.readOnly
            : undefined;

    const startAdornment = fieldSlot.startAdornment as React.ReactNode;
    const endAdornment = fieldSlot.endAdornment as React.ReactNode;

    const rootClasses = ["nt-text-input"];
    if (fullWidth) rootClasses.push("nt-text-input--full-width");
    if (density === "compact") rootClasses.push("nt-text-input--density-compact");
    if (isMicro) rootClasses.push("nt-text-input--density-micro");
    if (align) rootClasses.push(`nt-text-input--align-${align}`);
    if (appearance === "quiet") rootClasses.push("nt-text-input--quiet");
    if (appearance === "borderless") rootClasses.push("nt-text-input--borderless");
    if (appearance === "subtle") rootClasses.push("nt-text-input--subtle");
    if (className) rootClasses.push(className);

    const fieldClasses = ["nt-text-field"];
    if (variant === "standard") fieldClasses.push("nt-text-field--standard");
    if (isSmall) fieldClasses.push("nt-text-field--small");
    if (dense) fieldClasses.push("nt-text-field--dense");
    if (isMicro) fieldClasses.push("nt-text-field--micro");
    if (monospace) fieldClasses.push("nt-text-field--monospace");
    if (multiline) fieldClasses.push("nt-text-field--multiline");
    if (hasError) fieldClasses.push("nt-text-field--error");
    if (disabled) fieldClasses.push("nt-text-field--disabled");
    if (startAdornment) fieldClasses.push("nt-text-field--has-start");
    if (endAdornment) fieldClasses.push("nt-text-field--has-end");
    if (isString(fieldSlot.className)) fieldClasses.push(fieldSlot.className);

    const inputClasses = ["nt-text-field-input"];
    if (isString(htmlInputSlot.className)) {
      inputClasses.push(htmlInputSlot.className);
    }

    const helperClasses = ["nt-text-helper"];
    if (hasError) helperClasses.push("nt-text-helper--error");
    if (disabled) helperClasses.push("nt-text-helper--disabled");
    if (isString(helperSlot.className)) helperClasses.push(helperSlot.className);

    const safeFieldDomProps = pickSafeDomProps(fieldSlot, FIELD_SLOT_OMIT);
    const safeHtmlInputProps = pickSafeDomProps(htmlInputSlot, HTML_INPUT_OMIT);
    const safeHelperDomProps = pickSafeDomProps(helperSlot, HELPER_SLOT_OMIT);

    const slotOnChange = htmlInputSlot.onChange as
      | React.ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement>
      | undefined;
    const slotOnFocus = htmlInputSlot.onFocus as
      | React.FocusEventHandler<HTMLInputElement | HTMLTextAreaElement>
      | undefined;
    const slotOnBlur = htmlInputSlot.onBlur as
      | React.FocusEventHandler<HTMLInputElement | HTMLTextAreaElement>
      | undefined;
    const slotOnKeyDown = htmlInputSlot.onKeyDown as
      | React.KeyboardEventHandler<HTMLInputElement | HTMLTextAreaElement>
      | undefined;
    const slotOnKeyUp = htmlInputSlot.onKeyUp as
      | React.KeyboardEventHandler<HTMLInputElement | HTMLTextAreaElement>
      | undefined;

    const handleInputChange = (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      if (multiline && rows === undefined) {
        autoSizeTextarea();
      }
      onChange?.(event as React.ChangeEvent<HTMLInputElement>);
      slotOnChange?.(event);
    };

    const handleInputFocus = (
      event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onFocus?.(event as React.FocusEvent<HTMLInputElement>);
      slotOnFocus?.(event);
    };

    const handleInputBlur = (
      event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onBlur?.(event as React.FocusEvent<HTMLInputElement>);
      slotOnBlur?.(event);
    };

    const handleInputKeyDown = (
      event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onKeyDown?.(event as React.KeyboardEvent<HTMLDivElement>);
      slotOnKeyDown?.(event);
    };

    const handleInputKeyUp = (
      event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onKeyUp?.(event as React.KeyboardEvent<HTMLDivElement>);
      slotOnKeyUp?.(event);
    };

    const setControlRef = (
      node: HTMLInputElement | HTMLTextAreaElement | null
    ) => {
      textareaElRef.current =
        node && node.tagName === "TEXTAREA"
          ? (node as HTMLTextAreaElement)
          : null;
      assignRef(inputRef as React.Ref<HTMLInputElement | HTMLTextAreaElement>, node);
      assignRef(
        htmlInputSlot.ref as React.Ref<HTMLInputElement | HTMLTextAreaElement>,
        node
      );
    };

    const effectiveMin = htmlInputSlot.min ?? min;
    const effectiveMax = htmlInputSlot.max ?? max;
    const effectiveStep = htmlInputSlot.step ?? step;
    const effectiveDescribedBy = displayHelperText
      ? helperId
      : (htmlInputSlot["aria-describedby"] as string | undefined);

    const rootExtraProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) {
      if (v === undefined) continue;
      if (k.startsWith("data-") || k.startsWith("aria-") || k === "title") {
        rootExtraProps[k] = v;
      }
    }

    const commonControlProps = {
      ...inputDataAttributes,
      ...safeHtmlInputProps,
      id: fieldId,
      name,
      value: value as string | number | readonly string[] | undefined,
      defaultValue: defaultValue as
        | string
        | number
        | readonly string[]
        | undefined,
      placeholder,
      required,
      disabled,
      readOnly: effectiveReadOnly,
      autoFocus,
      autoComplete,
      "aria-label": effectiveAriaLabel,
      "aria-invalid": hasError ? ("true" as const) : undefined,
      "aria-describedby": effectiveDescribedBy,
      "data-nt-part": "input",
      className: inputClasses.join(" "),
      style: {
        outline: "none",
        ...(htmlInputSlot.style as React.CSSProperties | undefined)
      },
      onChange: handleInputChange,
      onFocus: handleInputFocus,
      onBlur: handleInputBlur,
      onKeyDown: handleInputKeyDown,
      onKeyUp: handleInputKeyUp
    };

    return (
      <div
        ref={ref}
        data-nt-ui="base"
        data-nt-part="root"
        data-nt-density={density}
        data-nt-appearance={appearance}
        className={rootClasses.join(" ")}
        style={style}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onMouseDown={onMouseDown}
        onMouseUp={onMouseUp}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        {...rootExtraProps}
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
        <div
          ref={fieldSlot.ref as React.Ref<HTMLDivElement> | undefined}
          data-nt-part="field"
          className={fieldClasses.join(" ")}
          style={fieldSlot.style as React.CSSProperties | undefined}
          {...safeFieldDomProps}
        >
          {startAdornment ? (
            <span className="nt-text-field-adornment nt-text-field-adornment--start">
              {startAdornment}
            </span>
          ) : null}
          {multiline ? (
            <textarea
              ref={setControlRef}
              rows={
                rows !== undefined
                  ? Number(rows)
                  : minRows !== undefined
                    ? Number(minRows)
                    : 1
              }
              {...commonControlProps}
            />
          ) : (
            <input
              ref={setControlRef}
              type={type ?? "text"}
              min={effectiveMin as string | number | undefined}
              max={effectiveMax as string | number | undefined}
              step={effectiveStep as string | number | undefined}
              {...commonControlProps}
            />
          )}
          {endAdornment ? (
            <span className="nt-text-field-adornment nt-text-field-adornment--end">
              {endAdornment}
            </span>
          ) : null}
        </div>
        {displayHelperText ? (
          <p
            id={helperId}
            data-nt-part="helper"
            className={helperClasses.join(" ")}
            style={helperSlot.style as React.CSSProperties | undefined}
            {...safeHelperDomProps}
          >
            {displayHelperText}
          </p>
        ) : null}
      </div>
    );
  })
);

TextInput.displayName = "TextInput";
