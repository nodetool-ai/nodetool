/** @jsxImportSource @emotion/react */
/**
 * `/oauth/consent?request_id=…` — the page an MCP client's browser flow lands
 * on after `GET /oauth/authorize` parks the pending request server-side. It
 * shows who is asking (client_name), where they redirect to (the host, not
 * the full URI — the spec's own consent requirement), and the scope, then
 * lets the signed-in user approve or deny. A sign-in from the desktop apps
 * (`kind: "native"`) shows the app and the device name instead. Both actions
 * resolve to a redirect URL the SPA navigates the browser to; this page never
 * builds one itself.
 */
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckIcon, CloseOutlinedIcon as CloseIcon } from "@nodetool-ai/ui/icons";
import { AlertBanner, FlexColumn, FlexRow, LoadingSpinner, NavButton, PageHeader, Text, EmptyState } from "../ui_primitives";
import { trpcClient } from "../../trpc/client";
import { navigateToRedirect } from "./navigate";
import "./OAuthConsentPage.css";

const OAuthConsentPage = () => {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const requestId = searchParams.get("request_id") ?? "";

  const {
    data: request,
    isLoading,
    isError: loadError
  } = useQuery({
    queryKey: ["oauth-request", requestId],
    queryFn: () =>
      trpcClient.agentAccess.getOauthRequest.query({ request_id: requestId }),
    enabled: requestId.length > 0,
    retry: false
  });

  const approve = useMutation({
    mutationFn: () =>
      trpcClient.agentAccess.approveOauthRequest.mutate({
        request_id: requestId
      }),
    onSuccess: (result) => navigateToRedirect(result.redirect_url)
  });

  const deny = useMutation({
    mutationFn: () =>
      trpcClient.agentAccess.denyOauthRequest.mutate({
        request_id: requestId
      }),
    onSuccess: (result) => navigateToRedirect(result.redirect_url)
  });

  const handleApprove = useCallback(() => approve.mutate(), [approve]);
  const handleDeny = useCallback(() => deny.mutate(), [deny]);

  const busy = approve.isPending || deny.isPending;
  const mutationError = approve.error ?? deny.error;

  if (!requestId) {
    return (
      <FlexColumn
        align="center"
        justify="center"
        className="nt-web-oauth-consent-page-c6586b-sx-1"
      >
        <EmptyState
          variant="no-data"
          title={t("screen_settings.oauth.noRequestTitle")}
          description={t("screen_settings.oauth.noRequestDescription")}
        />
      </FlexColumn>
    );
  }

  if (isLoading) {
    return (
      <FlexColumn
        align="center"
        justify="center"
        className="nt-web-oauth-consent-page-c6586b-sx-1"
      >
        <LoadingSpinner size="large" />
      </FlexColumn>
    );
  }

  if (loadError || !request) {
    return (
      <FlexColumn
        align="center"
        justify="center"
        className="nt-web-oauth-consent-page-c6586b-sx-1"
      >
        <FlexColumn
          gap={2}
          align="center"
          className="nt-web-oauth-consent-page-c6586b-sx-2"
        >
          <Text className="nt-web-oauth-consent-page-c6586b-sx-3">
            {t("screen_settings.oauth.expiredTitle")}
          </Text>
          <Text className="description">
            {t("screen_settings.oauth.expiredDescription")}
          </Text>
        </FlexColumn>
      </FlexColumn>
    );
  }

  // A sign-in from the desktop apps names the app and the computer, as
  // text, instead of a redirect host and a scope.
  const native = request.kind === "native";
  const appLabel = (app: string | null): string =>
    app === "timeline"
      ? t("deviceSessions.apps.timeline")
      : app === "node-editor"
        ? t("deviceSessions.apps.nodeEditor")
        : app === "desktop"
          ? t("deviceSessions.apps.desktop")
          : (app ?? "");

  return (
    <FlexColumn
      align="center"
      justify="center"
      className="nt-web-oauth-consent-page-c6586b-sx-1"
    >
      <FlexColumn gap={2} className="nt-web-oauth-consent-page-c6586b-sx-4">
        <PageHeader
          variant="plain"
          title={request.client_name}
          subtitle={
            native
              ? t("screen_settings.oauth.nativeSubtitle")
              : t("screen_settings.oauth.connectSubtitle")
          }
        />

        {native ? (
          <FlexColumn gap={1} className="nt-web-oauth-consent-page-c6586b-sx-5">
            <FlexRow justify="space-between">
              <Text className="description">
                {t("screen_settings.oauth.app")}
              </Text>
              <Text>{appLabel(request.app_name)}</Text>
            </FlexRow>
            <FlexRow justify="space-between">
              <Text className="description">
                {t("screen_settings.oauth.device")}
              </Text>
              <Text>{request.device_name}</Text>
            </FlexRow>
          </FlexColumn>
        ) : (
          <FlexColumn gap={1} className="nt-web-oauth-consent-page-c6586b-sx-5">
            <FlexRow justify="space-between">
              <Text className="description">
                {t("screen_settings.oauth.redirectsTo")}
              </Text>
              <Text>{request.redirect_host}</Text>
            </FlexRow>
            <FlexRow justify="space-between">
              <Text className="description">
                {t("screen_settings.oauth.access")}
              </Text>
              <Text>{request.scope}</Text>
            </FlexRow>
          </FlexColumn>
        )}

        {native ? (
          <AlertBanner severity="info">
            {t("screen_settings.oauth.nativeNote")}
          </AlertBanner>
        ) : (
          request.loopback_only && (
            <AlertBanner severity="warning">
              {t("screen_settings.oauth.localhostWarning")}
            </AlertBanner>
          )
        )}

        {mutationError && (
          <AlertBanner severity="error">
            {mutationError instanceof Error
              ? mutationError.message
              : t("screen_settings.oauth.requestFailed")}
          </AlertBanner>
        )}

        <FlexRow gap={1} justify="flex-end" className="nt-web-oauth-consent-page-c6586b-sx-5">
          <NavButton
            icon={<CloseIcon />}
            label={t("screen_settings.oauth.deny")}
            disabled={busy}
            onClick={handleDeny}
            className="nt-web-oauth-consent-page-c6586b-sx-6"
          />
          <NavButton
            icon={<CheckIcon />}
            label={t("screen_settings.oauth.approve")}
            color="primary"
            disabled={busy}
            onClick={handleApprove}
            className="nt-web-oauth-consent-page-c6586b-sx-6"
          />
        </FlexRow>
      </FlexColumn>
    </FlexColumn>
  );
};

export default OAuthConsentPage;
