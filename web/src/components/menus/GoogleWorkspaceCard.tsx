import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LinkOffIcon } from "@nodetool-ai/ui/icons";

import { restFetch } from "../../lib/rest-fetch";
import { isGoogleWorkspaceEnabled } from "../../lib/runtimeConfig";
import { useNotificationStore } from "../../stores/NotificationStore";
import useAuth from "../../stores/useAuth";
import googleColorIcon from "../../icons/providers/google-color.svg";
import {
  Box,
  Card,
  Caption,
  Chip,
  EditorButton,
  FlexColumn,
  FlexRow,
  Text,
  SPACING
} from "../ui_primitives";
import "./GoogleWorkspaceCard.css";

interface GoogleTokensResponse {
  enabled: boolean;
  tokens: Array<{ username?: string | null }>;
}

const QUERY_KEY = ["oauth-token", "google"];

/**
 * Google Workspace connection status, and the button that grants it.
 *
 * Connecting is deliberately separate from signing in: Gmail and Drive are
 * *restricted* Google scopes, and asking for them on the login consent screen
 * confronts every first-time visitor with an app-verification prompt. This card
 * is where someone who actually wants the Drive/Gmail/Docs/Sheets/Calendar
 * tools opts in. The card renders nothing on servers without a login (Local
 * mode), where the integration does not exist.
 */
const GoogleWorkspaceCard = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const connectGoogleWorkspace = useAuth((state) => state.connectGoogleWorkspace);
  const enabled = isGoogleWorkspaceEnabled();

  const { data } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const response = await restFetch("/api/oauth/google/tokens");
      if (!response.ok) {
        throw new Error(t("screens4_4.googleWorkspace.fetchFailed"));
      }
      return (await response.json()) as GoogleTokensResponse;
    },
    enabled
  });

  const account = data?.tokens?.[0]?.username ?? null;
  const isConnected = (data?.tokens?.length ?? 0) > 0;

  const connect = useCallback(async () => {
    await connectGoogleWorkspace();
  }, [connectGoogleWorkspace]);

  const disconnect = useCallback(async () => {
    try {
      const response = await restFetch("/api/oauth/google/disconnect", {
        method: "POST"
      });
      if (!response.ok) {
        throw new Error("Failed to disconnect");
      }
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      addNotification({
        content:
          t("screens4_4.googleWorkspace.disconnected"),
        type: "success",
        alert: true
      });
    } catch {
      addNotification({
        content: t("screens4_4.googleWorkspace.disconnectFailed"),
        type: "error",
        alert: true
      });
    }
  }, [queryClient, addNotification, t]);

  if (!enabled) {
    return null;
  }

  return (
    <Card variant="outlined" padding="spacious" radius="lg">
      <FlexRow align="center" justify="space-between" gap={SPACING.lg} wrap>
        <FlexRow align="center" gap={SPACING.lg} className="nt-web-google-workspace-card-dbf8b0-sx-1">
          <Box
            component="img"
            src={googleColorIcon}
            alt=""
            className="nt-web-google-workspace-card-dbf8b0-sx-2"
          />
          <FlexColumn gap={SPACING.xs} className="nt-web-google-workspace-card-dbf8b0-sx-3">
            <FlexRow align="center" gap={SPACING.sm} wrap>
              <Text>{t("screens4_4.googleWorkspace.title")}</Text>
              <Chip
                label={isConnected ? t("screens4_4.googleWorkspace.connected") : t("screens4_4.googleWorkspace.notConnected")}
                color={isConnected ? "success" : "default"}
                size="small"
              />
            </FlexRow>
            <Caption size="small" className="nt-web-google-workspace-card-dbf8b0-sx-4">
              {isConnected
                ? account
                  ? t("screens4_4.googleWorkspace.connectedServicesAccount", {
                      account
                    })
                  : t("screens4_4.googleWorkspace.connectedServices")
                : t("screens4_4.googleWorkspace.connectDescription")}
            </Caption>
          </FlexColumn>
        </FlexRow>

        {isConnected ? (
          <EditorButton
            density="compact"
            variant="text"
            color="inherit"
            size="small"
            startIcon={<LinkOffIcon />}
            onClick={disconnect}
            className="nt-web-google-workspace-card-dbf8b0-sx-5"
          >
            {t("screens4_4.googleWorkspace.disconnect")}
          </EditorButton>
        ) : (
          <EditorButton
            density="compact"
            variant="outlined"
            color="inherit"
            size="small"
            onClick={connect}
            className="nt-web-google-workspace-card-dbf8b0-sx-5"
          >
            {t("screens4_4.googleWorkspace.connect")}
          </EditorButton>
        )}
      </FlexRow>
    </Card>
  );
};

export default memo(GoogleWorkspaceCard);
