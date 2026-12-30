/**
 * Radio & RadioSet Components
 *
 * Semantic radio button and radio group built on `@base-ui/react/radio` and
 * `@base-ui/react/radio-group` with `@layer nt.components` styling. Falls back
 * to MUI Radio / RadioGroup when a caller passes `sx`, an Emotion `css-*`
 * className, or MUI-specific slot overrides so `@layer mui` styles are never
 * shadowed.
 */

import React, { createContext, forwardRef, memo, useCallback, useContext, useId } from "react";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import {
  Radio as MuiRadio,
  type RadioProps as MuiRadioProps,
  RadioGroup as MuiRadioGroup,
  type RadioGroupProps as MuiRadioGroupProps,
  FormControlLabel,
  type FormControlLabelProps
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import { hasEmotionClassName } from "./Box.js";

type RadioSetMode = "base" | "mui" | null;

const RadioSetModeContext = createContext<RadioSetMode>(null);

export interface RadioProps extends Omit<MuiRadioProps, "size"> {
  /** Label text displayed next to the radio */
  label?: React.ReactNode;
  /** Size variant */
  size?: "small" | "medium";
  /** Compact mode reduces padding */
  compact?: boolean;
  /** Props forwarded to the FormControlLabel wrapper (only when label is provided) */
  labelProps?: Partial<Omit<FormControlLabelProps, "control" | "label">>;
}

export type RadioSetProps = MuiRadioGroupProps;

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
    targetEl && typeof targetEl.value === "string" && targetEl.value === nextValue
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

const RadioMuiFallback = forwardRef<HTMLButtonElement, RadioProps>(
  (
    { label, size = "medium", compact = false, labelProps, sx, ...props },
    ref
  ) => {
    const theme = useTheme();

    const radio = (
      <MuiRadio
        ref={ref}
        size={size}
        sx={{
          ...(compact && {
            padding: theme.spacing(0.5)
          }),
          ...sx
        }}
        {...props}
      />
    );

    if (label) {
      return (
        <FormControlLabel
          control={radio}
          label={label}
          {...labelProps}
          sx={{
            ...(compact && {
              marginLeft: -0.5,
              "& .MuiFormControlLabel-label": {
                fontSize: theme.fontSizeSmall
              }
            }),
            ...labelProps?.sx
          }}
        />
      );
    }

    return radio;
  }
);

RadioMuiFallback.displayName = "RadioMuiFallback";

/**
 * Radio - A themed radio button with optional label
 *
 * @example
 * <Radio label="Fast" value="fast" checked={mode === "fast"} onChange={pick} />
 */
const RadioInternal = forwardRef<HTMLButtonElement, RadioProps>(
  (allProps, ref) => {
    const radioSetMode = useContext(RadioSetModeContext);
    const {
      label,
      size = "medium",
      compact = false,
      labelProps,
      sx,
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
      classes,
      slots,
      slotProps,
      disableRipple: _disableRipple,
      disableFocusRipple: _disableFocusRipple,
      disableTouchRipple: _disableTouchRipple,
      centerRipple: _centerRipple,
      focusRipple: _focusRipple,
      edge: _edge,
      TouchRippleProps: _touchRippleProps,
      touchRippleRef: _touchRippleRef,
      focusVisibleClassName: _focusVisibleClassName,
      action: _action,
      LinkComponent: _linkComponent,
      onFocusVisible: _onFocusVisible,
      ...rest
    } = allProps;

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

    const needsMuiFallback =
      radioSetMode === "mui" ||
      sx !== undefined ||
      hasEmotionClassName(className) ||
      labelProps?.sx !== undefined ||
      hasEmotionClassName(labelProps?.className) ||
      classes !== undefined ||
      slots !== undefined ||
      slotProps !== undefined;

    if (needsMuiFallback) {
      return <RadioMuiFallback ref={ref} {...allProps} />;
    }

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

    const {
      onClickCapture: callerClickCapture,
      onKeyDownCapture: callerKeyDownCapture,
      ...restProps
    } = rest as Record<string, unknown>;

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
          (callerClickCapture as React.MouseEventHandler<HTMLElement> | undefined)?.(e);
        }}
        onKeyDownCapture={(e: React.KeyboardEvent<HTMLElement>) => {
          ensurePointerEventForJsdom(e.currentTarget);
          (callerKeyDownCapture as React.KeyboardEventHandler<HTMLElement> | undefined)?.(e);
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
        {...restProps}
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
    const radio =
      radioSetMode === "base" ? (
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
        sx: _labelSx,
        componentsProps: _componentsProps,
        slotProps: _labelSlotProps,
        labelPlacement: _labelPlacement,
        disableTypography: _disableTypography,
        classes: _labelClasses,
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
          {...(labelRest as React.LabelHTMLAttributes<HTMLLabelElement>)}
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
  (allProps, ref) => {
    const {
      row = false,
      value,
      defaultValue,
      name,
      onChange,
      className,
      sx,
      children,
      ...rest
    } = allProps;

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

    const needsMuiFallback =
      sx !== undefined || hasEmotionClassName(className);

    if (needsMuiFallback) {
      return (
        <RadioSetModeContext.Provider value="mui">
          <MuiRadioGroup ref={ref} {...allProps} />
        </RadioSetModeContext.Provider>
      );
    }

    return (
      <RadioSetModeContext.Provider value="base">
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
      </RadioSetModeContext.Provider>
    );
  }
);

export const RadioSet = memo(RadioSetInternal);
RadioSet.displayName = "RadioSet";
