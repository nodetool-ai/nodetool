/**
 * AlertBanner Component
 *
 * A themed alert/notification banner rendered as semantic HTML
 * (`<div role="alert">`) styled via `@layer nt.components`.
 */

import React, { forwardRef } from "react";
import {
  CheckCircleIcon,
  CloseIcon,
  ErrorOutlineOutlinedIcon,
  InfoIcon,
  WarningIcon
} from "../icons.js";
import { joinClassNames } from "./Box.js";

export type AlertBannerSeverity = "success" | "info" | "warning" | "error";

export interface AlertBannerProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "title" | "color"> {
  /** Alert title (optional) */
  title?: string;
  /** Visual variant */
  variant?: "filled" | "outlined" | "standard";
  /** Compact mode with reduced padding */
  compact?: boolean;
  /** Severity of the alert */
  severity?: AlertBannerSeverity;
  /** Color override (defaults to severity) */
  color?: AlertBannerSeverity;
  /** Custom icon, or `false` to hide the icon */
  icon?: React.ReactNode | false;
  /** Map severity to custom icons */
  iconMapping?: Partial<Record<AlertBannerSeverity, React.ReactNode>>;
  /** Action element rendered on the right */
  action?: React.ReactNode;
  /** Close handler (renders a close button when `action` is not provided) */
  onClose?: (event: React.SyntheticEvent) => void;
  /** Accessible label for the close button */
  closeText?: string;
}

const DEFAULT_ICONS: Record<AlertBannerSeverity, React.ReactNode> = {
  success: <CheckCircleIcon size="lg" aria-hidden="true" />,
  info: <InfoIcon size="lg" aria-hidden="true" />,
  warning: <WarningIcon size="lg" aria-hidden="true" />,
  error: <ErrorOutlineOutlinedIcon size="lg" aria-hidden="true" />
};

/**
 * AlertBanner - A themed alert/notification component
 *
 * @example
 * <AlertBanner severity="info">Information message</AlertBanner>
 * <AlertBanner severity="error" title="Error">Something went wrong</AlertBanner>
 * <AlertBanner severity="warning" onClose={handleClose}>Please update your settings</AlertBanner>
 * <AlertBanner severity="success" compact>Saved successfully</AlertBanner>
 */
export const AlertBanner = forwardRef<HTMLDivElement, AlertBannerProps>((allProps, ref) => {
  const {
    title,
    variant = "standard",
    compact = false,
    severity = "success",
    color,
    icon,
    iconMapping,
    action,
    onClose,
    closeText = "Close",
    role = "alert",
    className,
    children,
    ...rest
  } = allProps;

  const effectiveColor = color ?? severity;
  const resolvedIcon =
    icon === false
      ? null
      : icon !== undefined
        ? icon
        : iconMapping?.[severity] ?? DEFAULT_ICONS[severity];

  return (
    <div
      ref={ref}
      role={role}
      className={joinClassNames(
        "nt-alert",
        `nt-alert--${variant}`,
        `nt-alert--${effectiveColor}`,
        compact && "nt-alert--compact",
        className
      )}
      {...rest}
    >
      {resolvedIcon !== null && (
        <div className="nt-alert__icon">{resolvedIcon}</div>
      )}
      <div className="nt-alert__message">
        {title && <div className="nt-alert__title">{title}</div>}
        {children}
      </div>
      {action !== undefined ? (
        <div className="nt-alert__action">{action}</div>
      ) : onClose ? (
        <div className="nt-alert__action">
          <button
            type="button"
            className="nt-alert__close"
            aria-label={closeText}
            onClick={onClose}
          >
            <CloseIcon size="sm" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
});

AlertBanner.displayName = "AlertBanner";
