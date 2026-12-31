/**
 * TabGroup Component
 *
 * A themed tab strip built on `@base-ui/react/tabs` with roving keyboard
 * navigation (ArrowLeft/Right/Up/Down, Home, End), animated active indicator,
 * counts, icons, and `onReselect` support.
 */

import React, { type CSSProperties, forwardRef, useCallback } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import {
  type BoxProps,
  type CssVarStyle,
  joinClassNames
} from "./Box.js";

export interface TabItem {
  /** Unique value for the tab */
  value: string;
  /** Display label */
  label: string;
  /** Optional icon */
  icon?: React.ReactElement;
  /** Whether the tab is disabled */
  disabled?: boolean;
  /**
   * A count shown after the label in the caption mono style (muted, primary
   * when selected). Omit it to draw no count.
   */
  count?: number;
}

export interface TabGroupProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange"> {
  /** Tab items */
  tabs: TabItem[];
  /** Currently selected tab value, or `false` when no tab is selected */
  value: string | false;
  /** Change handler */
  onChange: (value: string) => void;
  /**
   * Called when the already-selected tab is clicked again (Tabs does not fire
   * `onChange` then). Use it for a strip whose tabs also collapse their panel.
   */
  onReselect?: (value: string) => void;
  /** Size variant */
  size?: "small" | "medium";
  /** Full width tabs */
  fullWidth?: boolean;
  /** Strip orientation */
  orientation?: "horizontal" | "vertical";
  /** Tab layout variant */
  variant?: "standard" | "scrollable" | "fullWidth";
  /** Center tabs within the strip */
  centered?: boolean;
  /** Activate tab automatically when focused */
  selectionFollowsFocus?: boolean;
  /** Retained for prop compatibility */
  scrollButtons?: "auto" | true | false;
  /** Retained for prop compatibility */
  allowScrollButtonsMobile?: boolean;
  /** Retained for prop compatibility */
  visibleScrollbar?: boolean;
  /** Retained for prop compatibility */
  indicatorColor?: "primary" | "secondary";
  /** Retained for prop compatibility */
  textColor?: "secondary" | "primary" | "inherit";
  /** Polymorphic root element (retained for prop compatibility) */
  component?: React.ElementType;
}

export interface TabPanelProps extends BoxProps {
  /** Panel value (must match a tab value) */
  value: string;
  /** Currently active tab value */
  activeValue: string;
}

const TAB_ACCENT_VAR: CssVarStyle = {
  "--nt-tab-accent": "var(--nt-color-primary-text, var(--nt-color-primary))"
};

const HORIZONTAL_INDICATOR_STYLE: CSSProperties = {
  left: "var(--active-tab-left)",
  width: "var(--active-tab-width)"
};

const VERTICAL_INDICATOR_STYLE: CSSProperties = {
  top: "var(--active-tab-top)",
  height: "var(--active-tab-height)"
};

/**
 * TabGroup - A themed tab navigation component
 */
export const TabGroup = forwardRef<HTMLDivElement, TabGroupProps>(
  (
    {
      tabs,
      value,
      onChange,
      onReselect,
      size = "medium",
      fullWidth = false,
      orientation = "horizontal",
      variant,
      centered = false,
      selectionFollowsFocus = false,
      className,
      style,
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledBy,
      scrollButtons: _scrollButtons,
      allowScrollButtonsMobile: _allowScrollButtonsMobile,
      visibleScrollbar: _visibleScrollbar,
      indicatorColor: _indicatorColor,
      textColor: _textColor,
      component: _component,
      ...rest
    },
    ref
  ) => {
    const handleValueChange = useCallback(
      (nextValue: unknown) => {
        if (typeof nextValue === "string") {
          onChange(nextValue);
        }
      },
      [onChange]
    );

    const isSmall = size === "small";
    const isVertical = orientation === "vertical";
    const isFullWidth = fullWidth || variant === "fullWidth";
    const isScrollable = !isFullWidth && variant !== "standard";

    const rootStyle: CssVarStyle = style
      ? { ...TAB_ACCENT_VAR, ...style }
      : TAB_ACCENT_VAR;

    return (
      <BaseTabs.Root
        ref={ref}
        value={value === false ? null : value}
        onValueChange={handleValueChange}
        orientation={orientation}
        className={joinClassNames(
          "nt-tabs",
          isSmall && "nt-tabs--small",
          isVertical && "nt-tabs--vertical",
          isFullWidth && "nt-tabs--full-width",
          className
        )}
        style={rootStyle}
        {...(rest as Record<string, unknown>)}
      >
        <BaseTabs.List
          activateOnFocus={Boolean(selectionFollowsFocus)}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={joinClassNames(
            "nt-tabs__list",
            isScrollable && "nt-tabs__list--scrollable",
            centered && "nt-tabs__list--centered"
          )}
        >
          {tabs.map((tab) => (
            <BaseTabs.Tab
              key={tab.value}
              value={tab.value}
              disabled={tab.disabled}
              className={joinClassNames("nt-tab", isSmall && "nt-tab--small")}
              onClick={
                onReselect && tab.value === value && !tab.disabled
                  ? () => onReselect(tab.value)
                  : undefined
              }
            >
              {tab.icon && (
                <span className="nt-tab__icon" aria-hidden="true">
                  {tab.icon}
                </span>
              )}
              {tab.count === undefined ? (
                tab.label
              ) : (
                <>
                  <span className="tab-group-label">{tab.label}</span>
                  <span className="tab-group-count">{tab.count}</span>
                </>
              )}
            </BaseTabs.Tab>
          ))}
          <BaseTabs.Indicator
            className={joinClassNames(
              "nt-tabs__indicator",
              isVertical && "nt-tabs__indicator--vertical"
            )}
            style={
              isVertical ? VERTICAL_INDICATOR_STYLE : HORIZONTAL_INDICATOR_STYLE
            }
          />
        </BaseTabs.List>
      </BaseTabs.Root>
    );
  }
);

TabGroup.displayName = "TabGroup";

/**
 * TabPanel - Content panel that shows/hides based on active tab
 */
export const TabPanel = forwardRef<HTMLDivElement, TabPanelProps>(
  ({ value, activeValue, children, className, component, ...props }, ref) => {
    if (value !== activeValue) {
      return null;
    }

    return React.createElement(
      component ?? "div",
      {
        ref,
        role: "tabpanel",
        className: joinClassNames("nt-tab-panel", className),
        ...props
      },
      children
    );
  }
);

TabPanel.displayName = "TabPanel";
