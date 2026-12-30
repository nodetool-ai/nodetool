/** @jsxImportSource @emotion/react */
/**
 * ExpandCollapseButton
 *
 * A button for expanding or collapsing content sections.
 * Provides animated rotation and consistent styling.
 *
 * @example
 * <ExpandCollapseButton
 *   expanded={isExpanded}
 *   onClick={() => setIsExpanded(!isExpanded)}
 * />
 */

import { forwardRef, memo } from "react";
import { useTranslation } from "react-i18next";
import { IconButton, IconButtonProps } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import { ChevronRightIcon, ExpandMoreIcon } from "../icons.js";
import { useTheme } from "@mui/material/styles";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { MOTION } from "./tokens.js";

export interface ExpandCollapseButtonProps
  extends Omit<IconButtonProps, "children"> {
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
}

/**
 * Button for expanding/collapsing content with animated icon.
 */
export const ExpandCollapseButton = memo(
  forwardRef<HTMLButtonElement, ExpandCollapseButtonProps>(
    (
      {
        expanded,
        iconVariant = "rotate",
        expandTooltip,
        collapseTooltip,
        tooltipPlacement = "top",
        nodrag = true,
        buttonSize = "small",
        className,
        sx,
        tabIndex = 0,
        ...props
      },
      ref
    ) => {
      const theme = useTheme();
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

      const getIcon = () => {
        if (iconVariant === "chevron") {
          return expanded ? <ExpandMoreIcon /> : <ChevronRightIcon />;
        }
        // rotate variant - same icon, different rotation
        return <ExpandMoreIcon />;
      };

      const getSizeStyles = () => {
        if (buttonSize === "medium") {
          return {
            width: 32,
            height: 32,
            "--nt-icon-size": "22px",
            "& svg": { fontSize: 22 }
          };
        }
        return {
          width: 24,
          height: 24,
          "--nt-icon-size": "18px",
          "& svg": { fontSize: 18 }
        };
      };

      return (
        <Tooltip
          title={tooltip}
          enterDelay={TOOLTIP_ENTER_DELAY}
          enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
          placement={tooltipPlacement}
        >
          <IconButton
            ref={ref}
            className={cn(
              "expand-collapse-button",
              nodrag && editorClassNames.nodrag,
              expanded && "expanded",
              className
            )}
            aria-label={tooltip}
            tabIndex={tabIndex}
            sx={{
              ...getSizeStyles(),
              color: theme.vars.palette.grey[300],
              padding: 0,
              transition: `${MOTION.transform}, color ${MOTION.normal}`,
              transform:
                iconVariant === "rotate" && expanded
                  ? "rotate(180deg)"
                  : "rotate(0deg)",
              "&:hover": {
                backgroundColor: theme.vars.palette.grey[800],
                color: theme.vars.palette.grey[100]
              },
              ...sx
            }}
            {...props}
          >
            {getIcon()}
          </IconButton>
        </Tooltip>
      );
    }
  )
);

ExpandCollapseButton.displayName = "ExpandCollapseButton";
