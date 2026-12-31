import { AddOutlinedIcon } from "@nodetool-ai/ui/icons";
import { memo, useState, type ReactNode, type Ref } from "react";
import {
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  PageLayout,
  ResponsiveImage,
  SPACING,
  Text,
  ToggleGroup,
  ToggleOption,
  TruncatedText
} from "../ui_primitives";
import { DashboardSearchBox, SECTION_WRAP_CLASS } from "./dashboardChrome";
import "./portalGallery.css";

export type PortalScope = "all" | "mine" | "examples";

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
  return (
    <PageLayout padded={false} scrollable showHeader={false}>
      <div className={`${SECTION_WRAP_CLASS} nt-portal-gallery`}>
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
              className="nt-portal-gallery-actions"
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
