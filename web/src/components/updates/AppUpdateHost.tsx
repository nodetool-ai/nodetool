/**
 * In-app desktop update banner. Pulls the current update state on mount and
 * subscribes to live transitions from Electron's main process so update
 * prompts are never lost across boot navigation or tray minimize/restore.
 *
 * Transient manual "up to date" and "unsupported" confirmations route to
 * `NotificationStore`; this host only renders persistent update states.
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  buildUpdateBugReportContext,
  DESKTOP_RELEASES_URL,
  getUpdateErrorMessageKey,
  openExternalReleaseUrl,
  useDesktopUpdateState
} from "../../hooks/useDesktopUpdateState";
import ErrorBanner from "../support/ErrorBanner";
import {
  Card,
  CloseButton,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  getSpacingPx,
  ProgressBar,
  ScrollArea,
  SPACING,
  Text,
  TextLink,
  Z_INDEX
} from "../ui_primitives";
import type { AppUpdateState } from "../../window";

const UP_TO_DATE_NOTIFICATION_KEY = "desktop-update-up-to-date";
const UNSUPPORTED_NOTIFICATION_KEY = "desktop-update-unsupported";

function bannerKeyForState(state: AppUpdateState | null): string | null {
  if (!state) {
    return null;
  }
  switch (state.status) {
    case "available":
      return state.downloading
        ? `downloading:${state.version ?? ""}`
        : `available:${state.version ?? ""}`;
    case "downloading":
      return `downloading:${state.version ?? ""}`;
    case "downloaded":
      return `downloaded:${state.version ?? ""}`;
    case "installing":
      return `installing:${state.version ?? ""}`;
    case "error":
      return state.manualCheck ||
        state.downloadFailed ||
        state.errorCode === "install"
        ? `error:${state.version ?? ""}:${state.errorCode ?? "unknown"}`
        : null;
    default:
      return null;
  }
}

const AppUpdateHost: React.FC = () => {
  const { t } = useTranslation();
  const { supported, state, checkForUpdates, restartAndInstall } =
    useDesktopUpdateState();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const retryingRef = useRef(false);
  const lastRequestIdRef = useRef<number | undefined>(undefined);
  const lastNotifiedTransientRef = useRef<string | null>(null);

  const bannerKey = bannerKeyForState(state);
  const isInstalling = restarting || state?.status === "installing";

  // A new check or manual request should always surface its result even if an
  // earlier notice was dismissed.
  useEffect(() => {
    if (state?.status === "checking") {
      setDismissedKey(null);
    }
    if (
      state?.requestId !== undefined &&
      (lastRequestIdRef.current === undefined ||
        state.requestId > lastRequestIdRef.current)
    ) {
      lastRequestIdRef.current = state.requestId;
      setDismissedKey(null);
    }
  }, [state?.requestId, state?.status]);

  // Transient manual "up to date" and "unsupported" confirmations use the
  // standard notification stack and its timeout policy instead of a private card.
  useEffect(() => {
    if (!supported || !state?.manualCheck) {
      return;
    }
    if (state.status !== "up-to-date" && state.status !== "unsupported") {
      return;
    }
    const eventToken = `${state.status}:${state.revision}:${state.requestId ?? ""}`;
    if (lastNotifiedTransientRef.current === eventToken) {
      return;
    }
    lastNotifiedTransientRef.current = eventToken;
    if (state.status === "up-to-date") {
      useNotificationStore.getState().addNotification({
        type: "info",
        alert: true,
        content: t("screens4_6.settings.updates.check.upToDate", {
          version: state.currentVersion
        }),
        dedupeKey: UP_TO_DATE_NOTIFICATION_KEY,
        replaceExisting: true
      });
      return;
    }
    useNotificationStore.getState().addNotification({
      type: "info",
      alert: true,
      content: t("screens4_6.settings.updates.check.unsupported"),
      dedupeKey: UNSUPPORTED_NOTIFICATION_KEY,
      replaceExisting: true
    });
  }, [
    state?.currentVersion,
    state?.manualCheck,
    state?.requestId,
    state?.revision,
    state?.status,
    supported,
    t
  ]);

  const bugReportContext = useMemo(
    () =>
      state?.status === "error" ? buildUpdateBugReportContext(state) : null,
    [state]
  );

  const handleDismiss = useCallback(() => {
    if (bannerKey) {
      setDismissedKey(bannerKey);
    }
  }, [bannerKey]);

  const handleOpenReleaseUrl = useCallback(() => {
    openExternalReleaseUrl(state?.releaseUrl ?? DESKTOP_RELEASES_URL);
  }, [state?.releaseUrl]);

  const handleRestart = useCallback(() => {
    if (restarting || state?.status === "installing") {
      return;
    }
    setRestarting(true);
    void restartAndInstall().finally(() => {
      setRestarting(false);
    });
  }, [restartAndInstall, restarting, state?.status]);

  const handleRetry = useCallback(() => {
    if (retryingRef.current) {
      return;
    }
    setDismissedKey(null);
    retryingRef.current = true;
    void checkForUpdates().finally(() => {
      retryingRef.current = false;
    });
  }, [checkForUpdates]);

  const errorDownloadAction = useMemo(
    () => (
      <EditorButton
        size="small"
        variant="text"
        onClick={handleOpenReleaseUrl}
      >
        {t("screens4_6.settings.updates.actions.downloadFromGitHub")}
      </EditorButton>
    ),
    [handleOpenReleaseUrl, t]
  );

  if (!supported || !state || !bannerKey || dismissedKey === bannerKey) {
    return null;
  }

  return (
    <Card
      role="status"
      aria-live="polite"
      aria-label={t("screens4_6.settings.updates.banner.regionLabel")}
      variant="elevated"
      padding="comfortable"
      sx={{
        position: "fixed",
        left: { xs: getSpacingPx(SPACING.lg), sm: "auto" },
        right: { xs: getSpacingPx(SPACING.lg), sm: getSpacingPx(SPACING.xl) },
        bottom: { xs: getSpacingPx(SPACING.lg), sm: getSpacingPx(SPACING.xl) },
        width: { sm: "24rem" },
        maxWidth: {
          xs: `calc(100vw - ${getSpacingPx(SPACING.xxl)})`,
          sm: `min(24rem, calc(100vw - ${getSpacingPx(SPACING.xxxl)}))`
        },
        maxHeight: `calc(100vh - ${getSpacingPx(SPACING.xxxl)})`,
        overflow: "hidden",
        zIndex: Z_INDEX.toast
      }}
    >
      <FlexColumn gap={GAP.normal} sx={{ minHeight: 0, maxHeight: "100%" }}>
        <FlexRow justify="space-between" align="flex-start" gap={GAP.tight}>
          <Text size="normal" weight={500} sx={{ overflowWrap: "anywhere" }}>
            {state.status === "available" &&
              (state.version
                ? t("screens4_6.settings.updates.banner.availableTitle", {
                    version: state.version
                  })
                : t("screens4_6.settings.updates.banner.availableTitleGeneric"))}
            {state.status === "downloading" &&
              (state.version
                ? t("screens4_6.settings.updates.banner.downloadingTitle", {
                    version: state.version
                  })
                : t("screens4_6.settings.updates.banner.downloadingTitleGeneric"))}
            {state.status === "downloaded" &&
              t("screens4_6.settings.updates.banner.downloadedTitle")}
            {state.status === "installing" &&
              t("screens4_6.settings.updates.banner.installingTitle")}
            {state.status === "error" &&
              t("screens4_6.settings.updates.banner.errorTitle")}
          </Text>
          {state.status !== "installing" && (
            <CloseButton onClick={handleDismiss} />
          )}
        </FlexRow>

        <ScrollArea
          maxHeight="50vh"
          thin
          sx={{ overflowWrap: "anywhere", wordBreak: "break-word" }}
        >
          {state.status === "available" && state.downloading && (
            <FlexColumn gap={GAP.tight}>
              <Text size="small">
                {t("screens4_6.settings.updates.banner.availableBody")}
              </Text>
              <ProgressBar
                size="small"
                value={0}
                progressVariant="indeterminate"
                showValue={false}
                aria-label={t("screens4_6.settings.updates.banner.availableBody")}
              />
            </FlexColumn>
          )}

          {state.status === "available" && !state.downloading && (
            <Text size="small">
              {t("screens4_6.settings.updates.banner.availableNoDownloadBody")}
            </Text>
          )}

          {state.status === "downloading" && (
            <ProgressBar
              size="small"
              value={state.percent ?? 0}
              label={t("screens4_6.settings.updates.check.downloading", {
                version: state.version ?? ""
              })}
              showValue
            />
          )}

          {state.status === "downloaded" && (
            <Text size="small">
              {t("screens4_6.settings.updates.banner.downloadedBody", {
                version: state.version ?? ""
              })}
            </Text>
          )}

          {state.status === "installing" && (
            <FlexColumn gap={GAP.tight}>
              <Text size="small">
                {state.version
                  ? t("screens4_6.settings.updates.banner.installingBody", {
                      version: state.version
                    })
                  : t("screens4_6.settings.updates.banner.installingBodyGeneric")}
              </Text>
              <ProgressBar
                size="small"
                value={0}
                progressVariant="indeterminate"
                showValue={false}
                aria-label={t("screens4_6.settings.updates.banner.installingTitle")}
              />
            </FlexColumn>
          )}

          {state.status === "error" && bugReportContext && (
            <ErrorBanner
              report={bugReportContext}
              onRetry={handleRetry}
              retryLabel={t("screens4_6.settings.updates.actions.checkAgain")}
              actions={errorDownloadAction}
              sx={{
                flexWrap: "wrap",
                overflowWrap: "anywhere",
                wordBreak: "break-word",
                "& .MuiAlert-message": {
                  minWidth: 0,
                  flex: "1 1 100%"
                },
                "& .MuiAlert-action": {
                  marginLeft: SPACING.none,
                  paddingLeft: SPACING.none,
                  width: "100%",
                  justifyContent: "flex-end",
                  flexWrap: "wrap"
                }
              }}
            >
              {t(getUpdateErrorMessageKey(state.errorCode))}
            </ErrorBanner>
          )}
        </ScrollArea>

        {(state.status === "downloaded" || state.status === "installing") && (
          <FlexRow justify="space-between" align="center" gap={GAP.normal} wrap>
            <TextLink asButton onClick={handleOpenReleaseUrl}>
              {t("screens4_6.settings.updates.actions.releaseNotes")}
            </TextLink>
            <FlexRow gap={GAP.tight} align="center">
              {state.status === "downloaded" && (
                <EditorButton
                  size="small"
                  variant="text"
                  disabled={isInstalling}
                  onClick={handleDismiss}
                >
                  {t("screens4_6.settings.updates.actions.later")}
                </EditorButton>
              )}
              <EditorButton
                size="small"
                variant="contained"
                loading={isInstalling}
                onClick={handleRestart}
              >
                {isInstalling
                  ? t("screens4_6.settings.updates.actions.installing")
                  : t("screens4_6.settings.updates.actions.restartToUpdate")}
              </EditorButton>
            </FlexRow>
          </FlexRow>
        )}

        {state.status === "available" && (
          <FlexRow
            justify={state.downloading ? "flex-end" : "space-between"}
            align="center"
            gap={GAP.normal}
            wrap
          >
            <TextLink asButton onClick={handleOpenReleaseUrl}>
              {t("screens4_6.settings.updates.actions.releaseNotes")}
            </TextLink>
            {!state.downloading && (
              <EditorButton
                size="small"
                variant="outlined"
                onClick={handleOpenReleaseUrl}
              >
                {t("screens4_6.settings.updates.actions.downloadFromGitHub")}
              </EditorButton>
            )}
          </FlexRow>
        )}

        {state.status === "downloading" && (
          <FlexRow justify="flex-end">
            <TextLink asButton onClick={handleOpenReleaseUrl}>
              {t("screens4_6.settings.updates.actions.releaseNotes")}
            </TextLink>
          </FlexRow>
        )}
      </FlexColumn>
    </Card>
  );
};

export default memo(AppUpdateHost);
