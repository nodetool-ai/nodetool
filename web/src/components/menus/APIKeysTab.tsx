/** @jsxImportSource @emotion/react */
import { memo, useState, useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import DeleteIcon from "@mui/icons-material/DeleteOutline";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";
import LoginIcon from "@mui/icons-material/Login";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import ShieldIcon from "@mui/icons-material/Shield";

import useSecretsStore from "../../stores/SecretsStore";
import { accountWarning, type SecretValidation } from "../../stores/SecretsStore";
import useModelPreferencesStore from "../../stores/ModelPreferencesStore";
import { noteProviderKeySaved } from "../../lib/funnelAnalytics";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  useOAuthConnection,
  type OAuthProvider
} from "../../hooks/useOAuthConnection";
import { OAuthCallbackAddress } from "../oauth/OAuthCallbackAddress";
import { OAuthManualCompletionDialog } from "../oauth/OAuthManualCompletionDialog";
import { useProviders } from "../../hooks/useProviders";
import type { SecretResponse } from "../../stores/ApiTypes";
import {
  FlexColumn,
  FlexRow,
  Text,
  Caption,
  EditorButton,
  Dialog,
  TextInput,
  Card,
  Box,
  EmptyState,
  CollapsibleSection,
  SectionHeader,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx
} from "../ui_primitives";
import { ConfirmDialog } from "../ui_primitives";
import AntigravityCard from "./AntigravityCard";
import CopilotCard from "./CopilotCard";
import DreaminaCard from "./DreaminaCard";
import GoogleWorkspaceCard from "./GoogleWorkspaceCard";
import LocalComfyConnect from "../comfy/LocalComfyConnect";
import DefaultModelsMenu from "./DefaultModelsMenu";
import RemoteSettingsMenu from "./RemoteSettingsMenu";
import { openPageTab } from "../workspace/openPageTab";
import { isElectron, isLocalhost } from "../../lib/env";
import { isCloudProfile } from "../../lib/runtimeConfig";
import { openBrowserExtensionSettings } from "../../lib/chromeExtensionProvider";
import { useExtensionStatus } from "../../serverState/useExtensionStatus";
import { formatProviderMakes } from "./providerMakes";
import {
  DEFAULT_MODELS_KEYWORDS,
  LOCAL_MODELS_KEYWORDS,
  matchesAnyKeywords
} from "./settingsSearch";
import {
  CUSTOM_PROVIDERS_KEYWORDS,
  CustomProvidersSection
} from "./CustomProvidersSection";
import { McpOAuthPresetCards } from "./ExternalMcpServersSection";
import { OnePasswordPicker, type OnePasswordPick } from "./OnePasswordPicker";
import { useOnePasswordStatus } from "../../serverState/useOnePassword";
import { useProviderCredit } from "../../serverState/useProviderCredits";
import { formatCreditAmount } from "../../utils/formatProviderCredit";

import {
  CLOUD_EXCLUDED_OAUTH_META,
  PROVIDER_META,
  getProviderMeta,
  isCloudExcludedProvider,
  isProviderAvailable,
  providerMatchesSearch,
  type CloudExcludedOAuthMeta,
  type ProviderMeta
} from "./providerCatalog";


// For multi-field credentials, find the parent provider (the one with fields array)
const getParentProviderMeta = (key: string): ProviderMeta | undefined => {
  const meta = getProviderMeta(key);
  if (!meta) return undefined;

  for (const provider of PROVIDER_META) {
    if (provider.fields?.some((f) => f.key === key)) {
      return provider;
    }
  }

  return meta;
};

const areAllFieldsConfigured = (
  meta: ProviderMeta,
  configuredKeys: Set<string>
): boolean => {
  if (!meta.fields) {
    return configuredKeys.has(meta.key);
  }
  return requiredFields(meta).every((field) => configuredKeys.has(field.key));
};

/** The fields a multi-field card cannot be saved without. */
const requiredFields = (meta: ProviderMeta) =>
  (meta.fields ?? []).filter((field) => !field.optional);

/* ------------------------------------------------------------------ */
//  Provider card
/* ------------------------------------------------------------------ */

interface ProviderCardProps {
  secret: SecretResponse;
  meta: ProviderMeta;
  onConnect: (secret: SecretResponse) => void;
  onManage: (secret: SecretResponse) => void;
  onDelete?: (secret: SecretResponse) => void;
}

export const ProviderCard = (props: ProviderCardProps) =>
  props.meta.providerId === "antigravity" ? (
    <AntigravityCard />
  ) : props.meta.providerId === "copilot" ? (
    <CopilotCard />
  ) : props.meta.providerId === "dreamina" ? (
    <DreaminaCard />
  ) : (
    <ApiKeyProviderCard {...props} />
  );

const ApiKeyProviderCard = memo(function ApiKeyProviderCard({
  secret,
  meta,
  onConnect,
  onManage
}: ProviderCardProps) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const oauth = useOAuthConnection(meta.oauth ?? null);
  const oauthNeedsReauth = Boolean(oauth.needsReauth);
  // A card has two ways to be connected and they are independent: a stored
  // API key, and an OAuth sign-in. Only the key can be tested, managed or
  // deleted, so the two stay separate rather than collapsing into one flag.
  const hasKey = secret.is_configured;
  const hasActiveOAuthBilling = Boolean(
    oauth.isConnected && !meta.oauthPreviewOnly
  );
  const isOAuthPreviewOnlyConnected = Boolean(
    meta.oauthPreviewOnly && oauth.isConnected && !hasKey
  );
  const isCloudExcluded = isCloudExcludedProvider(meta);
  const creditProviderId = isCloudExcluded
    ? undefined
    : hasKey &&
        (!oauthNeedsReauth ||
          Boolean(meta.oauthProviderId) ||
          Boolean(meta.oauthPreviewOnly))
      ? meta.providerId
      : hasActiveOAuthBilling
        ? (meta.oauthProviderId ?? meta.providerId)
        : undefined;
  const { credit } = useProviderCredit(creditProviderId);
  const isConnected = meta.oauthOnly
    ? oauth.isConnected
    : hasKey || oauth.isConnected;

  // The registry providers this card currently holds a credential for. The
  // sign-in can credential a different provider than the key does — signing in
  // to OpenAI stores a Codex token, and `codex` is what serves the models — so
  // asking about `providerId` alone reports an OAuth-connected card as
  // unconfigured.
  const credentialedProviderIds = useMemo(() => {
    const ids = new Set<string>();
    if (hasKey && meta.providerId) ids.add(meta.providerId);
    if (oauth.isConnected && !meta.oauthPreviewOnly) {
      const viaOAuth = meta.oauthProviderId ?? meta.providerId;
      if (viaOAuth) ids.add(viaOAuth);
    }
    return ids;
  }, [hasKey, oauth.isConnected, meta.providerId, meta.oauthProviderId, meta.oauthPreviewOnly]);

  // A credential says nothing about whether the server offers the provider.
  // A cloud profile prunes the local and OAuth-backed providers, and a build
  // can ship without one, so a card can read "Connected" while the model menu
  // stays empty. `models.providers` is what the model menu itself reads.
  const { providers, isLoading, isFetching } = useProviders();
  // A key saved a moment ago refetches the list. Until it lands, the old list
  // lacks the provider, which is not the same as the server not offering it.
  const providersLoading = isLoading || isFetching;
  const isUnavailable = useMemo(() => {
    if (isCloudExcluded && (isConnected || oauthNeedsReauth)) return true;
    // When an expired OAuth sign-in blocks the provider (including API-key
    // fallback on Krea), prioritize "Reconnect required" over inferred server
    // unavailability from `models.providers`.
    if (oauthNeedsReauth) return false;
    if (credentialedProviderIds.size === 0) return false;
    // Unknown is not absent: while the query is in flight, say nothing.
    if (providersLoading || providers.length === 0) return false;
    return !providers.some((p) => credentialedProviderIds.has(p.provider));
  }, [
    isCloudExcluded,
    isConnected,
    oauthNeedsReauth,
    credentialedProviderIds,
    providers,
    providersLoading
  ]);

  const makesLabel = formatProviderMakes(meta.makes, t, i18n.language);
  const isCodexOAuth = meta.oauthProviderId === "codex";
  const statusTone = isUnavailable || oauthNeedsReauth ? "warning" : "secondary";
  const statusLabel = isUnavailable
    ? t("i18n-cont-settings-01.apiKeys.unavailable")
    : oauthNeedsReauth
      ? t("i18n-cont-settings-01.apiKeys.reconnectRequired", {
          defaultValue: "Reconnect required"
        })
      : isOAuthPreviewOnlyConnected
        ? t("i18n-cont-settings-01.apiKeys.mcpConnected", {
            defaultValue: "MCP sign-in connected"
          })
        : isConnected
          ? meta.oauth && !meta.oauthOnly && hasKey && !oauth.isConnected
            ? t("i18n-cont-settings-01.apiKeys.apiKeyConnected", {
                defaultValue: "API key connected"
              })
            : t("i18n-cont-settings-01.apiKeys.connected")
          : t("i18n-cont-settings-01.apiKeys.notConnected");
  const noteText =
    isOAuthPreviewOnlyConnected && meta.oauthPreviewNote
      ? meta.oauthPreviewNote
      : meta.noteKey
        ? t(meta.noteKey)
        : meta.note;

  const handleConnect = useCallback(() => {
    onConnect(secret);
  }, [onConnect, secret]);

  const handleManage = useCallback(() => {
    onManage(secret);
  }, [onManage, secret]);

  const creditText = useMemo(() => {
    if (!credit) return null;
    if (credit.state === "exhausted") {
      return t(
        credit.source === "call_failure"
          ? "i18n-cont-settings-01.apiKeys.creditRefused"
          : "i18n-cont-settings-01.apiKeys.creditExhausted",
        { provider: meta.name }
      );
    }
    if (credit.remaining === undefined) return null;
    const amount = formatCreditAmount(credit.remaining, credit, i18n.language);
    return credit.limit === undefined
      ? t("i18n-cont-settings-01.apiKeys.creditLeft", { amount })
      : t("i18n-cont-settings-01.apiKeys.creditLeftOf", {
          amount,
          limit: formatCreditAmount(credit.limit, credit, i18n.language)
        });
  }, [credit, meta.name, t, i18n.language]);

  return (
    <FlexColumn
      component="article"
      aria-label={meta.name}
      gap={SPACING.sm}
      sx={{
        px: SPACING.xl,
        py: SPACING.lg,
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        "&:last-child": { borderBottom: 0 }
      }}
    >
      <FlexRow
        align="center"
        justify="space-between"
        gap={SPACING.lg}
        wrap
      >
        <FlexRow
          align="center"
          gap={SPACING.lg}
          sx={{ flex: `1 1 ${getSpacingPx(60)}`, minWidth: 0 }}
        >
          <FlexRow
            align="center"
            justify="center"
            sx={{
              width: PROVIDER_ICON_CHIP_PX,
              height: PROVIDER_ICON_CHIP_PX,
              minWidth: PROVIDER_ICON_CHIP_PX,
              borderRadius: BORDER_RADIUS.md,
              backgroundColor: theme.vars.palette.background.default,
              overflow: "hidden"
            }}
          >
            {meta.icon ? (
              <Box
                component="img"
                src={meta.icon}
                alt=""
                sx={{
                  width: PROVIDER_ICON_GLYPH_PX,
                  height: PROVIDER_ICON_GLYPH_PX,
                  objectFit: "contain",
                  ...(meta.mono &&
                    theme.applyStyles("dark", {
                      filter: "invert(1)"
                    }))
                }}
              />
            ) : (
              <Text size="normal" weight={600}>
                {meta.name.charAt(0)}
              </Text>
            )}
          </FlexRow>

          <FlexColumn
            sx={{
              flex: 1,
              minWidth: 0,
              gap: getSpacingPx(SPACING.micro),
              justifyContent: "center"
            }}
          >
            <FlexRow align="center" gap={SPACING.md} wrap>
              <Text weight={500}>{meta.name}</Text>
              <FlexRow align="center" gap={SPACING.xs}>
                <span
                  aria-hidden
                  style={{
                    width: STATUS_DOT_PX,
                    height: STATUS_DOT_PX,
                    borderRadius: BORDER_RADIUS.circle,
                    backgroundColor:
                      isUnavailable || oauthNeedsReauth
                        ? theme.vars.palette.warning.main
                        : isOAuthPreviewOnlyConnected
                          ? theme.vars.palette.info.main
                          : isConnected
                            ? theme.vars.palette.success.main
                            : theme.vars.palette.text.secondary,
                    display: "inline-block"
                  }}
                />
                <Caption
                  size="smaller"
                  color={statusTone}
                  sx={{
                    lineHeight: 1.4,
                    whiteSpace: "nowrap"
                  }}
                >
                  {statusLabel}
                </Caption>
              </FlexRow>
              {oauth.isConnected &&
                !meta.oauthOnly &&
                !isOAuthPreviewOnlyConnected && (
                  <Caption
                    size="smaller"
                    color="secondary"
                    sx={{
                      lineHeight: 1.4,
                      whiteSpace: "nowrap"
                    }}
                  >
                    {meta.oauthPreviewOnly
                      ? t("i18n-cont-settings-01.apiKeys.mcpConnected", {
                          defaultValue: "MCP sign-in connected"
                        })
                      : t("i18n-cont-settings-01.apiKeys.connectedViaOAuth")}
                  </Caption>
                )}
            </FlexRow>
            {/* What it makes, in the same words on every row (review F6). A
                service that makes nothing keeps its description. */}
            <Caption size="small" sx={{ lineHeight: 1.4 }}>
              {makesLabel ?? meta.description}
            </Caption>
            {(!isConnected || isOAuthPreviewOnlyConnected) && noteText && (
              <Caption
                size="smaller"
                color={isOAuthPreviewOnlyConnected ? "warning" : undefined}
                sx={{
                  lineHeight: 1.4
                }}
              >
                {noteText}
              </Caption>
            )}
          </FlexColumn>
        </FlexRow>

        <FlexRow
          align="center"
          gap={SPACING.sm}
          wrap
          sx={{
            flexShrink: 0,
            justifyContent: { xs: "flex-start", sm: "flex-end" }
          }}
        >
          {meta.oauth && (
            <>
              {(!oauth.isConnected || oauthNeedsReauth) && !isCloudExcluded && (
                <EditorButton
                  density="compact"
                  variant="outlined"
                  color="inherit"
                  size="small"
                  startIcon={<LoginIcon />}
                  onClick={oauth.connect}
                  loading={oauth.isConnecting}
                  sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
                >
                  {oauth.isConnecting
                    ? t("i18n-cont-settings-01.apiKeys.connecting")
                    : oauthNeedsReauth
                      ? t("i18n-cont-settings-01.apiKeys.signInAgain", {
                          defaultValue: "Sign in again"
                        })
                      : isCodexOAuth
                        ? t("i18n-cont-settings-01.apiKeys.signInWithChatGpt", {
                            defaultValue: "Sign in with ChatGPT"
                          })
                        : t("i18n-cont-settings-01.apiKeys.signInWith", {
                            provider: meta.name
                          })}
                </EditorButton>
              )}
              {(oauth.isConnected || oauthNeedsReauth) && oauth.canDisconnect && (
                <EditorButton
                  density="compact"
                  variant="outlined"
                  color="inherit"
                  size="small"
                  startIcon={<LinkOffIcon />}
                  onClick={oauth.disconnect}
                  sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
                >
                  {t("i18n-cont-settings-01.apiKeys.disconnect")}
                </EditorButton>
              )}
            </>
          )}

          {meta.oauth && oauth.isConnecting && (
            <EditorButton
              density="compact"
              variant="outlined"
              color="inherit"
              size="small"
              onClick={oauth.cancelManual}
              sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
            >
              {t("common.cancel")}
            </EditorButton>
          )}

          {meta.oauthOnly ? null : hasKey ? (
            <EditorButton
              density="compact"
              variant="outlined"
              color="inherit"
              size="small"
              onClick={handleManage}
              sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
            >
              {t("i18n-cont-settings-01.apiKeys.manage")}
            </EditorButton>
          ) : (
            <EditorButton
              density="compact"
              variant="outlined"
              color="inherit"
              size="small"
              onClick={handleConnect}
              sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
            >
              {t("i18n-cont-settings-01.apiKeys.connect")}
            </EditorButton>
          )}
        </FlexRow>
      </FlexRow>

      {(isUnavailable || oauthNeedsReauth || Boolean(creditProviderId && creditText)) && (
        <FlexColumn
          gap={SPACING.xs}
          sx={{
            pl: {
              xs: SPACING.none,
              sm: `calc(${PROVIDER_ICON_CHIP_PX}px + ${getSpacingPx(SPACING.lg)})`
            }
          }}
        >
          {isUnavailable && (
            <Caption
              size="smaller"
              color="warning"
              sx={{
                lineHeight: 1.5,
                maxWidth: "56ch",
                overflowWrap: "anywhere"
              }}
            >
              {t(
                hasKey
                  ? "i18n-cont-settings-01.apiKeys.keyStoredUnavailable"
                  : "i18n-cont-settings-01.apiKeys.signedInUnavailable",
                { provider: meta.name }
              )}
            </Caption>
          )}
          {!isUnavailable && oauthNeedsReauth && (
            <Caption
              size="smaller"
              color="warning"
              sx={{
                lineHeight: 1.5,
                maxWidth: "56ch",
                overflowWrap: "anywhere"
              }}
            >
              {t("i18n-cont-settings-01.apiKeys.sessionExpired", {
                provider: meta.name,
                defaultValue:
                  "Your {{provider}} session expired. Sign in again or disconnect this account."
              })}
            </Caption>
          )}
          {creditProviderId && creditText && (
            <Caption
              size="smaller"
              color={
                credit?.state === "exhausted"
                  ? "error"
                  : credit?.state === "low"
                    ? "warning"
                    : "secondary"
              }
              sx={{
                lineHeight: 1.5,
                maxWidth: "56ch",
                overflowWrap: "anywhere"
              }}
            >
              {creditText}
            </Caption>
          )}
        </FlexColumn>
      )}
      <OAuthCallbackAddress url={oauth.callbackUrl} />
      <OAuthManualCompletionDialog
        prompt={oauth.manualPrompt}
        label={oauth.label}
        isSubmitting={oauth.isSubmittingManual}
        onSubmit={oauth.submitManualCode}
        onCancel={oauth.cancelManual}
      />
    </FlexColumn>
  );
});

/**
 * Query OAuth connection state for cloud-excluded non-local OAuth providers so
 * `APIKeysTabContent` can include visible disconnect-only cards in search and
 * empty-state calculations when mounted standalone without `SettingsMenu`.
 */
const useConnectedCloudExcludedOAuthProviders = (
  enabled: boolean
): readonly CloudExcludedOAuthMeta[] => {
  const runway = useOAuthConnection(enabled ? "runway" : null);
  const pika = useOAuthConnection(enabled ? "pika" : null);
  const suno = useOAuthConnection(enabled ? "suno" : null);
  const runwayPresent = runway.isConnected || Boolean(runway.needsReauth);
  const pikaPresent = pika.isConnected || Boolean(pika.needsReauth);
  const sunoPresent = suno.isConnected || Boolean(suno.needsReauth);
  return useMemo(() => {
    if (!enabled) return [];
    const connectedByOAuth: Partial<Record<OAuthProvider, boolean>> = {
      runway: runwayPresent,
      pika: pikaPresent,
      suno: sunoPresent
    };
    return CLOUD_EXCLUDED_OAUTH_META.filter(
      (meta) => connectedByOAuth[meta.oauth] === true
    );
  }, [enabled, runwayPresent, pikaPresent, sunoPresent]);
};

/* ------------------------------------------------------------------ */
//  Section title with count
/* ------------------------------------------------------------------ */

const SectionTitle = memo(function SectionTitle({
  title,
  count
}: {
  title: string;
  count?: number;
}) {
  return (
    <SectionHeader
      title={title}
      titleComponent="h3"
      size="medium"
      count={count}
      sx={{ justifyContent: "flex-start", py: SPACING.none, mb: SPACING.lg }}
    />
  );
});

/* ------------------------------------------------------------------ */
//  Constants
/* ------------------------------------------------------------------ */

const PROVIDER_ICON_CHIP_PX = 36;
const PROVIDER_ICON_GLYPH_PX = 20;
const STATUS_DOT_PX = 6;

// Web search keys live under Integrations > Search provider, so this tab
// lists only what makes something. GPU rental (compute) folds into the
// collapsed "Services and advanced" group.
const SECTION_ORDER = ["popular", "language", "media", "gateways", "advanced"] as const;
type ListedSection = (typeof SECTION_ORDER)[number];
const listedSection = (section: ProviderMeta["section"]): ListedSection | null =>
  section === "search" ? null : section === "compute" ? "advanced" : section;
/** Search words that find the ComfyUI-on-this-computer card. */
const LOCAL_COMFY_KEYWORDS = "comfyui comfy local server checkpoints";
/** Search words that find the Chrome-extension providers row. */
const BROWSER_EXTENSION_KEYWORDS = [
  "chrome extension",
  "browser extension",
  "chatgpt",
  "gemini",
  "google flow",
  "suno"
];
const SECTION_TITLE_KEYS = {
  popular: "popular",
  language: "languageModels",
  media: "mediaGeneration",
  gateways: "gatewaysAndHubs",
  advanced: "servicesAndAdvanced"
} as const;

/* ------------------------------------------------------------------ */
//  Local models and defaults (review F1)
/* ------------------------------------------------------------------ */

/** "ComfyUI on this computer" as one row of the media list. */
const LocalComfyRow = memo(function LocalComfyRow() {
  const theme = useTheme();
  return (
    <Box
      sx={{
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        "&:last-child": { borderBottom: 0 }
      }}
    >
      <LocalComfyConnect />
    </Box>
  );
});

/**
 * Models that run on this computer: the local model manager and the
 * addresses of local model servers, which used to sit under More and under
 * Integrations.
 */
const OnThisComputerSection = memo(function OnThisComputerSection({
  search
}: {
  search: string;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  // The cloud has no model caches to fill (see LOCAL_ONLY_PAGES in PageSurface).
  const showLocalModels =
    !isCloudProfile() && matchesAnyKeywords([LOCAL_MODELS_KEYWORDS], search);
  const showBrowserExtension =
    (isLocalhost || isElectron) &&
    !isCloudProfile() &&
    matchesAnyKeywords(BROWSER_EXTENSION_KEYWORDS, search);
  const { status: extensionStatus, isLoading: extensionLoading } =
    useExtensionStatus(showBrowserExtension);
  const extensionConnected = extensionStatus?.connected ?? false;
  const handleOpen = useCallback(() => openPageTab("models"), []);
  return (
    <FlexColumn gap={SPACING.xl}>
      {(showLocalModels || showBrowserExtension) && (
        <div className="settings-section">
          <Text
            component="h2"
            size="big"
            id="on-this-computer"
            className="settings-heading"
          >
            {t("i18n-cont-settings-01.apiKeys.sections.onThisComputer")}
          </Text>
          <Text className="description" sx={{ mb: SPACING.xl }}>
            {t(
              "i18n-cont-settings-01.apiKeys.onThisComputerHelp",
              "Run models on your own hardware or use your signed-in Chrome tabs without paying for API keys."
            )}
          </Text>
          <FlexColumn
            sx={{
              border: `1px solid ${theme.vars.palette.divider}`,
              borderRadius: BORDER_RADIUS.lg,
              backgroundColor: theme.vars.palette.background.paper,
              overflow: "hidden"
            }}
          >
            {showLocalModels && (
              <FlexRow
                align="center"
                gap={SPACING.lg}
                wrap
                sx={{
                  padding: SPACING.xl,
                  borderBottom: showBrowserExtension
                    ? `1px solid ${theme.vars.palette.divider}`
                    : 0
                }}
              >
                <FlexColumn sx={{ flex: 1, minWidth: 0 }} gap={SPACING.micro}>
                  <Text>{t("i18n-cont-settings-01.apiKeys.localModels.title")}</Text>
                  <Caption size="small" sx={{ lineHeight: 1.5 }}>
                    {t("i18n-cont-settings-01.apiKeys.localModels.description")}
                  </Caption>
                </FlexColumn>
                <EditorButton
                  density="compact"
                  variant="outlined"
                  color="inherit"
                  size="small"
                  onClick={handleOpen}
                  sx={{ flexShrink: 0, whiteSpace: "nowrap" }}
                >
                  {t("i18n-cont-settings-01.apiKeys.localModels.open")}
                </EditorButton>
              </FlexRow>
            )}
            {showBrowserExtension && (
              <FlexRow
                align="center"
                gap={SPACING.lg}
                wrap
                sx={{ padding: SPACING.xl }}
              >
                <FlexColumn sx={{ flex: 1, minWidth: 0 }} gap={SPACING.micro}>
                  <FlexRow align="center" gap={SPACING.md} wrap>
                    <Text>
                      {t("screens4_6.settings.sidebar.items.browserExtension")}
                    </Text>
                    <FlexRow align="center" gap={SPACING.xs}>
                      <Box
                        aria-hidden
                        sx={{
                          width: STATUS_DOT_PX,
                          height: STATUS_DOT_PX,
                          borderRadius: BORDER_RADIUS.circle,
                          bgcolor: extensionConnected
                            ? "success.main"
                            : "text.disabled"
                        }}
                      />
                      <Caption size="small" color="secondary">
                        {extensionLoading
                          ? t("screens4_1.browserExtension.checking")
                          : extensionConnected
                            ? t("screens4_1.browserExtension.connected")
                            : t("screens4_1.browserExtension.notConnected")}
                      </Caption>
                    </FlexRow>
                  </FlexRow>
                  <Caption size="small" sx={{ lineHeight: 1.5 }}>
                    {t("i18n-next7.chromeExtension.intro")}
                  </Caption>
                  <Caption size="small" color="secondary">
                    ChatGPT · Gemini · Google Flow
                  </Caption>
                </FlexColumn>
                <EditorButton
                  density="compact"
                  variant="outlined"
                  color="inherit"
                  size="small"
                  startIcon={<ExtensionOutlinedIcon />}
                  onClick={openBrowserExtensionSettings}
                  sx={{ flexShrink: 0, whiteSpace: "nowrap" }}
                >
                  {extensionConnected
                    ? t("i18n-cont-settings-01.apiKeys.manage")
                    : t("i18n-next115.providerOnboarding.setUp")}
                </EditorButton>
              </FlexRow>
            )}
          </FlexColumn>
        </div>
      )}
      <RemoteSettingsMenu search={search} only={["local-model-servers"]} />
    </FlexColumn>
  );
});

/** The saved default for each model kind, folded until asked for. */
const DefaultModelsSection = memo(function DefaultModelsSection({
  search,
  activeAnchor
}: {
  search: string;
  activeAnchor?: string | null;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const configuredCount = useModelPreferencesStore(
    (state) => Object.keys(state.defaults).length
  );
  const [open, setOpen] = useState(activeAnchor === "default-models");

  useEffect(() => {
    if (activeAnchor === "default-models") {
      setOpen(true);
    }
  }, [activeAnchor]);

  if (!matchesAnyKeywords([DEFAULT_MODELS_KEYWORDS], search)) {
    return null;
  }

  return (
    <div className="settings-section">
      <Text
        component="h2"
        size="big"
        id="default-models"
        className="settings-heading"
      >
        {t("screens4_3.defaultModels.heading")}
      </Text>
      <Text className="description" sx={{ mb: SPACING.xl }}>
        {t(
          "screens4_3.defaultModels.sectionDescription",
          "Choose which model pre-fills new nodes for each task. Clear a default anytime to return to the app fallback."
        )}
      </Text>
      <Box
        sx={{
          border: `1px solid ${theme.vars.palette.divider}`,
          borderRadius: BORDER_RADIUS.lg,
          backgroundColor: theme.vars.palette.background.paper,
          px: SPACING.xl,
          py: SPACING.md
        }}
      >
        <CollapsibleSection
          title={
            <FlexRow align="center" gap={SPACING.md}>
              <Text size="small">
                {t(
                  "screens4_3.defaultModels.configureLabel",
                  "Choose default models"
                )}
              </Text>
              {configuredCount > 0 && (
                <Caption
                  size="smaller"
                  color="secondary"
                  sx={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {configuredCount}
                </Caption>
              )}
            </FlexRow>
          }
          open={open || search.length > 0 || activeAnchor === "default-models"}
          onToggle={setOpen}
        >
          <Box sx={{ pt: SPACING.lg, pb: SPACING.xs }}>
            <DefaultModelsMenu showHeading={false} showDescription={false} />
          </Box>
        </CollapsibleSection>
      </Box>
    </div>
  );
});

/* ------------------------------------------------------------------ */
//  Main content
/* ------------------------------------------------------------------ */

interface APIKeysTabContentProps {
  searchTerm?: string;
  activeAnchor?: string | null;
  /**
   * Render CustomProvidersSection inline. SettingsMenu passes `false` so
   * Custom endpoints sits inside the page's collapsed Advanced fold.
   */
  showCustomProviders?: boolean;
  /**
   * Connected profile-excluded provider keys supplied by `SettingsMenu` so
   * parent search and disconnect-card rendering share one subscription.
   */
  connectedExcludedProviderKeys?: readonly string[];
}

export const APIKeysTabContent = memo(function APIKeysTabContent({
  searchTerm = "",
  activeAnchor = null,
  showCustomProviders = true,
  connectedExcludedProviderKeys
}: APIKeysTabContentProps) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const secrets = useSecretsStore((state) => state.secrets);
  const safeSecrets = useMemo(() => secrets ?? [], [secrets]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSecret, setEditingSecret] = useState<SecretResponse | null>(null);
  const [formValue, setFormValue] = useState("");
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [rejectedKeyValue, setRejectedKeyValue] = useState<string | null>(null);
  const [savingSecret, setSavingSecret] = useState(false);
  const [testingDialogKey, setTestingDialogKey] = useState(false);
  const [dialogTestResult, setDialogTestResult] =
    useState<SecretValidation | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [secretToDelete, setSecretToDelete] = useState<SecretResponse | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [onePasswordOpen, setOnePasswordOpen] = useState(false);
  const [onePasswordLabel, setOnePasswordLabel] = useState<string | null>(null);
  const onePasswordStatus = useOnePasswordStatus(dialogOpen);

  const handleOnePasswordPick = useCallback((pick: OnePasswordPick) => {
    setFormValue(pick.reference);
    setOnePasswordLabel(pick.label);
    setFormError(null);
    setRejectedKeyValue(null);
  }, []);

  const addNotification = useNotificationStore((state) => state.addNotification);
  const updateSecret = useSecretsStore((state) => state.updateSecret);
  const validateSecret = useSecretsStore((state) => state.validateSecret);
  const deleteSecret = useSecretsStore((state) => state.deleteSecret);

  const lowerSearch = searchTerm.toLowerCase().trim();
  const isCloud = isCloudProfile();
  const standaloneCloudExcluded = useConnectedCloudExcludedOAuthProviders(
    isCloud && connectedExcludedProviderKeys === undefined
  );
  const connectedCloudExcluded = useMemo(() => {
    if (!isCloud) return [];
    if (connectedExcludedProviderKeys !== undefined) {
      return CLOUD_EXCLUDED_OAUTH_META.filter((meta) =>
        connectedExcludedProviderKeys.includes(meta.key)
      );
    }
    return standaloneCloudExcluded;
  }, [isCloud, connectedExcludedProviderKeys, standaloneCloudExcluded]);
  const matchingCloudExcluded = useMemo(
    () =>
      connectedCloudExcluded.filter((meta) =>
        providerMatchesSearch(meta, lowerSearch)
      ),
    [connectedCloudExcluded, lowerSearch]
  );

  const configuredKeys = useMemo(
    // The server also returns unconfigured placeholders for every known key.
    () => new Set(safeSecrets.filter((s) => s.is_configured).map((s) => s.key)),
    [safeSecrets]
  );

  // Match providers that should be displayed (excluding child fields of multi-field providers)
  const matchedProviders = useMemo(() => {
    const results: { secret: SecretResponse; meta: ProviderMeta }[] = [];
    const processed = new Set<string>();

    for (const secret of safeSecrets) {
      // For multi-field providers, only process the parent
      const meta = getParentProviderMeta(secret.key);
      if (
        !meta ||
        processed.has(meta.key) ||
        !isProviderAvailable(meta) ||
        listedSection(meta.section) === null
      ) {
        continue;
      }

      // If it's a multi-field provider, create a synthetic secret that represents all fields
      if (meta.fields) {
        const isConfigured = areAllFieldsConfigured(meta, configuredKeys);
        if (providerMatchesSearch(meta, lowerSearch)) {
          results.push({
            secret: {
              key: meta.key,
              is_configured: isConfigured,
              description: meta.description,
              user_id: null,
              created_at: null,
              updated_at: null
            } as SecretResponse,
            meta
          });
          processed.add(meta.key);
        }
      } else {
        // Single-field provider
        if (providerMatchesSearch(meta, lowerSearch)) {
          results.push({ secret, meta });
          processed.add(meta.key);
        }
      }
    }

    return results;
  }, [safeSecrets, lowerSearch, configuredKeys]);

  // Connected providers float to their own section at the top.
  const connected = useMemo(
    () => matchedProviders.filter((p) => p.secret.is_configured),
    [matchedProviders]
  );

  // Unconfigured providers from our meta list that aren't in secrets. The
  // server's placeholder rows are already in `matchedProviders`, so skip those
  // or each one is listed twice.
  const unconfiguredMeta = useMemo(() => {
    const listed = new Set(matchedProviders.map((p) => p.meta.key));
    return PROVIDER_META.filter(
      (p) =>
        isProviderAvailable(p) &&
        listedSection(p.section) !== null &&
        !listed.has(p.key) &&
        !areAllFieldsConfigured(p, configuredKeys) &&
        providerMatchesSearch(p, lowerSearch)
    );
  }, [configuredKeys, lowerSearch, matchedProviders]);

  const unconfiguredBySection = useMemo(() => {
    const groups: Record<ListedSection, ProviderMeta[]> = {
      popular: [],
      language: [],
      media: [],
      gateways: [],
      advanced: []
    };
    for (const meta of unconfiguredMeta) {
      const section = listedSection(meta.section);
      if (section) groups[section].push(meta);
    }
    return groups;
  }, [unconfiguredMeta]);

  const configuredBySection = useMemo(() => {
    const groups: Record<ListedSection, Array<{ secret: SecretResponse; meta: ProviderMeta }>> = {
      popular: [],
      language: [],
      media: [],
      gateways: [],
      advanced: []
    };
    for (const item of matchedProviders.filter((p) => !p.secret.is_configured)) {
      const section = listedSection(item.meta.section);
      if (section) groups[section].push(item);
    }
    return groups;
  }, [matchedProviders]);

  const handleConnect = useCallback((secret: SecretResponse) => {
    const meta = getParentProviderMeta(secret.key);
    setEditingSecret(secret);
    setFormValue("");
    setOnePasswordLabel(null);
    setFormError(null);
    setRejectedKeyValue(null);
    setDialogTestResult(null);
    if (meta?.fields) {
      setFormValues({});
    }
    setDialogOpen(true);
  }, []);

  const handleManage = useCallback((secret: SecretResponse) => {
    const meta = getParentProviderMeta(secret.key);
    setEditingSecret(secret);
    setFormValue("");
    setOnePasswordLabel(null);
    setFormError(null);
    setRejectedKeyValue(null);
    setDialogTestResult(null);
    if (meta?.fields) {
      setFormValues({});
    }
    setDialogOpen(true);
  }, []);

  const handleDelete = useCallback((secret: SecretResponse) => {
    setSecretToDelete(secret);
    setDeleteDialogOpen(true);
  }, []);

  const handleDialogTest = useCallback(async () => {
    if (!editingSecret || testingDialogKey) return;
    setTestingDialogKey(true);
    setDialogTestResult(null);
    try {
      const result = await validateSecret(editingSecret.key);
      setDialogTestResult(result);
    } finally {
      setTestingDialogKey(false);
    }
  }, [editingSecret, testingDialogKey, validateSecret]);

  const handleDialogRemove = useCallback(() => {
    if (!editingSecret) return;
    const target = editingSecret;
    setDialogOpen(false);
    setEditingSecret(null);
    setFormValue("");
    setFormValues({});
    setFormError(null);
    setRejectedKeyValue(null);
    setOnePasswordLabel(null);
    setDialogTestResult(null);
    handleDelete(target);
  }, [editingSecret, handleDelete]);

  const handleSave = useCallback(async () => {
    if (!editingSecret || savingSecret) return;

    const meta = getParentProviderMeta(editingSecret.key);

    setSavingSecret(true);
    let accountNote: string | null = null;
    let regionNote: string | null = null;
    try {
      if (meta?.fields) {
        // Multi-field provider: update all fields
        const combinedValues = meta.combinedCredential?.parse(formValue);
        if (meta.combinedCredential && !combinedValues) {
          setFormError(meta.combinedCredential.errorMessage);
          return;
        }
        if (
          !combinedValues &&
          !requiredFields(meta).every((f) => formValues[f.key]?.trim())
        ) {
          setFormError(t("i18n-cont-settings-01.apiKeys.allFieldsRequired"));
          return;
        }
        for (const field of meta.fields) {
          const value = (
            combinedValues?.[field.key] ??
            formValues[field.key] ??
            ""
          ).trim();
          // An empty optional field stays unset rather than stored as "".
          if (field.optional && !value) continue;
          await updateSecret(field.key, value);
        }
      } else {
        // Single-field provider
        const trimmed = formValue.trim();
        if (!trimmed) {
          setFormError(t("i18n-cont-settings-01.apiKeys.secretRequired"));
          return;
        }
        if (rejectedKeyValue !== trimmed) {
          const validation = await validateSecret(editingSecret.key, trimmed);
          if (validation.status === "invalid") {
            setRejectedKeyValue(trimmed);
            setFormError(t("i18n-next33.provider.keyRejected"));
            return;
          }
          accountNote = accountWarning(validation);
          if (validation.region) {
            regionNote = t("i18n-next33.provider.regionSwitched", {
              provider: meta?.name ?? editingSecret.key
            });
          }
        }
        await updateSecret(editingSecret.key, trimmed);
      }
      noteProviderKeySaved(editingSecret.key, "settings");

      // A key that works on an empty account is saved, and the user hears
      // now that the first call would fail, not from a failed run.
      addNotification({
        type: accountNote ? "warning" : "success",
        content:
          accountNote ??
          regionNote ??
          t("i18n-cont-settings-01.apiKeys.apiKeyUpdated", { provider: meta?.name || editingSecret.key }),
        alert: true
      });
      setDialogOpen(false);
      setEditingSecret(null);
      setFormValue("");
      setFormValues({});
      setRejectedKeyValue(null);
    } catch (err) {
      addNotification({
        type: "error",
        content: t("i18n-cont-settings-01.apiKeys.updateSecretError", { error: err instanceof Error ? err.message : String(err) }),
        dismissable: true
      });
    } finally {
      setSavingSecret(false);
    }
  }, [editingSecret, savingSecret, formValue, formValues, rejectedKeyValue, validateSecret, updateSecret, addNotification, t]);

  const confirmDelete = useCallback(async () => {
    if (!secretToDelete) return;
    try {
      const meta = getParentProviderMeta(secretToDelete.key);
      if (meta?.fields) {
        // Multi-field provider: delete all fields
        // Only stored fields exist server-side; deleting the rest is NOT_FOUND.
        for (const field of meta.fields) {
          if (configuredKeys.has(field.key)) {
            await deleteSecret(field.key);
          }
        }
      } else {
        // Single-field provider
        await deleteSecret(secretToDelete.key);
      }
      addNotification({
        type: "success",
        content: t("i18n-cont-settings-01.apiKeys.apiKeyDeleted", { provider: meta?.name || secretToDelete.key }),
        alert: true
      });
    } catch (err) {
      addNotification({
        type: "error",
        content: t("i18n-cont-settings-01.apiKeys.deleteSecretError", { error: err instanceof Error ? err.message : String(err) }),
        dismissable: true
      });
    }
    setDeleteDialogOpen(false);
    setSecretToDelete(null);
  }, [secretToDelete, deleteSecret, addNotification, configuredKeys, t]);

  const handleCloseDialog = useCallback(() => {
    setDialogOpen(false);
    setEditingSecret(null);
    setFormValue("");
    setFormValues({});
    setFormError(null);
    setRejectedKeyValue(null);
    setOnePasswordLabel(null);
    setDialogTestResult(null);
  }, []);

  const handleCloseDelete = useCallback(() => {
    setDeleteDialogOpen(false);
    setSecretToDelete(null);
  }, []);

  // Force advanced section open while searching
  const forceAdvancedOpen = lowerSearch.length > 0;
  // The cloud runs Comfy workflows on Comfy Cloud only: a ComfyUI address
  // there would point the server at a host of the user's choosing.
  const showLocalComfy =
    !isCloudProfile() &&
    (!lowerSearch || LOCAL_COMFY_KEYWORDS.includes(lowerSearch));
  const showLocalModelsMatch =
    !isCloudProfile() && matchesAnyKeywords([LOCAL_MODELS_KEYWORDS], lowerSearch);
  const showBrowserExtensionMatch =
    (isLocalhost || isElectron) &&
    !isCloudProfile() &&
    matchesAnyKeywords(BROWSER_EXTENSION_KEYWORDS, lowerSearch);
  const showDefaultModelsMatch = matchesAnyKeywords(
    [DEFAULT_MODELS_KEYWORDS],
    lowerSearch
  );
  const showCustomProvidersMatch = matchesAnyKeywords(
    [CUSTOM_PROVIDERS_KEYWORDS],
    lowerSearch
  );

  const hasCatalogMatches = useMemo(() => {
    if (showLocalComfy) return true;
    for (const sectionKey of SECTION_ORDER) {
      const configured = configuredBySection[sectionKey] || [];
      const unconfigured = unconfiguredBySection[sectionKey] || [];
      if (configured.length > 0 || unconfigured.length > 0) return true;
    }
    return false;
  }, [configuredBySection, showLocalComfy, unconfiguredBySection]);

  const hasContent =
    connected.length > 0 ||
    matchingCloudExcluded.length > 0 ||
    hasCatalogMatches ||
    showLocalModelsMatch ||
    showBrowserExtensionMatch ||
    showDefaultModelsMatch ||
    showCustomProvidersMatch;

  return (
    <FlexColumn gap={SPACING.xl}>
      {/* Google Workspace has no API key — access rides on the Google login.
          Renders nothing when the backend does not offer the integration. */}
      <GoogleWorkspaceCard />

      {matchingCloudExcluded.map((meta) => (
        <Card
          key={meta.key}
          variant="outlined"
          padding="none"
          radius="lg"
          sx={{ overflow: "hidden" }}
        >
          <ProviderCard
            secret={
              {
                key: meta.key,
                is_configured: false,
                description: meta.description,
                user_id: null,
                created_at: null,
                updated_at: null
              } as SecretResponse
            }
            meta={meta}
            onConnect={handleConnect}
            onManage={handleManage}
            onDelete={handleDelete}
          />
        </Card>
      ))}

      {!hasContent && lowerSearch && (
        <EmptyState
          variant="no-results"
          title={t("i18n-cont-settings-01.apiKeys.noProvidersFound")}
          description={t("i18n-cont-settings-01.apiKeys.noProvidersMatch", { searchTerm })}
        />
      )}

      {connected.length > 0 && (
        <div className="settings-section">
          <Text
            component="h2"
            size="big"
            id="connected-providers"
            className="settings-heading"
          >
            {t("i18n-cont-settings-01.apiKeys.connectedProviders")}
            <Caption
              component="span"
              size="smaller"
              color="secondary"
              sx={{
                ml: SPACING.md,
                fontVariantNumeric: "tabular-nums"
              }}
            >
              {connected.length}
            </Caption>
          </Text>
          <FlexColumn
            sx={{
              border: `1px solid ${theme.vars.palette.divider}`,
              borderRadius: BORDER_RADIUS.lg,
              backgroundColor: theme.vars.palette.background.paper,
              overflow: "hidden"
            }}
          >
            {connected.map(({ secret, meta }) => (
              <ProviderCard
                key={meta.key}
                secret={secret}
                meta={meta}
                onConnect={handleConnect}
                onManage={handleManage}
                onDelete={handleDelete}
              />
            ))}
          </FlexColumn>
        </div>
      )}

      <DefaultModelsSection search={lowerSearch} activeAnchor={activeAnchor} />

      <OnThisComputerSection search={lowerSearch} />

      {hasCatalogMatches && (
        <div className="settings-section">
          <Text
            component="h2"
            size="big"
            id="provider-catalog"
            className="settings-heading"
          >
            {t(
              "screens4_6.settings.sidebar.items.providerCatalog",
              "Provider catalog"
            )}
          </Text>
          <Text className="description" sx={{ mb: SPACING.xl }}>
            {t(
              "i18n-cont-settings-01.apiKeys.providerCatalogHelp",
              "Connect cloud providers with an API key or account sign-in. Keys are encrypted and never saved inside workflow files."
            )}
          </Text>
          <FlexColumn gap={SPACING.xxl}>
            <McpOAuthPresetCards
              plainLanguage
              generationOnly
              searchTerm={lowerSearch}
              heading={
                <SectionTitle
                  title={t("externalMcpOAuth.accountConnectionsHeading", {
                    defaultValue: "Account sign-ins"
                  })}
                />
              }
            />
            {SECTION_ORDER.map((sectionKey) => {
              const configured = configuredBySection[sectionKey] || [];
              const unconfigured = unconfiguredBySection[sectionKey] || [];
              const allInSection = [
                ...configured,
                ...unconfigured.map((meta) => ({
                  secret: {
                    key: meta.key,
                    is_configured: false,
                    description: meta.description,
                    user_id: null,
                    created_at: null,
                    updated_at: null
                  } as SecretResponse,
                  meta
                }))
              ];

              // "ComfyUI on this computer" sits beside Comfy Cloud (study-18-I1).
              const withLocalComfy = sectionKey === "media" && showLocalComfy;
              const isAdvanced = sectionKey === "advanced";

              if (allInSection.length === 0 && !withLocalComfy) {
                return null;
              }

              const comfyCloudIndex = allInSection.findIndex(
                ({ meta }) => meta.key === "COMFY_API_KEY"
              );
              const localComfyAt = comfyCloudIndex >= 0 ? comfyCloudIndex + 1 : 0;
              const renderRows = () =>
                allInSection.flatMap(({ secret, meta }, index) => {
                  const card = (
                    <ProviderCard
                      key={meta.key}
                      secret={secret}
                      meta={meta}
                      onConnect={handleConnect}
                      onManage={handleManage}
                      onDelete={handleDelete}
                    />
                  );
                  return withLocalComfy && index === localComfyAt - 1
                    ? [card, <LocalComfyRow key="local-comfy" />]
                    : [card];
                });

              const sectionTitle = t(`i18n-cont-settings-01.apiKeys.sections.${SECTION_TITLE_KEYS[sectionKey]}`);

              if (isAdvanced) {
                return (
                  <CollapsibleSection
                    key={sectionKey}
                    title={
                      <SectionTitle
                        title={sectionTitle}
                        count={allInSection.length}
                      />
                    }
                    open={forceAdvancedOpen || advancedOpen}
                    onToggle={setAdvancedOpen}
                  >
                    <FlexColumn
                      sx={{
                        border: `1px solid ${theme.vars.palette.divider}`,
                        borderRadius: BORDER_RADIUS.lg,
                        backgroundColor: theme.vars.palette.background.paper,
                        overflow: "hidden"
                      }}
                    >
                      {renderRows()}
                    </FlexColumn>
                  </CollapsibleSection>
                );
              }

              return (
                <div key={sectionKey}>
                  <SectionTitle
                    title={sectionTitle}
                    count={allInSection.length}
                  />
                  <FlexColumn
                    sx={{
                      border: `1px solid ${theme.vars.palette.divider}`,
                      borderRadius: BORDER_RADIUS.lg,
                      backgroundColor: theme.vars.palette.background.paper,
                      overflow: "hidden"
                    }}
                  >
                    {withLocalComfy && localComfyAt === 0 && (
                      <LocalComfyRow />
                    )}
                    {renderRows()}
                  </FlexColumn>
                </div>
              );
            })}
          </FlexColumn>
        </div>
      )}

      {showCustomProviders && <CustomProvidersSection searchTerm={lowerSearch} />}

      {/* Edit / Connect dialog */}
      {editingSecret &&
        (() => {
          const meta = getParentProviderMeta(editingSecret.key);
          const isMultiField = !!meta?.fields && meta.fields.length > 0;
          const allFieldsFilled =
            meta?.combinedCredential
              ? formValue.trim()
              : isMultiField && meta
              ? requiredFields(meta).every((f) => formValues[f.key]?.trim())
              : formValue.trim();
          const isRejectedSingleKey =
            !meta?.fields &&
            rejectedKeyValue !== null &&
            rejectedKeyValue === formValue.trim();

          return (
            <Dialog
              open={dialogOpen}
              onClose={handleCloseDialog}
              fullWidth
              title={`${t(editingSecret?.is_configured ? "i18n-cont-settings-01.apiKeys.update" : "i18n-cont-settings-01.apiKeys.connect")} ${
                meta?.name || editingSecret.key
              }`}
              onConfirm={handleSave}
              confirmText={
                isRejectedSingleKey
                  ? t("i18n-next33.provider.saveAnyway")
                  : t(editingSecret?.is_configured ? "i18n-cont-settings-01.apiKeys.update" : "i18n-cont-settings-01.apiKeys.connect")
              }
              isLoading={savingSecret}
              confirmDisabled={!allFieldsFilled || savingSecret}
            >
              <FlexColumn gap={SPACING.lg}>
                {editingSecret.is_configured && editingSecret.updated_at && (
                  <Caption size="smaller" color="secondary">
                    {t("i18n-cont-settings-01.apiKeys.updated", {
                      date: new Intl.DateTimeFormat(i18n.language).format(
                        new Date(editingSecret.updated_at)
                      )
                    })}
                  </Caption>
                )}
                {meta?.combinedCredential ? (
                  <TextInput
                    label={meta.combinedCredential.label}
                    type="password"
                    value={formValue}
                    onChange={(e) => {
                      setFormValue(e.target.value);
                      setFormError(null);
                    }}
                    fullWidth
                    placeholder={meta.combinedCredential.placeholder}
                    autoFocus
                    variant="outlined"
                    size="small"
                    helperText={t("i18n-cont-settings-01.apiKeys.higgsfieldCredentialHelp")}
                    errorMessage={formError ?? undefined}
                  />
                ) : isMultiField ? (
                  <>
                    {meta?.fields?.map((field, index, fields) => (
                      <TextInput
                        key={field.key}
                        label={field.label}
                        type={field.secret ? "password" : "text"}
                        value={formValues[field.key] || ""}
                        onChange={(e) => {
                          setFormValues((prev) => ({
                            ...prev,
                            [field.key]: e.target.value
                          }));
                          setFormError(null);
                        }}
                        fullWidth
                        placeholder={t("i18n-cont-settings-01.apiKeys.fieldPlaceholder", { label: field.label.toLowerCase() })}
                        autoFocus={field.key === meta.fields?.[0]?.key}
                        variant="outlined"
                        size="small"
                        helperText={
                          index === fields.length - 1
                            ? t("i18n-cont-settings-01.apiKeys.multiFieldHelp")
                            : undefined
                        }
                        errorMessage={
                          formError && !field.optional && !formValues[field.key]
                            ? formError
                            : undefined
                        }
                      />
                    ))}
                  </>
                ) : (
                  <FlexColumn gap={SPACING.sm}>
                    <TextInput
                      label={t("i18n-cont-settings-01.apiKeys.apiKey")}
                      // A 1Password reference is not a secret, so it stays readable.
                      type={formValue.startsWith("op://") ? "text" : "password"}
                      value={formValue}
                      onChange={(e) => {
                        setFormValue(e.target.value);
                        setOnePasswordLabel(null);
                        setFormError(null);
                        setRejectedKeyValue(null);
                      }}
                      fullWidth
                      placeholder={t("i18n-cont-settings-01.apiKeys.apiKeyPlaceholder")}
                      autoFocus
                      variant="outlined"
                      size="small"
                      helperText={
                        onePasswordLabel
                          ? t("onePassword.pickedHelp", { path: onePasswordLabel })
                          : t("i18n-cont-settings-01.apiKeys.apiKeyHelp")
                      }
                      errorMessage={formError ?? undefined}
                    />
                    {onePasswordStatus.data?.available && (
                      <FlexRow justify="flex-start">
                        <EditorButton
                          density="compact"
                          variant="text"
                          color="inherit"
                          size="small"
                          onClick={() => setOnePasswordOpen(true)}
                        >
                          {t("onePassword.useOnePassword")}
                        </EditorButton>
                      </FlexRow>
                    )}
                  </FlexColumn>
                )}
                {meta?.docsUrl && (
                  <FlexRow justify="flex-start">
                    <EditorButton
                      density="compact"
                      variant="text"
                      color="inherit"
                      size="small"
                      endIcon={<OpenInNewIcon />}
                      onClick={() =>
                        window.open(meta.docsUrl, "_blank", "noopener,noreferrer")
                      }
                    >
                      {t("i18n-next33.provider.getKey", { provider: meta.name })}
                    </EditorButton>
                  </FlexRow>
                )}
                {editingSecret.is_configured && (
                  <FlexColumn
                    gap={SPACING.sm}
                    sx={{
                      pt: SPACING.md,
                      borderTop: `1px solid ${theme.vars.palette.divider}`
                    }}
                  >
                    <FlexRow
                      align="center"
                      justify="space-between"
                      gap={SPACING.sm}
                      wrap
                    >
                      <EditorButton
                        density="compact"
                        variant="outlined"
                        color="inherit"
                        size="small"
                        onClick={handleDialogTest}
                        loading={testingDialogKey}
                      >
                        {testingDialogKey
                          ? t("i18n-cont-settings-01.apiKeys.testing")
                          : t("i18n-cont-settings-01.apiKeys.testConnection", {
                              defaultValue: "Test connection"
                            })}
                      </EditorButton>
                      <EditorButton
                        density="compact"
                        variant="outlined"
                        color="error"
                        size="small"
                        startIcon={<DeleteIcon />}
                        onClick={handleDialogRemove}
                      >
                        {t("i18n-cont-settings-01.apiKeys.removeKey", {
                          defaultValue: "Remove key"
                        })}
                      </EditorButton>
                    </FlexRow>
                    {dialogTestResult && (
                      <Caption
                        size="smaller"
                        color={
                          accountWarning(dialogTestResult)
                            ? "warning"
                            : dialogTestResult.status === "valid"
                              ? "success"
                              : dialogTestResult.status === "invalid"
                                ? "error"
                                : undefined
                        }
                        sx={{ lineHeight: 1.5, overflowWrap: "anywhere" }}
                      >
                        {dialogTestResult.message}
                      </Caption>
                    )}
                  </FlexColumn>
                )}
              </FlexColumn>
            </Dialog>
          );
        })()}

      {/* Delete confirmation */}
      <OnePasswordPicker
        open={onePasswordOpen}
        onClose={() => setOnePasswordOpen(false)}
        onPick={handleOnePasswordPick}
      />
      <ConfirmDialog
        open={deleteDialogOpen}
        onClose={handleCloseDelete}
        onConfirm={confirmDelete}
        title={t("i18n-cont-settings-01.apiKeys.deleteApiKeyTitle")}
        content={t("i18n-cont-settings-01.apiKeys.deleteApiKeyConfirmation", { provider: secretToDelete ? getParentProviderMeta(secretToDelete.key)?.name || secretToDelete.key : "" })}
        confirmText={t("i18n-cont-settings-01.apiKeys.delete")}
        cancelText={t("i18n-cont-settings-01.apiKeys.cancel")}
        destructive
      />
    </FlexColumn>
  );
});

/* ------------------------------------------------------------------ */
//  Security notice (rendered in left sidebar footer)
/* ------------------------------------------------------------------ */

export const SecurityNotice = memo(function SecurityNotice() {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <Card
      variant="outlined"
      padding="normal"
      sx={{
        borderRadius: BORDER_RADIUS.lg,
        border: `1px solid ${theme.vars.palette.divider}`,
        backgroundColor: `rgba(${theme.vars.palette.success.mainChannel} / 0.06)`
      }}
    >
      <FlexRow align="flex-start" gap={SPACING.xs}>
        <ShieldIcon
          sx={{
            fontSize: "1.2em",
            color: theme.vars.palette.success.main,
            marginTop: theme.spacing(SPACING.micro),
            flexShrink: 0
          }}
        />
        <FlexColumn sx={{ minWidth: 0 }}>
          <Text size="small">{t("i18n-cont-settings-01.apiKeys.secretsSafe")}</Text>
          <Caption
            size="smaller"
            sx={{ lineHeight: 1.4, marginTop: theme.spacing(SPACING.micro) }}
          >
            {t("i18n-cont-settings-01.apiKeys.secretsSafeDescription")}
          </Caption>
          <EditorButton
            density="compact"
            variant="text"
            color="inherit"
            size="small"
            endIcon={<OpenInNewIcon />}
            onClick={() =>
              window.open(
                "https://github.com/nodetool-ai/nodetool/blob/main/docs/security.md",
                "_blank",
                "noopener,noreferrer"
              )
            }
            sx={{ alignSelf: "flex-start", marginTop: theme.spacing(SPACING.xs) }}
          >
          {t("i18n-cont-settings-01.apiKeys.learnMore")}
          </EditorButton>
        </FlexColumn>
      </FlexRow>
    </Card>
  );
});
