import React, { memo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { joinClassNames } from "./Box.js";
import { Tooltip } from "./Tooltip.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";

export interface CountBadgeAnchorOrigin {
  vertical: "top" | "bottom";
  horizontal: "left" | "right";
}

export interface CountBadgeProps {
  /** The count to display */
  count: number;
  /** Maximum count to show (displays "max+" for higher values) */
  max?: number;
  /** Badge color */
  color?: "primary" | "secondary" | "error" | "info" | "success" | "warning";
  /** Whether to show zero values */
  showZero?: boolean;
  /** Whether the badge is a dot instead of a number */
  dot?: boolean;
  /** Position of the badge */
  anchorOrigin?: CountBadgeAnchorOrigin;
  /** Tooltip text */
  tooltip?: string;
  /** Size variant */
  size?: "small" | "medium";
  /** Whether to animate on change */
  animate?: boolean;
  /**
   * Element to anchor the badge to. Without children the badge is a
   * standalone pill: place it with `className` or `style`.
   */
  children?: React.ReactNode;
  /** Additional className */
  className?: string;
  /** Inline styles */
  style?: CSSProperties;
  /** Custom aria-label to override the default generated one */
  ariaLabel?: string;
}

const CountBadgeInternal: React.FC<CountBadgeProps> = ({
  count,
  max = 99,
  color = "error",
  showZero = false,
  dot = false,
  anchorOrigin = { vertical: "top", horizontal: "right" },
  tooltip,
  size = "medium",
  animate = true,
  children,
  className,
  style,
  ariaLabel
}) => {
  const { t } = useTranslation();

  const getAriaLabel = () => {
    if (ariaLabel) {
      return ariaLabel;
    }
    if (tooltip) {
      return tooltip;
    }
    if (!showZero && count === 0) {
      return undefined;
    }
    if (dot) {
      return t("i18n-next92.countBadge.notificationNew", { count: 1 });
    }
    return count > max
      ? t("i18n-next92.countBadge.notificationMax", { max })
      : t("i18n-next92.countBadge.notificationNew", { count });
  };

  const formattedCount = dot ? null : count > max ? `${max}+` : count;

  if (children === undefined) {
    if (!showZero && count === 0) {
      return null;
    }

    return (
      <span
        className={joinClassNames(
          "nt-count-badge-pill",
          `nt-count-badge--color-${color}`,
          `nt-count-badge--${size}`,
          dot && "nt-count-badge--dot",
          className
        )}
        style={style}
        role={ariaLabel ? "img" : undefined}
        aria-label={ariaLabel}
        aria-hidden={ariaLabel ? undefined : true}
      >
        {formattedCount}
      </span>
    );
  }

  const invisible = !showZero && count === 0;
  const vertical = anchorOrigin?.vertical ?? "top";
  const horizontal = anchorOrigin?.horizontal ?? "right";

  const badgeContent = (
    <span
      className={joinClassNames(
        "nt-count-badge notification-badge",
        size,
        dot && "dot",
        animate && "nt-count-badge--animated"
      )}
      aria-label={getAriaLabel()}
    >
      {children}
      <span
        className={joinClassNames(
          "nt-count-badge__badge",
          `nt-count-badge--color-${color}`,
          `nt-count-badge__badge--${size}`,
          dot && "nt-count-badge__badge--dot",
          `nt-count-badge__badge--${vertical}-${horizontal}`,
          invisible && "nt-count-badge__badge--invisible"
        )}
      >
        {formattedCount}
      </span>
    </span>
  );

  return (
    <div
      className={joinClassNames(
        "nt-count-badge-wrapper notification-badge-wrapper nodrag",
        className
      )}
      style={style}
    >
      {tooltip ? (
        <Tooltip title={tooltip} enterDelay={TOOLTIP_ENTER_DELAY}>
          {badgeContent}
        </Tooltip>
      ) : (
        badgeContent
      )}
    </div>
  );
};

const CountBadge = memo(CountBadgeInternal);

CountBadge.displayName = "CountBadge";

export { CountBadge };
export default CountBadge;
