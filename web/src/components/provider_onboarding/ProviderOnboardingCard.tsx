/** @jsxImportSource @emotion/react */
import { memo, useCallback, useEffect, useState, useId } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import LoginIcon from "@mui/icons-material/Login";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import KeyRoundedIcon from "@mui/icons-material/KeyRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";

import {
  AlertBanner,
  Box,
  Caption,
  Card,
  EditorButton,
  FlexColumn,
  FlexRow,
  Text,
  TextInput,
  BORDER_RADIUS,
  MOTION,
  SPACING,
  reducedMotion
} from "../ui_primitives";
import { useOAuthConnection } from "../../hooks/useOAuthConnection";
import { OAuthCallbackAddress } from "../oauth/OAuthCallbackAddress";
import { OAuthManualCompletionDialog } from "../oauth/OAuthManualCompletionDialog";
import useSecretsStore from "../../stores/SecretsStore";
import { accountWarning, type SecretValidation } from "../../stores/SecretsStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import type { OnboardingProvider, OnboardingSignIn } from "./providerOnboardingCatalog";

type StoredCredentialStatus = "configured" | "verified" | "unavailable" | "rejected";

const statusColor: Record<StoredCredentialStatus, "secondary" | "success" | "warning" | "error"> = {
  configured: "secondary",
  verified: "success",
  unavailable: "warning",
  rejected: "error"
};

const statusTranslationKey: Record<StoredCredentialStatus, string> = {
  configured: "configured",
  verified: "verified",
  unavailable: "unavailable",
  rejected: "rejected"
};

const statusFromValidation = (
  result: SecretValidation
): StoredCredentialStatus => {
  switch (result.status) {
    case "valid":
      return "verified";
    case "invalid":
      return "rejected";
    case "unverifiable":
      return "unavailable";
  }
};

interface ProviderOnboardingCardProps {
  provider: OnboardingProvider;
  /** Already has a stored API key for this provider. */
  configured: boolean;
  /** Start expanded (e.g. the provider a per-node warning pointed at). */
  defaultExpanded?: boolean;
  /**
   * Opens the provider's Settings card, for credentials the inline key field
   * cannot hold (`provider.setupInSettings`).
   */
  onOpenSettings?: () => void;
  /**
   * A subscription sign-in offered next to the API key, such as ChatGPT on
   * the OpenAI row. Omitted when the current step needs something the
   * subscription cannot make.
   */
  signIn?: OnboardingSignIn;
}

/**
 * One provider in the onboarding dialog. OAuth providers get a one-click
 * "Sign in" button; every provider can also expand an inline API-key field so
 * the user connects without leaving the flow. Reuses the same OAuth hook and
 * secrets store as the full Settings page.
 */
const ProviderOnboardingCard: React.FC<ProviderOnboardingCardProps> = ({
  provider,
  configured,
  defaultExpanded = false,
  onOpenSettings,
  signIn
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const keyFieldId = useId();
  const oauthProvider = provider.oauth ?? signIn?.oauth ?? null;
  const oauth = useOAuthConnection(oauthProvider);
  const updateSecret = useSecretsStore((s) => s.updateSecret);
  const validateSecret = useSecretsStore((s) => s.validateSecret);
  const addNotification = useNotificationStore((s) => s.addNotification);

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [keyValue, setKeyValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [storedCredentialStatus, setStoredCredentialStatus] =
    useState<StoredCredentialStatus | null>(() =>
      configured ? "configured" : null
    );
  // Set when the provider rejected the key. The field keeps its value and the
  // user can either fix it or save it anyway.
  const [rejected, setRejected] = useState<string | null>(null);

  // `CLAUDE_SUBSCRIPTION` is a display id for OAuth and is never a stored key.
  const hasStoredKey =
    !provider.oauthOnly && (configured || storedCredentialStatus !== null);
  const isConnected = hasStoredKey || oauth.isConnected;

  // Once the OAuth popup completes, collapse the inline key field — the card
  // flips to its connected state on its own.
  useEffect(() => {
    if (!provider.oauthOnly && configured && storedCredentialStatus === null) {
      setStoredCredentialStatus("configured");
    }
    if (isConnected) {
      setExpanded(false);
    }
  }, [configured, isConnected, provider.oauthOnly, storedCredentialStatus]);

  const persistKey = useCallback(
    async (
      value: string,
      status: StoredCredentialStatus,
      notificationDetail: string | null,
      /** The server's note on credit or quota for a key that works. */
      accountNote: string | null = null
    ) => {
      await updateSecret(provider.secretKey, value);
      setKeyValue("");
      setRejected(null);
      setStatusDetail(accountNote ?? notificationDetail);
      setStoredCredentialStatus(status);
      setReplacing(false);
      setExpanded(false);
      addNotification({
        type: status === "verified" && !accountNote ? "success" : "warning",
        content: accountNote
          ? accountNote
          : status === "verified"
            ? notificationDetail ?? t("i18n-next33.provider.connected", { provider: provider.name })
            : t("i18n-next33.provider.keySaved", { provider: provider.name, status: t(`i18n-next33.provider.status.${statusTranslationKey[status]}`) }),
        alert: true
      });
    },
    [updateSecret, provider, addNotification, t]
  );

  /**
   * Probe the key before storing it, so a typo or a revoked key is caught here
   * instead of halfway through the user's first run. A key the provider
   * rejects is not saved; one nothing could check is, and the toast says so.
   */
  const handleSaveKey = useCallback(async () => {
    const trimmed = keyValue.trim();
    if (!trimmed || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    setRejected(null);
    try {
      const result = await validateSecret(provider.secretKey, trimmed);
      if (result.status === "invalid") {
        setRejected(t("i18n-next33.provider.keyRejected"));
        return;
      }
      await persistKey(
        trimmed,
        statusFromValidation(result),
        result.status === "unverifiable"
          ? t("i18n-next33.provider.keyUnverified")
          : result.region
            ? t("i18n-next33.provider.regionSwitched", { provider: provider.name })
            : null,
        accountWarning(result)
      );
    } catch {
      setSaveError(t("i18n-next33.provider.saveError"));
    } finally {
      setSaving(false);
    }
  }, [keyValue, validateSecret, persistKey, provider, saving, t]);

  /** Store a key the provider rejected — the user's call, not ours. */
  const handleSaveAnyway = useCallback(async () => {
    const trimmed = keyValue.trim();
    if (!trimmed || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await persistKey(trimmed, "rejected", t("i18n-next33.provider.rejectedKey"));
    } catch {
      setSaveError(t("i18n-next33.provider.saveError"));
    } finally {
      setSaving(false);
    }
  }, [keyValue, persistKey, saving, t]);

  const handleRecheck = useCallback(async () => {
    if (rechecking || !hasStoredKey) {
      return;
    }
    setRechecking(true);
    setSaveError(null);
    try {
      const result = await validateSecret(provider.secretKey);
      setStoredCredentialStatus(statusFromValidation(result));
      setStatusDetail(
        result.status === "invalid"
          ? t("i18n-next33.provider.storedKeyRejected")
          : result.status === "unverifiable"
            ? t("i18n-next33.provider.storedKeyUnverified")
            : accountWarning(result)
      );
    } catch {
      setSaveError(t("i18n-next33.provider.recheckError"));
    } finally {
      setRechecking(false);
    }
  }, [hasStoredKey, provider.secretKey, rechecking, validateSecret, t]);

  const handleReplace = useCallback(() => {
    setReplacing(true);
    setExpanded(true);
    setKeyValue("");
    setRejected(null);
    setStatusDetail(null);
    setSaveError(null);
  }, []);

  const storedStatus = storedCredentialStatus ?? "configured";

  return (
    <Card
      component="article"
      aria-label={provider.name}
      padding={SPACING.xl}
      sx={{
        display: "flex",
        flexDirection: "column",
        // Rows of one framed list: the list owns the frame and corners.
        borderRadius: 0,
        borderBottom: `1px solid ${theme.vars.palette.divider}`,
        "&:last-child": { borderBottom: 0 }
      }}
    >
      <FlexColumn gap={SPACING.sm}>
        <FlexRow align="center" gap={SPACING.lg} wrap>
          {/* Icon */}
          <FlexRow
            align="center"
            justify="center"
            sx={{
              width: 42,
              height: 42,
              minWidth: 42,
              borderRadius: BORDER_RADIUS.lg,
              backgroundColor: theme.vars.palette.background.default,
              overflow: "hidden"
            }}
          >
            {provider.icon ? (
              <Box
                component="img"
                src={provider.icon}
                alt=""
                aria-hidden
                sx={{
                  width: 24,
                  height: 24,
                  objectFit: "contain",
                  ...(provider.mono &&
                    theme.applyStyles("dark", { filter: "invert(1)" }))
                }}
              />
            ) : (
              <Text aria-hidden weight={600} color="secondary">
                {provider.name.charAt(0).toUpperCase()}
              </Text>
            )}
          </FlexRow>

          {/* Info */}
          <FlexColumn sx={{ flex: "1 1 180px", minWidth: 0 }} gap={SPACING.micro}>
            <FlexRow align="center" gap={SPACING.xs}>
              <Text>
                {provider.name}
              </Text>
            </FlexRow>
            <Caption size="small" sx={{ lineHeight: 1.5 }}>
              {provider.tagline}
            </Caption>
          </FlexColumn>

          {/* Actions */}
          <FlexRow align="center" gap={SPACING.md} wrap sx={{ marginLeft: "auto" }}>
            {provider.setupInSettings ? (
              configured ? (
                <FlexRow align="center" gap={SPACING.micro}>
                  <CheckCircleRoundedIcon
                    sx={{ fontSize: "1.2em", color: theme.vars.palette.success.main }}
                  />
                  <Caption size="small">{t("i18n-next33.provider.connectedLabel")}</Caption>
                </FlexRow>
              ) : (
                <EditorButton
                  density="compact"
                  variant="outlined"
                  size="small"
                  startIcon={<SettingsOutlinedIcon />}
                  onClick={onOpenSettings}
                >
                  {t("batch2_7.providerOnboarding.setUpInSettings")}
                </EditorButton>
              )
            ) : hasStoredKey ? (
              <FlexRow align="center" gap={SPACING.micro}>
                {/* A check mark on a rejected key read as "connected" (study 22). */}
                {storedStatus === "rejected" ? (
                  <ErrorOutlineRoundedIcon
                    sx={{
                      fontSize: "1.2em",
                      color: theme.vars.palette.error.main
                    }}
                  />
                ) : (
                  <CheckCircleRoundedIcon
                    sx={{
                      fontSize: "1.2em",
                      color:
                        theme.vars.palette[statusColor[storedStatus]].main
                    }}
                  />
                )}
                <Caption size="small">
                  {t(`i18n-next33.provider.status.${statusTranslationKey[storedStatus]}`)}
                </Caption>
                <EditorButton
                  density="compact"
                  variant="text"
                  size="small"
                  onClick={handleRecheck}
                  loading={rechecking}
                >
                  {rechecking ? t("i18n-next33.provider.checking") : t("i18n-next33.provider.recheck")}
                </EditorButton>
                <EditorButton
                  density="compact"
                  variant="outlined"
                  size="small"
                  onClick={handleReplace}
                >
                  {t("i18n-next33.provider.replaceKey")}
                </EditorButton>
              </FlexRow>
            ) : oauth.isConnected ? (
              <FlexRow align="center" gap={SPACING.micro}>
                <CheckCircleRoundedIcon
                  sx={{
                    fontSize: "1.2em",
                    color: theme.vars.palette.success.main
                  }}
                />
                <Caption size="small">{t("i18n-next33.provider.connectedLabel")}</Caption>
              </FlexRow>
            ) : (
              <>
                {oauthProvider && (
                  <EditorButton
                    density="compact"
                    variant="contained"
                    size="small"
                    startIcon={
                      oauth.isConnecting ? undefined : (
                        <LoginIcon />
                      )
                    }
                    onClick={oauth.connect}
                    loading={oauth.isConnecting}
                  >
                    {oauth.isConnecting
                      ? t("i18n-next33.provider.waiting")
                      : signIn
                        ? t("batch2_7.providerOnboarding.signInWith", { account: signIn.account })
                        : t("i18n-next33.provider.signIn")}
                  </EditorButton>
                )}
                {oauthProvider && oauth.isConnecting && (
                  <EditorButton
                    density="compact"
                    variant="text"
                    size="small"
                    onClick={oauth.cancelManual}
                  >
                    {t("common.cancel")}
                  </EditorButton>
                )}
                {!provider.oauthOnly && (
                  <EditorButton
                    density="compact"
                    variant="outlined"
                    size="small"
                    startIcon={
                      oauthProvider ? undefined : (
                        <KeyRoundedIcon />
                      )
                    }
                    endIcon={
                      <ExpandMoreRoundedIcon
                        sx={{
                          transition: MOTION.transform,
                          ...reducedMotion({ transition: MOTION.none }),
                          transform: expanded ? "rotate(180deg)" : "none"
                        }}
                      />
                    }
                    aria-expanded={expanded}
                    aria-controls={expanded ? keyFieldId : undefined}
                    onClick={() => setExpanded((v) => !v)}
                  >
                    {oauthProvider ? t("i18n-next33.provider.useApiKey") : t("i18n-next33.provider.addApiKey")}
                  </EditorButton>
                )}
              </>
            )}
          </FlexRow>
        </FlexRow>

        {/* Inline API-key entry */}
        {expanded && (!isConnected || replacing) && !provider.oauthOnly && !provider.setupInSettings && (
          <FlexColumn id={keyFieldId} gap={SPACING.lg} className="nodrag nowheel" sx={{ pt: SPACING.lg }}>
            <FlexRow gap={SPACING.xs} align="center">
              <TextInput
                size="small"
                label={t("i18n-next33.provider.apiKeyLabel", { provider: provider.name })}
                type="password"
                placeholder={t("i18n-next33.provider.apiKeyPlaceholder", { provider: provider.name })}
                value={keyValue}
                onChange={(e) => setKeyValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    handleSaveKey();
                  }
                }}
                fullWidth
                autoFocus
                errorMessage={rejected ?? undefined}
                slotProps={
                  rejected
                    ? { formHelperText: { role: "alert" } }
                    : undefined
                }
              />
              <EditorButton
                variant="contained"
                density="compact"
                size="small"
                onClick={handleSaveKey}
                disabled={!keyValue.trim()}
                loading={saving}
              >
                {replacing
                  ? t("i18n-next33.provider.replace")
                  : t("i18n-next33.provider.connect")}
              </EditorButton>
            </FlexRow>
            <FlexRow
              justify="space-between"
              align="center"
              gap={SPACING.xs}
              wrap
            >
              <EditorButton
                density="compact"
                variant="text"
                size="small"
                endIcon={<OpenInNewIcon />}
                onClick={() =>
                  window.open(provider.keyUrl, "_blank", "noopener,noreferrer")
                }
              >
                {t("i18n-next33.provider.getKey", { provider: provider.name })}
              </EditorButton>
              {provider.costHint && (
                <Caption size="smaller">{provider.costHint}</Caption>
              )}
            </FlexRow>
            {rejected && (
              <FlexRow align="center" gap={SPACING.xs} wrap>
                <EditorButton
                  density="compact"
                  variant="text"
                  size="small"
                  onClick={handleSaveAnyway}
                  disabled={saving}
                >
                  {t("i18n-next33.provider.saveAnyway")}
                </EditorButton>
              </FlexRow>
            )}
            {saveError && (
              <AlertBanner severity="error" compact>
                {saveError}
              </AlertBanner>
            )}
            {statusDetail && !rejected && (
              <Caption
                role="status"
                size="small"
                color={storedStatus === "rejected" ? "error" : undefined}
              >
                {statusDetail}
              </Caption>
            )}
          </FlexColumn>
        )}
        {hasStoredKey && statusDetail && !expanded && (
          <Caption
            role="status"
            size="small"
            color={statusColor[storedStatus]}
            sx={{ maxWidth: 560 }}
          >
            {statusDetail}
          </Caption>
        )}
      </FlexColumn>
      {oauth.error && !oauth.isConnecting && !oauth.isConnected && (
        <AlertBanner severity="error" compact sx={{ mt: SPACING.md }}>
          {oauth.error}
        </AlertBanner>
      )}
      <OAuthCallbackAddress url={oauth.callbackUrl} />
      <OAuthManualCompletionDialog
        prompt={oauth.manualPrompt}
        label={oauth.label}
        isSubmitting={oauth.isSubmittingManual}
        onSubmit={oauth.submitManualCode}
        onCancel={oauth.cancelManual}
      />
    </Card>
  );
};

export default memo(ProviderOnboardingCard);
