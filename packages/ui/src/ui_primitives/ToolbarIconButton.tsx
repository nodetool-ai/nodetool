/**
 * ToolbarIconButton
 *
 * A standardized icon button for toolbar actions with built-in tooltip support,
 * rendered as a semantic `<button>` (or polymorphic element) styled via
 * `@layer nt.components`.
 *
 * @example
 * <ToolbarIconButton
 *   icon={<SaveIcon />}
 *   tooltip="Save"
 *   shortcut={["Ctrl", "S"]}
 *   onClick={handleSave}
 * />
 */

import React, { forwardRef, memo } from "react";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { Tooltip, tooltipWithShortcut } from "./Tooltip.js";
import { isString } from "../utils/typePredicates.js";
import { ButtonSpinner } from "./ButtonSpinner.js";
import { CONTROL, ICON_SIZE } from "./tokens.js";

/** Square box per button size, px: the control heights of `CONTROL`. */
export const TOOLBAR_ICON_BUTTON_SIZE = {
  small: CONTROL.height.sm,
  medium: CONTROL.height.md,
  large: CONTROL.height.lg
} as const;

/** Glyph per button size, px. The button sizes the icon it is given. */
const TOOLBAR_ICON_SIZE = {
  small: ICON_SIZE.sm,
  medium: ICON_SIZE.md,
  large: ICON_SIZE.lg
} as const;

/**
 * The box every icon-only button draws: a square of the control height for
 * its size, no padding, the control radius and a glyph sized by the button.
 */
export const iconButtonBoxSx = (size: string | undefined = "small") => {
  const key = (
    size in TOOLBAR_ICON_BUTTON_SIZE ? size : "small"
  ) as keyof typeof TOOLBAR_ICON_BUTTON_SIZE;
  return {
    flexShrink: 0,
    minWidth: TOOLBAR_ICON_BUTTON_SIZE[key],
    height: TOOLBAR_ICON_BUTTON_SIZE[key],
    padding: 0,
    borderRadius: CONTROL.radius,
    "--nt-icon-size": `${TOOLBAR_ICON_SIZE[key]}px`,
    "& .MuiSvgIcon-root, & .nt-icon": { fontSize: TOOLBAR_ICON_SIZE[key] }
  };
};

export interface ToolbarIconButtonProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "children" | "title" | "color"
  > {
  /**
   * The icon to display. Falls back to children if not provided.
   */
  icon?: React.ReactNode;
  /**
   * Tooltip text or element. Falls back to title if not provided.
   */
  tooltip?: React.ReactNode;
  /**
   * Children as fallback for icon prop (legacy pattern)
   */
  children?: React.ReactNode;
  /**
   * Alias for tooltip (legacy pattern). Use `tooltip` instead.
   */
  title?: React.ReactNode;
  /**
   * Tooltip enter delay in ms (legacy pattern). Overrides the default delay.
   */
  delay?: number;
  /**
   * Tooltip placement
   * @default "bottom"
   */
  tooltipPlacement?:
    | "top"
    | "bottom"
    | "left"
    | "right"
    | "bottom-end"
    | "bottom-start"
    | "left-end"
    | "left-start"
    | "right-end"
    | "right-start"
    | "top-end"
    | "top-start";
  /**
   * Whether to add nodrag class for ReactFlow compatibility
   * @default true
   */
  nodrag?: boolean;
  /**
   * Visual variant
   * @default "default"
   */
  variant?: "default" | "primary" | "error";
  /**
   * The button is an on/off toggle and this is its state: on draws the
   * `action.selected` fill with a `primary.main` icon. Passing it (true or
   * false) also sets `aria-pressed`, unless the button opens something and
   * says so with `aria-expanded` or `aria-haspopup`.
   */
  active?: boolean;
  /**
   * Keyboard shortcut to display in tooltip, e.g., ["Ctrl", "S"]
   * Will be shown as a compact badge
   */
  shortcut?: string[];
  /**
   * Button size
   * @default "small"
   */
  size?: "small" | "medium" | "large";
  /**
   * Negative margin alignment at toolbar edge
   */
  edge?: "start" | "end" | false;
  /**
   * Retained for prop compatibility
   */
  color?: string;
  /**
   * Retained for prop compatibility
   */
  disableRipple?: boolean;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
  /**
   * Explicit aria-label for accessibility (required when tooltip is not a string)
   */
  ariaLabel?: string;
  /**
   * Why the button is disabled. Replaces the tooltip while `disabled` is set,
   * so the user learns what to do instead of seeing nothing.
   */
  disabledReason?: React.ReactNode;
  /**
   * The action this button started is waiting on a response. The icon
   * becomes the button spinner and the button is disabled until it settles.
   */
  loading?: boolean;
  /**
   * Render as an anchor element. When provided, `href`, `target`, and `rel` are forwarded.
   */
  component?: React.ElementType;
  /** Link href (requires `component="a"`) */
  href?: string;
  /** Anchor target attribute */
  target?: string;
  /** Anchor rel attribute */
  rel?: string;
}

/**
 * Standardized toolbar icon button with tooltip and consistent styling.
 */
export const ToolbarIconButton = memo(
  forwardRef<HTMLButtonElement, ToolbarIconButtonProps>(
    (
      {
        icon,
        tooltip,
        title,
        children,
        delay,
        tooltipPlacement = "bottom",
        nodrag = true,
        variant = "default",
        active,
        shortcut,
        className,
        size = "small",
        tabIndex = 0,
        ariaLabel,
        disabledReason,
        disabled: disabledProp,
        loading = false,
        component,
        href,
        target,
        rel,
        type,
        edge,
        color: _color,
        disableRipple: _disableRipple,
        ...rest
      },
      ref
    ) => {
      const resolvedTooltip = tooltip ?? title ?? "";
      const disabled = Boolean(disabledProp || loading);
      const resolvedSize = (
        size in TOOLBAR_ICON_BUTTON_SIZE ? size : "small"
      ) as keyof typeof TOOLBAR_ICON_BUTTON_SIZE;
      const resolvedIcon = loading ? (
        <ButtonSpinner size={resolvedSize} />
      ) : (
        icon ?? children
      );

      const opensSomething =
        rest["aria-expanded"] !== undefined ||
        rest["aria-haspopup"] !== undefined;
      const pressed =
        active === undefined || opensSomething ? undefined : active;

      const tooltipContent =
        disabledProp && !loading && disabledReason
          ? disabledReason
          : tooltipWithShortcut(resolvedTooltip, shortcut);

      const label =
        ariaLabel || (isString(resolvedTooltip) ? resolvedTooltip : undefined);

      const Component: React.ElementType = component ?? (href ? "a" : "button");
      const isNativeButton = Component === "button";

      const elementProps: Record<string, unknown> = {
        ref,
        "aria-label": label,
        className: cn(
          "nt-toolbar-icon-button",
          `nt-toolbar-icon-button--size-${resolvedSize}`,
          `nt-toolbar-icon-button--variant-${variant}`,
          edge && `nt-toolbar-icon-button--edge-${edge}`,
          active && "nt-toolbar-icon-button--active",
          disabled && "nt-toolbar-icon-button--disabled",
          "toolbar-icon-button",
          nodrag && editorClassNames.nodrag,
          active && "active",
          className
        ),
        tabIndex: disabled ? -1 : tabIndex,
        "aria-busy": loading || undefined,
        "aria-pressed": pressed,
        ...rest
      };

      if (isNativeButton) {
        elementProps.type = type ?? "button";
        elementProps.disabled = disabled;
      } else {
        if (href !== undefined) elementProps.href = href;
        if (target !== undefined) elementProps.target = target;
        if (rel !== undefined) elementProps.rel = rel;
        if (disabled) {
          elementProps["aria-disabled"] = "true";
        }
      }

      const button = React.createElement(Component, elementProps, resolvedIcon);

      // A disabled button fires no hover events, so a span receives them instead.
      return (
        <Tooltip
          title={tooltipContent}
          // A node title would otherwise rename the button to "Undo Ctrl + Z" while the tooltip
          // is open, and the span around a disabled button would take the tooltip as its name.
          describeChild={
            Boolean(label) && (disabled || !isString(tooltipContent))
          }
          enterDelay={delay ?? TOOLTIP_ENTER_DELAY}
          placement={tooltipPlacement}
        >
          {disabled ? (
            <span className="nt-toolbar-icon-button-disabled-wrap">
              {button}
            </span>
          ) : (
            button
          )}
        </Tooltip>
      );
    }
  )
);

ToolbarIconButton.displayName = "ToolbarIconButton";
