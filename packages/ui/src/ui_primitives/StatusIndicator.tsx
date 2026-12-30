import React, { memo } from "react";
import { joinClassNames } from "./Box.js";
import { Tooltip } from "./Tooltip.js";
import { StatusDot, type StatusDotTone } from "./StatusDot.js";
import {
  CheckCircleIcon,
  ErrorIcon,
  PendingIcon,
  WarningIcon
} from "../icons.js";

/**
 * `running` is work in flight (generating, rendering), `pending` is work
 * waiting its turn. See `GENERATION_STATUS` for the mapping of generated
 * items onto these.
 */
export type StatusType =
  | "success"
  | "error"
  | "warning"
  | "info"
  | "running"
  | "pending"
  | "default";

export interface StatusIndicatorProps {
  /** Status type */
  status: StatusType;
  /** Optional label text */
  label?: string;
  /** Show icon */
  showIcon?: boolean;
  /** Use filled icon variant */
  filledIcon?: boolean;
  /** Pulse animation for pending/active states */
  pulse?: boolean;
  /**
   * Label color. "status" tints the label like the dot; "muted" keeps the
   * label in secondary text so a wall of indicators stays quiet and only the
   * dot carries the color.
   */
  labelTone?: "status" | "muted";
  /** Optional tooltip */
  tooltip?: string;
  /** Size */
  size?: "small" | "medium";
  /** Custom class name */
  className?: string;
}

/** The same tones `StatusDot` and `StatusPill` use, so one state reads as one colour. */
const STATUS_DOT_TONE = {
  success: "success",
  error: "error",
  warning: "warning",
  info: "info",
  running: "primary",
  pending: "neutral",
  default: "neutral"
} satisfies Record<StatusType, StatusDotTone>;

const StatusIndicatorInternal: React.FC<StatusIndicatorProps> = ({
  status,
  label,
  showIcon = true,
  filledIcon = false,
  pulse = false,
  labelTone = "status",
  tooltip,
  size = "small",
  className
}) => {
  const getIcon = () => {
    const iconSize = size === "small" ? "sm" : "md";

    if (filledIcon) {
      switch (status) {
        case "success":
          return (
            <CheckCircleIcon
              className="nt-status-indicator__icon status-icon"
              size={iconSize}
              aria-hidden="true"
            />
          );
        case "error":
          return (
            <ErrorIcon
              className="nt-status-indicator__icon status-icon"
              size={iconSize}
              aria-hidden="true"
            />
          );
        case "warning":
          return (
            <WarningIcon
              className="nt-status-indicator__icon status-icon"
              size={iconSize}
              aria-hidden="true"
            />
          );
        case "pending":
        case "running":
          return (
            <PendingIcon
              className="nt-status-indicator__icon status-icon"
              size={iconSize}
              aria-hidden="true"
            />
          );
        default:
          break;
      }
    }

    return (
      <StatusDot
        className="nt-status-indicator__icon status-icon"
        tone={STATUS_DOT_TONE[status]}
        size="medium"
      />
    );
  };

  const content = (
    <span
      className={joinClassNames(
        "nt-status-indicator",
        `nt-status-indicator--${status}`,
        `nt-status-indicator--${size}`,
        pulse && "nt-status-indicator--pulse",
        labelTone === "muted" && "nt-status-indicator--label-muted",
        "status-indicator",
        `status-${status}`,
        className
      )}
    >
      {showIcon && getIcon()}
      {label && (
        <span className="nt-status-indicator__label status-label">{label}</span>
      )}
    </span>
  );

  if (tooltip) {
    return <Tooltip title={tooltip}>{content}</Tooltip>;
  }

  return content;
};

const StatusIndicator = memo(StatusIndicatorInternal);

StatusIndicator.displayName = "StatusIndicator";

export { StatusIndicator };
export default StatusIndicator;
