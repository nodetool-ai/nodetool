/**
 * Settings → Integrations → Signed-in devices.
 *
 * One row per computer where the user signed in to the NodeTool desktop
 * apps. The node editor, the timeline and the desktop app on one computer
 * share a session, so they share a row. Ending a session deletes its tokens at once;
 * the apps on that computer show the signed-out state within a minute
 * (docs/plans/native-cloud-sync/technical-design.md, "Sign-in protocol").
 *
 * Renders nothing on a server that does not offer desktop sign-in.
 */

import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogoutIcon } from "@nodetool-ai/ui/icons";
import type { DeviceSessionSummary } from "@nodetool-ai/protocol/api-schemas/agent-access.js";
import { useNotificationStore } from "../../stores/NotificationStore";
import ErrorBanner from "../support/ErrorBanner";
import {
  Caption,
  Card,
  Chip,
  ConfirmDialog,
  EditorButton,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  SPACING,
  Text
} from "../ui_primitives";
import { trpcClient } from "../../trpc/client";
import "./DeviceSessionsSettings.css";

export const DEVICE_SESSIONS_QUERY_KEY = ["agent-access", "device-sessions"] as const;

function formatDate(value: string, locale: string): string {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(parsed));
}

const DeviceSessionsSettings = () => {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const addNotification = useNotificationStore((state) => state.addNotification);
  const [toEnd, setToEnd] = useState<DeviceSessionSummary | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: DEVICE_SESSIONS_QUERY_KEY,
    queryFn: () => trpcClient.agentAccess.listDeviceSessions.query(),
    staleTime: 30_000,
    refetchOnWindowFocus: true
  });

  const endSession = useMutation({
    mutationFn: (sessionId: string) =>
      trpcClient.agentAccess.endDeviceSession.mutate({ session_id: sessionId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: DEVICE_SESSIONS_QUERY_KEY });
      addNotification({
        type: "info",
        alert: true,
        content: t("deviceSessions.ended")
      });
    },
    onError: (err) => {
      addNotification({
        type: "error",
        alert: true,
        content: t("deviceSessions.endError", { error: String(err) })
      });
    },
    onSettled: () => setToEnd(null)
  });

  const appLabel = useCallback(
    (app: string | null): string =>
      app === "timeline"
        ? t("deviceSessions.apps.timeline")
        : app === "node-editor"
          ? t("deviceSessions.apps.nodeEditor")
          : app === "desktop"
            ? t("deviceSessions.apps.desktop")
            : (app ?? ""),
    [t]
  );

  const handleRetry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const handleCloseConfirm = useCallback(() => setToEnd(null), []);
  const handleConfirmEnd = useCallback(() => {
    if (toEnd) endSession.mutate(toEnd.id);
  }, [toEnd, endSession]);

  if (data && !data.available) return null;

  const sessions = data?.sessions ?? [];

  return (
    <div className="settings-section">
      <Text component="h2" size="big" id="signed-in-devices" className="settings-heading">
        {t("deviceSessions.title")}
      </Text>
      <div className="settings-item">
        <FlexColumn gap={SPACING.xl}>
          <FlexColumn gap={SPACING.xs}>
            <Text className="description">
              {t("deviceSessions.description")}
            </Text>
            <Caption
              size="small"
              color="secondary"
              className="nt-web-device-sessions-settings-81f1a2-sx-1"
            >
              {t(
                "deviceSessions.currentDeviceNote",
                "This list shows desktop app sessions, not browser logins. Ending the session for this computer signs out every NodeTool desktop app running on it."
              )}
            </Caption>
          </FlexColumn>
          {isLoading && <LoadingSpinner size="small" />}
          {isError && (
            <ErrorBanner
              onRetry={handleRetry}
              report={{
                source: "operation-failure",
                summary: "Signed-in devices failed to load"
              }}
            >
              {t("deviceSessions.loadError")}
            </ErrorBanner>
          )}
          {data && sessions.length === 0 && (
            <Caption size="small" color="secondary">
              {t("deviceSessions.empty")}
            </Caption>
          )}
          {sessions.length > 0 && (
            <FlexColumn gap={SPACING.lg}>
              {sessions.map((session) => {
                const appName = appLabel(session.app_name);
                return (
                  <Card
                    key={session.id}
                    variant="outlined"
                    padding="spacious"
                    radius="lg"
                  >
                    <FlexRow justify="space-between" align="center" gap={SPACING.lg} wrap>
                      <FlexColumn gap={SPACING.xs} className="nt-web-device-sessions-settings-81f1a2-sx-2">
                        <FlexRow align="center" gap={SPACING.md} wrap>
                          <Text size="small">
                            {session.device_name ?? t("deviceSessions.unnamed")}
                          </Text>
                          {appName && <Chip label={appName} compact />}
                        </FlexRow>
                        <Caption size="small" color="secondary">
                          {t("deviceSessions.signedInFrom", {
                            app: appName,
                            date: formatDate(session.created_at, i18n.language)
                          })}
                        </Caption>
                        <Caption size="smaller" color="secondary">
                          {session.last_used_at
                            ? t("deviceSessions.lastUsed", {
                                date: formatDate(session.last_used_at, i18n.language)
                              })
                            : t("deviceSessions.neverUsed")}
                        </Caption>
                      </FlexColumn>
                      <EditorButton
                        variant="outlined"
                        color="inherit"
                        size="small"
                        startIcon={<LogoutIcon />}
                        onClick={() => setToEnd(session)}
                        disabled={endSession.isPending}
                        className="nt-web-device-sessions-settings-81f1a2-sx-3"
                      >
                        {t("deviceSessions.end")}
                      </EditorButton>
                    </FlexRow>
                  </Card>
                );
              })}
            </FlexColumn>
          )}
        </FlexColumn>
      </div>
      <ConfirmDialog
        open={toEnd !== null}
        onClose={handleCloseConfirm}
        onConfirm={handleConfirmEnd}
        title={t("deviceSessions.confirmTitle")}
        content={t("deviceSessions.confirmBody", {
          device: toEnd?.device_name ?? t("deviceSessions.unnamed")
        })}
        confirmText={t("deviceSessions.end")}
        cancelText={t("deviceSessions.cancel")}
        destructive
      />
    </div>
  );
};

export default memo(DeviceSessionsSettings);
