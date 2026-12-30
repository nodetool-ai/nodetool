import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Box, Typography, Button } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import {
  CloudOffOutlinedIcon,
  ErrorOutlineOutlinedIcon,
  FolderOffOutlinedIcon,
  InboxOutlinedIcon,
  SearchOffOutlinedIcon
} from "../icons.js";
import { SPACING, getSpacingPx } from "./spacing.js";
import { TYPOGRAPHY } from "./tokens.js";

const EMOTION_CLASS_RE = /\bcss-[a-z0-9]+/i;

const hasEmotionClass = (className?: string): boolean =>
  typeof className === "string" && EMOTION_CLASS_RE.test(className);

const ICON_SIZE = { small: 32, medium: 48, large: 64 } as const;

const PADDING_BY_SIZE = {
  small: SPACING.md,
  medium: SPACING.xl,
  large: SPACING.xxl
} as const;

type EmptyStateSize = "small" | "medium" | "large";

export type EmptyStateVariant = "empty" | "no-results" | "no-data" | "offline" | "error";

export interface EmptyStateProps {
  /** Visual variant */
  variant?: EmptyStateVariant;
  /** Custom icon to display */
  icon?: React.ReactNode;
  /** Title text */
  title?: string;
  /** Description text or element */
  description?: React.ReactNode;
  /** Action button text */
  actionText?: string;
  /** Action button callback */
  onAction?: () => void;
  /** Size of the empty state */
  size?: EmptyStateSize;
  /** Custom class name */
  className?: string;
}

const defaultContent = {
  empty: {
    icon: <InboxOutlinedIcon className="empty-icon" />,
    titleKey: "empty.title",
    descriptionKey: "empty.description"
  },
  "no-results": {
    icon: <SearchOffOutlinedIcon className="empty-icon" />,
    titleKey: "noResults.title",
    descriptionKey: "noResults.description"
  },
  "no-data": {
    icon: <FolderOffOutlinedIcon className="empty-icon" />,
    titleKey: "noData.title",
    descriptionKey: "noData.description"
  },
  offline: {
    icon: <CloudOffOutlinedIcon className="empty-icon" />,
    titleKey: "offline.title",
    descriptionKey: "offline.description"
  },
  error: {
    icon: <ErrorOutlineOutlinedIcon className="empty-icon" />,
    titleKey: "error.title",
    descriptionKey: "error.description"
  }
} satisfies Record<
  EmptyStateVariant,
  { icon: React.ReactNode; titleKey: string; descriptionKey: string }
>;

interface MuiEmptyStateFallbackProps {
  displayIcon: React.ReactNode;
  displayTitle: string;
  displayDescription: React.ReactNode;
  actionText?: string;
  onAction?: () => void;
  size: EmptyStateSize;
  className?: string;
}

const MuiEmptyStateFallback: React.FC<MuiEmptyStateFallbackProps> = ({
  displayIcon,
  displayTitle,
  displayDescription,
  actionText,
  onAction,
  size,
  className
}) => {
  const theme = useTheme();
  const titleVariant = size === "small" ? "body1" : size === "large" ? "h5" : "h6";
  const descriptionVariant = size === "small" ? "caption" : "body2";

  return (
    <Box
      className={cn("empty-state", className)}
      role="status"
      aria-live="polite"
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: getSpacingPx(SPACING.md),
        padding: getSpacingPx(PADDING_BY_SIZE[size]),
        textAlign: "center",
        "& > svg:first-of-type": {
          color: theme.vars.palette.text.disabled,
          fontSize: ICON_SIZE[size],
          "--nt-icon-size": `${ICON_SIZE[size]}px`,
          marginBottom: getSpacingPx(SPACING.xs)
        },
        "& .empty-title": {
          ...(size === "small" ? TYPOGRAPHY.sans.label : TYPOGRAPHY.sans.title),
          textTransform: "none",
          letterSpacing: "normal",
          margin: 0,
          color: theme.vars.palette.text.primary
        },
        "& .empty-description": {
          ...(size === "small" ? TYPOGRAPHY.sans.caption : TYPOGRAPHY.sans.body),
          color: theme.vars.palette.text.secondary,
          maxWidth: 400
        },
        "& .empty-action": {
          marginTop: getSpacingPx(SPACING.md)
        }
      }}
    >
      {displayIcon}
      <Typography variant={titleVariant} className="empty-title">
        {displayTitle}
      </Typography>
      {displayDescription && (
        <Typography variant={descriptionVariant} className="empty-description" component="div">
          {displayDescription}
        </Typography>
      )}
      {actionText && onAction && (
        <Button
          variant="outlined"
          onClick={onAction}
          className="empty-action"
          size={size === "large" ? "large" : size === "small" ? "small" : "medium"}
        >
          {actionText}
        </Button>
      )}
    </Box>
  );
};

export const EmptyState: React.FC<EmptyStateProps> = memo(
  ({
    variant = "empty",
    icon,
    title,
    description,
    actionText,
    onAction,
    size = "medium",
    className
  }) => {
    const { t } = useTranslation();
    const defaults = defaultContent[variant];

    const displayIcon = icon || defaults.icon;
    const displayTitle =
      title || t(`i18n-next85.uiPrimitives.emptyState.${defaults.titleKey}`);
    // The variant's description belongs to the variant's title. A caller with
    // its own title gets only the description it passes.
    const displayDescription =
      description ||
      (title
        ? undefined
        : t(`i18n-next85.uiPrimitives.emptyState.${defaults.descriptionKey}`));

    if (hasEmotionClass(className)) {
      return (
        <MuiEmptyStateFallback
          displayIcon={displayIcon}
          displayTitle={displayTitle}
          displayDescription={displayDescription}
          actionText={actionText}
          onAction={onAction}
          size={size}
          className={className}
        />
      );
    }

    const TitleTag = size === "small" ? "p" : size === "large" ? "h5" : "h6";

    return (
      <div
        className={cn(
          "nt-empty-state",
          `nt-empty-state--${size}`,
          "empty-state",
          className
        )}
        role="status"
        aria-live="polite"
      >
        {displayIcon}
        <TitleTag className="nt-empty-state-title empty-title">
          {displayTitle}
        </TitleTag>
        {displayDescription && (
          <div className="nt-empty-state-description empty-description">
            {displayDescription}
          </div>
        )}
        {actionText && onAction && (
          <button
            type="button"
            onClick={onAction}
            className={cn(
              "nt-empty-state-action",
              `nt-empty-state-action--${size}`,
              "empty-action"
            )}
          >
            {actionText}
          </button>
        )}
      </div>
    );
  }
);

EmptyState.displayName = "EmptyState";

export default EmptyState;
