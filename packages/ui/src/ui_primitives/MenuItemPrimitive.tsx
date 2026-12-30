import React, { createContext, useContext } from "react";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { CheckIcon, KeyboardArrowRightIcon } from "../icons.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { joinClassNames } from "./Box.js";
import { Divider } from "./Divider.js";
import { Tooltip } from "./Tooltip.js";

/**
 * Internal context set to `true` inside Base UI `ContextMenu` and `EditorMenu`
 * so `MenuItemPrimitive` and `EditorMenuItem` integrate with `@base-ui/react/menu`
 * keyboard roving/typeahead when mounted inside a Base UI menu, while remaining
 * safe when rendered standalone (e.g. `<ul role="menu">`) or inside legacy MUI menus.
 */
export const BaseMenuPresenceContext = createContext(false);

export const useIsInsideBaseMenu = (): boolean =>
  useContext(BaseMenuPresenceContext);

export interface MenuItemPrimitiveProps {
  /** Label text, sentence case */
  label: string;
  /** Optional icon */
  icon?: React.ReactNode;
  /** Click handler */
  onClick?: (event: React.MouseEvent<HTMLElement>) => void;
  /** Whether the item is disabled */
  disabled?: boolean;
  /** Whether the item is selected/active */
  selected?: boolean;
  /** Shorthand alias for `color="error"` */
  destructive?: boolean;
  /**
   * A checkable row. `radio` picks one option of a group: the picked row is
   * selected and shows a check. `checkbox` toggles a setting: a checked row
   * shows a check. Both set `role` and `aria-checked`.
   */
  checkable?: "radio" | "checkbox";
  /** Whether a checkable row is checked */
  checked?: boolean;
  /** Whether to show submenu indicator */
  hasSubmenu?: boolean;
  /** Secondary text */
  secondary?: string;
  /** Tooltip shown to the right of the row */
  tooltip?: React.ReactNode;
  /** Keyboard shortcut to display */
  shortcut?: string;
  /**
   * Color variant. `error` marks a destructive item (delete, remove).
   * `primary` marks the one accent action in a menu.
   */
  color?: "default" | "error" | "primary";
  /** Divider before this item */
  dividerBefore?: boolean;
  /** Divider after this item */
  dividerAfter?: boolean;
  /** Additional className */
  className?: string;
  /** Test id on the row */
  "data-testid"?: string;
  /** Forwarded for keyboard focus management (UI-OPUS-2). */
  autoFocus?: boolean;
  /** Forwarded for roving tabIndex navigation (UI-OPUS-2). */
  tabIndex?: number;
}

/**
 * One row of a menu. Styled via `@layer nt.components` in `overlaysPop.css`
 * and wired into `@base-ui/react/menu` when inside a `ContextMenu` or
 * `EditorMenu`.
 *
 * Renders the row and its dividers as siblings, with no wrapper element, so
 * the menu's arrow-key navigation reaches every row.
 */
export const MenuItemPrimitive = React.forwardRef<
  HTMLLIElement,
  MenuItemPrimitiveProps
>(function MenuItemPrimitive(
  {
    label,
    icon,
    onClick,
    disabled = false,
    selected = false,
    destructive = false,
    checkable,
    checked = false,
    hasSubmenu = false,
    secondary,
    tooltip,
    shortcut,
    color = "default",
    dividerBefore = false,
    dividerAfter = false,
    className,
    "data-testid": testId,
    autoFocus,
    tabIndex
  },
  ref
) {
  const inBaseMenu = useIsInsideBaseMenu();
  const resolvedColor = destructive ? "error" : color;
  const isSelected = Boolean(selected || (checkable === "radio" && checked));
  const role =
    checkable === "radio"
      ? "menuitemradio"
      : checkable === "checkbox"
        ? "menuitemcheckbox"
        : "menuitem";

  const itemClassName = joinClassNames(
    "nt-menu-item",
    isSelected && "nt-menu-item--selected",
    resolvedColor === "error" && "nt-menu-item--error",
    resolvedColor === "primary" && "nt-menu-item--primary",
    "menu-item-primitive",
    resolvedColor,
    className
  );

  const handleClick = (event: React.MouseEvent<HTMLElement>) => {
    if (disabled) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  };

  const handleStandaloneKeyDown = (event: React.KeyboardEvent<HTMLLIElement>) => {
    if (disabled) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.currentTarget.click();
    }
  };

  const rowChildren = (
    <>
      {icon && <span className="nt-menu-item-icon">{icon}</span>}
      <span className="nt-menu-item-text">
        <span className="nt-menu-item-label">{label}</span>
        {secondary && (
          <span className="nt-menu-item-secondary">{secondary}</span>
        )}
      </span>
      {shortcut && (
        <span className="nt-menu-item-shortcut shortcut">{shortcut}</span>
      )}
      {checkable && (
        <CheckIcon
          className={joinClassNames(
            "nt-menu-item-trailing",
            Boolean(shortcut) && "nt-menu-item-trailing--after-shortcut",
            !checked && "nt-menu-item-check--hidden",
            "check-icon"
          )}
          tone="muted"
          aria-hidden
        />
      )}
      {hasSubmenu && (
        <KeyboardArrowRightIcon
          className={joinClassNames(
            "nt-menu-item-trailing",
            Boolean(shortcut) && "nt-menu-item-trailing--after-shortcut",
            "submenu-icon"
          )}
          tone="muted"
          aria-hidden
        />
      )}
    </>
  );

  const explicitTabProps = tabIndex !== undefined ? { tabIndex } : undefined;

  const menuItem = inBaseMenu ? (
    <BaseMenu.Item
      ref={ref as React.Ref<HTMLElement>}
      render={<li />}
      label={label}
      disabled={disabled}
      closeOnClick={false}
      role={role}
      aria-checked={checkable ? checked : undefined}
      aria-disabled={disabled ? true : undefined}
      data-selected={isSelected ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
      data-color={resolvedColor !== "default" ? resolvedColor : undefined}
      data-testid={testId}
      className={itemClassName}
      onClick={handleClick}
      autoFocus={autoFocus}
      {...explicitTabProps}
    >
      {rowChildren}
    </BaseMenu.Item>
  ) : (
    <li
      ref={ref}
      role={role}
      autoFocus={autoFocus}
      tabIndex={tabIndex ?? (disabled ? undefined : -1)}
      aria-checked={checkable ? checked : undefined}
      aria-disabled={disabled ? true : undefined}
      data-selected={isSelected ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
      data-color={resolvedColor !== "default" ? resolvedColor : undefined}
      data-testid={testId}
      className={itemClassName}
      onClick={handleClick}
      onKeyDown={handleStandaloneKeyDown}
    >
      {rowChildren}
    </li>
  );

  const wrappedItem = tooltip ? (
    <Tooltip title={tooltip} delay={TOOLTIP_ENTER_DELAY} placement="right">
      {disabled ? <span>{menuItem}</span> : menuItem}
    </Tooltip>
  ) : (
    menuItem
  );

  return (
    <>
      {dividerBefore && <Divider />}
      {wrappedItem}
      {dividerAfter && <Divider />}
    </>
  );
});

export default MenuItemPrimitive;
