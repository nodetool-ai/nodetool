/**
 * Card Component
 *
 * A card component with standardized styling, elevation, and padding.
 * Renders semantic HTML styled via `@layer nt.components` when no `sx`,
 * Emotion className, or MUI system props are passed, and delegates to MUI Box
 * otherwise so caller `@layer mui` rules are never overridden.
 */

import React, { memo, forwardRef, type CSSProperties, type ReactNode } from "react";
import { Box, type BoxProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import { BORDER_RADIUS, MOTION, SHADOW, reducedMotion, shadowColor } from "./tokens.js";
import { SPACING, getSpacingPx } from "./spacing.js";
import { Text } from "./Text.js";
import { focusRing } from "./selectionStyles.js";
import { activateOnKey } from "./keyboardActivation.js";
import { isNumber } from "../utils/typePredicates.js";

const EMOTION_CLASS_RE = /\bcss-[a-z0-9]+/i;

const MUI_SYSTEM_PROP_KEYS = new Set([
  "m", "mt", "mr", "mb", "ml", "mx", "my",
  "margin", "marginTop", "marginRight", "marginBottom", "marginLeft", "marginX", "marginY",
  "marginInline", "marginInlineStart", "marginInlineEnd", "marginBlock", "marginBlockStart", "marginBlockEnd",
  "p", "pt", "pr", "pb", "pl", "px", "py",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "paddingX", "paddingY",
  "paddingInline", "paddingInlineStart", "paddingInlineEnd", "paddingBlock", "paddingBlockStart", "paddingBlockEnd",
  "display", "overflow", "textOverflow", "visibility", "whiteSpace",
  "flexDirection", "flexWrap", "justifyContent", "alignItems", "alignContent",
  "order", "flex", "flexGrow", "flexShrink", "alignSelf", "gap", "rowGap", "columnGap",
  "gridColumn", "gridRow", "gridAutoFlow", "gridAutoColumns", "gridAutoRows",
  "gridTemplateColumns", "gridTemplateRows", "gridTemplateAreas", "gridArea",
  "width", "maxWidth", "minWidth", "height", "maxHeight", "minHeight", "boxSizing",
  "position", "zIndex", "top", "right", "bottom", "left",
  "bgcolor", "border", "borderTop", "borderRight", "borderBottom", "borderLeft",
  "borderColor", "borderRadius", "boxShadow", "color",
  "fontFamily", "fontSize", "fontStyle", "fontWeight", "letterSpacing", "lineHeight",
  "textAlign", "textTransform", "typography"
]);

const hasEmotionClass = (className?: string): boolean =>
  typeof className === "string" && EMOTION_CLASS_RE.test(className);

const hasMuiSystemProps = (props: Record<string, unknown>): boolean => {
  for (const key of Object.keys(props)) {
    if (MUI_SYSTEM_PROP_KEYS.has(key) && props[key] !== undefined) {
      return true;
    }
  }
  return false;
};

type CardCssVars = CSSProperties & {
  "--nt-card-padding"?: string;
  "--nt-card-elev-y"?: string;
  "--nt-card-elev-blur"?: string;
  "--nt-card-elev-alpha"?: string;
};

export interface CardProps extends BoxProps {
  /**
   * Padding size variant. Defaults to "normal", or "none" for the `inline`
   * variant, whose header, body and actions rows carry their own padding.
   */
  padding?: "none" | "compact" | "normal" | "comfortable" | "spacious" | number;
  /** Elevation/shadow level (0-24) */
  elevation?: number;
  /** Border variant */
  variant?: "default" | "outlined" | "elevated" | "inline";
  /**
   * Semantic tint, `inline` variant only. `info` frames the card in the info
   * colour on a faint info wash (a proposal awaiting review). `warning` adds a
   * 3px warning edge (something that needs a decision). Never decorative.
   */
  tone?: "default" | "info" | "warning";
  /** Corner radius. Defaults to "md", or "lg" for the `inline` variant. */
  radius?: "sm" | "md" | "lg";
  /** Hover effect */
  hoverable?: boolean;
  /** Clickable card */
  clickable?: boolean;
  /** Render as another element, e.g. "button" or "article" */
  component?: React.ElementType;
  /** Button type, for `component="button"` */
  type?: "button" | "submit" | "reset";
}

const PADDING_VARIANTS = {
  none: 0,
  compact: 1.5,
  normal: 2.5,
  comfortable: 3,
  spacious: 4
};

const MuiCardFallback = forwardRef<HTMLDivElement, CardProps>(
  (
    {
      padding,
      elevation = 1,
      variant = "default",
      tone = "default",
      radius,
      hoverable = false,
      clickable = false,
      component,
      sx,
      children,
      onClick,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();

    const isInline = variant === "inline";
    const resolvedPadding = padding ?? (isInline ? "none" : "normal");
    const paddingValue = isNumber(resolvedPadding)
      ? resolvedPadding
      : PADDING_VARIANTS[resolvedPadding];
    const resolvedRadius = radius ?? (isInline ? "lg" : "md");

    const getBorder = () => {
      if (isInline && tone === "info") {
        return `1px solid rgb(${theme.vars.palette.info.mainChannel} / 0.4)`;
      }
      if (variant === "outlined" || isInline) {
        return `1px solid ${theme.vars.palette.divider}`;
      }
      return undefined;
    };

    const getBoxShadow = () => {
      if (variant === "elevated" && elevation > 0) {
        const shadowIntensity = Math.min(elevation / 24, 1);
        return `0 ${elevation}px ${elevation * 2}px ${shadowColor(theme, 0.2 * shadowIntensity)}`;
      }
      return undefined;
    };

    return (
      <Box
        ref={ref}
        {...(component ? { component } : {})}
        onClick={onClick}
        role={clickable ? "button" : undefined}
        tabIndex={clickable ? 0 : undefined}
        onKeyDown={
          clickable
            ? activateOnKey<HTMLDivElement>((event) => event.currentTarget.click())
            : undefined
        }
        sx={{
          padding: theme.spacing(paddingValue),
          backgroundColor:
            isInline && tone === "info"
              ? `rgb(${theme.vars.palette.info.mainChannel} / 0.06)`
              : theme.vars.palette.background.paper,
          border: getBorder(),
          borderLeft:
            isInline && tone === "warning"
              ? `3px solid ${theme.vars.palette.warning.main}`
              : undefined,
          overflow: isInline ? "hidden" : undefined,
          // String token, not the numeric theme.shape.borderRadius: sx multiplies
          // bare numbers by the theme radius (6 × 6 = 36px), which is what made
          // cards balloon off-brand.
          borderRadius: BORDER_RADIUS[resolvedRadius],
          boxShadow: getBoxShadow(),
          cursor: clickable ? "pointer" : undefined,
          transition:
            hoverable || clickable
              ? `${MOTION.transform}, ${MOTION.shadow}, ${MOTION.background}`
              : undefined,
          "&:hover":
            hoverable || clickable
              ? {
                  transform: "translateY(-2px)",
                  boxShadow: SHADOW(theme).md,
                  backgroundColor: theme.vars.palette.action.hover
                }
              : undefined,
          ...reducedMotion({
            transition: MOTION.none,
            "&:hover": { transform: "none" }
          }),
          "&:focus-visible": clickable ? focusRing(theme, 2) : undefined,
          ...sx
        }}
        {...props}
      >
        {children}
      </Box>
    );
  }
);

MuiCardFallback.displayName = "MuiCardFallback";

/**
 * Card - A card component with standardized styling
 *
 * @example
 * // Basic card
 * <Card>
 *   <Typography>Card content</Typography>
 * </Card>
 *
 * @example
 * // Outlined card with custom padding
 * <Card variant="outlined" padding="compact">
 *   <Typography>Compact card</Typography>
 * </Card>
 *
 * @example
 * // Clickable/hoverable card
 * <Card hoverable clickable onClick={handleClick}>
 *   <Typography>Click me</Typography>
 * </Card>
 *
 * @example
 * // Elevated card
 * <Card variant="elevated" elevation={8}>
 *   <Typography>Elevated content</Typography>
 * </Card>
 */
const CardInternal = forwardRef<HTMLDivElement, CardProps>(
  (
    {
      padding,
      elevation = 1,
      variant = "default",
      tone = "default",
      radius,
      hoverable = false,
      clickable = false,
      sx,
      className,
      style,
      component,
      children,
      onClick,
      ...props
    },
    ref
  ) => {
    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClass(className) ||
      hasMuiSystemProps(props as Record<string, unknown>);

    if (needsMuiFallback) {
      return (
        <MuiCardFallback
          ref={ref}
          padding={padding}
          elevation={elevation}
          variant={variant}
          tone={tone}
          radius={radius}
          hoverable={hoverable}
          clickable={clickable}
          sx={sx}
          className={className}
          style={style}
          component={component}
          onClick={onClick}
          {...props}
        >
          {children}
        </MuiCardFallback>
      );
    }

    const isInline = variant === "inline";
    const resolvedPadding = padding ?? (isInline ? "none" : "normal");
    const resolvedRadius = radius ?? (isInline ? "lg" : "md");
    const hasElevationShadow = variant === "elevated" && elevation > 0;

    let mergedStyle: CardCssVars | undefined = style;
    if (isNumber(resolvedPadding) || hasElevationShadow) {
      const dynamicStyle: CardCssVars = {};
      if (isNumber(resolvedPadding)) {
        dynamicStyle["--nt-card-padding"] = getSpacingPx(resolvedPadding);
      }
      if (hasElevationShadow) {
        const shadowIntensity = Math.min(elevation / 24, 1);
        dynamicStyle["--nt-card-elev-y"] = `${elevation}px`;
        dynamicStyle["--nt-card-elev-blur"] = `${elevation * 2}px`;
        dynamicStyle["--nt-card-elev-alpha"] = String(0.2 * shadowIntensity);
      }
      mergedStyle = { ...dynamicStyle, ...style };
    }

    return React.createElement(
      component ?? "div",
      {
        ref,
        onClick,
        role: clickable ? "button" : undefined,
        tabIndex: clickable ? 0 : undefined,
        onKeyDown: clickable
          ? activateOnKey<HTMLDivElement>((event) => event.currentTarget.click())
          : undefined,
        className: cn(
          "nt-card",
          isNumber(resolvedPadding)
            ? "nt-card--padded"
            : `nt-card--padding-${resolvedPadding}`,
          `nt-card--radius-${resolvedRadius}`,
          variant === "outlined" && "nt-card--outlined",
          isInline && "nt-card--inline",
          isInline && tone !== "default" && `nt-card--tone-${tone}`,
          hasElevationShadow && "nt-card--elevated",
          clickable && "nt-card--clickable",
          (hoverable || clickable) && "nt-card--interactive",
          className
        ),
        style: mergedStyle,
        ...props
      },
      children
    );
  }
);

export const Card = memo(CardInternal);
Card.displayName = "Card";

export interface CardHeaderProps extends Omit<BoxProps, "title"> {
  /** Leading icon, already sized and tinted by the caller. */
  icon?: ReactNode;
  title: ReactNode;
  /** Secondary line under the title. */
  subtitle?: ReactNode;
  /** Trailing content, pushed to the right edge (an id, a badge). */
  trailing?: ReactNode;
  /** Draw a divider under the header. */
  divided?: boolean;
}

/** Header row of an `inline` Card: icon, title (+ subtitle), trailing slot. */
export const CardHeader = memo(function CardHeader({
  icon,
  title,
  subtitle,
  trailing,
  divided = false,
  sx,
  className,
  component,
  ...props
}: CardHeaderProps) {
  const needsMuiFallback =
    sx !== undefined ||
    hasEmotionClass(className) ||
    hasMuiSystemProps(props as Record<string, unknown>);

  if (needsMuiFallback) {
    return (
      <Box
        {...(component ? { component } : {})}
        className={className}
        sx={[
          (theme) => ({
            display: "flex",
            alignItems: "center",
            gap: theme.spacing(SPACING.md),
            padding: theme.spacing(SPACING.sm, SPACING.md),
            borderBottom: divided
              ? `1px solid ${theme.vars.palette.divider}`
              : undefined
          }),
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...props}
      >
        {icon}
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Text component="div" size="small" weight={600}>
            {title}
          </Text>
          {subtitle && (
            <Text component="div" size="smaller" color="secondary">
              {subtitle}
            </Text>
          )}
        </Box>
        {trailing}
      </Box>
    );
  }

  return React.createElement(
    component ?? "div",
    {
      className: cn(
        "nt-card-header",
        divided && "nt-card-header--divided",
        className
      ),
      ...props
    },
    icon,
    <div className="nt-card-header-content">
      <Text component="div" size="small" weight={600}>
        {title}
      </Text>
      {subtitle && (
        <Text component="div" size="smaller" color="secondary">
          {subtitle}
        </Text>
      )}
    </div>,
    trailing
  );
});

/** Body of an `inline` Card. */
export const CardBody = memo(function CardBody({
  sx,
  className,
  component,
  ...props
}: BoxProps) {
  const needsMuiFallback =
    sx !== undefined ||
    hasEmotionClass(className) ||
    hasMuiSystemProps(props as Record<string, unknown>);

  if (needsMuiFallback) {
    return (
      <Box
        {...(component ? { component } : {})}
        className={className}
        sx={[
          (theme) => ({
            display: "flex",
            flexDirection: "column",
            gap: theme.spacing(SPACING.sm),
            padding: theme.spacing(SPACING.sm, SPACING.md)
          }),
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...props}
      />
    );
  }

  return React.createElement(component ?? "div", {
    className: cn("nt-card-body", className),
    ...props
  });
});

/** Actions row of an `inline` Card, separated from the body by a divider. */
export const CardActions = memo(function CardActions({
  sx,
  className,
  component,
  ...props
}: BoxProps) {
  const needsMuiFallback =
    sx !== undefined ||
    hasEmotionClass(className) ||
    hasMuiSystemProps(props as Record<string, unknown>);

  if (needsMuiFallback) {
    return (
      <Box
        {...(component ? { component } : {})}
        className={className}
        sx={[
          (theme) => ({
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: theme.spacing(SPACING.md),
            padding: theme.spacing(SPACING.md, SPACING.lg),
            borderTop: `1px solid ${theme.vars.palette.divider}`
          }),
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...props}
      />
    );
  }

  return React.createElement(component ?? "div", {
    className: cn("nt-card-actions", className),
    ...props
  });
});
