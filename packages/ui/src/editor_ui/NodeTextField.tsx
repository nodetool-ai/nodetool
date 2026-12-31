/**
 * NodeTextField
 *
 * Editor-density text field rendered with native `<input>` / `<textarea>` and
 * `@layer nt.components` CSS (`styles/formInputs.css`), preserving nodrag
 * behavior and exact visual parity with editor controls in node and inspector
 * scopes.
 */

import React, {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
  type Ref
} from "react";
import { useTranslation } from "react-i18next";
import { useEditorScope } from "./EditorUiContext.js";
import { editorUiClasses } from "../editorUiClasses.js";
import { editorClassNames, cn } from "./editorUtils.js";
import { isRecord, isString } from "../utils/typePredicates.js";

export interface NodeTextFieldSlotObject extends Record<string, unknown> {
  className?: string;
  style?: CSSProperties;
  readOnly?: boolean;
  startAdornment?: ReactNode;
  endAdornment?: ReactNode;
  ref?: Ref<HTMLElement>;
}

export interface NodeTextFieldProps {
  /** Additional class name for the root element. */
  className?: string;
  style?: CSSProperties;
  /** Value differs from default — shows visual indicator */
  changed?: boolean;
  /** Validation failed — shows error state */
  invalid?: boolean;
  error?: boolean;
  helperText?: ReactNode;
  multiline?: boolean;
  rows?: number | string;
  minRows?: number | string;
  maxRows?: number | string;
  value?: unknown;
  defaultValue?: unknown;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  id?: string;
  name?: string;
  type?: string;
  autoFocus?: boolean;
  autoComplete?: string;
  autoCorrect?: string;
  autoCapitalize?: string;
  spellCheck?: boolean;
  inputRef?: Ref<HTMLInputElement | HTMLTextAreaElement>;
  InputProps?: NodeTextFieldSlotObject;
  inputProps?: React.InputHTMLAttributes<HTMLInputElement> & Record<string, unknown>;
  slotProps?: {
    input?: NodeTextFieldSlotObject | ((ownerState: unknown) => NodeTextFieldSlotObject);
    htmlInput?:
      | (React.InputHTMLAttributes<HTMLInputElement> & Record<string, unknown>)
      | ((ownerState: unknown) => Record<string, unknown>);
  };
  onChange?: React.ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement>;
  onFocus?: React.FocusEventHandler<HTMLInputElement | HTMLTextAreaElement>;
  onBlur?: React.FocusEventHandler<HTMLInputElement | HTMLTextAreaElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  onKeyUp?: React.KeyboardEventHandler<HTMLDivElement>;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
  onMouseDown?: React.MouseEventHandler<HTMLDivElement>;
  fullWidth?: boolean;
  margin?: "dense" | "normal" | "none";
  color?: string;
  title?: string;
  ref?: Ref<HTMLDivElement>;
  [key: `data-${string}`]: unknown;
  [key: `aria-${string}`]: unknown;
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
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
  } else {
    (ref as React.MutableRefObject<T | null>).current = value;
  }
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
  "inputComponent"
]);

const HTML_INPUT_OMIT = new Set([
  "className",
  "style",
  "ref",
  "readOnly",
  "aria-label",
  "onChange",
  "onFocus",
  "onBlur",
  "onKeyDown",
  "onKeyUp"
]);

function pickSafeDomProps(
  source: Record<string, unknown>,
  omitKeys: ReadonlySet<string>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(source)) {
    if (val === undefined || omitKeys.has(key)) continue;
    out[key] = val;
  }
  return out;
}

/**
 * A styled TextField for use in node properties and editor UI.
 * Applies editor tokens for consistent styling and maintains nodrag behavior.
 */
export function NodeTextField(allProps: NodeTextFieldProps) {
  const {
    className,
    style,
    slotProps,
    changed: _changed,
    invalid,
    error,
    helperText,
    InputProps,
    inputProps,
    ref,
    multiline = false,
    rows,
    minRows,
    maxRows,
    value,
    defaultValue,
    placeholder,
    disabled,
    required,
    id,
    name,
    type,
    autoFocus,
    autoComplete = "off",
    autoCorrect = "off",
    autoCapitalize = "off",
    spellCheck = false,
    inputRef,
    onChange,
    onFocus,
    onBlur,
    onKeyDown,
    onKeyUp,
    onClick,
    onMouseDown,
    fullWidth: _fullWidth,
    margin: _margin,
    color: _color,
    ...rest
  } = allProps;

  const { t } = useTranslation();
  const scope = useEditorScope();
  const textareaElRef = useRef<HTMLTextAreaElement | null>(null);

  const fieldSlot = resolveSlotObject(InputProps, slotProps?.input);
  const htmlInputSlot = resolveSlotObject(inputProps, slotProps?.htmlInput);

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
    const effectiveLineHeight = Number.isFinite(lineHeight) ? lineHeight : 16;
    const isBorderBox = computed?.boxSizing === "border-box";
    const paddingY = isBorderBox
      ? (parseFloat(computed.paddingTop) || 0) +
        (parseFloat(computed.paddingBottom) || 0)
      : 0;
    const borderY = isBorderBox
      ? (parseFloat(computed.borderTopWidth) || 0) +
        (parseFloat(computed.borderBottomWidth) || 0)
      : 0;
    const verticalInset = paddingY + borderY;
    const minH =
      (minRows !== undefined
        ? Number(minRows) * effectiveLineHeight
        : effectiveLineHeight) + verticalInset;
    const maxH =
      maxRows !== undefined
        ? Number(maxRows) * effectiveLineHeight + verticalInset
        : 200;
    const nextHeight = Math.ceil(
      Math.min(Math.max(el.scrollHeight + borderY, minH), maxH)
    );
    el.style.height = `${nextHeight}px`;
  }, [multiline, rows, minRows, maxRows]);

  useLayoutEffect(() => {
    if (multiline && rows === undefined) {
      autoSizeTextarea();
    }
  }, [multiline, rows, value, autoSizeTextarea]);

  const scopeClass =
    scope === "inspector"
      ? editorUiClasses.scopeInspector
      : editorUiClasses.scopeNode;
  const hasError = Boolean(invalid || error);
  const startAdornment = fieldSlot.startAdornment as React.ReactNode;
  const endAdornment = fieldSlot.endAdornment as React.ReactNode;
  const effectiveReadOnly =
    typeof htmlInputSlot.readOnly === "boolean"
      ? htmlInputSlot.readOnly
      : typeof fieldSlot.readOnly === "boolean"
        ? fieldSlot.readOnly
        : undefined;
  const effectiveAriaLabel = isString(htmlInputSlot["aria-label"])
    ? htmlInputSlot["aria-label"]
    : t("i18n-next60.editorUi.textField.textInput");

  const safeFieldDomProps = pickSafeDomProps(fieldSlot, FIELD_SLOT_OMIT);
  const safeHtmlInputProps = pickSafeDomProps(htmlInputSlot, HTML_INPUT_OMIT);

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

  const setControlRef = (
    node: HTMLInputElement | HTMLTextAreaElement | null
  ) => {
    textareaElRef.current =
      node && node.tagName === "TEXTAREA"
        ? (node as HTMLTextAreaElement)
        : null;
    assignRef(
      inputRef as React.Ref<HTMLInputElement | HTMLTextAreaElement>,
      node
    );
    assignRef(
      htmlInputSlot.ref as React.Ref<HTMLInputElement | HTMLTextAreaElement>,
      node
    );
  };

  const rootExtraProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined) continue;
    if (k.startsWith("data-") || k.startsWith("aria-") || k === "title") {
      rootExtraProps[k] = v;
    }
  }

  const commonControlProps = {
    ...safeHtmlInputProps,
    id,
    name,
    value: value as string | number | readonly string[] | undefined,
    defaultValue: defaultValue as
      | string
      | number
      | readonly string[]
      | undefined,
    placeholder,
    disabled,
    required,
    readOnly: effectiveReadOnly,
    autoFocus,
    autoComplete,
    autoCorrect,
    autoCapitalize,
    spellCheck,
    "aria-label": effectiveAriaLabel,
    "aria-invalid": hasError ? ("true" as const) : undefined,
    "data-nt-part": "input",
    className: cn(
      "nt-node-text-field-input",
      editorClassNames.nodrag,
      isString(htmlInputSlot.className) ? htmlInputSlot.className : undefined
    ),
    style: {
      outline: "none",
      ...(htmlInputSlot.style as React.CSSProperties | undefined)
    },
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      if (multiline && rows === undefined) {
        autoSizeTextarea();
      }
      onChange?.(event);
      slotOnChange?.(event);
    },
    onFocus: (
      event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onFocus?.(event);
      slotOnFocus?.(event);
    },
    onBlur: (
      event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onBlur?.(event);
      slotOnBlur?.(event);
    },
    onKeyDown: (
      event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onKeyDown?.(event as React.KeyboardEvent<HTMLDivElement>);
      slotOnKeyDown?.(event);
    },
    onKeyUp: (
      event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      onKeyUp?.(event as React.KeyboardEvent<HTMLDivElement>);
      slotOnKeyUp?.(event);
    }
  };

  return (
    <div
      ref={ref}
      data-nt-ui="base"
      data-nt-part="root"
      className={cn(
        "nt-node-text-field-root",
        editorClassNames.nodrag,
        editorUiClasses.control,
        scopeClass,
        className
      )}
      style={style}
      onClick={onClick}
      onMouseDown={onMouseDown}
      {...rootExtraProps}
    >
      <div
        ref={fieldSlot.ref as React.Ref<HTMLDivElement> | undefined}
        data-nt-part="field"
        className={cn(
          "nt-node-text-field",
          editorClassNames.nodrag,
          editorUiClasses.control,
          scopeClass,
          multiline && "nt-node-text-field--multiline",
          hasError && "nt-node-text-field--invalid",
          disabled && "nt-node-text-field--disabled",
          Boolean(startAdornment) && "nt-node-text-field--has-start",
          Boolean(endAdornment) && "nt-node-text-field--has-end",
          isString(fieldSlot.className) ? fieldSlot.className : undefined
        )}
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
            {...commonControlProps}
          />
        )}
        {endAdornment ? (
          <span className="nt-text-field-adornment nt-text-field-adornment--end">
            {endAdornment}
          </span>
        ) : null}
      </div>
      {helperText ? (
        <p
          data-nt-part="helper"
          className={cn(
            "nt-text-helper",
            hasError && "nt-text-helper--error",
            disabled && "nt-text-helper--disabled"
          )}
        >
          {helperText}
        </p>
      ) : null}
    </div>
  );
}

export default memo(NodeTextField);
