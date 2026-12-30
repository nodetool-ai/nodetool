/**
 * Radio & RadioSet Components
 *
 * Semantic radio button and radio group built on `@base-ui/react/radio` and
 * `@base-ui/react/radio-group` with `@layer nt.components` styling.
 */

import React, {
  createContext,
  forwardRef,
  memo,
  useCallback,
  useContext,
  useId
} from "react";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { cn } from "../editor_ui/editorUtils.js";

const InRadioSetContext = createContext(false);

export type RadioColor =
  | "primary"
  | "secondary"
  | "error"
  | "info"
  | "success"
  | "warning"
  | "default";

export interface RadioLabelProps
  extends React.LabelHTMLAttributes<HTMLLabelElement> {
  disabled?: boolean;
  labelPlacement?: "end" | "start" | "top" | "bottom";
  disableTypography?: boolean;
}

export interface RadioProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "onChange" | "color" | "value"
  > {
  /** Label text displayed next to the radio */
  label?: React.ReactNode;
  /** Size variant */
  size?: "small" | "medium";
  /** Compact mode reduces padding */
  compact?: boolean;
  /** Props forwarded to the label wrapper (only when label is provided) */
  labelProps?: RadioLabelProps;
  /** Value of the radio option */
  value?: unknown;
  /** Controlled checked state when used standalone */
  checked?: boolean;
  /** Whether the radio is read-only */
  readOnly?: boolean;
  /** Whether selection is required */
  required?: boolean;
  /** Semantic color variant */
  color?: RadioColor;
  /** Custom unchecked icon */
  icon?: React.ReactNode;
  /** Custom checked icon */
  checkedIcon?: React.ReactNode;
  /** Additional attributes forwarded to the underlying input/button */
  inputProps?: React.InputHTMLAttributes<HTMLInputElement>;
  /** Ref forwarded to the hidden native input */
  inputRef?: React.Ref<HTMLInputElement>;
  /** Change handler for standalone radio usage */
  onChange?: (
    event: React.ChangeEvent<HTMLInputElement>,
    checked: boolean
  ) => void;
}

export interface RadioSetProps
  extends Omit<
    React.HTMLAttributes<HTMLDivElement>,
    "onChange" | "defaultValue"
  > {
  /** Lay radio options out horizontally */
  row?: boolean;
  /** Controlled selected value */
  value?: unknown;
  /** Uncontrolled initial value */
  defaultValue?: unknown;
  /** Shared form field name for the group */
  name?: string;
  /** Called when the selected radio changes */
  onChange?: (
    event: React.ChangeEvent<HTMLInputElement>,
    value: string
  ) => void;
  children?: React.ReactNode;
}

const RadioOuterSvg: React.FC = () => (
  <svg
    className="nt-radio-svg"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z" />
  </svg>
);

const RadioDotSvg: React.FC = () => (
  <svg
    className="nt-radio-svg"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M8.465 8.465C9.37 7.56 10.62 7 12 7C14.76 7 17 9.24 17 12C17 13.38 16.44 14.63 15.535 15.535C14.63 16.44 13.38 17 12 17C9.24 17 7 14.76 7 12C7 10.62 7.56 9.37 8.465 8.465Z" />
  </svg>
);

function ensurePointerEventForJsdom(target: EventTarget | null): void {
  const win = (target as Node | null)?.ownerDocument?.defaultView;
  if (
    win &&
    typeof win.PointerEvent === "undefined" &&
    typeof win.MouseEvent === "function"
  ) {
    (win as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent =
      win.MouseEvent;
  }
}

function buildRadioChangeEvent(
  nativeEvent: Event | undefined,
  nextValue: string,
  name?: string,
  id?: string
): React.ChangeEvent<HTMLInputElement> {
  const targetEl = nativeEvent?.target as HTMLInputElement | null | undefined;
  const target =
    targetEl &&
    typeof targetEl.value === "string" &&
    targetEl.value === nextValue
      ? targetEl
      : ({
          value: nextValue,
          checked: true,
          name: name ?? "",
          id: id ?? "",
          type: "radio"
        } as unknown as HTMLInputElement);
  return {
    nativeEvent,
    target,
    currentTarget: target,
    bubbles: nativeEvent?.bubbles ?? true,
    cancelable: nativeEvent?.cancelable ?? false,
    defaultPrevented: nativeEvent?.defaultPrevented ?? false,
    type: "change",
    preventDefault: () => nativeEvent?.preventDefault?.(),
    stopPropagation: () => nativeEvent?.stopPropagation?.()
  } as unknown as React.ChangeEvent<HTMLInputElement>;
}

/**
 * Radio - A themed radio button with optional label
 *
 * @example
 * <Radio label="Fast" value="fast" checked={mode === "fast"} onChange={pick} />
 */
const RadioInternal = forwardRef<HTMLButtonElement, RadioProps>(
  (
    {
      label,
      size = "medium",
      compact = false,
      labelProps,
      className,
      style,
      id: idProp,
      name,
      value,
      checked,
      disabled = false,
      readOnly = false,
      required = false,
      color = "primary",
      icon,
      checkedIcon,
      inputProps,
      inputRef,
      onChange,
      onClickCapture: callerClickCapture,
      onKeyDownCapture: callerKeyDownCapture,
      ...rest
    },
    ref
  ) => {
    const inRadioSet = useContext(InRadioSetContext);
    const generatedId = useId();
    const controlId = idProp ?? (label ? generatedId : undefined);

    const handleStandaloneValueChange = useCallback(
      (
        nextVal: unknown,
        eventDetails: BaseRadioGroup.ChangeEventDetails
      ) => {
        if (!onChange) {
          return;
        }
        const serialized = String(nextVal);
        onChange(
          buildRadioChangeEvent(eventDetails.event, serialized, name, controlId),
          true
        );
      },
      [onChange, name, controlId]
    );

    const radioValue = value !== undefined ? value : "";
    const inputAriaLabel =
      (rest["aria-label"] as string | undefined) ??
      (inputProps?.["aria-label"] as string | undefined);
    const inputAriaLabelledBy =
      (rest["aria-labelledby"] as string | undefined) ??
      (inputProps?.["aria-labelledby"] as string | undefined);
    const inputAriaDescribedBy =
      (rest["aria-describedby"] as string | undefined) ??
      (inputProps?.["aria-describedby"] as string | undefined);

    const radioRoot = (
      <BaseRadio.Root
        ref={ref}
        render={<button type="button" />}
        nativeButton
        id={controlId}
        value={radioValue}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        inputRef={inputRef}
        onClickCapture={(e: React.MouseEvent<HTMLElement>) => {
          ensurePointerEventForJsdom(e.currentTarget);
          callerClickCapture?.(e as React.MouseEvent<HTMLButtonElement>);
        }}
        onKeyDownCapture={(e: React.KeyboardEvent<HTMLElement>) => {
          ensurePointerEventForJsdom(e.currentTarget);
          callerKeyDownCapture?.(e as React.KeyboardEvent<HTMLButtonElement>);
        }}
        aria-label={inputAriaLabel}
        aria-labelledby={inputAriaLabelledBy}
        aria-describedby={inputAriaDescribedBy}
        style={style}
        className={cn(
          "nt-radio",
          `nt-radio--size-${size}`,
          color !== "primary" && `nt-radio--color-${color}`,
          compact && "nt-radio--compact",
          className
        )}
        {...(rest as Record<string, unknown>)}
      >
        <span className="nt-radio-icon-wrap" aria-hidden="true">
          {icon ?? <RadioOuterSvg />}
          <BaseRadio.Indicator className="nt-radio-indicator">
            {checkedIcon ?? <RadioDotSvg />}
          </BaseRadio.Indicator>
        </span>
      </BaseRadio.Root>
    );

    // Base UI Radio.Root reads `checked` from RadioGroup context. Wrap standalone
    // Radio instances in a minimal RadioGroup so `checked` and `onChange` work.
    const radio = inRadioSet ? (
      radioRoot
    ) : (
      <BaseRadioGroup
        name={name}
        value={checked ? radioValue : "__nt_unselected__"}
        onValueChange={handleStandaloneValueChange}
        className="nt-radio-standalone"
      >
        {radioRoot}
      </BaseRadioGroup>
    );

    if (label) {
      const {
        className: labelClassName,
        disabled: labelDisabled,
        labelPlacement: _labelPlacement,
        disableTypography: _disableTypography,
        ...labelRest
      } = labelProps ?? {};
      const isLabelDisabled = Boolean(disabled || labelDisabled);

      return (
        <label
          htmlFor={controlId}
          className={cn(
            "nt-radio-field",
            compact && "nt-radio-field--compact",
            isLabelDisabled && "nt-radio-field--disabled",
            labelClassName
          )}
          {...labelRest}
        >
          {radio}
          <span className="nt-radio-label">{label}</span>
        </label>
      );
    }

    return radio;
  }
);

export const Radio = memo(RadioInternal);
Radio.displayName = "Radio";

/** The group wrapper that gives a set of `Radio`s one name and one value. */
const RadioSetInternal = forwardRef<HTMLDivElement, RadioSetProps>(
  (
    { row = false, value, defaultValue, name, onChange, className, children, ...rest },
    ref
  ) => {
    const handleValueChange = useCallback(
      (
        nextValue: unknown,
        eventDetails: BaseRadioGroup.ChangeEventDetails
      ) => {
        if (!onChange) {
          return;
        }
        const serialized = String(nextValue);
        onChange(
          buildRadioChangeEvent(eventDetails.event, serialized, name),
          serialized
        );
      },
      [onChange, name]
    );

    return (
      <InRadioSetContext.Provider value={true}>
        <BaseRadioGroup
          ref={ref}
          name={name}
          value={value}
          defaultValue={defaultValue}
          onValueChange={handleValueChange}
          className={cn("nt-radio-group", row && "nt-radio-group--row", className)}
          {...(rest as Record<string, unknown>)}
        >
          {children}
        </BaseRadioGroup>
      </InRadioSetContext.Provider>
    );
  }
);

export const RadioSet = memo(RadioSetInternal);
RadioSet.displayName = "RadioSet";
