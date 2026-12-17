/**
 * The error box for a surface whose load or operation failed: an
 * `AlertBanner` with the Report control every error surface needs, and an
 * optional retry beside it. Use it in place of red `Text`/`Caption` so a
 * failure reads as a failure and the user can send it on.
 *
 * Inline validation next to a field is not a failure surface; keep that in the
 * field's helper text.
 */
import { memo, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { SxProps, Theme } from "@mui/material/styles";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";
import ReportBugButton from "./ReportBugButton";
import { AlertBanner, CloseButton, EditorButton, FlexRow, GAP } from "../ui_primitives";
import {
  isChromeExtensionError,
  openBrowserExtensionSettings
} from "../../lib/chromeExtensionProvider";
import type { BugReportContext } from "../../utils/bugReportBundle";

interface ErrorBannerProps {
  /** What failed, in the user's words. */
  children: ReactNode;
  /** What the bug report carries. `summary` becomes the issue title. */
  report: BugReportContext;
  /** Bold first line, for a banner that fills a panel. */
  title?: string;
  onRetry?: (event: MouseEvent) => void;
  retryLabel?: string;
  /** Further ways on (replay, open, ask), placed before Report. */
  actions?: ReactNode;
  /** Shows a close control that clears the failure. */
  onDismiss?: () => void;
  /** Suppresses the automatic Browser extension settings button (e.g. when already on that page). */
  hideExtensionLink?: boolean;
  /** Reduced padding, for inspectors, rows and menus. Defaults to true. */
  compact?: boolean;
  sx?: SxProps<Theme>;
  className?: string;
  "data-testid"?: string;
}

const ErrorBanner = ({
  children,
  report,
  title,
  onRetry,
  retryLabel,
  actions,
  onDismiss,
  hideExtensionLink = false,
  compact = true,
  sx,
  className,
  "data-testid": testId
}: ErrorBannerProps) => {
  const { t } = useTranslation();
  const showExtensionLink =
    !hideExtensionLink &&
    (isChromeExtensionError(report.errorText) ||
      (typeof children === "string" && isChromeExtensionError(children)));
  return (
    <AlertBanner
      severity="error"
      title={title}
      compact={compact}
      sx={sx}
      className={className}
      data-testid={testId}
      action={
        <FlexRow gap={GAP.tight} align="center">
          {actions}
          {showExtensionLink && (
            <EditorButton
              size="small"
              variant="outlined"
              color="inherit"
              startIcon={<ExtensionOutlinedIcon />}
              onClick={openBrowserExtensionSettings}
            >
              {t("screens4_6.settings.sidebar.items.browserExtension")}
            </EditorButton>
          )}
          {onRetry && (
            <EditorButton size="small" variant="text" onClick={onRetry}>
              {retryLabel ?? t("screens4_9.support.tryAgain")}
            </EditorButton>
          )}
          <ReportBugButton context={report} />
          {onDismiss && (
            <CloseButton
              onClick={onDismiss}
              tooltip={t("screens4_9.support.dismiss")}
              nodrag={false}
            />
          )}
        </FlexRow>
      }
    >
      {children}
    </AlertBanner>
  );
};

export default memo(ErrorBanner);
