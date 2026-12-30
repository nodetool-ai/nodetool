/**
 * AlertBanner Component
 *
 * A themed alert/notification banner. Renders semantic HTML (`<div role="alert">`)
 * styled via `@layer nt.components` when no `sx`, Emotion `css-*` className, or
 * MUI-only slot props are passed, and delegates to MUI Alert otherwise so caller
 * `@layer mui` styles are never shadowed.
 */

import React, { forwardRef } from "react";
import { Alert, AlertTitle, type AlertProps as MuiAlertProps } from "@mui/material";
import {
  CheckCircleIcon,
  CloseIcon,
  ErrorOutlineOutlinedIcon,
  InfoIcon,
  WarningIcon
} from "../icons.js";
import { hasEmotionClassName, hasMuiSystemProps, joinClassNames } from "./Box.js";
import { BORDER_RADIUS } from "./tokens.js";

export interface AlertBannerProps extends Omit<MuiAlertProps, "variant"> {
  /** Alert title (optional) */
  title?: string;
  /** Visual variant */
  variant?: "filled" | "outlined" | "standard";
  /** Compact mode with reduced padding */
  compact?: boolean;
}

const DEFAULT_ICONS: Record<NonNullable<MuiAlertProps["severity"]>, React.ReactNode> = {
  success: <CheckCircleIcon size="lg" aria-hidden="true" />,
  info: <InfoIcon size="lg" aria-hidden="true" />,
  warning: <WarningIcon size="lg" aria-hidden="true" />,
  error: <ErrorOutlineOutlinedIcon size="lg" aria-hidden="true" />
};

const MuiAlertFallback = forwardRef<HTMLDivElement, AlertBannerProps>(
  ({ title, variant = "standard", compact = false, sx, children, ...props }, ref) => (
    <Alert
      ref={ref}
      variant={variant}
      sx={[
        {
          borderRadius: BORDER_RADIUS.lg,
          ...(compact && {
            py: 0.5,
            px: 1.5,
            "& .MuiAlert-icon": {
              py: 0.5
            },
            "& .MuiAlert-message": {
              py: 0.5
            }
          })
        },
        ...(Array.isArray(sx) ? sx : sx ? [sx] : [])
      ]}
      {...props}
    >
      {title && <AlertTitle>{title}</AlertTitle>}
      {children}
    </Alert>
  )
);

MuiAlertFallback.displayName = "MuiAlertFallback";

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
    sx,
    classes,
    slotProps,
    slots,
    components,
    componentsProps,
    elevation,
    square,
    children,
    ...rest
  } = allProps;

  const needsMuiFallback =
    sx !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>) ||
    classes !== undefined ||
    slotProps !== undefined ||
    slots !== undefined ||
    components !== undefined ||
    componentsProps !== undefined ||
    elevation !== undefined ||
    square !== undefined;

  if (needsMuiFallback) {
    return <MuiAlertFallback ref={ref} {...allProps} />;
  }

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
