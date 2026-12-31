import React, { memo, useId, type ReactNode } from "react";
import { Switch as BaseSwitch } from "@base-ui/react/switch";

import { InspectorFieldRow } from "./InspectorFieldRow.js";

export interface InspectorToggleRowProps {
  label: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  layout?: "grid" | "inline";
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

export const InspectorToggleRow = memo(function InspectorToggleRow({
  label,
  checked,
  onChange,
  disabled,
  layout
}: InspectorToggleRowProps) {
  const id = useId();
  return (
    <InspectorFieldRow label={label} htmlFor={id} layout={layout}>
      <div className="nt-inspector-toggle-control">
        <BaseSwitch.Root
          render={<button type="button" />}
          nativeButton
          id={id}
          checked={checked}
          disabled={disabled}
          onCheckedChange={(next) => onChange(next)}
          onClickCapture={(e: React.MouseEvent<HTMLElement>) => {
            ensurePointerEventForJsdom(e.currentTarget);
          }}
          onKeyDownCapture={(e: React.KeyboardEvent<HTMLElement>) => {
            ensurePointerEventForJsdom(e.currentTarget);
          }}
          className="nt-switch nt-switch--small"
        >
          <BaseSwitch.Thumb className="nt-switch-thumb" />
        </BaseSwitch.Root>
      </div>
    </InspectorFieldRow>
  );
});
