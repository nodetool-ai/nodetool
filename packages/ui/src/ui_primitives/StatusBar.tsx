/**
 * StatusBar
 *
 * The slim strip under an editor: selection, hints, counts, zoom. A bottom
 * `Toolbar` at `compact` density with caption type in `text.secondary`.
 * `SaveState` is the one save readout: the dirty dot, "Saving…", "Saved".
 *
 * @example
 * <StatusBar>
 *   <StatusBarItem grow>{hint}</StatusBarItem>
 *   <SaveState state={dirty ? "dirty" : "saved"} />
 *   <StatusBarItem>{count} items</StatusBarItem>
 * </StatusBar>
 */

import React, { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import { joinClassNames, type BoxProps } from "./Box.js";
import { LoadingSpinner } from "./LoadingSpinner.js";
import { Toolbar, type ToolbarProps } from "./Toolbar.js";

export type StatusBarProps = Omit<ToolbarProps, "position" | "density">;

export const StatusBar = forwardRef<HTMLDivElement, StatusBarProps>(
  ({ className, children, ...props }, ref) => (
    <Toolbar
      ref={ref}
      component="footer"
      position="bottom"
      density="compact"
      className={joinClassNames("nt-status-bar", className)}
      {...props}
    >
      {children}
    </Toolbar>
  )
);

StatusBar.displayName = "StatusBar";

export interface StatusBarItemProps extends BoxProps {
  /** Take the free width and truncate with an ellipsis. */
  grow?: boolean;
}

/** One readout in a `StatusBar`. Never wraps; `grow` makes it the flexible one. */
export const StatusBarItem = forwardRef<HTMLDivElement, StatusBarItemProps>(
  ({ grow = false, className, component, children, ...props }, ref) =>
    React.createElement(
      component ?? "div",
      {
        ref,
        className: joinClassNames(
          "nt-status-bar-item",
          grow && "nt-status-bar-item--grow",
          className
        ),
        ...props
      },
      children
    )
);

StatusBarItem.displayName = "StatusBarItem";

export type SaveStateValue = "idle" | "dirty" | "saving" | "saved" | "error";

export interface SaveStateProps {
  /** `idle` renders nothing. */
  state: SaveStateValue;
  /**
   * Show the text beside the dot. Without it the dot alone carries the state
   * and is labelled for screen readers.
   * @default true
   */
  showLabel?: boolean;
  /** Replace the default text for a state, e.g. `{ saved: "Draft saved" }`. */
  labels?: Partial<Record<Exclude<SaveStateValue, "idle">, string>>;
  className?: string;
}

/** Dirty dot plus "Saving…" / "Saved" text. Used in toolbars and status bars. */
export const SaveState: React.FC<SaveStateProps> = ({
  state,
  showLabel = true,
  labels,
  className
}) => {
  const { t } = useTranslation();
  if (state === "idle") {
    return null;
  }
  const defaultLabels: Record<Exclude<SaveStateValue, "idle">, string> = {
    dirty: t("i18n-next103.saveState.dirty"),
    saving: t("i18n-next103.saveState.saving"),
    saved: t("i18n-next103.saveState.saved"),
    error: t("i18n-next103.saveState.error")
  };
  const label = labels?.[state] ?? defaultLabels[state];
  return (
    <div
      className={joinClassNames("nt-save-state", className)}
      aria-live={showLabel ? "polite" : undefined}
    >
      {state === "saving" ? (
        <LoadingSpinner inline size={14} />
      ) : (
        <span
          role={showLabel ? undefined : "img"}
          aria-label={showLabel ? undefined : label}
          aria-hidden={showLabel ? true : undefined}
          className={joinClassNames(
            "nt-save-state-dot",
            `nt-save-state-dot--${state}`
          )}
        />
      )}
      {showLabel && (
        <span className="nt-save-state-label save-state-label">{label}</span>
      )}
    </div>
  );
};

SaveState.displayName = "SaveState";
