/**
 * StatCard
 *
 * A labelled figure: small uppercase label, a large value, and an optional
 * delta and hint line. One look for the costs dashboard tiles and the asset
 * storage summary.
 */

import React, { memo } from "react";
import type { ReactNode, ComponentType } from "react";
import type { IconComponent } from "../icons.js";
import { joinClassNames } from "./Box.js";
import { Card } from "./Card.js";
import { FlexRow } from "./FlexRow.js";
import { FlexColumn } from "./FlexColumn.js";
import { Text } from "./Text.js";
import { SPACING } from "./spacing.js";

export type StatCardIconComponent =
  | ComponentType<{
      fontSize?: "inherit" | "small" | "medium" | "large";
      className?: string;
    }>
  | IconComponent;

export interface StatCardProps {
  label: string;
  /** The figure. */
  value: ReactNode;
  /** Dimmer, smaller tail of the value (e.g. cents). */
  decimal?: string;
  /** Icon component shown in a chip at the top right (framed layout only). */
  icon?: StatCardIconComponent;
  /** Swatch or marker shown before the value. */
  valueAdornment?: ReactNode;
  /** Change versus a prior period: a chip or text, shown before the hint. */
  delta?: ReactNode;
  /** Secondary line under the value. */
  hint?: ReactNode;
  /**
   * `metric` (default) is a big numeric headline. `label` is an
   * identifier-shaped value: smaller, and it wraps so long names don't overflow.
   */
  valueVariant?: "metric" | "label";
  /**
   * `card` (default) draws the Card frame. `plain` is the bare label and value
   * stack for a summary row inside another surface (a toolbar, a hero).
   */
  layout?: "card" | "plain";
  className?: string;
  style?: React.CSSProperties;
}

const StatCardInternal: React.FC<StatCardProps> = ({
  label,
  value,
  decimal,
  icon: Icon,
  valueAdornment,
  delta,
  hint,
  valueVariant = "metric",
  layout = "card",
  className,
  style
}) => {
  const isLabel = valueVariant === "label";
  const plain = layout === "plain";

  const labelEl = (
    <span
      className={joinClassNames(
        "nt-stat-card__label",
        plain && "nt-stat-card__label--plain"
      )}
    >
      {label}
    </span>
  );

  const valueEl = (
    <span
      className={joinClassNames(
        "nt-stat-card__value",
        plain
          ? "nt-stat-card__value--plain"
          : isLabel
            ? "nt-stat-card__value--label"
            : "nt-stat-card__value--metric"
      )}
    >
      {value}
      {decimal && <span className="nt-stat-card__decimal">{decimal}</span>}
    </span>
  );

  if (plain) {
    return (
      <FlexColumn
        gap={SPACING.micro}
        align="flex-start"
        className={joinClassNames("nt-stat-card nt-stat-card--plain", className)}
        style={style}
      >
        {labelEl}
        {valueEl}
      </FlexColumn>
    );
  }

  return (
    <Card
      variant="outlined"
      radius="lg"
      padding={SPACING.xl}
      className={joinClassNames("nt-stat-card nt-stat-card--card", className)}
      style={style}
    >
      <FlexRow justify="space-between" align="center">
        {labelEl}
        {Icon && (
          <span className="nt-stat-card__icon" aria-hidden="true">
            <Icon fontSize="inherit" />
          </span>
        )}
      </FlexRow>

      <FlexRow
        gap={SPACING.xs}
        align={isLabel ? "flex-start" : "center"}
        className="nt-stat-card__value-row"
      >
        {valueAdornment && (
          <span
            className={joinClassNames(
              "nt-stat-card__adornment",
              isLabel && "nt-stat-card__adornment--label"
            )}
          >
            {valueAdornment}
          </span>
        )}
        {valueEl}
      </FlexRow>

      {(delta || hint) && (
        <FlexRow
          gap={SPACING.xs}
          align="center"
          wrap
          className="nt-stat-card__footer"
        >
          {delta}
          {hint && (
            <Text size="small" color="secondary">
              {hint}
            </Text>
          )}
        </FlexRow>
      )}
    </Card>
  );
};

export const StatCard = memo(StatCardInternal);
StatCard.displayName = "StatCard";
