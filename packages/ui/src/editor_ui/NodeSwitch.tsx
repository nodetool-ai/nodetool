/**
 * NodeSwitch
 *
 * Compact editor switch built on `@base-ui/react/switch` with `@layer
 * nt.components` styling (`styles/formInputs.css`), preserving nodrag behavior
 * and exact 24×12px editor switch dimensions.
 *
 * Falls back to MUI Switch when a caller passes `sx`, an Emotion `css-*`
 * className, or MUI `classes` without emitting `[data-nt-ui="base"]`.
 */

import React, { memo, useCallback, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import {
  Switch as MuiSwitch,
  type SwitchProps as MuiSwitchProps
} from "@mui/material";
import { hasEmotionClassName } from "../ui_primitives/Box.js";
import { useEditorScope } from "./EditorUiContext.js";
import { editorUiClasses } from "../editorUiClasses.js";
import { editorClassNames, cn } from "./editorUtils.js";

export interface NodeSwitchProps extends Omit<MuiSwitchProps, "size"> {
  /** Additional class name for the root element. */
  className?: string;
  /** Value differs from default — shows visual indicator */
  changed?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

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

/**
 * A styled Switch for use in node properties and editor UI.
 * The switch is compact (24×12px) with pill corners to match the editor look.
 */
export function NodeSwitch({
  className,
  style,
  sx,
  changed: _changed,
  ref,
  checked,
  defaultChecked,
  onChange,
  disabled = false,
  readOnly,
  required,
  id,
  name,
  value,
  inputProps,
  classes,
  "aria-label": ariaLabelProp,
  "aria-labelledby": ariaLabelledByProp,
  // Strip MUI-only props on Base UI path
  color: _color,
  edge: _edge,
  disableRipple: _disableRipple,
  disableFocusRipple: _disableFocusRipple,
  disableTouchRipple: _disableTouchRipple,
  icon: _icon,
  checkedIcon: _checkedIcon,
  inputRef: _inputRef,
  slotProps: _slotProps,
  slots: _slots,
  ...rest
}: NodeSwitchProps) {
  const { t } = useTranslation();
  const scope = useEditorScope();
  const scopeClass =
    scope === "inspector"
      ? editorUiClasses.scopeInspector
      : editorUiClasses.scopeNode;

  const handleCheckedChange = useCallback(
    (nextChecked: boolean) => {
      if (!onChange) return;
      const syntheticEvent = {
        target: {
          checked: nextChecked,
          name: name ?? "",
          value: value ?? ""
        },
        currentTarget: {
          checked: nextChecked,
          name: name ?? "",
          value: value ?? ""
        }
      } as unknown as React.ChangeEvent<HTMLInputElement>;
      onChange(syntheticEvent, nextChecked);
    },
    [name, onChange, value]
  );

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    classes !== undefined
  ) {
    return (
      <MuiSwitch
        ref={ref}
        size="small"
        checked={checked}
        defaultChecked={defaultChecked}
        onChange={onChange}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        id={id}
        name={name}
        value={value}
        classes={classes}
        style={style}
        className={cn(
          editorClassNames.nodrag,
          editorUiClasses.switchRoot,
          scopeClass,
          className
        )}
        sx={sx}
        inputProps={{
          "aria-label": t("i18n-next60.editorUi.switch.toggleSetting"),
          ...inputProps
        }}
        {...rest}
      />
    );
  }

  const inputAriaLabel = inputProps?.["aria-label"];
  const inputAriaLabelledBy = inputProps?.["aria-labelledby"];
  const effectiveAriaLabelledBy = ariaLabelledByProp ?? inputAriaLabelledBy;
  const effectiveAriaLabel =
    ariaLabelProp ??
    inputAriaLabel ??
    (effectiveAriaLabelledBy
      ? undefined
      : t("i18n-next60.editorUi.switch.toggleSetting"));

  const safeDomProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined) continue;
    if (k.startsWith("data-") || k.startsWith("aria-") || k === "title" || k === "tabIndex") {
      safeDomProps[k] = v;
    }
  }
  if (inputProps) {
    for (const [k, v] of Object.entries(inputProps)) {
      if (v !== undefined && k.startsWith("data-")) {
        safeDomProps[k] = v;
      }
    }
  }

  return (
    <BaseSwitch.Root
      render={<button type="button" />}
      nativeButton
      ref={ref}
      id={id}
      name={name}
      value={value !== undefined ? String(value) : undefined}
      checked={checked}
      defaultChecked={defaultChecked}
      onCheckedChange={handleCheckedChange}
      onClickCapture={(e: React.MouseEvent<HTMLElement>) => {
        ensurePointerEventForJsdom(e.currentTarget);
      }}
      onKeyDownCapture={(e: React.KeyboardEvent<HTMLElement>) => {
        ensurePointerEventForJsdom(e.currentTarget);
      }}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      aria-label={effectiveAriaLabel}
      aria-labelledby={effectiveAriaLabelledBy}
      data-nt-ui="base"
      data-nt-part="root"
      style={style}
      className={cn(
        "nt-node-switch",
        editorClassNames.nodrag,
        editorUiClasses.switchRoot,
        scopeClass,
        className
      )}
      {...safeDomProps}
    >
      <BaseSwitch.Thumb className="nt-node-switch-thumb" data-nt-part="thumb" />
    </BaseSwitch.Root>
  );
}

export default memo(NodeSwitch);
