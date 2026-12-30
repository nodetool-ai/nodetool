/** @jsxImportSource @emotion/react */
/**
 * RunWorkflowButton
 *
 * A button for running and stopping workflows.
 * Provides consistent styling for workflow execution controls.
 *
 * @example
 * <RunWorkflowButton
 *   isRunning={isRunning}
 *   onRun={handleRun}
 *   onStop={handleStop}
 * />
 */

import { forwardRef, memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button, ButtonProps, Fab, FabProps } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import { LoadingSpinner } from "./LoadingSpinner.js";
import { PlayArrowIcon, StopIcon } from "../icons.js";
import { useTheme } from "@mui/material/styles";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { MOTION, SHADOW } from "./tokens.js";

export interface RunWorkflowButtonProps {
  /**
   * Whether the workflow is currently running
   */
  isRunning: boolean;
  /**
   * Callback when run is triggered
   */
  onRun: () => void;
  /**
   * Callback when stop is triggered
   */
  onStop: () => void;
  /**
   * Whether the button is disabled
   * @default false
   */
  disabled?: boolean;
  /**
   * Whether the workflow is loading/initializing
   * @default false
   */
  isLoading?: boolean;
  /**
   * Display variant
   * @default "button"
   */
  variant?: "button" | "fab";
  /**
   * Button size
   * @default "medium"
   */
  size?: "small" | "medium" | "large";
  /**
   * Whether to show text label
   * @default false
   */
  showLabel?: boolean;
  /**
   * Custom run label
   * @default "Run"
   */
  runLabel?: string;
  /**
   * Custom stop label
   * @default "Stop"
   */
  stopLabel?: string;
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
   * Additional class name
   */
  className?: string;
  /**
   * Additional sx props
   */
  sx?: ButtonProps["sx"] | FabProps["sx"];
}

/**
 * Button for running and stopping workflows with state-aware styling.
 */
export const RunWorkflowButton = memo(
  forwardRef<HTMLButtonElement, RunWorkflowButtonProps>(
    (
      {
        isRunning,
        onRun,
        onStop,
        disabled = false,
        isLoading = false,
        variant = "button",
        size = "medium",
        showLabel = false,
        runLabel,
        stopLabel,
        tooltipPlacement = "top",
        nodrag = true,
        className,
        sx
      },
      ref
    ) => {
      const theme = useTheme();
      const { t } = useTranslation();
      const resolvedRunLabel = runLabel ?? t("i18n-next95.runWorkflowButton.runLabel");
      const resolvedStopLabel = stopLabel ?? t("i18n-next95.runWorkflowButton.stopLabel");

      const handleClick = useCallback(() => {
        if (isRunning) {
          onStop();
        } else {
          onRun();
        }
      }, [isRunning, onRun, onStop]);

      const tooltip = isRunning ? resolvedStopLabel : resolvedRunLabel;
      const iconSize = size === "small" ? "sm" : size === "large" ? "lg" : "md";
      const icon = isRunning ? <StopIcon size={iconSize} /> : <PlayArrowIcon size={iconSize} />;

      const getSizeStyles = useMemo(() => {
        switch (size) {
          case "small":
            return variant === "fab"
              ? { width: 36, height: 36 }
              : { height: 28, minWidth: showLabel ? 80 : 28 };
          case "large":
            return variant === "fab"
              ? { width: 56, height: 56 }
              : { height: 44, minWidth: showLabel ? 120 : 44 };
          default:
            return variant === "fab"
              ? { width: 48, height: 48 }
              : { height: 36, minWidth: showLabel ? 100 : 36 };
        }
      }, [size, variant, showLabel]);

      const getColorStyles = useMemo(() => {
        if (isRunning) {
          return {
            backgroundColor: theme.vars.palette.error.main,
            color: theme.vars.palette.grey[0],
            "&:hover": {
              backgroundColor: theme.vars.palette.error.dark
            }
          };
        }
        return {
          backgroundColor: theme.vars.palette.primary.main,
          color: theme.vars.palette.grey[0],
          "&:hover": {
            backgroundColor: theme.vars.palette.primary.dark
          }
        };
      }, [isRunning, theme]);

      const content = isLoading ? (
        <LoadingSpinner inline size={size === "small" ? 16 : 20} color="inherit" />
      ) : (
        <>
          {icon}
          {showLabel && (
            <span style={{ marginLeft: 4 }}>{tooltip}</span>
          )}
        </>
      );

      const sharedProps = {
        ref,
        className: cn(
          "run-workflow-button",
          nodrag && editorClassNames.nodrag,
          isRunning && "running",
          className
        ),
        onClick: handleClick,
        disabled: disabled || isLoading,
        "aria-label": tooltip
      };

      const sharedSx = {
        ...getSizeStyles,
        ...getColorStyles,
        transition: MOTION.all,
        ...sx
      };

      if (variant === "fab") {
        return (
          <Tooltip
            title={tooltip}
            enterDelay={TOOLTIP_ENTER_DELAY}
            enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
            placement={tooltipPlacement}
          >
            <Fab
              {...sharedProps}
              sx={{
                ...sharedSx,
                boxShadow: SHADOW(theme).md
              }}
            >
              {content}
            </Fab>
          </Tooltip>
        );
      }

      return (
        <Tooltip
          title={tooltip}
          enterDelay={TOOLTIP_ENTER_DELAY}
          enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
          placement={tooltipPlacement}
        >
          <Button
            {...sharedProps}
            variant="contained"
            sx={{
              ...sharedSx,
              textTransform: "none"
            }}
          >
            {content}
          </Button>
        </Tooltip>
      );
    }
  )
);

RunWorkflowButton.displayName = "RunWorkflowButton";
