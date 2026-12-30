/**
 * Panel Component
 *
 * A panel component for grouping related content with optional header and footer.
 * The title row is a `PanelHeader`; a collapsible Panel puts its expand/collapse
 * button in the header's actions.
 */

import React, { useId } from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";
import { Caption } from "./Caption.js";
import { ExpandCollapseButton } from "./ExpandCollapseButton.js";
import { PanelHeader } from "./PanelHeader.js";
import { getSpacingPx, snapSpacing } from "./spacing.js";
import { isNumber } from "../utils/typePredicates.js";

export interface PanelProps extends BoxProps {
  /** Panel title */
  title?: string;
  /** Panel subtitle or description */
  subtitle?: string;
  /** Header action element (e.g., button, icon) */
  headerAction?: React.ReactNode;
  /** Footer content */
  footer?: React.ReactNode;
  /** Padding size variant */
  padding?: "none" | "compact" | "normal" | "comfortable" | "spacious" | number;
  /** Enable border */
  bordered?: boolean;
  /** Background color */
  background?: "default" | "paper" | "transparent";
  /** Collapsible panel */
  collapsible?: boolean;
  /** Collapsed state (requires collapsible=true) */
  collapsed?: boolean;
  /** Collapse toggle handler */
  onToggleCollapse?: () => void;
}

const PADDING_VARIANTS = {
  none: 0,
  compact: 1,
  normal: 2,
  comfortable: 3,
  spacious: 3
} as const;

const MuiPanelRoot: React.FC<{
  background: NonNullable<PanelProps["background"]>;
  bordered: boolean;
  component?: React.ElementType;
  className?: string;
  sx?: BoxProps["sx"];
  rest: Record<string, unknown>;
  children: React.ReactNode;
}> = ({ background, bordered, component, className, sx, rest, children }) => {
  const theme = useTheme();
  const backgroundColor =
    background === "paper"
      ? theme.vars.palette.background.paper
      : background === "transparent"
        ? "transparent"
        : theme.vars.palette.background.default;

  return (
    <MuiBox
      {...(component ? { component } : undefined)}
      className={className}
      sx={[
        {
          backgroundColor,
          border: bordered ? `1px solid ${theme.vars.palette.divider}` : undefined,
          borderRadius: theme.rounded.md,
          overflow: "hidden"
        },
        ...(Array.isArray(sx) ? sx : sx ? [sx] : [])
      ]}
      {...rest}
    >
      {children}
    </MuiBox>
  );
};

/**
 * Panel - A panel component for grouping content
 */
export const Panel: React.FC<PanelProps> = ({
  title,
  subtitle,
  headerAction,
  footer,
  padding = "normal",
  bordered = true,
  background = "paper",
  collapsible = false,
  collapsed = false,
  onToggleCollapse,
  sx,
  className,
  component,
  children,
  ...rest
}) => {
  const reactId = useId();
  const contentId = `panel-content-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const paddingValue = isNumber(padding) ? padding : PADDING_VARIANTS[padding];
  const hasHeader = Boolean(title || subtitle || headerAction);

  const bodyStyle: CssVarStyle | undefined =
    paddingValue !== 2
      ? { "--nt-panel-pad": getSpacingPx(paddingValue) }
      : undefined;

  const footerTopPad = snapSpacing(paddingValue / 2);
  const footerStyle: CssVarStyle | undefined =
    paddingValue !== 2
      ? {
          "--nt-panel-pad": getSpacingPx(paddingValue),
          "--nt-panel-footer-pad-top": getSpacingPx(footerTopPad)
        }
      : undefined;

  const inner = (
    <>
      {hasHeader && (
        <div
          className={joinClassNames(
            "nt-panel__header",
            !collapsed && "nt-panel__header--divided"
          )}
        >
          <PanelHeader
            title={title}
            divider={false}
            component="h3"
            actions={
              headerAction || collapsible ? (
                <>
                  {headerAction}
                  {collapsible && (
                    <ExpandCollapseButton
                      expanded={!collapsed}
                      onClick={onToggleCollapse}
                      aria-expanded={!collapsed}
                      aria-controls={contentId}
                    />
                  )}
                </>
              ) : undefined
            }
          />
          {subtitle && (
            <Caption
              component="p"
              color="secondary"
              className="nt-panel__subtitle"
            >
              {subtitle}
            </Caption>
          )}
        </div>
      )}

      {!collapsed && (
        <>
          <div
            id={contentId}
            role={collapsible ? "region" : undefined}
            className="nt-panel__body"
            style={bodyStyle}
          >
            {children}
          </div>

          {footer && (
            <div className="nt-panel__footer" style={footerStyle}>
              {footer}
            </div>
          )}
        </>
      )}
    </>
  );

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return (
      <MuiPanelRoot
        background={background}
        bordered={bordered}
        component={component}
        className={className}
        sx={sx}
        rest={rest as Record<string, unknown>}
      >
        {inner}
      </MuiPanelRoot>
    );
  }

  return React.createElement(
    component ?? "div",
    {
      className: joinClassNames(
        "nt-panel",
        `nt-panel--bg-${background}`,
        bordered && "nt-panel--bordered",
        className
      ),
      ...rest
    },
    inner
  );
};

Panel.displayName = "Panel";
