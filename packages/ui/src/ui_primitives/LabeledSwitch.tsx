/**
 * LabeledSwitch Component
 *
 * A semantic switch built on `@base-ui/react/switch` with label and optional
 * description, styled via `@layer nt.components`.
 */

import React, { memo, useCallback, useId } from "react";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cn } from "../editor_ui/editorUtils.js";

export interface LabeledSwitchProps {
  /** Label text */
  label: string;
  /** Whether the switch is checked */
  checked: boolean;
  /** Change handler */
  onChange: (checked: boolean) => void;
  /** Optional description text shown below */
  description?: string;
  /** Whether the switch is disabled */
  disabled?: boolean;
  /** HTML id for the switch control */
  id?: string;
  /** Size variant */
  size?: "small" | "medium";
}

/**
 * LabeledSwitch - A themed switch with label and optional description
 *
 * @example
 * // Basic labeled switch
 * <LabeledSwitch label="Dark mode" checked={isDark} onChange={setIsDark} />
 *
 * @example
 * // With description
 * <LabeledSwitch
 *   label="Auto-save"
 *   checked={autoSave}
 *   onChange={setAutoSave}
 *   description="Automatically save changes every 30 seconds"
 * />
 *
 * @example
 * // Small disabled switch
 * <LabeledSwitch label="Feature" checked={false} onChange={() => {}} size="small" disabled />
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

const LabeledSwitchInternal: React.FC<LabeledSwitchProps> = ({
  label,
  checked,
  onChange,
  description,
  disabled = false,
  id,
  size = "medium"
}) => {
  const generatedId = useId();
  const switchId = id ?? generatedId;

  const handleCheckedChange = useCallback(
    (nextChecked: boolean) => {
      onChange(nextChecked);
    },
    [onChange]
  );

  // Label and description share one column beside the switch, so the
  // description stays with its own label instead of floating under a row
  // the switch makes taller.
  return (
    <div className="nt-labeled-switch">
      <div className="nt-labeled-switch-text">
        <label
          htmlFor={switchId}
          className={cn(
            "nt-labeled-switch-label",
            size === "small" && "nt-labeled-switch-label--small",
            disabled && "nt-labeled-switch-label--disabled"
          )}
        >
          {label}
        </label>
        {description && (
          <p className="nt-labeled-switch-description">{description}</p>
        )}
      </div>
      <BaseSwitch.Root
        render={<button type="button" />}
        nativeButton
        id={switchId}
        checked={checked}
        onCheckedChange={handleCheckedChange}
        onClickCapture={(e: React.MouseEvent<HTMLElement>) => {
          ensurePointerEventForJsdom(e.currentTarget);
        }}
        onKeyDownCapture={(e: React.KeyboardEvent<HTMLElement>) => {
          ensurePointerEventForJsdom(e.currentTarget);
        }}
        disabled={disabled}
        aria-label={label}
        className={cn("nt-switch", size === "small" && "nt-switch--small")}
      >
        <BaseSwitch.Thumb className="nt-switch-thumb" />
      </BaseSwitch.Root>
    </div>
  );
};

export const LabeledSwitch = memo(LabeledSwitchInternal);
LabeledSwitch.displayName = "LabeledSwitch";
