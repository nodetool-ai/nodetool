/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import type { Theme } from "@mui/material/styles";
import { useTheme } from "@mui/material/styles";
import { AddOutlinedIcon } from "@nodetool-ai/ui/icons";
import { memo, useMemo, useState, type ReactNode, type Ref } from "react";
import {
  BORDER_RADIUS,
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  PageLayout,
  ResponsiveImage,
  SPACING,
  TYPOGRAPHY,
  Text,
  ToggleGroup,
  ToggleOption,
  TruncatedText,
  getSpacingPx,
  selectableTileStyles
} from "../ui_primitives";
import { DashboardSearchBox, useSectionWrap } from "./dashboardChrome";
import "./portalGallery.css";

export type PortalScope = "all" | "mine" | "examples";

export const portalGalleryStyles = (theme: Theme) =>
  css({
    paddingTop: getSpacingPx(SPACING.xxl),
    paddingBottom: getSpacingPx(SPACING.xxxl),
    ".portal-card": {
      ...selectableTileStyles(theme),
      display: "flex",
      flexDirection: "column",
      alignItems: "stretch",
      minWidth: 0,
      textAlign: "left",
      padding: 0,
      background: theme.vars.palette.c_node_bg,
      color: theme.vars.palette.text.primary,
      cursor: "pointer",
      overflow: "hidden",
      "&.loading": {
        cursor: "wait",
        pointerEvents: "none"
      }
    },
    ".portal-card-thumb": {
      position: "relative",
      display: "grid",
      placeItems: "center",
      width: "100%",
      aspectRatio: "16 / 9",
      background: theme.vars.palette.c_node_bg_group,
      color: theme.vars.palette.primary.main,
      overflow: "hidden",
      img: {
        width: "100%",
        height: "100%",
        objectFit: "cover"
      }
    },
    ".portal-card-body": {
      display: "flex",
      flexDirection: "column",
      gap: getSpacingPx(SPACING.xs),
      flex: 1,
      minWidth: 0,
      width: "100%",
      padding: getSpacingPx(SPACING.md)
    },
    ".portal-card-desc": {
      ...TYPOGRAPHY.sans.caption,
      color: theme.vars.palette.text.secondary,
      display: "-webkit-box",
      WebkitLineClamp: 2,
      WebkitBoxOrient: "vertical",
      overflow: "hidden"
    },
    ".portal-card-meta": {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: getSpacingPx(SPACING.sm),
      marginTop: "auto",
      paddingTop: getSpacingPx(SPACING.xs),
      ...TYPOGRAPHY.sans.caption,
      color: theme.vars.palette.text.disabled
    },
    ".portal-card-cat": {
      display: "inline-flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.xs),
      ...TYPOGRAPHY.mono.caption,
      color: theme.vars.palette.text.disabled
    },
    ".portal-cat-dot": {
      width: 7,
      height: 7,
      borderRadius: BORDER_RADIUS.circle,
      flexShrink: 0
    },
    ".portal-cats": {
      display: "flex",
      flexWrap: "wrap",
      gap: getSpacingPx(SPACING.xs)
    },
    ".portal-loading, .portal-empty": {
      display: "flex",
      justifyContent: "center",
      padding: `${getSpacingPx(SPACING.xl)} 0`,
      color: theme.vars.palette.text.secondary
    },
    ".empty-state .empty-action": {
      color: theme.vars.palette.text.primary,
      borderColor: theme.vars.palette.divider,
      "&:hover": {
        borderColor: theme.vars.palette.text.secondary,
        backgroundColor: theme.vars.palette.action.hover
      }
    }
  });

const RELATIVE_TIME_UNITS = [
  { unit: "year" as const, seconds: 31_557_600 },
  { unit: "month" as const, seconds: 2_629_800 },
  { unit: "week" as const, seconds: 604_800 },
  { unit: "day" as const, seconds: 86_400 },
  { unit: "hour" as const, seconds: 3_600 },
  { unit: "minute" as const, seconds: 60 },
  { unit: "second" as const, seconds: 1 }
];

export function formatRelativeUpdated(
  value: string | null | undefined,
  locale: string
): string | null {
  if (!value) {
    return null;
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return null;
  }
  const elapsedSeconds = Math.max(0, (Date.now() - timestamp) / 1000);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (elapsedSeconds < 5) {
    return formatter.format(0, "second");
  }
  const selected = RELATIVE_TIME_UNITS.find(
    (entry) => elapsedSeconds >= entry.seconds
  );
  if (!selected) {
    return formatter.format(0, "second");
  }
  return formatter.format(
    -Math.floor(elapsedSeconds / selected.seconds),
    selected.unit
  );
}

interface PortalCardThumbnailProps {
  locator: string | null | undefined;
  fallback: ReactNode;
  accentStyle?: React.CSSProperties;
}

export const PortalCardTitle = memo(function PortalCardTitle({
  children
}: {
  children: ReactNode;
}) {
  return (
    <TruncatedText
      component="span"
      className="nt-web-portal-gallery-578816-sx-1"
    >
      {children}
    </TruncatedText>
  );
});

export const PortalCardThumbnail = memo(function PortalCardThumbnail({
  locator,
  fallback,
  accentStyle
}: PortalCardThumbnailProps) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(locator) && !failed;

  return (
    <span
      className="portal-card-thumb"
      aria-hidden
      style={!showImage ? accentStyle : undefined}
    >
      {showImage && locator ? (
        <ResponsiveImage
          locator={locator}
          alt=""
          loading="lazy"
          fit="cover"
          showErrorFallback={false}
          onError={() => setFailed(true)}
          className="nt-web-portal-gallery-578816-sx-2"
        />
      ) : (
        fallback
      )}
    </span>
  );
});

interface PortalGalleryShellProps {
  title: string;
  subtitle: string;
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  searchAriaLabel: string;
  searchRef?: Ref<HTMLInputElement>;
  createLabel: string;
  creating: boolean;
  onCreate: () => void;
  scope: PortalScope;
  onScopeChange: (scope: PortalScope) => void;
  scopeAriaLabel: string;
  allLabel: string;
  mineLabel: string;
  examplesLabel: string;
  children: ReactNode;
}

export const PortalGalleryShell = memo(function PortalGalleryShell({
  title,
  subtitle,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  searchAriaLabel,
  searchRef,
  createLabel,
  creating,
  onCreate,
  scope,
  onScopeChange,
  scopeAriaLabel,
  allLabel,
  mineLabel,
  examplesLabel,
  children
}: PortalGalleryShellProps) {
  const theme = useTheme();
  const sectionWrap = useSectionWrap();
  const galleryStyles = useMemo(() => portalGalleryStyles(theme), [theme]);

  return (
    <PageLayout padded={false} scrollable showHeader={false}>
      <div css={[sectionWrap, galleryStyles]}>
        <FlexColumn gap={SPACING.xl}>
          <FlexRow
            align="flex-end"
            justify="space-between"
            gap={SPACING.lg}
            wrap
          >
            <FlexColumn gap={SPACING.xs} className="nt-web-portal-gallery-578816-sx-3">
              <Text component="h1" size="giant" weight={600}>
                {title}
              </Text>
              <Caption color="secondary">{subtitle}</Caption>
            </FlexColumn>
            <FlexRow
              align="center"
              gap={GAP.comfortable}
              wrap
              sx={{ width: { xs: "100%", sm: "auto" } }}
            >
              <DashboardSearchBox
                ref={searchRef}
                value={searchValue}
                onChange={onSearchChange}
                placeholder={searchPlaceholder}
                aria-label={searchAriaLabel}
                kbd="/"
              />
              <EditorButton
                variant="contained"
                color="primary"
                startIcon={<AddOutlinedIcon />}
                loading={creating}
                onClick={onCreate}
                className="nt-web-portal-gallery-578816-sx-4"
              >
                {createLabel}
              </EditorButton>
            </FlexRow>
          </FlexRow>

          <FlexRow align="center" justify="space-between" gap={SPACING.md} wrap>
            <ToggleGroup
              segmented
              exclusive
              value={scope}
              aria-label={scopeAriaLabel}
              onChange={(_, next: PortalScope | null) => {
                if (next) {
                  onScopeChange(next);
                }
              }}
            >
              <ToggleOption value="all">{allLabel}</ToggleOption>
              <ToggleOption value="mine">{mineLabel}</ToggleOption>
              <ToggleOption value="examples">{examplesLabel}</ToggleOption>
            </ToggleGroup>
          </FlexRow>

          {children}
        </FlexColumn>
      </div>
    </PageLayout>
  );
});
