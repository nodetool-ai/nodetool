/**
 * ListGroup & ListItemRow Components
 *
 * Semantic list primitives (`<ul>`/`<li>`/`<button>`) styled via
 * `@layer nt.components`.
 */

import React, { createContext, memo, useContext } from "react";
import { joinClassNames } from "./Box.js";

const ListGroupCompactContext = createContext(false);

// --- ListGroup ---

export interface ListGroupProps extends React.HTMLAttributes<HTMLElement> {
  /** Compact spacing between items */
  compact?: boolean;
  /** Remove default padding */
  flush?: boolean;
  /** Optional subheader element rendered at the top of the list */
  subheader?: React.ReactNode;
  /** Remove default padding (legacy alias for `flush`) */
  disablePadding?: boolean;
  /** Polymorphic element override (defaults to `"ul"`) */
  component?: React.ElementType;
}

/**
 * ListGroup - A semantic list container
 */
const ListGroupInternal: React.FC<ListGroupProps> = (allProps) => {
  const {
    compact = false,
    flush = false,
    disablePadding = false,
    subheader,
    className,
    component,
    children,
    ...rest
  } = allProps;

  return (
    <ListGroupCompactContext.Provider value={compact}>
      {React.createElement(
        component ?? "ul",
        {
          className: joinClassNames(
            "nt-list-group",
            compact && "nt-list-group--compact",
            (flush || disablePadding) && "nt-list-group--flush",
            className
          ),
          ...rest
        },
        subheader,
        children
      )}
    </ListGroupCompactContext.Provider>
  );
};

export const ListGroup = memo(ListGroupInternal);
ListGroup.displayName = "ListGroup";

// --- ListItemRow ---

export interface ListItemRowProps
  extends Omit<React.LiHTMLAttributes<HTMLLIElement>, "onClick"> {
  /** Primary text content */
  primary?: React.ReactNode;
  /** Secondary text content */
  secondary?: React.ReactNode;
  /** Icon to show at the start */
  icon?: React.ReactNode;
  /** Make the item clickable */
  onClick?: () => void;
  /** Selected state for clickable items */
  selected?: boolean;
  /** Disables a clickable item */
  disabled?: boolean;
  /** Trailing action element */
  secondaryAction?: React.ReactNode;
  /** Render a bottom divider */
  divider?: boolean;
  /** Remove default padding */
  disablePadding?: boolean;
  /** Remove horizontal gutters */
  disableGutters?: boolean;
  /** Additional class name for the text wrapper */
  textClassName?: string;
  /** Additional class name for the button of a clickable item */
  buttonClassName?: string;
}

/**
 * ListItemRow - A single list item with optional icon, text, and click behavior
 */
const ListItemRowInternal: React.FC<ListItemRowProps> = (allProps) => {
  const compact = useContext(ListGroupCompactContext);
  const {
    primary,
    secondary,
    icon,
    onClick,
    selected = false,
    disabled = false,
    secondaryAction,
    divider = false,
    disablePadding: _disablePadding,
    disableGutters: _disableGutters,
    textClassName,
    buttonClassName,
    children,
    className,
    ...rest
  } = allProps;

  const content = (
    <>
      {icon && <span className="nt-list-item__icon">{icon}</span>}
      {(primary || secondary) && (
        <div className={joinClassNames("nt-list-item__text", textClassName)}>
          {primary && <span className="nt-list-item__primary">{primary}</span>}
          {secondary && (
            <span className="nt-list-item__secondary">{secondary}</span>
          )}
        </div>
      )}
      {children}
    </>
  );

  if (onClick) {
    return (
      <li
        className={joinClassNames(
          "nt-list-item nt-list-item--clickable",
          divider && "nt-list-item--divider",
          className
        )}
        {...rest}
      >
        <button
          type="button"
          className={joinClassNames(
            "nt-list-item__button",
            selected && "nt-list-item__button--selected",
            compact && "nt-list-item__button--compact",
            buttonClassName
          )}
          onClick={disabled ? undefined : onClick}
          disabled={disabled}
          aria-disabled={disabled ? "true" : undefined}
          tabIndex={disabled ? -1 : undefined}
        >
          {content}
        </button>
        {secondaryAction && (
          <div className="nt-list-item__secondary-action">{secondaryAction}</div>
        )}
      </li>
    );
  }

  return (
    <li
      className={joinClassNames(
        "nt-list-item",
        divider && "nt-list-item--divider",
        className
      )}
      {...rest}
    >
      {content}
      {secondaryAction && (
        <div className="nt-list-item__secondary-action">{secondaryAction}</div>
      )}
    </li>
  );
};

export const ListItemRow = memo(ListItemRowInternal);
ListItemRow.displayName = "ListItemRow";
