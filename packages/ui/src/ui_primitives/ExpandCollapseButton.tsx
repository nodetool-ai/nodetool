/**
 * ExpandCollapseButton
 *
 * A button for expanding or collapsing content sections.
 * Provides animated rotation and consistent styling. Renders a semantic
 * `<button>` styled via `@layer nt.components`.
 *
 * @example
 * <ExpandCollapseButton
 *   expanded={isExpanded}
 *   onClick={() => setIsExpanded(!isExpanded)}
 * />
 */

import React, { forwardRef, memo } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import { ChevronRightIcon, ExpandMoreIcon } from "../icons.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface ExpandCollapseButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "color"> {
  /**
   * Whether the content is expanded
   */
  expanded: boolean;
  /**
   * Icon style variant
   * - "rotate": Uses ExpandMore icon that rotates
   * - "chevron": Toggles between ChevronRight and ExpandMore
   * @default "rotate"
   */
  iconVariant?: "rotate" | "chevron";
  /**
   * Custom expand tooltip
   * @default "Expand"
   */
  expandTooltip?: string;
  /**
   * Custom collapse tooltip
   * @default "Collapse"
   */
  collapseTooltip?: string;
  /**
   * Tooltip placement
   * @default "top"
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
   * Button size
   * @default "small"
   */
  buttonSize?: "small" | "medium";
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
  /** Legacy compatibility props stripped before DOM. */
  color?: string;
  size?: "small" | "medium" | "large";
  edge?: "start" | "end" | false;
  disableRipple?: boolean;
}

/**
 * Button for expanding/collapsing content with animated icon.
 */
export const ExpandCollapseButton = memo(
  forwardRef<HTMLButtonElement, ExpandCollapseButtonProps>((allProps, ref) => {
    const {
      expanded,
      iconVariant = "rotate",
      expandTooltip,
      collapseTooltip,
      tooltipPlacement = "top",
      nodrag = true,
      buttonSize = "small",
      className,
      tabIndex = 0,
      type,
      color: _color,
      size: _size,
      edge: _edge,
      disableRipple: _disableRipple,
      ...rest
    } = allProps;

    const { t } = useTranslation();

    const resolvedExpandTooltip =
      expandTooltip === undefined
        ? t("i18n-next97.expandCollapseButton.expand")
        : expandTooltip;
    const resolvedCollapseTooltip =
      collapseTooltip === undefined
        ? t("i18n-next97.expandCollapseButton.collapse")
        : collapseTooltip;

    const tooltip = expanded ? resolvedCollapseTooltip : resolvedExpandTooltip;
    const icon =
      iconVariant === "chevron" && !expanded ? (
        <ChevronRightIcon />
      ) : (
        <ExpandMoreIcon />
      );

    return (
      <Tooltip
        title={tooltip}
        enterDelay={TOOLTIP_ENTER_DELAY}
        enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
        placement={tooltipPlacement}
      >
        <span className="nt-action-icon-btn-wrap">
          <button
            ref={ref}
            type={type ?? "button"}
            className={cn(
              "nt-expand-collapse-btn",
              `nt-expand-collapse-btn--size-${buttonSize}`,
              iconVariant === "rotate" &&
                expanded &&
                "nt-expand-collapse-btn--rotated",
              "expand-collapse-button",
              nodrag && editorClassNames.nodrag,
              expanded && "expanded",
              className
            )}
            aria-label={tooltip}
            tabIndex={tabIndex}
            {...rest}
          >
            {icon}
          </button>
        </span>
      </Tooltip>
    );
  })
);

ExpandCollapseButton.displayName = "ExpandCollapseButton";
