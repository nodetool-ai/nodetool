/**
 * TextInput Component
 *
 * Semantic text input field rendered with native `<input>` / `<textarea>` and
 * `@layer nt.components` CSS (`styles/formInputs.css`). The label renders above
 * the control via the shared Label primitive — no floating labels.
 */

import React, {
  memo,
  forwardRef,
  useCallback,
  useId,
  useLayoutEffect,
  useRef
} from "react";
import { Label } from "./Label.js";
import { useFormFieldContext } from "./formFieldContext.js";
import { useFieldDensity } from "./fieldDensity.js";
import { isRecord, isString } from "../utils/typePredicates.js";

export interface TextInputSlotObject extends Record<string, unknown> {
  className?: string;
  style?: React.CSSProperties;
  ref?: React.Ref<unknown>;
  readOnly?: boolean;
  startAdornment?: React.ReactNode;
  endAdornment?: React.ReactNode;
}

export type TextInputSlotValue =
  | TextInputSlotObject
  | ((ownerState: Record<string, unknown>) => TextInputSlotObject | undefined);

export interface TextInputSlotProps {
  root?: TextInputSlotValue;
  input?: TextInputSlotValue;
  htmlInput?: TextInputSlotValue;
  formHelperText?: TextInputSlotValue;
  inputLabel?: TextInputSlotValue;
  select?: TextInputSlotValue;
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
  extends Omit<
    React.HTMLAttributes<HTMLDivElement>,
    "onChange" | "onFocus" | "onBlur" | "defaultValue" | "color"
  > {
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
  /** Label rendered above the input */
  label?: React.ReactNode;
  /** Helper text rendered below the input */
  helperText?: React.ReactNode;
  /** Error state */
  error?: boolean;
  /** Error message string (sets error state and helperText) */
  errorMessage?: string;
  /** Hide the label visually while keeping it as the accessible name */
  hideLabel?: boolean;
  /** Render the value in the mono code style, for source text such as SVG or JSON */
  monospace?: boolean;
  /** Whether the input is required */
  required?: boolean;
  /** Whether the input is disabled */
  disabled?: boolean;
  /** Prevent editing while keeping the value selectable and focusable */
  readOnly?: boolean;
  /** Controlled input value */
  value?: unknown;
  /** Uncontrolled default value */
  defaultValue?: unknown;
  /** Placeholder text */
  placeholder?: string;
  /** Native input type (e.g. `"text"`, `"number"`, `"password"`, `"email"`) */
  type?: string;
  /** Native name attribute */
  name?: string;
  /** Auto-focus on mount */
  autoFocus?: boolean;
  /** Native autocomplete attribute */
  autoComplete?: string;
  /** Render a `<textarea>` instead of `<input>` */
  multiline?: boolean;
  /** Fixed row count for multiline textarea */
  rows?: number | string;
  /** Minimum visible rows for auto-sizing multiline textarea */
  minRows?: number | string;
  /** Maximum visible rows before scrolling for multiline textarea */
  maxRows?: number | string;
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
  /** Ref forwarded to the underlying native `<input>` or `<textarea>` */
  inputRef?: React.Ref<HTMLInputElement | HTMLTextAreaElement>;
  /** Change event handler */
  onChange?: React.ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement>;
  /** Focus event handler */
  onFocus?: React.FocusEventHandler<HTMLInputElement | HTMLTextAreaElement>;
  /** Blur event handler */
  onBlur?: React.FocusEventHandler<HTMLInputElement | HTMLTextAreaElement>;
  /** Slot attribute overrides for input, htmlInput, and formHelperText */
  slotProps?: TextInputSlotProps;
  /** Legacy alias for `slotProps.htmlInput` */
  inputProps?:
    | React.InputHTMLAttributes<HTMLInputElement>
    | React.TextareaHTMLAttributes<HTMLTextAreaElement>
    | Record<string, unknown>;
  /** Legacy alias for `slotProps.input` */
  InputProps?: TextInputSlotObject;
  /** Legacy alias for `slotProps.formHelperText` */
  FormHelperTextProps?:
    | React.HTMLAttributes<HTMLParagraphElement>
    | Record<string, unknown>;
  /** Retained for prop compatibility */
  margin?: "dense" | "normal" | "none";
  /** Retained for prop compatibility */
  color?: string;
  /** Retained for prop compatibility */
  focused?: boolean;
  /** Retained for prop compatibility */
  hiddenLabel?: boolean;
}

/**
 * TextInput - A themed text input field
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
        margin: _margin,
        color: _color,
        focused: _focused,
        hiddenLabel: _hiddenLabel,
        ...rest
      },
      ref
    ) => {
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
        if (!multiline || rows !== undefined) {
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
      }, [multiline, rows, value, autoSizeTextarea]);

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
        onChange?.(event);
        slotOnChange?.(event);
      };

      const handleInputFocus = (
        event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => {
        onFocus?.(event);
        slotOnFocus?.(event);
      };

      const handleInputBlur = (
        event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => {
        onBlur?.(event);
        slotOnBlur?.(event);
      };

      const handleInputKeyDown = (
        event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => {
        onKeyDown?.(event as unknown as React.KeyboardEvent<HTMLDivElement>);
        slotOnKeyDown?.(event);
      };

      const handleInputKeyUp = (
        event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => {
        onKeyUp?.(event as unknown as React.KeyboardEvent<HTMLDivElement>);
        slotOnKeyUp?.(event);
      };

      const setControlRef = (
        node: HTMLInputElement | HTMLTextAreaElement | null
      ) => {
        textareaElRef.current =
          node && node.tagName === "TEXTAREA"
            ? (node as HTMLTextAreaElement)
            : null;
        assignRef(inputRef, node);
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
    }
  )
);

TextInput.displayName = "TextInput";
