/**
 * TabGroup Component
 *
 * A themed tab strip built on `@base-ui/react/tabs` with roving keyboard
 * navigation (ArrowLeft/Right/Up/Down, Home, End), animated active indicator,
 * counts, icons, and `onReselect` support.
 */

import React, { type CSSProperties, forwardRef, useCallback } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Box as MuiBox, type BoxProps, type TabsProps } from "@mui/material";
import { sxEntries } from "./tokens.js";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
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

export interface TabGroupProps extends Omit<TabsProps, "onChange" | "value"> {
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
}

export interface TabPanelProps extends BoxProps {
  /** Panel value (must match a tab value) */
  value: string;
  /** Currently active tab value */
  activeValue: string;
}

const TAB_ACCENT_VAR: CssVarStyle = {
  "--nt-tab-accent": "var(--palette-c_link, var(--nt-color-primary))"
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
 *
 * @example
 * // Basic tabs
 * <TabGroup
 *   tabs={[
 *     { value: "tab1", label: "First" },
 *     { value: "tab2", label: "Second" },
 *   ]}
 *   value={activeTab}
 *   onChange={setActiveTab}
 * />
 *
 * @example
 * // Small tabs
 * <TabGroup tabs={tabs} value={active} onChange={setActive} size="small" />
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
      sx,
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledBy,
      // Strip MUI Tabs-only props so they never leak onto DOM nodes.
      scrollButtons: _scrollButtons,
      allowScrollButtonsMobile: _allowScrollButtonsMobile,
      visibleScrollbar: _visibleScrollbar,
      indicatorColor: _indicatorColor,
      textColor: _textColor,
      TabIndicatorProps: _tabIndicatorProps,
      TabScrollButtonProps: _tabScrollButtonProps,
      ScrollButtonComponent: _scrollButtonComponent,
      action: _action,
      classes: _classes,
      slotProps: _slotProps,
      slots: _slots,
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
    const needsMuiRoot =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(rest as Record<string, unknown>);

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
        render={needsMuiRoot ? <MuiBox sx={sx} /> : undefined}
        {...rest}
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
 *
 * @example
 * <TabPanel value="tab1" activeValue={activeTab}>
 *   <Text>Content for tab 1</Text>
 * </TabPanel>
 */
export const TabPanel = forwardRef<HTMLDivElement, TabPanelProps>(
  ({ value, activeValue, children, className, sx, component, ...props }, ref) => {
    if (value !== activeValue) {
      return null;
    }

    if (
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(props as Record<string, unknown>)
    ) {
      return (
        <MuiBox
          ref={ref}
          role="tabpanel"
          {...(component ? { component } : {})}
          className={className}
          sx={[{ py: 1 }, ...sxEntries(sx)]}
          {...props}
        >
          {children}
        </MuiBox>
      );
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
