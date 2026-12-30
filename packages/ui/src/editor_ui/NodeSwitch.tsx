/**
 * NodeSwitch
 *
 * Compact editor switch built on `@base-ui/react/switch` with `@layer
 * nt.components` styling (`styles/formInputs.css`), preserving nodrag behavior
 * and exact 24×12px editor switch dimensions.
 */

import React, { memo, useCallback, type CSSProperties, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { useEditorScope } from "./EditorUiContext.js";
import { editorUiClasses } from "../editorUiClasses.js";
import { editorClassNames, cn } from "./editorUtils.js";

export interface NodeSwitchProps {
  /** Additional class name for the root element. */
  className?: string;
  style?: CSSProperties;
  /** Value differs from default — shows visual indicator */
  changed?: boolean;
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (event: React.ChangeEvent<HTMLInputElement>, checked: boolean) => void;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  id?: string;
  name?: string;
  value?: unknown;
  inputProps?: React.InputHTMLAttributes<HTMLInputElement> & Record<string, unknown>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  title?: string;
  tabIndex?: number;
  color?: "primary" | "secondary" | "error" | "info" | "success" | "warning" | "default";
  edge?: "start" | "end" | false;
  disableRipple?: boolean;
  ref?: Ref<HTMLButtonElement>;
  [key: `data-${string}`]: unknown;
  [key: `aria-${string}`]: unknown;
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
  "aria-label": ariaLabelProp,
  "aria-labelledby": ariaLabelledByProp,
  color: _color,
  edge: _edge,
  disableRipple: _disableRipple,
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
