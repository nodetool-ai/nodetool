/**
 * ListGroup & ListItemRow Components
 *
 * Semantic list primitives (`<ul>`/`<li>`/`<button>`) styled via
 * `@layer nt.components` when no `sx`, `textSx`, `buttonSx`, or Emotion `css-*`
 * className is passed, and delegating to MUI List components otherwise.
 */

import React, { createContext, memo, useContext } from "react";
import {
  List,
  ListItem,
  ListItemText,
  ListItemButton,
  ListItemIcon,
  type ListProps,
  type ListItemProps,
  type SxProps,
  type Theme
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { hasEmotionClassName, joinClassNames } from "./Box.js";
import { focusRing, selectableRowStyles, selectedRowStyles } from "./selectionStyles.js";
import { TYPOGRAPHY } from "./tokens.js";

const ListGroupCompactContext = createContext(false);

// --- ListGroup ---

export interface ListGroupProps extends Omit<ListProps, "dense"> {
  /** Compact spacing between items */
  compact?: boolean;
  /** Remove default padding */
  flush?: boolean;
}

/**
 * ListGroup - A semantic list container
 */
const ListGroupInternal: React.FC<ListGroupProps> = (allProps) => {
  const {
    compact = false,
    flush = false,
    sx,
    className,
    component,
    subheader,
    classes,
    children,
    ...rest
  } = allProps;

  if (
    sx !== undefined ||
    subheader !== undefined ||
    classes !== undefined ||
    hasEmotionClassName(className)
  ) {
    return (
      <ListGroupCompactContext.Provider value={compact}>
        <List
          dense={compact}
          disablePadding={flush}
          subheader={subheader}
          classes={classes}
          className={className}
          sx={sx}
          {...(component ? { component } : undefined)}
          {...rest}
        >
          {children}
        </List>
      </ListGroupCompactContext.Provider>
    );
  }

  return (
    <ListGroupCompactContext.Provider value={compact}>
      {React.createElement(
        component ?? "ul",
        {
          className: joinClassNames(
            "nt-list-group",
            compact && "nt-list-group--compact",
            flush && "nt-list-group--flush",
            className
          ),
          ...rest
        },
        children
      )}
    </ListGroupCompactContext.Provider>
  );
};

export const ListGroup = memo(ListGroupInternal);
ListGroup.displayName = "ListGroup";

// --- ListItemRow ---

export interface ListItemRowProps extends Omit<ListItemProps, "button"> {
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
  /** Additional sx for the text element */
  textSx?: SxProps<Theme>;
  /** Layout overrides for the button of a clickable item (padding, gap) */
  buttonSx?: SxProps<Theme>;
}

const MuiListItemRowFallback: React.FC<ListItemRowProps> = ({
  primary,
  secondary,
  icon,
  onClick,
  selected = false,
  disabled = false,
  textSx,
  buttonSx,
  children,
  sx,
  ...props
}) => {
  const theme = useTheme();

  const content = (
    <>
      {icon && <ListItemIcon sx={{ minWidth: 36 }}>{icon}</ListItemIcon>}
      {(primary || secondary) && (
        <ListItemText
          primary={primary}
          secondary={secondary}
          sx={textSx}
          slotProps={{
            primary: { sx: TYPOGRAPHY.sans.label },
            secondary: {
              sx: {
                ...TYPOGRAPHY.sans.caption,
                color: theme.vars.palette.text.secondary
              }
            }
          }}
        />
      )}
      {children}
    </>
  );

  if (onClick) {
    return (
      <ListItem disablePadding sx={sx} {...props}>
        <ListItemButton
          onClick={onClick}
          selected={selected}
          disabled={disabled}
          sx={[
            {
              ...selectableRowStyles(theme, { selected }),
              "&.Mui-selected": selectedRowStyles(theme),
              "&.Mui-focusVisible": focusRing(theme)
            },
            ...(Array.isArray(buttonSx) ? buttonSx : buttonSx ? [buttonSx] : [])
          ]}
        >
          {content}
        </ListItemButton>
      </ListItem>
    );
  }

  return (
    <ListItem sx={sx} {...props}>
      {content}
    </ListItem>
  );
};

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
    textSx,
    buttonSx,
    children,
    sx,
    className,
    classes,
    secondaryAction,
    divider,
    disableGutters,
    disablePadding,
    alignItems,
    dense,
    components,
    componentsProps,
    slotProps,
    slots,
    ...rest
  } = allProps;

  const needsMuiFallback =
    sx !== undefined ||
    textSx !== undefined ||
    buttonSx !== undefined ||
    classes !== undefined ||
    secondaryAction !== undefined ||
    divider !== undefined ||
    disableGutters !== undefined ||
    disablePadding !== undefined ||
    alignItems !== undefined ||
    dense !== undefined ||
    components !== undefined ||
    componentsProps !== undefined ||
    slotProps !== undefined ||
    slots !== undefined ||
    hasEmotionClassName(className);

  if (needsMuiFallback) {
    return <MuiListItemRowFallback {...allProps} />;
  }

  const content = (
    <>
      {icon && <span className="nt-list-item__icon">{icon}</span>}
      {(primary || secondary) && (
        <div className="nt-list-item__text">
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
        className={joinClassNames("nt-list-item nt-list-item--clickable", className)}
        {...rest}
      >
        <button
          type="button"
          className={joinClassNames(
            "nt-list-item__button",
            selected && "nt-list-item__button--selected",
            compact && "nt-list-item__button--compact"
          )}
          onClick={disabled ? undefined : onClick}
          disabled={disabled}
          aria-disabled={disabled ? "true" : undefined}
          tabIndex={disabled ? -1 : undefined}
        >
          {content}
        </button>
      </li>
    );
  }

  return (
    <li className={joinClassNames("nt-list-item", className)} {...rest}>
      {content}
    </li>
  );
};

export const ListItemRow = memo(ListItemRowInternal);
ListItemRow.displayName = "ListItemRow";
