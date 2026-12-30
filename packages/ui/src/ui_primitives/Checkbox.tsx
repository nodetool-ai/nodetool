/**
 * Checkbox Component
 *
 * A semantic checkbox built on `@base-ui/react/checkbox` with optional label
 * support and `@layer nt.components` styling. Falls back to MUI Checkbox when
 * a caller passes `sx`, an Emotion `css-*` className, or MUI-specific slot
 * overrides so `@layer mui` styles are never shadowed.
 */

import React, { forwardRef, memo, useCallback, useId } from "react";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import {
  Checkbox as MuiCheckbox,
  type CheckboxProps as MuiCheckboxProps,
  FormControlLabel,
  type FormControlLabelProps
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import { hasEmotionClassName } from "./Box.js";

export interface CheckboxProps extends Omit<MuiCheckboxProps, "size"> {
  /** Label text displayed next to the checkbox */
  label?: React.ReactNode;
  /** Size variant */
  size?: "small" | "medium";
  /** Compact mode reduces padding */
  compact?: boolean;
  /** Props forwarded to the FormControlLabel wrapper (only when label is provided) */
  labelProps?: Partial<Omit<FormControlLabelProps, "control" | "label">>;
}

const UncheckedBoxSvg: React.FC = () => (
  <svg
    className="nt-checkbox-svg"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M19 5v14H5V5h14m0-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z" />
  </svg>
);

const CheckedBoxSvg: React.FC = () => (
  <svg
    className="nt-checkbox-svg"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M19 3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.11 0 2-.9 2-2V5c0-1.1-.89-2-2-2zm-9 14l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
  </svg>
);

const IndeterminateBoxSvg: React.FC = () => (
  <svg
    className="nt-checkbox-svg"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-2 10H7v-2h10v2z" />
  </svg>
);

const CheckboxMuiFallback = forwardRef<HTMLButtonElement, CheckboxProps>(
  (
    { label, size = "medium", compact = false, labelProps, sx, ...props },
    ref
  ) => {
    const theme = useTheme();

    const checkbox = (
      <MuiCheckbox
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
          control={checkbox}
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

    return checkbox;
  }
);

CheckboxMuiFallback.displayName = "CheckboxMuiFallback";

/**
 * Checkbox - A themed checkbox with optional label
 *
 * @example
 * // Basic checkbox
 * <Checkbox checked={checked} onChange={handleChange} />
 *
 * @example
 * // With label
 * <Checkbox label="Accept terms" checked={accepted} onChange={handleToggle} />
 *
 * @example
 * // Compact size
 * <Checkbox label="Select" compact size="small" />
 */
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

const CheckboxInternal = forwardRef<HTMLButtonElement, CheckboxProps>(
  (allProps, ref) => {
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
      defaultChecked,
      indeterminate = false,
      disabled = false,
      readOnly = false,
      required = false,
      color = "primary",
      icon,
      checkedIcon,
      indeterminateIcon,
      inputProps,
      inputRef,
      onChange,
      classes,
      slots,
      slotProps,
      // MUI ButtonBase / SwitchBase props stripped on native Base UI path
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

    const handleCheckedChange = useCallback(
      (
        nextChecked: boolean,
        eventDetails: BaseCheckbox.Root.ChangeEventDetails
      ) => {
        if (!onChange) {
          return;
        }
        const nativeEvent = eventDetails.event;
        const targetEl = nativeEvent?.target as HTMLInputElement | null | undefined;
        const syntheticTarget =
          targetEl && typeof targetEl.checked === "boolean"
            ? targetEl
            : ({
                checked: nextChecked,
                value: value !== undefined ? String(value) : "on",
                name: name ?? "",
                id: controlId ?? "",
                type: "checkbox"
              } as unknown as HTMLInputElement);
        const syntheticEvent = {
          nativeEvent,
          target: syntheticTarget,
          currentTarget: syntheticTarget,
          bubbles: nativeEvent?.bubbles ?? true,
          cancelable: nativeEvent?.cancelable ?? false,
          defaultPrevented: nativeEvent?.defaultPrevented ?? false,
          type: "change",
          preventDefault: () => nativeEvent?.preventDefault?.(),
          stopPropagation: () => nativeEvent?.stopPropagation?.()
        } as unknown as React.ChangeEvent<HTMLInputElement>;
        onChange(syntheticEvent, nextChecked);
      },
      [onChange, value, name, controlId]
    );

    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      labelProps?.sx !== undefined ||
      hasEmotionClassName(labelProps?.className) ||
      classes !== undefined ||
      slots !== undefined ||
      slotProps !== undefined;

    if (needsMuiFallback) {
      return <CheckboxMuiFallback ref={ref} {...allProps} />;
    }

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

    const checkbox = (
      <BaseCheckbox.Root
        ref={ref}
        render={<button type="button" />}
        nativeButton
        id={controlId}
        name={name}
        value={value !== undefined ? String(value) : undefined}
        checked={checked}
        defaultChecked={defaultChecked}
        indeterminate={indeterminate}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        inputRef={inputRef}
        onCheckedChange={handleCheckedChange}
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
          "nt-checkbox",
          `nt-checkbox--size-${size}`,
          color !== "primary" && `nt-checkbox--color-${color}`,
          compact && "nt-checkbox--compact",
          className
        )}
        {...restProps}
      >
        <span className="nt-checkbox-unchecked-icon" aria-hidden="true">
          {icon ?? <UncheckedBoxSvg />}
        </span>
        <BaseCheckbox.Indicator className="nt-checkbox-indicator">
          {indeterminate
            ? (indeterminateIcon ?? <IndeterminateBoxSvg />)
            : (checkedIcon ?? <CheckedBoxSvg />)}
        </BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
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
            "nt-checkbox-field",
            compact && "nt-checkbox-field--compact",
            isLabelDisabled && "nt-checkbox-field--disabled",
            labelClassName
          )}
          {...(labelRest as React.LabelHTMLAttributes<HTMLLabelElement>)}
        >
          {checkbox}
          <span className="nt-checkbox-label">{label}</span>
        </label>
      );
    }

    return checkbox;
  }
);

export const Checkbox = memo(CheckboxInternal);
Checkbox.displayName = "Checkbox";
